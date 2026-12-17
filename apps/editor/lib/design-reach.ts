import fs from 'node:fs'
import path from 'node:path'
import { type CssRule, compounds, parseCss, type Simple, splitList } from './css-structure'

/**
 * Which generated pages a stylesheet rule reaches, read from the built HTML. It is an estimate that errs
 * toward a match: a page matches when it has every class, id, element and attribute the selector names,
 * in any arrangement, and words in its scripts count as classes a script may add. Advice only (ADR 0025).
 */

export type GeneratedPage = {
  file: string
  layout: string
  classes: Set<string>
  ids: Set<string>
  tags: Set<string>
  attributes: Set<string>
  pairs: Set<string>
  words: Set<string>
}

const ALWAYS = new Set(['html', 'body', 'head'])

function wordsOf(script: string, into: Set<string>): void {
  for (const word of script.matchAll(/[A-Za-z_][\w-]*/g)) into.add(word[0])
}

export function readPageHtml(file: string, html: string, shared: Set<string> = new Set()): GeneratedPage | null {
  const layout = /<body\b[^>]*\bdata-layout\s*=\s*["']([^"']+)["']/i.exec(html)?.[1]
  if (!layout) return null
  const page: GeneratedPage = {
    file,
    layout,
    classes: new Set(),
    ids: new Set(),
    tags: new Set(),
    attributes: new Set(),
    pairs: new Set(),
    words: new Set(shared),
  }
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, ' ')
  for (const script of withoutComments.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) wordsOf(script[1], page.words)
  const markup = withoutComments.replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, '$1').replace(/(<style\b[^>]*>)[\s\S]*?<\/style>/gi, '$1')
  for (const tag of markup.matchAll(/<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g)) {
    page.tags.add(tag[1].toLowerCase())
    for (const attribute of tag[2].matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      const name = attribute[1].toLowerCase()
      const value = attribute[2] ?? attribute[3] ?? attribute[4] ?? ''
      page.attributes.add(name)
      if (value.length <= 80) page.pairs.add(`${name}=${value}`)
      if (name === 'class') for (const item of value.split(/\s+/)) if (item) page.classes.add(item)
      if (name === 'id' && value) page.ids.add(value)
    }
  }
  return page
}

function htmlFiles(dir: string, base = dir): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'media' ? [] : htmlFiles(full, base)
    return entry.name.endsWith('.html') ? [path.relative(base, full)] : []
  })
}

/** Every generated page of the draft that names its layout. Empty when the site was not generated. */
export function generatedPages(root: string): GeneratedPage[] {
  const outDir = path.join(root, 'dist')
  const shared = new Set<string>()
  const assets = path.join(outDir, 'assets')
  if (fs.existsSync(assets)) for (const name of fs.readdirSync(assets)) if (name.endsWith('.js')) wordsOf(fs.readFileSync(path.join(assets, name), 'utf8'), shared)
  return htmlFiles(outDir).flatMap((file) => {
    const page = readPageHtml(file, fs.readFileSync(path.join(outDir, file), 'utf8'), shared)
    return page ? [page] : []
  })
}

type Requirement = {
  classes: string[]
  ids: string[]
  tags: string[]
  attributes: { name: string; value?: string }[]
}

function collect(simples: Simple[], into: Requirement): void {
  for (const simple of simples) {
    if (simple.kind === 'class') into.classes.push(simple.name)
    else if (simple.kind === 'id') into.ids.push(simple.name)
    else if (simple.kind === 'tag' && !ALWAYS.has(simple.name)) into.tags.push(simple.name)
    else if (simple.kind === 'attribute') {
      const exact = /^\[\s*[\w-:|]+\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*(?:[is]\s*)?\]$/.exec(simple.argument ?? '')
      into.attributes.push({
        name: simple.name,
        value: exact ? (exact[1] ?? exact[2] ?? exact[3]) : undefined,
      })
    } else if (simple.kind === 'pseudo' && simple.argument && ['has', 'is', 'where', 'host', 'host-context'].includes(simple.name)) {
      const options = splitList(simple.argument)
      if (options.length === 1) for (const compound of compounds(options[0])) collect(compound, into)
    }
  }
}

/** What a page must have for a selector to reach something on it. */
export function requirementOf(selector: string): Requirement {
  const found: Requirement = { classes: [], ids: [], tags: [], attributes: [] }
  for (const compound of compounds(selector)) collect(compound, found)
  return found
}

// Attributes a browser or a script sets while the page is used: a rule for them reaches nothing in the built page.
const STATE_ATTRIBUTES = /^(?:open|hidden|inert|disabled|checked|selected|popover|aria-[\w-]+|data-state)$/

/** Whether a page has what a selector needs. Without elements, content may still bring the element later (a table in a text). */
export function reaches(page: GeneratedPage, need: Requirement, elements = true): boolean {
  const has = (set: Set<string>, name: string) => set.has(name) || page.words.has(name)
  return (
    need.classes.every((name) => has(page.classes, name)) &&
    need.ids.every((name) => has(page.ids, name)) &&
    (!elements || need.tags.every((name) => has(page.tags, name))) &&
    need.attributes.every(({ name, value }) => STATE_ATTRIBUTES.test(name) || (has(page.attributes, name) && (value === undefined || page.pairs.has(`${name}=${value}`) || page.words.has(value))))
  )
}

