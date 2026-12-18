// Reading a stylesheet by the rules that matter. On schlor the agent read a 42 KB styles.css whole, often several times
// in one turn, to change one rule. Now it asks for a selector or a word and gets the rules that match, each with the
// media context it is in and its line, so it can edit with the exact text.

export type CssRule = {
  /** The selector, or the at-rule with its prelude for a block such as @keyframes or @font-face. */
  selector: string
  /** The rule as written, from its selector to its closing brace. */
  text: string
  /** The at-rules it sits in, outermost first, such as ['@media (min-width: 768px)']. */
  context: string[]
  /** Line of the selector, counted from 1. */
  line: number
}

// At-rules whose block holds rules; any other block (keyframes, font-face, page, property) is one rule as a whole.
const GROUPING = /^@(media|supports|container|layer|document|scope|starting-style)\b/i

/** Every rule of a stylesheet, with nested media blocks unwrapped. Comments are skipped; a broken file gives what it can. */
export function parseCss(css: string): CssRule[] {
  const rules: CssRule[] = []
  const lineAt = lineCounter(css)
  const stack: string[] = []
  let index = 0
  let preludeStart = 0
  while (index < css.length) {
    const char = css[index]
    if (char === '/' && css[index + 1] === '*') {
      const end = css.indexOf('*/', index + 2)
      index = end === -1 ? css.length : end + 2
      continue
    }
    if (char === '"' || char === "'") {
      index = skipString(css, index)
      continue
    }
    if (char === ';') {
      // A statement such as @import or a stray declaration ends the prelude.
      preludeStart = index + 1
      index += 1
      continue
    }
    if (char === '{') {
      const start = startOfPrelude(css, preludeStart, index)
      const prelude = css.slice(start, index).trim()
      if (GROUPING.test(prelude)) {
        stack.push(prelude.replace(/\s+/g, ' '))
        index += 1
        preludeStart = index
        continue
      }
      const end = matchingBrace(css, index)
      rules.push({ selector: prelude.replace(/\s+/g, ' '), text: css.slice(start, end + 1), context: [...stack], line: lineAt(start) })
      index = end + 1
      preludeStart = index
      continue
    }
    if (char === '}') {
      stack.pop()
      index += 1
      preludeStart = index
      continue
    }
    index += 1
  }
  return rules
}

function startOfPrelude(css: string, from: number, to: number): number {
  let start = from
  // Skip blank space and comments before the selector.
  for (;;) {
    while (start < to && /\s/.test(css[start])) start += 1
    if (css.startsWith('/*', start)) {
      const end = css.indexOf('*/', start + 2)
      start = end === -1 || end > to ? to : end + 2
      continue
    }
    return start
  }
}

function skipString(css: string, index: number): number {
  const quote = css[index]
  let at = index + 1
  while (at < css.length && css[at] !== quote) at += css[at] === '\\' ? 2 : 1
  return at + 1
}

function matchingBrace(css: string, open: number): number {
  let depth = 0
  let index = open
  while (index < css.length) {
    const char = css[index]
    if (char === '/' && css[index + 1] === '*') {
      const end = css.indexOf('*/', index + 2)
      index = end === -1 ? css.length : end + 2
      continue
    }
    if (char === '"' || char === "'") {
      index = skipString(css, index)
      continue
    }
    if (char === '{') depth += 1
    if (char === '}') {
      depth -= 1
      if (depth === 0) return index
    }
    index += 1
  }
  return css.length - 1
}

function lineCounter(text: string): (offset: number) => number {
  const starts = [0]
  for (let index = 0; index < text.length; index += 1) if (text[index] === '\n') starts.push(index + 1)
  return (offset) => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (starts[middle] <= offset) low = middle
      else high = middle - 1
    }
    return low + 1
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Whether a rule's selector names the one asked for: `.header` matches `.header`, `.site .header a` and `.header:hover`,
 * not `.header-inner`. A selector list matches when one of its selectors does. `@keyframes fade` names a block.
 */
export function selectorMatches(ruleSelector: string, wanted: string): boolean {
  const query = wanted.trim().replace(/\s+/g, ' ')
  if (!query) return false
  if (ruleSelector === query) return true
  const pattern = new RegExp(`(^|[^\\w-])${escapeRegExp(query)}(?![\\w-])`, 'i')
  return ruleSelector.split(',').some((one) => pattern.test(one.trim()))
}

function format(rule: CssRule): string {
  const where = rule.context.length > 0 ? `, inside ${rule.context.join(' > ')}` : ''
  return `/* line ${rule.line}${where} */\n${rule.text}`
}

export type CssQuery = { selector?: string; search?: string }

