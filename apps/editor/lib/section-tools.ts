import fs from 'node:fs'
import path from 'node:path'
import type { ToolSet } from 'ai'
import { z } from 'zod'
import {
  checkPage,
  formatBehaviors,
  formatSectionCatalog,
  labelNames,
  labelReferences,
  listPageSlugs,
  readPage,
  readSectionFiles,
  removeSectionFolder,
  sectionCatalog,
  sectionExists,
  sectionUsers,
  writeSection,
} from '@schlor/generator'
import { parse } from 'yaml'
import { designOrderRefusal, reachAdvice } from './design-order'
import { replaceEach, replacementFields, replacementsOf } from './edit'
import { guardDesignWrite } from './layout-guard'
import { doneChecksField, lookField, type DoneCheck } from './done-checks'
import { documentOpacityRefusal } from './page-opacity'
import { scopeField, type Scope } from './scope'
import type { WritePlan } from './verify'
import { defineTool, fail } from './tool-kit'

/*
 * The agent's tools for sections, the shared parts of a page (ADR 0029). They follow the layout tools: list, read, write
 * all at once, edit a piece, delete one nothing uses. The same guard applies: no visible words, no page names, no
 * picture addresses, and no copy of a script another template holds.
 */

/** What a section write says of its reach and its done checks (Stage H, part 3): passed on to deps.before. */
export type SectionIntent = { scope?: Scope; done_checks?: DoneCheck[]; look?: 'changed' | 'same' }

export type SectionToolDeps = {
  /** Build, report dropped words, and look at the pages, as a layout change does. plan is what deps.before returned. */
  finish: (summary: string, plan?: WritePlan) => Promise<string>
  /** Before a write: list the pages the scope reaches and take the pictures from before. Throws when the scope is wrong. */
  before?: (target: string, intent: SectionIntent) => Promise<WritePlan | undefined>
  /** Token and design advice on the changed files. */
  advice: (changes: { rel: string; before: string; after: string }[]) => string
}

type SectionWrite = { name: string; purpose: string; slots: unknown; template: string; style?: string } & SectionIntent

/** What shows a section, through other sections too: the layouts, and whether the shell does (then every page). */
export function sectionShownBy(designDir: string, name: string): { shell: boolean; layouts: string[] } {
  const users = sectionUsers(designDir)
  const layouts = new Set<string>()
  const seen = new Set<string>()
  let shell = false
  const walk = (section: string) => {
    if (seen.has(section)) return
    seen.add(section)
    for (const user of users.get(section) ?? []) {
      if (user.startsWith('layout ')) layouts.add(user.slice('layout '.length))
      else if (user.startsWith('section ')) walk(user.slice('section '.length))
      else if (user === 'the shell') shell = true
    }
  }
  walk(name)
  return { shell, layouts: [...layouts].sort() }
}

const layoutsUsing = (designDir: string, name: string): string[] => sectionShownBy(designDir, name).layouts

function sectionPart(root: string, name: string, part: string | undefined): string {
  const designDir = path.join(root, 'design')
  const files = readSectionFiles(designDir, name)
  const blocks: string[] = []
  if (!part || part === 'section') blocks.push(`# sections/${name}/section.yml\n${files.section.trimEnd()}`)
  if (!part || part === 'template') blocks.push(`# sections/${name}/template.njk\n${files.template.trimEnd()}`)
  if (!part || part === 'style') blocks.push(`# sections/${name}/style.css\n${files.style.trimEnd() || '(empty)'}`)
  if (!part) {
    const users = sectionUsers(designDir).get(name) ?? []
    const hint = `nothing yet. A layout declares a slot such as {"cta":"section<${name}>"} and shows it with {{ section('${name}', slots.cta) }}.`
    blocks.push(`# Used by\n${users.join(', ') || hint}`)
  }
  return blocks.join('\n\n')
}

function restoreSection(designDir: string, name: string, before: { section: string; template: string; style: string } | null): void {
  const folder = path.join(designDir, 'sections', name)
  if (!before) {
    fs.rmSync(folder, { recursive: true, force: true })
    return
  }
  fs.writeFileSync(path.join(folder, 'section.yml'), before.section)
  fs.writeFileSync(path.join(folder, 'template.njk'), before.template)
  fs.writeFileSync(path.join(folder, 'style.css'), before.style)
}