function rulesOf(css: string): CssRule[] {
  return parseCss(css).filter((entry): entry is CssRule => entry.kind === 'rule')
}

function quoted(selector: string): string {
  return selector.length > 70 ? `${selector.slice(0, 67)}…` : selector
}

/**
 * Advice on a stylesheet: rules that reach no generated page, and rules of styles.css that only reach
 * the pages of one layout. A layout's style.css is judged against that layout's pages only, a section's
 * against the pages that show the section.
 */
export function reachFindings(rel: string, css: string, pages: GeneratedPage[], templates: { rel: string; text: string }[] = []): string[] {
  const normalized = rel.replaceAll('\\', '/')
  const layout = /^layouts\/([^/]+)\/style\.css$/.exec(normalized)?.[1]
  const section = /^sections\/([^/]+)\/style\.css$/.exec(normalized)?.[1]
  if (normalized !== 'styles.css' && !layout && !section) return []
  const scope = layout ? pages.filter((page) => page.layout === layout) : section ? pages.filter((page) => page.pairs.has(`data-section=${section}`)) : pages
  if (scope.length === 0) return []
  // A class that a template writes only under a condition (a submenu, an empty state) is not on a built page yet, and is no mistake.
  const written: GeneratedPage = {
    file: '',
    layout: '',
    classes: new Set(),
    ids: new Set(),
    tags: new Set(),
    attributes: new Set(),
    pairs: new Set(),
    words: new Set(),
  }
  const ownTemplate = layout ? `layouts/${layout}/template.njk` : section ? `sections/${section}/template.njk` : null
  for (const template of templates) if (!ownTemplate || template.rel === 'shell.njk' || template.rel === ownTemplate) wordsOf(template.text, written.words)
  const layouts = new Set(pages.map((page) => page.layout))
  const unmatched: string[] = []
  const oneLayout = new Map<string, string[]>()
  const seen = new Set<string>()
  for (const rule of rulesOf(css)) {
    if (seen.has(rule.selector)) continue
    seen.add(rule.selector)
    const needs = rule.resolved.map(requirementOf)
    // Judged on classes, ids and attributes only: an element such as a table or an hr comes with the content.
    const reached = scope.filter((page) => needs.some((need) => reaches(page, need, false)))
    if (reached.length === 0) {
      if (!needs.some((need) => reaches(written, need, false))) unmatched.push(quoted(rule.selector))
      continue
    }
    if (layout || section || layouts.size < 2) continue
    const own = new Set(reached.map((page) => page.layout))
    if (own.size === 1 && needs.every((need) => need.classes.length + need.ids.length > 0)) {
      const name = [...own][0]
      oneLayout.set(name, [...(oneLayout.get(name) ?? []), quoted(rule.selector)])
    }
  }
  const findings: string[] = []
  for (const selector of unmatched) findings.push(`${selector} matches nothing on any ${layout ? `page of the layout ${layout}` : section ? `page that shows the section ${section}` : 'generated page'}. Remove the rule, or check the class name against the template.`)
  for (const [name, selectors] of oneLayout) {
    for (const selector of selectors) findings.push(`${selector} only reaches pages of the layout ${name}. It belongs in layouts/${name}/style.css: move it there with edit_layout and remove it here.`)
  }
  return findings
}

/** Every template of the design (the shell, then each layout's and each section's), with its path relative to design/. */
export function designTemplates(designDir: string): { rel: string; text: string }[] {
  const list: { rel: string; text: string }[] = []
  const shell = path.join(designDir, 'shell.njk')
  if (fs.existsSync(shell)) list.push({ rel: 'shell.njk', text: fs.readFileSync(shell, 'utf8') })
  for (const kind of ['layouts', 'sections']) {
    const dir = path.join(designDir, kind)
    if (!fs.existsSync(dir)) continue
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name, 'template.njk')
      if (fs.existsSync(file)) list.push({ rel: `${kind}/${name}/template.njk`, text: fs.readFileSync(file, 'utf8') })
    }
  }
  return list
}

/**
 * Advice after a design write, once the site is built again: what a stylesheet's new text adds of rules that reach
 * nothing or one layout. Told once: what the old text had already is left out. A copied script is not advice here:
 * the guard refuses it (copiedScriptRefusal in shared-parts.ts).
 */
export function reachAdvice(root: string, changes: { rel: string; before: string; after: string }[]): string {
  const styles = changes.map((change) => ({ ...change, rel: change.rel.replaceAll('\\', '/') })).filter((change) => change.before !== change.after && change.rel.endsWith('.css'))
  if (styles.length === 0) return ''
  const pages = generatedPages(root)
  const templates = designTemplates(path.join(root, 'design'))
  const lines: string[] = []
  for (const change of styles) {
    const told = (text: string) => reachFindings(change.rel, text, pages, templates)
    const known = new Set(told(change.before))
    for (const finding of told(change.after)) if (!known.has(finding)) lines.push(`- design/${change.rel}: ${finding}`)
  }
  if (lines.length === 0) return ''
  const shown = lines.slice(0, 6)
  return `\nStructure check (advice, nothing was refused):\n${shown.join('\n')}${lines.length > shown.length ? `\n… and ${lines.length - shown.length} more; check_design lists them.` : ''}`
}