/** The rules of a stylesheet that a selector or a search names, each with its line and media context, up to a limit. */
export function queryCss(rel: string, css: string, query: CssQuery, limit: number): string {
  const rules = parseCss(css)
  const search = query.search?.trim().toLowerCase()
  const matched = rules.filter((rule) => {
    if (query.selector && !selectorMatches(rule.selector, query.selector)) return false
    if (search && !rule.text.toLowerCase().includes(search) && !rule.context.some((item) => item.toLowerCase().includes(search))) return false
    return true
  })
  const asked = [query.selector ? `selector ${query.selector}` : '', search ? `search "${query.search?.trim()}"` : ''].filter(Boolean).join(' and ')
  const lines = css.split('\n').length
  if (matched.length === 0) {
    // A class name the stylesheet does not hold is most often a Tailwind class, which is made from the tokens, not written here.
    const name = (query.selector ?? query.search ?? '').trim()
    const tailwind = /^\.?[a-z][a-z0-9:-]*$/i.test(name) && name.replace(/^\./, '').includes('-')
      ? ` A class such as ${name.replace(/^\./, '')} may be a Tailwind class: those are made from design/tokens.yml and Tailwind, so they are not rules in a stylesheet; a template may use them as they are.`
      : ''
    return `No rule of design/${rel} matches ${asked} (${rules.length} rules, ${lines} lines). Try a shorter selector or a word from a value, or read_design with full true.${tailwind}`
  }
  const shown: string[] = []
  let size = 0
  for (const rule of matched) {
    const text = format(rule)
    if (size + text.length > limit && shown.length > 0) break
    shown.push(text)
    size += text.length + 2
  }
  const left = matched.length - shown.length
  const head = `design/${rel}: ${matched.length} of ${rules.length} rules match ${asked}.`
  const tail = left > 0 ? `\n\n[${left} more ${left === 1 ? 'rule matches' : 'rules match'}. Narrow the selector or the search.]` : ''
  return `${head}\n\n${shown.join('\n\n')}${tail}`
}

/** Lines of a file that hold a word, with their numbers and a line around each, for files that are not CSS. */
export function searchLines(rel: string, text: string, search: string, limit: number): string {
  const lines = text.split('\n')
  const wanted = search.trim().toLowerCase()
  const hits = lines.flatMap((line, index) => (line.toLowerCase().includes(wanted) ? [index] : []))
  if (hits.length === 0) return `design/${rel} has no line with "${search.trim()}" (${lines.length} lines).`
  const shown = new Set<number>()
  for (const hit of hits) for (let at = Math.max(0, hit - 1); at <= Math.min(lines.length - 1, hit + 1); at += 1) shown.add(at)
  const out: string[] = []
  let size = 0
  let previous = -2
  for (const at of [...shown].sort((a, b) => a - b)) {
    const line = `${String(at + 1).padStart(4)}: ${lines[at]}`
    if (size + line.length > limit) {
      out.push('[More lines match. Narrow the search.]')
      break
    }
    if (previous >= 0 && at > previous + 1) out.push('   …')
    out.push(line)
    size += line.length + 1
    previous = at
  }
  return `design/${rel}: ${hits.length} ${hits.length === 1 ? 'line holds' : 'lines hold'} "${search.trim()}".\n${out.join('\n')}`
}

/** A map of a long stylesheet: its media blocks and the selectors in each, with lines, to choose what to read. */
export function cssOutline(rel: string, css: string, limit: number): string {
  const rules = parseCss(css)
  const groups = new Map<string, CssRule[]>()
  for (const rule of rules) {
    const key = rule.context.join(' > ')
    groups.set(key, [...(groups.get(key) ?? []), rule])
  }
  const out: string[] = []
  let size = 0
  let cut = false
  for (const [context, items] of groups) {
    const header = context ? `${context}:` : 'top level:'
    const entries = items.map((rule) => `${rule.line} ${rule.selector.length > 80 ? `${rule.selector.slice(0, 77)}…` : rule.selector}`)
    const line = `${header} ${entries.join(' | ')}`
    if (size + line.length > limit) {
      cut = true
      out.push(`${header} ${items.length} rules from line ${items[0].line}`)
      size += header.length + 30
      continue
    }
    out.push(line)
    size += line.length + 1
  }
  const head = `design/${rel} is long (${css.length} characters, ${css.split('\n').length} lines, ${rules.length} rules). Its rules by line, grouped by media context${cut ? ', some groups only counted' : ''}:`
  const tail =
    'Read what you need with read_design and selector (such as .site-header) or search (such as --color-accent or position: sticky): you get the whole rules with their lines. full true gives the whole file in pieces.'
  return `${head}\n${out.join('\n')}\n\n${tail}`
}

/** A stylesheet longer than this is shown as an outline when it is read without a selector, a search or full. */
export const OUTLINE_OVER = 12_000

export type DesignRead = { offset?: number; selector?: string; search?: string; full?: boolean }

/**
 * What read_design gives for a file: the rules a selector or a search names, the lines a search finds in a file that is
 * not CSS, an outline of a long stylesheet read with nothing else, or the file itself, which `whole` shows in pieces.
 */
export function readDesignText(rel: string, text: string, read: DesignRead, limit: number, whole: (offset: number) => string): string {
  const css = rel.toLowerCase().endsWith('.css')
  const selector = read.selector?.trim()
  const search = read.search?.trim()
  if (selector && !css) return `selector is for a stylesheet; design/${rel} is not one. Use search to find lines in it.`
  if (css && (selector || search)) return queryCss(rel, text, { selector, search }, limit)
  if (search) return searchLines(rel, text, search, limit)
  if (css && !read.full && !read.offset && text.length > OUTLINE_OVER) return cssOutline(rel, text, limit)
  return whole(read.offset ?? 0)
}
