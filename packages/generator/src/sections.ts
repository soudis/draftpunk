import fs from 'node:fs'
import path from 'node:path'
import { parse, stringify } from 'yaml'
import { checkTemplate, listLayoutNames, splitTopLevel } from './layouts'
import { parseSlotSchema, serializeSlotSchema, slotSignature, type SlotDef, type SlotSchema } from './slots'

/*
 * A section is a part of a page that several layouts share: a card, a call to action band, a hero. It is a folder in the
 * design like a layout, design/sections/<name>/ with section.yml (a purpose line and a typed slot schema), template.njk
 * and style.css. A layout declares a slot of its type, `cta: section<cta-band>` or a list `of: section<card>`, so a page
 * fills it like any other slot, and the layout shows it with {{ section('cta-band', slots.cta) }}.
 */

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export type SectionDef = { name: string; purpose: string; slots: SlotSchema }

export type SectionFiles = { section: string; template: string; style: string }

export function assertSectionName(name: string): void {
  if (!NAME.test(name)) throw new Error(`Section name must be lowercase words with dashes: ${name}`)
}

export function sectionFolder(designDir: string, name: string): string {
  assertSectionName(name)
  return path.join(designDir, 'sections', name)
}

export function sectionTemplatePath(name: string): string {
  return `sections/${name}/template.njk`
}

export function listSectionNames(designDir: string): string[] {
  const dir = path.join(designDir, 'sections')
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, 'section.yml')))
    .map((entry) => entry.name)
    .sort()
}

export function sectionExists(designDir: string, name: string): boolean {
  return NAME.test(name) && fs.existsSync(path.join(designDir, 'sections', name, 'section.yml'))
}

function unknownSection(designDir: string, name: string): Error {
  const known = listSectionNames(designDir)
  return new Error(`Unknown section ${name}. The design has: ${known.join(', ') || 'no sections yet'}. Write one with write_section.`)
}

/** A section with its slots, and the slots of the sections it includes filled in. */
export function readSection(designDir: string, name: string, trail: string[] = []): SectionDef {
  const file = path.join(sectionFolder(designDir, name), 'section.yml')
  if (!fs.existsSync(file)) throw unknownSection(designDir, name)
  const raw = (parse(fs.readFileSync(file, 'utf8')) ?? {}) as { purpose?: unknown; slots?: unknown }
  let slots: SlotSchema
  try {
    slots = expandSections(parseSlotSchema(raw.slots, 'slots', false), designDir, [...trail, name])
  } catch (error) {
    throw new Error(`Section ${name}: ${error instanceof Error ? error.message : 'the slots cannot be read'}`)
  }
  return { name, purpose: typeof raw.purpose === 'string' ? raw.purpose.trim() : '', slots }
}

export function readSectionFiles(designDir: string, name: string): SectionFiles {
  const folder = sectionFolder(designDir, name)
  const read = (file: string) => (fs.existsSync(path.join(folder, file)) ? fs.readFileSync(path.join(folder, file), 'utf8') : '')
  return { section: read('section.yml'), template: read('template.njk'), style: read('style.css') }
}

/**
 * Fill in the fields of every `section<name>` slot from that section's own slots. A section that includes itself, or a
 * section that is not in the design, is an error that names it.
 */
export function expandSections(schema: SlotSchema, designDir: string, trail: string[] = []): SlotSchema {
  const expand = (def: SlotDef): SlotDef => {
    if (def.section) {
      if (trail.includes(def.section)) throw new Error(`sections ${[...trail, def.section].join(' → ')} include each other`)
      if (!sectionExists(designDir, def.section)) throw unknownSection(designDir, def.section)
      return { ...def, fields: readSection(designDir, def.section, trail).slots }
    }
    if (def.of) return { ...def, of: expand(def.of) }
    if (def.fields) return { ...def, fields: Object.fromEntries(Object.entries(def.fields).map(([name, field]) => [name, expand(field)])) }
    return def
  }
  return Object.fromEntries(Object.entries(schema).map(([name, def]) => [name, expand(def)]))
}

/** The sections a slot schema declares, by name. */
export function sectionsInSchema(schema: SlotSchema): string[] {
  const found = new Set<string>()
  const walk = (def: SlotDef) => {
    if (def.section) {
      found.add(def.section)
      return
    }
    if (def.of) walk(def.of)
    for (const field of Object.values(def.fields ?? {})) walk(field)
  }
  for (const def of Object.values(schema)) walk(def)
  return [...found]
}