async function saveSection(root: string, input: SectionWrite, deps: SectionToolDeps): Promise<string> {
  const designDir = path.join(root, 'design')
  const files: [string, string][] = [[`sections/${input.name}/template.njk`, input.template]]
  if (input.style !== undefined) files.push([`sections/${input.name}/style.css`, input.style])
  const before = sectionExists(designDir, input.name) ? readSectionFiles(designDir, input.name) : null
  for (const [rel, content] of files) {
    const refused = guardDesignWrite(root, rel, content)
    if (refused) fail(refused)
    if (rel.endsWith('.css')) {
      const blank = documentOpacityRefusal(content)
      if (blank) fail(blank)
      const disorder = designOrderRefusal(rel, before?.style ?? '', content)
      if (disorder) fail(disorder)
    }
  }
  const plan = before ? await deps.before?.(`sections/${input.name}/style.css`, { scope: input.scope, done_checks: input.done_checks, look: input.look }) : undefined
  let warnings: string[]
  try {
    warnings = writeSection(designDir, input).warnings
  } catch (error) {
    fail(`${error instanceof Error ? error.message : 'The section cannot be written'}. Nothing was written.`)
  }
  const defined = new Set(labelNames(root))
  const missing = labelReferences(input.template).filter((label) => !defined.has(label))
  if (missing.length > 0) warnings.push(`Labels ${missing.join(', ')} are not in design/labels.yml, so they show nothing. Add each with a text per language.`)
  try {
    const layouts = layoutsUsing(designDir, input.name)
    const broken = listPageSlugs(root).flatMap((slug) => {
      const page = readPage(root, slug)
      if (!page || !layouts.includes(page.layout)) return []
      const problems = checkPage(root, page)
      return problems.length > 0 ? [`${slug}: ${problems.join('; ')}`] : []
    })
    if (broken.length > 0) warnings.push(`These pages no longer fit the slots: ${broken.join(' | ')}. Fix them with write_page.`)
    const reach = layouts.length > 0 ? `It is shown by the layouts ${layouts.join(', ')}.` : `No layout shows it yet: declare a slot such as {"cta":"section<${input.name}>"} in a layout and show it with {{ section('${input.name}', slots.cta) }}.`
    const changes = files.map(([rel, after]) => ({ rel, before: rel.endsWith('.css') ? (before?.style ?? '') : (before?.template ?? ''), after }))
    const advice = deps.advice(changes)
    const summary = `${before ? 'Updated' : 'Wrote'} section ${input.name}. ${reach}${warnings.length > 0 ? `\n${warnings.join('\n')}` : ''}${advice}`
    return `${await deps.finish(summary, plan)}${reachAdvice(root, changes)}`
  } catch (error) {
    restoreSection(designDir, input.name, before)
    throw error
  }
}

function sectionYaml(text: string): { purpose: string; slots: unknown } {
  let raw: unknown
  try {
    raw = parse(text)
  } catch (error) {
    fail(`section.yml is not valid YAML: ${error instanceof Error ? error.message.split('\n')[0] : 'unreadable'}`)
  }
  const record = (raw && typeof raw === 'object' ? raw : {}) as { purpose?: unknown; slots?: unknown }
  return { purpose: typeof record.purpose === 'string' ? record.purpose : '', slots: record.slots ?? {} }
}

