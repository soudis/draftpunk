import fs from 'node:fs'
import path from 'node:path'
import {
  GENERATED_LAYOUTS,
  labelReferences,
  listLayoutNames,
  pageLayouts,
  pagesByLayout,
  parseFonts,
  parseTokens,
  readSiteConfig,
  seedDirectory,
  slotReferences,
  type FontFace,
  type Tokens,
} from '@schlor/generator'
import { isMap, parseDocument, type Document } from 'yaml'

/**
 * What nothing in a site uses, found by reading its files, and removed from a copy of it. A removal here changes no
 * page: a token the built stylesheet never names, a font no token or rule names, a label no template reads, a layout no
 * page has, a slot no template reads. The pixel proof checks that anyway.
 */

export type Removal = { kind: 'token' | 'font' | 'font-file' | 'label' | 'layout' | 'slot'; name: string; detail?: string }

const TEXT_FILE = /\.(njk|html|css|js|ya?ml|md|json|txt|svg)$/i

function walk(dir: string, keep: (file: string) => boolean, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, keep, out)
    else if (entry.isFile() && keep(full)) out.push(full)
  }
  return out
}

function read(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

/** The templates of a design: the shell, the layouts and any other template (sections, partials). */
export function templateTexts(root: string): string[] {
  return walk(path.join(root, 'design'), (file) => file.endsWith('.njk')).map(read)
}

/** The stylesheets of a design: the shared one and every layout's or section's own. */
export function styleTexts(root: string): string[] {
  return walk(path.join(root, 'design'), (file) => file.endsWith('.css')).map(read)
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function named(text: string, name: string): boolean {
  return new RegExp(`(?<![\\w-])${escape(name)}(?![\\w-])`).test(text)
}

const TOKEN_VARIABLE: Record<keyof Tokens, string> = { colors: '--color-', fonts: '--font-', radius: '--radius-', widths: '--container-' }
// The generator reads these itself: the theme color of the browser, and the ground and the text of every page.
const KEPT_TOKENS = new Set(['colors.primary', 'colors.page', 'colors.ink'])

/**
 * Tokens nothing names. Tailwind leaves a theme variable out of the built stylesheet unless a utility or a rule uses it,
 * so a token is used when the built stylesheet names its variable, or a template or the content names it.
 */
export function unusedTokens(root: string, builtCss: string): { group: keyof Tokens; name: string }[] {
  const tokens = parseTokens(read(path.join(root, 'design', 'tokens.yml')))
  const texts = [...templateTexts(root), ...walk(path.join(root, 'content'), (file) => TEXT_FILE.test(file)).map(read)].join('\n')
  const unused: { group: keyof Tokens; name: string }[] = []
  for (const group of Object.keys(TOKEN_VARIABLE) as (keyof Tokens)[]) {
    for (const name of Object.keys(tokens[group])) {
      if (KEPT_TOKENS.has(`${group}.${name}`)) continue
      const variable = `${TOKEN_VARIABLE[group]}${name}`
      if (named(builtCss, variable) || named(texts, variable)) continue
      unused.push({ group, name })
    }
  }
  return unused
}

/**
 * Write a YAML file back after taking something out, folded the way it was: of the two ways the writer folds long
 * lines, the one that leaves more of the file's lines as they were.
 */
function writeYamlLike(file: string, document: Document): void {
  const before = new Set(read(file).split('\n'))
  const kept = (text: string) => text.split('\n').filter((line) => before.has(line)).length
  const folded = document.toString()
  const long = document.toString({ lineWidth: 0 })
  fs.writeFileSync(file, kept(long) > kept(folded) ? long : folded)
}

/** Take tokens out of tokens.yml, keeping its order and comments. */
export function removeTokens(root: string, unused: { group: keyof Tokens; name: string }[]): Removal[] {
  if (unused.length === 0) return []
  const file = path.join(root, 'design', 'tokens.yml')
  const document = parseDocument(read(file))
  for (const { group, name } of unused) document.deleteIn([group, name])
  writeYamlLike(file, document)
  return unused.map(({ group, name }) => ({ kind: 'token', name: `${group}.${name}` }))
}

/** Font families that no token, rule or template names, and the files only they used. */
export function unusedFonts(root: string): { families: string[]; files: string[] } {
  const faces = parseFonts(read(path.join(root, 'design', 'fonts.yml')))
  const tokens = parseTokens(read(path.join(root, 'design', 'tokens.yml')))
  const texts = [...Object.values(tokens.fonts), ...styleTexts(root), ...templateTexts(root)].join('\n').toLowerCase()
  const families = [...new Set(faces.map((face) => face.family))].filter((family) => !texts.includes(family.toLowerCase()))
  const kept = new Set(faces.filter((face) => !families.includes(face.family)).map((face) => face.file))
  const files = [...new Set(faces.filter((face) => families.includes(face.family)).map((face) => face.file))].filter((file) => !kept.has(file))
  return { families, files }
}

export function removeFonts(root: string, unused: { families: string[]; files: string[] }): Removal[] {
  if (unused.families.length === 0) return []
  const file = path.join(root, 'design', 'fonts.yml')
  const document = parseDocument(read(file))
  const faces = parseFonts(read(file))
  // From the end, so the indexes of the faces still to go do not move.
  for (let index = faces.length - 1; index >= 0; index -= 1) {
    if (unused.families.includes((faces[index] as FontFace).family)) document.deleteIn([index])
  }
  writeYamlLike(file, document)
  for (const address of unused.files) fs.rmSync(path.join(root, address.replace(/^\//, '')), { force: true })
  return [
    ...unused.families.map((family): Removal => ({ kind: 'font', name: family, detail: `${faces.filter((face) => face.family === family).length} faces` })),
    ...unused.files.map((address): Removal => ({ kind: 'font-file', name: address })),
  ]
}

/** Labels no template reads. A label the starter has stays, since the generator would put it back. */
export function unusedLabels(root: string): string[] {
  const file = path.join(root, 'design', 'labels.yml')
  const document = parseDocument(read(file))
  if (!isMap(document.contents)) return []
  const templates = templateTexts(root)
  // A template that reads a label by a name it computes could read any of them.
  if (templates.some((template) => /\blabels\[\s*[^\s'"\]]/.test(template))) return []
  const read_ = new Set(templates.flatMap(labelReferences))
  const starter = parseDocument(read(path.join(seedDirectory(), 'design', 'labels.yml'))).toJS() as Record<string, unknown> | null
  return (document.contents.items.map((pair) => String((pair.key as { value?: unknown })?.value ?? pair.key)) as string[]).filter(
    (name) => !read_.has(name) && !Object.prototype.hasOwnProperty.call(starter ?? {}, name),
  )
}

export function removeLabels(root: string, names: string[]): Removal[] {
  if (names.length === 0) return []
  const file = path.join(root, 'design', 'labels.yml')
  const document = parseDocument(read(file))
  for (const name of names) document.delete(name)
  writeYamlLike(file, document)
  return names.map((name) => ({ kind: 'label', name }))
}

/** Layouts no page has and no other template includes. The generated ones (calendar, search…) always stay. */
export function unusedLayouts(root: string): string[] {
  const design = path.join(root, 'design')
  const used = pagesByLayout(root)
  const templates = templateTexts(root).join('\n')
  return pageLayouts(design).filter((name) => !used.has(name) && !new RegExp(`layouts/${escape(name)}/`).test(templates))
}

export function removeLayouts(root: string, names: string[]): Removal[] {
  for (const name of names) fs.rmSync(path.join(root, 'design', 'layouts', name), { recursive: true, force: true })
  return names.map((name) => ({ kind: 'layout', name }))
}

/** Slots a layout declares that neither its template nor the shell reads, with the pages that still set them. */
export function unreadSlots(root: string): { layout: string; slot: string; pages: string[] }[] {
  const design = path.join(root, 'design')
  const templates = templateTexts(root)
  // A template that reads a slot by a name it computes could read any of them.
  if (templates.some((text) => /\bslots\[\s*[^\s'"\]]/.test(text))) return []
  // A slot name any template reads stays, in every layout: the shell and shared parts read the page's slots too.
  const readNames = new Set(templates.flatMap(slotReferences))
  const byLayout = pagesByLayout(root)
  const found: { layout: string; slot: string; pages: string[] }[] = []
  for (const layout of listLayoutNames(design)) {
    if ((GENERATED_LAYOUTS as readonly string[]).includes(layout)) continue
    const document = parseDocument(read(path.join(design, 'layouts', layout, 'layout.yml')))
    const slots = document.get('slots')
    if (!isMap(slots)) continue
    for (const pair of slots.items) {
      const slot = String((pair.key as { value?: unknown })?.value ?? pair.key)
      if (readNames.has(slot)) continue
      found.push({ layout, slot, pages: (byLayout.get(layout) ?? []).filter((page) => pageSets(root, page, slot)) })
    }
  }
  return found
}

function pageFile(root: string, slug: string): string {
  return path.join(root, 'content', 'pages', `${slug}.yml`)
}

function pageSets(root: string, slug: string, slot: string): boolean {
  const document = parseDocument(read(pageFile(root, slug)))
  return document.hasIn(['slots', slot])
}

export function removeSlots(root: string, unread: { layout: string; slot: string; pages: string[] }[]): Removal[] {
  const removals: Removal[] = []
  for (const { layout, slot, pages } of unread) {
    const file = path.join(root, 'design', 'layouts', layout, 'layout.yml')
    const document = parseDocument(read(file))
    document.deleteIn(['slots', slot])
    writeYamlLike(file, document)
    for (const page of pages) {
      const target = pageFile(root, page)
      const content = parseDocument(read(target))
      content.deleteIn(['slots', slot])
      writeYamlLike(target, content)
    }
    removals.push({ kind: 'slot', name: `${layout}.${slot}`, detail: pages.length === 1 ? 'set on 1 page' : `set on ${pages.length} pages` })
  }
  return removals
}

const PICTURE = /\.(jpe?g|png|webp|gif|svg|avif)$/i
// Files the site does not show: the brief and the rules, the setup's answers and proposal, the import's record of sources.
const NOT_SHOWN = /^(design[\\/][^\\/]+\.md|design[\\/](proposal|setup)\.yml|design[\\/]references[\\/].*|content[\\/]sources\.yml)$/

export type UnusedPicture = { file: string; bytes: number; description: string }

/**
 * Pictures nothing refers to: no page, event, place, template, stylesheet, label or site asset names their address.
 * A picture another one was made from stays while the made one is used.
 */
export function unusedPictures(root: string): UnusedPicture[] {
  const media = path.join(root, 'media')
  const files = walk(media, (file) => PICTURE.test(file) && !file.includes(`${path.sep}fonts${path.sep}`)).map((file) => path.relative(media, file).split(path.sep).join('/'))
  const texts = [
    ...walk(path.join(root, 'content'), (file) => TEXT_FILE.test(file) && !NOT_SHOWN.test(path.relative(root, file))),
    ...walk(path.join(root, 'design'), (file) => TEXT_FILE.test(file) && !NOT_SHOWN.test(path.relative(root, file))),
  ]
    .map(read)
    .join('\n')
  const assets = Object.values(readSiteConfig(root).assets)
  const catalog = (parseDocument(read(path.join(media, 'pictures.yml'))).toJS() ?? []) as { file?: string; description?: string; source?: string }[]
  const used = new Set(files.filter((file) => assets.includes(`/media/${file}`) || referenced(texts, `/media/${file}`)))
  for (const entry of catalog) if (entry.file && entry.source && used.has(entry.file)) used.add(entry.source)
  return files
    .filter((file) => !used.has(file))
    .map((file) => ({
      file,
      bytes: fs.statSync(path.join(media, file)).size,
      description: catalog.find((entry) => entry.file === file)?.description ?? '',
    }))
    .sort((a, b) => b.bytes - a.bytes)
}

function referenced(text: string, address: string): boolean {
  let from = 0
  for (;;) {
    const at = text.indexOf(address, from)
    if (at < 0) return false
    if (!/[A-Za-z0-9._~+-]/.test(text[at + address.length] ?? '')) return true
    from = at + address.length
  }
}
