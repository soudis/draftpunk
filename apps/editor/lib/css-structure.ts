/**
 * The structure of a stylesheet, and the mistakes that make one grow without bound (ADR 0025):
 * a new !important, a selector doubled to win specificity, and a selector, custom property or
 * keyframes defined again in the same media context. Only what a write adds is judged, so a
 * site that already has these stays editable.
 */

export type Declaration = {
  property: string
  value: string
  important: boolean
}

export type CssRule = {
  kind: 'rule'
  /** The at-rules around the rule, such as "@media (min-width: 48rem)". Empty at the top level. */
  context: string[]
  /** The selector as written, whitespace collapsed. */
  selector: string
  /** Each selector of the list, with a parent rule's selector put in for nesting. */
  resolved: string[]
  declarations: Declaration[]
  line: number
}

export type CssEntry =
  | CssRule
  | {
      kind: 'keyframes' | 'property'
      context: string[]
      name: string
      line: number
    }

const GROUPING = /^@(?:media|supports|container|layer|scope|starting-style|document)\b/i

/** Comments become spaces, so positions and line numbers stay as written. */
function blankComments(css: string): string {
  let out = ''
  let index = 0
  while (index < css.length) {
    const char = css[index]
    if (char === '"' || char === "'") {
      const end = stringEnd(css, index)
      out += css.slice(index, end)
      index = end
      continue
    }
    if (char === '/' && css[index + 1] === '*') {
      const close = css.indexOf('*/', index + 2)
      const end = close < 0 ? css.length : close + 2
      out += css.slice(index, end).replace(/[^\n]/g, ' ')
      index = end
      continue
    }
    out += char
    index += 1
  }
  return out
}

function stringEnd(text: string, start: number): number {
  const quote = text[start]
  let index = start + 1
  while (index < text.length && text[index] !== quote && text[index] !== '\n') index += text[index] === '\\' ? 2 : 1
  return Math.min(text.length, index + 1)
}

function closing(text: string, start: number, open: string, close: string): number {
  let depth = 0
  let index = start
  while (index < text.length) {
    const char = text[index]
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '"' || char === "'") {
      index = stringEnd(text, index)
      continue
    }
    if (char === open) depth += 1
    else if (char === close) {
      depth -= 1
      if (depth === 0) return index + 1
    }
    index += 1
  }
  return text.length
}

const squash = (value: string) => value.replace(/\s+/g, ' ').trim()

/** A selector short enough to name in a sentence. */
const short = (selector: string) => (selector.length > 60 ? `${selector.slice(0, 57)}…` : selector)

/** Split a list at its top-level commas, leaving commas in parentheses and brackets alone. */
export function splitList(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (char === '(' || char === '[') depth += 1
    else if (char === ')' || char === ']') depth -= 1
    else if (char === ',' && depth === 0) {
      parts.push(value.slice(start, index))
      start = index + 1
    }
  }
  parts.push(value.slice(start))
  return parts.map(squash).filter(Boolean)
}

function nest(parents: string[] | null, own: string[]): string[] {
  if (!parents) return own
  return parents.flatMap((parent) => own.map((child) => (child.includes('&') ? child.replaceAll('&', parent) : `${parent} ${child}`)))
}