export function sectionTools(root: string, deps: SectionToolDeps): ToolSet {
  const designDir = path.join(root, 'design')
  const known = (name: string) => {
    if (!sectionExists(designDir, name)) fail(`Unknown section ${name}. Use list_sections.`)
  }
  return {
    list_sections: defineTool('list_sections', {
      description:
        'List the shared parts of pages: every section with what it is for, the slots it takes and the layouts that show it, then the behaviors (tested scripts) a template can switch on. Look here before you give two layouts the same markup or a script: share a section or switch on a behavior instead of copying.',
      input: z.object({}),
      execute: () => `Sections:\n${formatSectionCatalog(sectionCatalog(designDir))}\n\nBehaviors:\n${formatBehaviors()}`,
    }),
    read_section: defineTool('read_section', {
      description: 'Read a section: section.yml (purpose and slots), template.njk, style.css, and what uses it. part limits it to one file.',
      input: z.object({
        name: z.string().describe('Required. Section name.'),
        part: z.enum(['section', 'template', 'style']).optional().describe('Optional. Only that file.'),
      }),
      execute: ({ name, part }) => {
        known(name)
        return sectionPart(root, name, part)
      },
    }),
    write_section: defineTool('write_section', {
      description:
        'Write a section, all of it at once: a part of a page that several layouts share, such as a card, a call to action band or a hero. Use it when a second layout needs markup another layout has, instead of copying it. name, purpose, slots and template work as in write_layout, but the template is only the part: no extends, and one outer element (the generator marks it, and style.css applies to it and what is inside it, nothing else; write :scope for the outer element itself). The template reads its own slots as {{ slots.name }}; title, lang, labels and the rest of the page are there too. A layout uses it with a slot of type "section<name>" (or a list with "of":"section<name>") and shows it with {{ section(\'name\', slots.cta) }}, or in a loop {% for card in slots.cards %}{{ section(\'card\', card) }}{% endfor %}. The same guard as layouts applies: no words of its own, no page names, no picture addresses. Nothing is written when anything is wrong.',
      input: z.object({
        name: z.string().describe('Required. Lowercase words with dashes, such as cta-band.'),
        purpose: z.string().describe('Required. One line: what part of a page this is.'),
        slots: z.record(z.string(), z.any()).describe('Required. Slot names to types, as in write_layout. {} for a section with no slots.'),
        template: z.string().describe('Required. The full template.njk: the markup of the part, with one outer element.'),
        style: z.string().optional().describe('Optional. The full style.css, scoped to this section. Omit to keep the current one.'),
        scope: scopeField,
        done_checks: doneChecksField,
        look: lookField,
      }),
      execute: (input) => saveSection(root, input, deps),
    }),
    edit_section: defineTool('edit_section', {
      description:
        'Change part of a section: replace text in its template, its style, or its section.yml (purpose and slots). find must match exactly once, so include a few words around it; set all to replace every match. For several changes to the same file, send them together in edits, checked once. For a tidy-up that must not change how pages look, set look "same". The same checks as write_section apply, and every page whose layout shows the section is built again.',
      input: z.object({
        name: z.string().describe('Required. Section name.'),
        part: z.enum(['template', 'style', 'section']).describe('Required. Which file: template.njk, style.css, or section.yml.'),
        ...replacementFields('read_section'),
        scope: scopeField,
        done_checks: doneChecksField,
        look: lookField,
      }),
      execute: async (input) => {
        const { name, part, scope, done_checks, look } = input
        const edits = replacementsOf(input)
        known(name)
        const files = readSectionFiles(designDir, name)
        const file = part === 'section' ? 'section.yml' : part === 'template' ? 'template.njk' : 'style.css'
        const source = part === 'section' ? files.section : part === 'template' ? files.template : files.style
        const { text, count } = replaceEach(source, edits, `sections/${name}/${file}`)
        const next = sectionYaml(part === 'section' ? text : files.section)
        const saved = await saveSection(
          root,
          { name, purpose: next.purpose, slots: next.slots, template: part === 'template' ? text : files.template, style: part === 'style' ? text : files.style, scope, done_checks, look },
          deps,
        )
        return `Replaced ${count === 1 ? 'one match' : `${count} matches`} in sections/${name}/${file}. ${saved}`
      },
    }),
    delete_section: defineTool('delete_section', {
      description: 'Remove a section that no layout, section or shell uses. Change those first so they no longer declare or show it.',
      input: z.object({ name: z.string().describe('Required. Section name.') }),
      execute: async ({ name }) => {
        known(name)
        const users = sectionUsers(designDir).get(name) ?? []
        if (users.length > 0) fail(`Section ${name} is used by ${users.join(', ')}. Take it out of them first. Nothing was removed.`)
        removeSectionFolder(designDir, name)
        return await deps.finish(`Removed section ${name}.`)
      },
    }),
  }
}