const SECTION_CALL = /\bsection\(\s*(['"])([^'"]+)\1/g

/** The sections a template shows with {{ section('name', …) }}. */
export function sectionReferences(template: string): string[] {
  const found = new Set<string>()
  for (const match of template.replace(/\{#[\s\S]*?#\}/g, '').matchAll(SECTION_CALL)) found.add(match[2])
  return [...found]
}

/** The sections a template shows that the design does not have. */
export function missingSections(designDir: string, template: string): string[] {
  return sectionReferences(template).filter((name) => !sectionExists(designDir, name))
}

export type SectionInput = { name: string; purpose: string; slots: unknown; template: string; style?: string }

/** Write the three files of a section. Nothing is written when the section is invalid. */
export function writeSection(designDir: string, input: SectionInput): { warnings: string[] } {
  assertSectionName(input.name)
  if (!input.purpose.trim()) throw new Error('A section needs a purpose: one line that says what part of a page it is.')
  let slots: SlotSchema
  try {
    slots = expandSections(parseSlotSchema(input.slots, 'slots', false), designDir, [input.name])
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : 'The slots cannot be read')
  }
  const checked = checkTemplate({ name: input.name, kind: 'page', slots }, input.template, 'section.yml')
  const missing = missingSections(designDir, input.template)
  if (missing.includes(input.name)) checked.errors.push(`template.njk shows the section ${input.name} inside itself`)
  else if (missing.length > 0) checked.errors.push(`template.njk shows sections ${missing.join(', ')} that the design does not have`)
  if (checked.errors.length > 0) throw new Error(checked.errors.join('. '))
  const folder = sectionFolder(designDir, input.name)
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'section.yml'), stringify({ purpose: input.purpose.trim(), slots: serializeSlotSchema(parseSlotSchema(input.slots, 'slots', false)) }))
  fs.writeFileSync(path.join(folder, 'template.njk'), input.template)
  if (input.style !== undefined) fs.writeFileSync(path.join(folder, 'style.css'), input.style)
  else if (!fs.existsSync(path.join(folder, 'style.css'))) fs.writeFileSync(path.join(folder, 'style.css'), '')
  return { warnings: checked.warnings }
}

export function removeSectionFolder(designDir: string, name: string): void {
  fs.rmSync(sectionFolder(designDir, name), { recursive: true, force: true })
}

/** Where a section is used: the layouts and sections that declare it or show it, and the shell. */
export function sectionUsers(designDir: string): Map<string, string[]> {
  const users = new Map<string, Set<string>>()
  const add = (section: string, user: string) => {
    if (!users.has(section)) users.set(section, new Set())
    users.get(section)?.add(user)
  }
  const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')
  const declared = (file: string): string[] => {
    try {
      return sectionsInSchema(parseSlotSchema(((parse(read(file)) ?? {}) as { slots?: unknown }).slots, 'slots', false))
    } catch {
      return []
    }
  }
  for (const layout of listLayoutNames(designDir)) {
    const folder = path.join(designDir, 'layouts', layout)
    for (const name of [...declared(path.join(folder, 'layout.yml')), ...sectionReferences(read(path.join(folder, 'template.njk')))]) add(name, `layout ${layout}`)
  }
  for (const section of listSectionNames(designDir)) {
    const folder = path.join(designDir, 'sections', section)
    for (const name of [...declared(path.join(folder, 'section.yml')), ...sectionReferences(read(path.join(folder, 'template.njk')))]) {
      if (name !== section) add(name, `section ${section}`)
    }
  }
  for (const name of sectionReferences(read(path.join(designDir, 'shell.njk')))) add(name, 'the shell')
  return new Map([...users.entries()].map(([name, set]) => [name, [...set].sort()]))
}

export type SectionCatalogEntry = { name: string; purpose: string; signature: string; usedBy: string[] }

/** What the agent sees of the site's sections: what each is for, what it takes, and which layouts use it. */
export function sectionCatalog(designDir: string): SectionCatalogEntry[] {
  const users = sectionUsers(designDir)
  return listSectionNames(designDir).map((name) => {
    try {
      const def = readSection(designDir, name)
      return { name, purpose: def.purpose, signature: slotSignature(def.slots), usedBy: users.get(name) ?? [] }
    } catch (error) {
      return { name, purpose: '', signature: `broken: ${error instanceof Error ? error.message : 'unreadable'}`, usedBy: users.get(name) ?? [] }
    }
  })
}

export function formatSectionCatalog(entries: SectionCatalogEntry[]): string {
  if (entries.length === 0) return '(no sections yet)'
  return entries
    .map((entry) => {
      const purpose = entry.purpose ? ` — ${entry.purpose}` : ''
      return `- ${entry.name}${purpose}\n  slots: ${entry.signature}\n  used by: ${entry.usedBy.join(', ') || 'nothing yet'}`
    })
    .join('\n')
}

const GLOBAL_AT_RULES = /^@(?:keyframes|font-face|property|import|layer|theme|source|plugin|tailwind|utility|custom-variant|variant|config)\b/

/**
 * Scope a section's styles to the section: its rules apply to the section's outer element and what is inside it, and to
 * nothing else on the page. A layout can still restyle a section on its own pages, since its rules are more specific.
 */
export function scopeSectionCss(name: string, css: string): string {
  const global: string[] = []
  const local: string[] = []
  for (const part of splitTopLevel(css)) (GLOBAL_AT_RULES.test(part.trimStart()) ? global : local).push(part.trim())
  const nested = local.filter(Boolean).join('\n')
  const scoped = nested ? `@scope ([data-section="${name}"]) {\n${nested}\n}` : ''
  return [...global, scoped].filter(Boolean).join('\n')
}

/** Every section's styles, scoped, for the site's stylesheet. */
export function sectionStyles(designDir: string): string {
  return listSectionNames(designDir)
    .map((name) => {
      const file = path.join(designDir, 'sections', name, 'style.css')
      return fs.existsSync(file) ? scopeSectionCss(name, fs.readFileSync(file, 'utf8')) : ''
    })
    .filter(Boolean)
    .join('\n')
}

/** Mark a section's outer element, so its styles reach it and what it holds. */
export function markSection(html: string, name: string): string {
  return html.replace(/<([a-zA-Z][\w:-]*)((?:\s[^>]*)?)>/, (all, tag: string, attrs: string) => {
    if (/\sdata-section\s*=/.test(attrs)) return all
    const closed = /\/\s*$/.test(attrs)
    return `<${tag}${attrs.replace(/\s*\/\s*$/, '')} data-section="${name}"${closed ? ' /' : ''}>`
  })
}