/** Every rule with declarations, keyframes and @property of a stylesheet, with the line it starts on. */
export function parseCss(css: string): CssEntry[] {
  const text = blankComments(css)
  const starts = [0]
  for (let index = 0; index < text.length; index += 1) if (text[index] === '\n') starts.push(index + 1)
  const lineOf = (offset: number) => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (starts[middle] <= offset) low = middle
      else high = middle - 1
    }
    return low + 1
  }
  const out: CssEntry[] = []

  // Read statements and blocks from start until the closing brace of this block; return the index after it.
  const block = (start: number, context: string[], selectors: { written: string; resolved: string[] } | null, line: number): number => {
    let rule: CssRule | null = null
    const declare = (statement: string) => {
      const trimmed = statement.trim()
      if (!selectors || !trimmed || trimmed.startsWith('@')) return
      const colon = trimmed.indexOf(':')
      if (colon <= 0) return
      const property = trimmed.slice(0, colon).trim()
      if (!/^-?-?[a-zA-Z][\w-]*$/.test(property)) return
      let value = squash(trimmed.slice(colon + 1))
      const important = /!\s*important\s*$/i.test(value)
      if (important) value = value.replace(/!\s*important\s*$/i, '').trim()
      if (!rule) {
        rule = {
          kind: 'rule',
          context,
          selector: selectors.written,
          resolved: selectors.resolved,
          declarations: [],
          line,
        }
        out.push(rule)
      }
      rule.declarations.push({
        property: property.startsWith('--') ? property : property.toLowerCase(),
        value,
        important,
      })
    }
    let index = start
    let segment = start
    while (index < text.length) {
      const char = text[index]
      if (char === '\\') {
        index += 2
        continue
      }
      if (char === '"' || char === "'") {
        index = stringEnd(text, index)
        continue
      }
      if (char === '(') {
        index = closing(text, index, '(', ')')
        continue
      }
      if (char === '[') {
        index = closing(text, index, '[', ']')
        continue
      }
      if (char === ';') {
        declare(text.slice(segment, index))
        index += 1
        segment = index
        continue
      }
      if (char === '}') {
        declare(text.slice(segment, index))
        return index + 1
      }
      if (char === '{') {
        const raw = text.slice(segment, index)
        const prelude = squash(raw)
        const at = segment + (raw.length - raw.trimStart().length)
        index = opened(prelude, index + 1, context, selectors, lineOf(at))
        segment = index
        continue
      }
      index += 1
    }
    declare(text.slice(segment))
    return index
  }

  const opened = (prelude: string, body: number, context: string[], selectors: { written: string; resolved: string[] } | null, line: number): number => {
    if (prelude.startsWith('@')) {
      const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? ''
      if (/keyframes$/.test(name) || name === 'property') {
        out.push({
          kind: name === 'property' ? 'property' : 'keyframes',
          context,
          name: squash(prelude.replace(/^@[\w-]+/, '')),
          line,
        })
        return closing(text, body - 1, '{', '}')
      }
      if (GROUPING.test(prelude))
        return block(
          body,
          [
            ...context,
            prelude
              .toLowerCase()
              .replace(/\(\s+/g, '(')
              .replace(/\s+\)/g, ')')
              .replace(/\s*:\s*/g, ': '),
          ],
          selectors,
          line,
        )
      return closing(text, body - 1, '{', '}')
    }
    const own = splitList(prelude)
    return block(body, context, { written: prelude, resolved: nest(selectors?.resolved ?? null, own) }, line)
  }

  block(0, [], null, 1)
  return out
}

export type Simple = {
  kind: 'class' | 'id' | 'attribute' | 'pseudo' | 'tag' | 'other'
  text: string
  name: string
  argument?: string
}

/** Split one selector into compounds (separated by combinators) of simple selectors. */
export function compounds(selector: string): Simple[][] {
  const result: Simple[][] = []
  let current: Simple[] = []
  const ident = /^(?:[\w-]|\\.|[\u0080-\uFFFF])+/
  let index = 0
  const flush = () => {
    if (current.length > 0) result.push(current)
    current = []
  }
  while (index < selector.length) {
    const char = selector[index]
    const rest = selector.slice(index)
    if (/\s|[>+~]/.test(char)) {
      flush()
      index += 1
      continue
    }
    if (char === '.' || char === '#') {
      const name = ident.exec(rest.slice(1))?.[0] ?? ''
      current.push({
        kind: char === '.' ? 'class' : 'id',
        text: `${char}${name}`,
        name: name.replace(/\\(.)/g, '$1'),
      })
      index += 1 + Math.max(name.length, 1)
      continue
    }
    if (char === '[') {
      const end = closing(selector, index, '[', ']')
      const text = selector.slice(index, end)
      current.push({
        kind: 'attribute',
        text: text.replace(/\s+/g, ''),
        name: /^\[\s*([\w-:|]+)/.exec(text)?.[1]?.toLowerCase() ?? '',
        argument: text,
      })
      index = end
      continue
    }
    if (char === ':') {
      const colons = selector[index + 1] === ':' ? 2 : 1
      const name = ident.exec(selector.slice(index + colons))?.[0] ?? ''
      let end = index + colons + name.length
      let argument: string | undefined
      if (selector[end] === '(') {
        const close = closing(selector, end, '(', ')')
        argument = selector.slice(end + 1, close - 1)
        end = close
      }
      current.push({
        kind: 'pseudo',
        text: selector.slice(index, end),
        name: name.toLowerCase(),
        argument,
      })
      index = Math.max(end, index + 1)
      continue
    }
    const name = ident.exec(rest)?.[0]
    if (name) {
      current.push({ kind: 'tag', text: name, name: name.toLowerCase() })
      index += name.length
      continue
    }
    current.push({ kind: 'other', text: char, name: char })
    index += 1
  }
  flush()
  return result
}

/** The class, id or attribute a selector repeats in one compound to win specificity, such as .a in .a.a. */
export function doubledPart(selector: string): string | null {
  for (const compound of compounds(selector)) {
    const seen = new Set<string>()
    for (const simple of compound) {
      if (simple.kind !== 'class' && simple.kind !== 'id' && simple.kind !== 'attribute') continue
      if (seen.has(simple.text)) return simple.text
      seen.add(simple.text)
    }
  }
  return null
}

/** The selector with a repeated part written once, and the combinators spaced the same way, for comparing. */
export function selectorKey(selector: string): string {
  return compounds(selector)
    .map((compound) => {
      const seen = new Set<string>()
      return compound
        .filter((simple) => (simple.kind === 'pseudo' || simple.kind === 'tag' || simple.kind === 'other' ? true : !seen.has(simple.text) && Boolean(seen.add(simple.text))))
        .map((simple) => simple.text)
        .join('')
    })
    .join(' ')
}

function ruleKey(rule: CssRule): string {
  return `${rule.context.join(' ')}\u0000${[...new Set(rule.resolved.map(selectorKey))].sort().join(',')}`
}

export function contextName(context: string[]): string {
  return context.length === 0 ? 'at the top level' : `inside ${context.join(' ')}`
}

const REDUCED_MOTION = /prefers-reduced-motion/

function count<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const item of items) {
    const name = key(item)
    map.set(name, [...(map.get(name) ?? []), item])
  }
  return map
}

