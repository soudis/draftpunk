import nunjucks from 'nunjucks'

// Addresses in the preview (Stage H, part 8). In the draft the editor shows, every element a template writes says
// where it comes from: the template part (the shell, a layout, a section) and the line, and once the page is
// rendered, the content it shows (a slot, and the place in a list) and its place among the copies the same line
// wrote. A click in the editor's preview reads them, so a request names the exact element instead of describing it.
// The public site never gets them: the published build runs without hints.

/**
 * The attribute a template tag leaves on the element it writes: the part, the line, and which tag of that line it is,
 * as in `layout:home:17:1`, `shell:22:2`, `section:card:3:1`.
 */
export const AT = 'data-dp'
/** The content an element shows, all of it from one file: `content/pages/home.yml|cards.1`. */
export const SLOT = 'data-dp-slot'
/** The place of an element among the copies one template line wrote side by side: `2/3`. */
export const ITEM = 'data-dp-item'

// Elements that never show on the page, or whose insides are not markup.
const SKIP = new Set(['html', 'head', 'meta', 'title', 'link', 'base', 'script', 'style', 'noscript', 'template'])
const RAW = new Set(['script', 'style', 'textarea'])
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])
const LANG = /^[a-z]{2}(?:-[a-z0-9]+)*$/

/** The template part a file of the design is: the shell, a layout, a section, or the file itself. */
export function templatePart(name: string): string {
  const normal = name.replaceAll('\\', '/').replace(/^\.\//, '')
  if (normal === 'shell.njk') return 'shell'
  const layout = /^layouts\/([^/]+)\/template\.njk$/.exec(normal)
  if (layout) return `layout:${layout[1]}`
  const section = /^sections\/([^/]+)\/template\.njk$/.exec(normal)
  if (section) return `section:${section[1]}`
  return normal.replace(/\.njk$/, '')
}

/**
 * The template's source with each opening tag marked by its part and line. Template tags, comments and the insides
 * of scripts and styles are left alone; the mark goes right after the tag name, so an attribute that holds a
 * template expression is never cut.
 */
export function markTemplateSource(source: string, part: string): string {
  let out = ''
  let index = 0
  let line = 1
  let lineOfTag = 0
  let ordinal = 0
  const copy = (to: number) => {
    const piece = source.slice(index, to)
    for (const char of piece) if (char === '\n') line += 1
    out += piece
    index = to
  }
  while (index < source.length) {
    const next = source.indexOf('<', index)
    const brace = source.indexOf('{', index)
    if (next === -1 && brace === -1) {
      copy(source.length)
      break
    }
    if (brace !== -1 && (next === -1 || brace < next)) {
      const kind = source[brace + 1]
      const close = kind === '{' ? '}}' : kind === '%' ? '%}' : kind === '#' ? '#}' : ''
      if (!close) {
        copy(brace + 1)
        continue
      }
      const end = source.indexOf(close, brace + 2)
      copy(end === -1 ? source.length : end + 2)
      if (kind === '%' && /^\{%-?\s*raw\b/.test(source.slice(brace, end + 2))) {
        const after = source.slice(index).search(/\{%-?\s*endraw\s*-?%\}/)
        copy(after === -1 ? source.length : index + after)
      }
      continue
    }
    if (source.startsWith('<!--', next)) {
      const end = source.indexOf('-->', next + 4)
      copy(end === -1 ? source.length : end + 3)
      continue
    }
    const named = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>])/.exec(source.slice(next, next + 64))
    if (!named) {
      copy(next + 1)
      continue
    }
    const tag = named[1].toLowerCase()
    copy(next + named[0].length)
    if (lineOfTag !== line) {
      lineOfTag = line
      ordinal = 0
    }
    ordinal += 1
    if (!SKIP.has(tag)) out += ` ${AT}="${part}:${line}:${ordinal}"`
    if (RAW.has(tag)) {
      const end = source.toLowerCase().indexOf(`</${tag}`, index)
      copy(end === -1 ? source.length : end)
    }
  }
  return out
}

/** A loader that marks every template it reads. Used for the draft only. */
class AddressLoader extends nunjucks.FileSystemLoader {
  getSource(name: string) {
    const found = super.getSource(name)
    if (!found) return found
    return { ...found, src: markTemplateSource(found.src, templatePart(name)) }
  }
}

/** The template environment of a build: with addresses for the draft, without them for the public site. */
export function templateEnvironment(designDir: string, addresses: boolean): nunjucks.Environment {
  const options = { autoescape: true, throwOnUndefined: false }
  if (!addresses) return nunjucks.configure([designDir], { ...options, noCache: true })
  return new nunjucks.Environment(new AddressLoader([designDir], { noCache: true }), options)
}

type Summary = { file: string; path: string[] } | 'mixed' | null

type Marked = { at: string; insertAt: number; summary: Summary }

type Open = {
  name: string
  insertAt: number
  at: string | null
  summary: Summary
  /** The marked elements directly inside, which are told apart or counted as copies when this one closes. */
  marked: Marked[]
}

