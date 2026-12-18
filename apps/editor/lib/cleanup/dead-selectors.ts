import fs from 'node:fs'
import path from 'node:path'

/**
 * Whether a selector that matches nothing on any built page could match later, when the content changes or a script
 * runs. The pages say what matches now; this says what the design can write at all. A selector is dead only when one
 * of its parts asks for classes or ids that no tag of a template, a content file or a script can carry together: then
 * no future page matches it either. Anything this cannot read for sure (a class written by a template tag, a tag whose
 * name is a template value) counts as able to match, so the selector stays.
 */

type StartTag = { name: string | null; classes: Set<string> | null; ids: Set<string> | null }

export type MarkupSources = { tags: StartTag[]; scripts: string }

/**
 * Template tags and comments masked, so a start tag can be read. A value that is one of a few words written in the
 * template (`{{ ' is-active' if loop.first }}`) becomes those words; any other value becomes \u0001, and a template tag
 * (an if, a for) \u0002, which writes nothing by itself.
 */
function masked(text: string): string {
  return text
    .replace(/\{#[\s\S]*?#\}/g, '')
    .replace(/\{\{-?([\s\S]*?)-?\}\}/g, (_all, expression: string) => {
      const words = /^\s*(["'])([^"']*)\1\s+if\s+[^"']*?(?:\s+else\s+(["'])([^"']*)\3)?\s*$/.exec(expression)
      return words ? ` ${words[2]} ${words[4] ?? ''} ` : '\u0001'
    })
    .replace(/\{%[\s\S]*?%\}/g, '\u0002')
}

function attributeValues(attributes: string, name: string): string[] {
  return [...attributes.matchAll(new RegExp(`(?:^|[\\s"'\u0002])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>\u0002]+))`, 'gi'))].map((match) => match[1] ?? match[2] ?? match[3] ?? '')
}

/** The start tags of a text: a template, a content file, or markup a script writes as a string. */
export function startTags(text: string): StartTag[] {
  const tags: StartTag[] = []
  for (const match of masked(text).matchAll(/<([a-zA-Z][\w-]*|[\u0001\u0002])((?:"[^"]*"|'[^']*'|[^'">])*)>/g)) {
    const name = /^[\u0001\u0002]$/.test(match[1]) ? null : match[1].toLowerCase()
    const attributes = match[2]
    // A template value among the attributes may write a class or an id of its own.
    const open = attributes.replace(/"[^"]*"|'[^']*'/g, '').includes('\u0001')
    // A backslash in a value is markup quoted inside another text (HTML in YAML or a script string): it is not read.
    const words = (values: string[]) => (open || values.some((value) => value.includes('\u0001') || value.includes('\\')) ? null : new Set(values.flatMap((value) => value.replace(/\u0002/g, ' ').split(/\s+/)).filter(Boolean)))
    tags.push({ name, classes: words(attributeValues(attributes, 'class')), ids: words(attributeValues(attributes, 'id')) })
  }
  return tags
}

/** The inline scripts of an HTML text or a template. */
export function inlineScriptTexts(text: string): string[] {
  return [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1])
}

/** What can write markup: the tags of the templates and the content, and the text of every script. */
export function markupSources(texts: string[], scripts: string[]): MarkupSources {
  // A comment of a script names things without doing anything with them.
  const code = scripts.map((script) => script.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1'))
  return { tags: texts.flatMap(startTags), scripts: code.join('\n') }
}

type Compound = { tag: string | null; classes: string[]; ids: string[] }

function unescaped(name: string): string {
  return name.replace(/\\(.)/g, '$1')
}

/** The parts of a selector between its combinators, with what each asks for. States, pseudo-classes and attributes are left out. */
export function compounds(selector: string): Compound[] {
  let text = selector
  // Functional pseudo-classes (:not, :has, :is, :nth-child) are taken out whole, innermost first: a part asks for less.
  for (let round = 0; round < 10 && /::?[\w-]+\([^()]*\)/.test(text); round += 1) text = text.replace(/::?[\w-]+\([^()]*\)/g, '')
  text = text.replace(/\[[^\]]*\]/g, '').replace(/::?[\w-]+/g, '')
  return text
    .split(/\s*[>+~]\s*|\s+/)
    .filter(Boolean)
    .map((part) => {
      const tag = /^([a-zA-Z][\w-]*)/.exec(part)?.[1]?.toLowerCase() ?? null
      const classes = [...part.matchAll(/\.((?:\\.|[\w-])+)/g)].map((match) => unescaped(match[1]))
      const ids = [...part.matchAll(/#((?:\\.|[\w-])+)/g)].map((match) => unescaped(match[1]))
      return { tag, classes, ids }
    })
}

function inScripts(scripts: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`).test(scripts)
}

/** Whether some tag the design can write carries every class and id of the part, with its element name. */
function canWrite(compound: Compound, sources: MarkupSources): boolean {
  if (compound.classes.length === 0 && compound.ids.length === 0) return true
  // A script may add a class or an id to any element.
  if ([...compound.classes, ...compound.ids].some((name) => inScripts(sources.scripts, name))) return true
  return sources.tags.some(
    (tag) =>
      (compound.tag === null || tag.name === null || tag.name === compound.tag) &&
      (tag.classes === null || compound.classes.every((name) => tag.classes?.has(name))) &&
      (tag.ids === null || compound.ids.every((name) => tag.ids?.has(name))),
  )
}

/** Whether the design can ever write markup this selector matches. False only when it surely cannot. */
export function canMatch(selector: string, sources: MarkupSources): boolean {
  // An escaped name (.md\:grid-cols-3) is not read for sure, so the selector stays.
  if (selector.includes('\\')) return true
  const parts = compounds(selector)
  if (parts.length === 0) return true
  return parts.every((part) => canWrite(part, sources))
}

/** The scripts of a build: its script files and the inline scripts of its pages. */
export function buildScripts(dist: string): string[] {
  const scripts: string[] = []
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== 'media') walk(full)
      } else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) scripts.push(fs.readFileSync(full, 'utf8'))
      else if (entry.name.endsWith('.html')) scripts.push(...inlineScriptTexts(fs.readFileSync(full, 'utf8')))
    }
  }
  walk(dist)
  return scripts
}