const lines = (entries: { line: number }[]) => {
  const numbers = entries.map((entry) => entry.line)
  return numbers.length === 1 ? `line ${numbers[0]}` : `lines ${numbers.slice(0, 5).join(', ')}${numbers.length > 5 ? ', …' : ''}`
}

const isStylesheet = (rel: string) => {
  const normalized = rel.replaceAll('\\', '/')
  return normalized === 'styles.css' || /^(?:layouts|sections)\/[^/]+\/style\.css$/.test(normalized)
}

type ImportantUse = { rule: CssRule; property: string }

function importantUses(entries: CssEntry[]): ImportantUse[] {
  return entries.flatMap((entry) =>
    entry.kind === 'rule' && !entry.context.some((item) => REDUCED_MOTION.test(item))
      ? entry.declarations
          .filter((declaration) => declaration.important)
          .map((declaration) => ({
            rule: entry,
            property: declaration.property,
          }))
      : [],
  )
}

type CustomUse = { rule: CssRule; selector: string; property: string }

function customProperties(entries: CssEntry[]): CustomUse[] {
  return entries.flatMap((entry) =>
    entry.kind === 'rule'
      ? entry.declarations
          .filter((declaration) => declaration.property.startsWith('--'))
          .flatMap((declaration) =>
            [...new Set(entry.resolved.map(selectorKey))].map((selector) => ({
              rule: entry,
              selector,
              property: declaration.property,
            })),
          )
      : [],
  )
}

/**
 * Why a write to a stylesheet is refused, or null. Each reason names what to change instead.
 * Only what the new text adds compared with the old text counts.
 */