/** The content address a data-content hint names: its file and the slot path without `slots.` and the language. */
export function contentAddress(hint: string): { file: string; path: string[] } | null {
  const [file, field] = hint.split('|')
  if (!file || !field) return null
  const parts = field.split('.')
  if (parts[0] === 'slots') parts.shift()
  if (parts.length > 1 && LANG.test(parts[parts.length - 1])) parts.pop()
  return parts.length > 0 ? { file, path: parts } : null
}

function merge(a: Summary, b: Summary): Summary {
  if (a === null) return b
  if (b === null) return a
  if (a === 'mixed' || b === 'mixed' || a.file !== b.file) return 'mixed'
  const path: string[] = []
  for (let index = 0; index < Math.min(a.path.length, b.path.length) && a.path[index] === b.path[index]; index += 1) path.push(a.path[index])
  return { file: a.file, path }
}

/**
 * Copies of one tag in a list show the items of one list slot. Where their slots first differ is the item, so each
 * copy names its item (cards.1), even when one item shows only a part of it (cards.1.title).
 */
function trimCopies(copies: Marked[]): void {
  const known = copies.map((item) => item.summary).filter((summary): summary is { file: string; path: string[] } => Boolean(summary && summary !== 'mixed'))
  if (known.length < 2 || known.some((summary) => summary.file !== known[0].file)) return
  let depth = 0
  while (known.every((summary) => summary.path.length > depth && summary.path[depth] === known[0].path[depth])) depth += 1
  if (!known.every((summary) => /^\d+$/.test(summary.path[depth] ?? ''))) return
  for (const item of copies) {
    if (item.summary && item.summary !== 'mixed') item.summary = { file: item.summary.file, path: item.summary.path.slice(0, depth + 1) }
  }
}

function unescapeAttr(value: string): string {
  return value.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
}

/**
 * Once a page is rendered, each element a template line wrote gets the content it shows, when all of it comes from
 * one slot (data-dp-slot), and its place among the copies the same line wrote side by side (data-dp-item).
 */
export function addressPage(html: string): string {
  const inserts: { at: number; text: string }[] = []
  const root: Open = { name: '#root', insertAt: -1, at: null, summary: null, marked: [] }
  const stack: Open[] = [root]
  const tags = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g
  const settle = (node: Open) => {
    const groups = new Map<string, Marked[]>()
    for (const item of node.marked) groups.set(item.at, [...(groups.get(item.at) ?? []), item])
    for (const copies of groups.values()) {
      if (copies.length > 1) {
        copies.forEach((item, place) => inserts.push({ at: item.insertAt, text: ` ${ITEM}="${place + 1}/${copies.length}"` }))
        trimCopies(copies)
      }
      for (const item of copies) {
        if (item.summary && item.summary !== 'mixed' && item.summary.path.length > 0) {
          inserts.push({ at: item.insertAt, text: ` ${SLOT}="${item.summary.file}|${item.summary.path.join('.')}"` })
        }
      }
    }
  }
  const close = (node: Open) => {
    settle(node)
    const parent = stack[stack.length - 1]
    if (!parent) return
    parent.summary = merge(parent.summary, node.summary)
    if (node.at) parent.marked.push({ at: node.at, insertAt: node.insertAt, summary: node.summary })
  }
  let match: RegExpExecArray | null
  while ((match = tags.exec(html))) {
    if (match[0].startsWith('<!--')) continue
    const name = match[2].toLowerCase()
    if (match[1]) {
      const found = stack.map((node) => node.name).lastIndexOf(name)
      if (found <= 0) continue
      while (stack.length > found) close(stack.pop() as Open)
      continue
    }
    const attrs = match[3] ?? ''
    const at = new RegExp(`\\s${AT}="([^"]*)"`).exec(attrs)?.[1] ?? null
    const hint = /\sdata-content="([^"]*)"/.exec(attrs)?.[1]
    const address = hint ? contentAddress(unescapeAttr(hint)) : null
    const insertAt = (match.index ?? 0) + 1 + match[2].length
    const node: Open = { name, insertAt, at, summary: address, marked: [] }
    if (VOID.has(name) || attrs.trimEnd().endsWith('/')) {
      stack.push(node)
      close(stack.pop() as Open)
      continue
    }
    stack.push(node)
    if (RAW.has(name)) {
      const end = html.toLowerCase().indexOf(`</${name}`, tags.lastIndex)
      if (end === -1) break
      tags.lastIndex = end
    }
  }
  while (stack.length > 1) close(stack.pop() as Open)
  settle(root)
  inserts.sort((a, b) => a.at - b.at)
  const pieces: string[] = []
  let from = 0
  for (const insert of inserts) {
    pieces.push(html.slice(from, insert.at), insert.text)
    from = insert.at
  }
  pieces.push(html.slice(from))
  return pieces.join('')
}

/** A draft page as the public site has it, for a test or a comparison that reads exact markup. */
export function withoutAddresses(html: string): string {
  return html.replace(/ data-dp(?:-slot|-item)?="[^"]*"/g, '')
}