export function cssStructureRefusal(rel: string, before: string, after: string): string | null {
  if (!isStylesheet(rel)) return null
  const file = `design/${rel.replaceAll('\\', '/')}`
  const tool = file === 'design/styles.css' ? 'edit_design' : file.startsWith('design/sections/') ? 'edit_section' : 'edit_layout'
  const old = parseCss(before)
  const next = parseCss(after)
  const problems: string[] = []

  const oldImportant = importantUses(old)
  const newImportant = importantUses(next)
  if (newImportant.length > oldImportant.length) {
    const known = count(oldImportant, (use) => `${use.rule.selector}\u0000${use.property}`)
    const added = newImportant.filter((use) => {
      const key = `${use.rule.selector}\u0000${use.property}`
      const left = known.get(key)
      if (left && left.length > 0) {
        left.pop()
        return false
      }
      return true
    })
    const named = added.slice(0, 3).map((use) => `${use.property} in ${short(use.rule.selector)} (line ${use.rule.line})`)
    problems.push(
      `It adds !important (${named.join('; ')}). !important wins by force, and every later change then has to fight it. Find the rule that overrides this one and change that rule instead, or remove the conflicting declaration.`,
    )
  }

  const oldSelectors = count(
    old.flatMap((entry) => (entry.kind === 'rule' ? entry.resolved : [])),
    (selector) => selector,
  )
  const doubled = [...new Set(next.flatMap((entry) => (entry.kind === 'rule' ? entry.resolved.filter((selector) => doubledPart(selector) && !oldSelectors.has(selector)) : [])))]
  for (const selector of doubled.slice(0, 2)) {
    const part = doubledPart(selector) ?? ''
    const plain = selectorKey(selector)
    const earlier = old.filter((entry): entry is CssRule => entry.kind === 'rule' && entry.resolved.some((item) => selectorKey(item) === plain))
    problems.push(`${selector} repeats ${part} to win specificity. Change the rule it has to beat${earlier.length > 0 ? ` (${plain}, ${lines(earlier)})` : ''} instead of outranking it.`)
  }

  const reportedRules = new Set<string>()
  const oldRules = count(
    old.filter((entry): entry is CssRule => entry.kind === 'rule'),
    ruleKey,
  )
  const newRules = count(
    next.filter((entry): entry is CssRule => entry.kind === 'rule'),
    ruleKey,
  )
  for (const [key, rules] of newRules) {
    const was = oldRules.get(key) ?? []
    if (rules.length < 2 || rules.length <= was.length) continue
    reportedRules.add(key)
    const where = was.length > 0 ? was : rules.slice(0, -1)
    problems.push(
      `${short(rules[0].selector)} is already defined ${contextName(rules[0].context)} of ${file} (${lines(where)}). Change that rule with ${tool} instead of adding another; keep one rule per selector in each media context.`,
    )
  }

  const oldCustom = count(customProperties(old), (use) => `${use.rule.context.join(' ')}\u0000${use.selector}\u0000${use.property}`)
  const newCustom = count(customProperties(next), (use) => `${use.rule.context.join(' ')}\u0000${use.selector}\u0000${use.property}`)
  for (const [key, uses] of newCustom) {
    const was = oldCustom.get(key) ?? []
    if (uses.length < 2 || uses.length <= was.length) continue
    if (uses.some((use) => reportedRules.has(ruleKey(use.rule)))) continue
    const first = uses[0]
    const where = was.length > 0 ? was.map((use) => use.rule) : uses.slice(0, -1).map((use) => use.rule)
    problems.push(`${first.property} is already set on ${first.selector} ${contextName(first.rule.context)} (${lines(where)}). Change that value instead of setting it again.`)
  }

  for (const kind of ['keyframes', 'property'] as const) {
    const before = count(
      old.filter((entry) => entry.kind === kind),
      (entry) => `${entry.context.join(' ')}\u0000${(entry as { name: string }).name}`,
    )
    const after = count(
      next.filter((entry) => entry.kind === kind),
      (entry) => `${entry.context.join(' ')}\u0000${(entry as { name: string }).name}`,
    )
    for (const [key, entries] of after) {
      const was = before.get(key) ?? []
      if (entries.length < 2 || entries.length <= was.length) continue
      const name = key.split('\u0000')[1]
      const where = was.length > 0 ? was : entries.slice(0, -1)
      problems.push(
        kind === 'keyframes'
          ? `@keyframes ${name} is already defined (${lines(where)}). Change those keyframes, or give the new animation its own name and remove the old keyframes when nothing uses them.`
          : `@property ${name} is already registered (${lines(where)}). Change that registration instead.`,
      )
    }
  }

  if (problems.length === 0) return null
  const shown = problems.slice(0, 4)
  const more = problems.length > shown.length ? ` And ${problems.length - shown.length} more of the same kind.` : ''
  return `${file} was not written. ${shown.join(' ')}${more} A stylesheet stays readable when each thing is defined once: change the existing definition, do not add a later one that wins. Nothing was written.`
}

/** What a stylesheet already has of these mistakes, for check_design. Advice: the site was built before they were refused. */
export function cssStructureSummary(rel: string, css: string): string | null {
  const entries = parseCss(css)
  const rules = entries.filter((entry): entry is CssRule => entry.kind === 'rule')
  const repeated = [...count(rules, ruleKey).values()].filter((group) => group.length > 1)
  const important = importantUses(entries).length
  const doubled = [...new Set(rules.flatMap((rule) => rule.resolved.filter((selector) => doubledPart(selector))))]
  const keyframes = [
    ...count(
      entries.filter((entry) => entry.kind === 'keyframes'),
      (entry) => `${entry.context.join(' ')}\u0000${(entry as { name: string }).name}`,
    ).values(),
  ].filter((group) => group.length > 1)
  const parts: string[] = []
  if (repeated.length > 0) {
    const worst = [...repeated].sort((a, b) => b.length - a.length).slice(0, 3)
    parts.push(
      `${repeated.length} selector${repeated.length === 1 ? ' is' : 's are'} defined more than once in the same media context (${worst.map((group) => `${short(group[0].selector)}${group[0].context.length > 0 ? ` ${contextName(group[0].context)}` : ''} ${group.length} times`).join(', ')})`,
    )
  }
  if (keyframes.length > 0) parts.push(`keyframes defined twice: ${keyframes.map((group) => (group[0] as { name: string }).name).join(', ')}`)
  if (doubled.length > 0) parts.push(`doubled selectors: ${doubled.slice(0, 3).join(', ')}${doubled.length > 3 ? ', …' : ''}`)
  if (important > 0) parts.push(`${important} !important outside reduced motion`)
  if (parts.length === 0) return null
  return `design/${rel}: ${parts.join('; ')}. New ones are refused. When you change one of these, merge the copies into the rule that wins.`
}
