import { doubledPart } from '../css-structure'
import postcss, { type AtRule, type ChildNode, type Comment, type Container, type Declaration, type Root, type Rule } from 'postcss'

/**
 * The mechanical part of the cleanup on the shared stylesheet. Every function takes CSS text and gives CSS text back
 * with what it removed, in words. Nothing here needs a browser: what it removes is what the cascade already ignores
 * (a declaration a later one of the same selector overrides, a second @keyframes of a name), so the look cannot change.
 * What needs the pages (rules that match nothing, a guard that is always true) is decided elsewhere and applied here.
 */

export type CssFinding = { kind: CssFindingKind; text: string; count: number }
export type CssFindingKind = 'overridden' | 'duplicate' | 'keyframes' | 'merged' | 'unused-keyframes' | 'guard' | 'unused-rule' | 'no-box' | 'doubled' | 'moved' | 'behavior'
export type CssResult = { css: string; findings: CssFinding[] }

// At-rules whose condition either holds or not: a declaration inside one is overridden by a later one whose conditions
// are a subset of its own. A layer or a scope changes how the cascade orders rules, so only the same one counts.
const CONDITIONS = new Set(['media', 'supports', 'container'])
const SAME_ONLY = new Set(['layer', 'scope', 'starting-style'])
// Rules inside these are not page rules: frames of an animation, a font, a Tailwind theme or utility.
const OPAQUE = new Set(['keyframes', '-webkit-keyframes', 'font-face', 'property', 'counter-style', 'page', 'theme', 'utility', 'variant', 'custom-variant', 'plugin', 'config'])

type Context = { same: string; conditions: string[] }

function squeeze(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** The at-rules a node sits in, or null when it is inside something that is not a page rule. */
function contextOf(node: ChildNode): Context | null {
  const same: string[] = []
  const conditions: string[] = []
  let parent = node.parent as Container | undefined
  while (parent && parent.type !== 'root') {
    if (parent.type === 'rule') return null
    if (parent.type === 'atrule') {
      const at = parent as AtRule
      const name = at.name.toLowerCase()
      if (CONDITIONS.has(name)) conditions.push(`@${name} ${squeeze(at.params)}`)
      else if (SAME_ONLY.has(name)) same.unshift(`@${name} ${squeeze(at.params)}`)
      else return null
    }
    parent = parent.parent as Container | undefined
  }
  return { same: same.join(' / '), conditions: conditions.sort() }
}

function contextKey(context: Context): string {
  return `${context.same}#${context.conditions.join(' & ')}`
}

/** Whenever `earlier` applies, `later` applies too: same layer and scope, and no condition the earlier one lacks. */
function implied(later: Context, earlier: Context): boolean {
  return later.same === earlier.same && later.conditions.every((condition) => earlier.conditions.includes(condition))
}

/** A selector written one way: single spaces, one space around a combinator, nothing changed inside brackets or quotes. */
export function normalizeSelector(selector: string): string {
  let out = ''
  let depth = 0
  let quote = ''
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index]
    if (quote) {
      out += char
      if (char === quote && selector[index - 1] !== '\\') quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      out += char
      continue
    }
    if (char === '(' || char === '[') depth += 1
    if (char === ')' || char === ']') depth -= 1
    if (depth === 0 && (char === '>' || char === '+' || char === '~')) {
      out = `${out.trimEnd()} ${char} `
      while (/\s/.test(selector[index + 1] ?? '')) index += 1
      continue
    }
    out += /\s/.test(char) ? ' ' : char
  }
  return out.replace(/ {2,}/g, ' ').trim()
}

function selectorsOf(rule: Rule): string[] {
  return rule.selectors.map(normalizeSelector)
}

/** A page rule whose declarations the merge may touch: at the top or in conditions, with no rules nested in it. */
function plainRule(node: ChildNode): node is Rule {
  if (node.type !== 'rule') return false
  if (contextOf(node) === null) return false
  return (node as Rule).nodes.every((child) => child.type === 'decl' || child.type === 'comment')
}

type Item = { decl: Declaration; rule: Rule; selectors: string[]; context: Context; prop: string; important: boolean; order: number }

function property(decl: Declaration): string {
  return decl.prop.startsWith('--') ? decl.prop : decl.prop.toLowerCase()
}

function orderOf(root: Root): Map<ChildNode, number> {
  const order = new Map<ChildNode, number>()
  let index = 0
  root.walk((node) => {
    order.set(node, index)
    index += 1
  })
  return order
}

function collectItems(root: Root): Item[] {
  const order = orderOf(root)
  const items: Item[] = []
  root.walkRules((rule) => {
    if (!plainRule(rule)) return
    const context = contextOf(rule) as Context
    const selectors = selectorsOf(rule)
    for (const child of rule.nodes) {
      if (child.type !== 'decl') continue
      items.push({ decl: child, rule, selectors, context, prop: property(child), important: child.important, order: order.get(child) ?? 0 })
    }
  })
  return items
}

const SIDES = ['top', 'right', 'bottom', 'left']
const LOGICAL_SIDES = ['block', 'inline', 'block-start', 'block-end', 'inline-start', 'inline-end']

/**
 * The properties a shorthand sets, so that a later shorthand overrides an earlier one of them: padding-block after
 * padding-top. A logical side is the same as a physical one only in a horizontal writing mode, and only block-start and
 * block-end name one side whatever the direction of the text: `horizontal` says whether the stylesheet keeps to that.
 */
export function shorthandCovers(shorthand: string, longhand: string, horizontal = true): boolean {
  const short = shorthand.toLowerCase()
  const long = longhand.toLowerCase()
  if (short === long || short.startsWith('-') || long.startsWith('-')) return false
  for (const box of ['margin', 'padding', 'scroll-margin', 'scroll-padding', 'inset']) {
    const side = (name: string) => (box === 'inset' && SIDES.includes(name) ? name : `${box}-${name}`)
    if (short === box) return SIDES.map(side).includes(long) || (horizontal && LOGICAL_SIDES.map((name) => `${box}-${name}`).includes(long))
    if (short === `${box}-block`) return [`${box}-block-start`, `${box}-block-end`].includes(long) || (horizontal && [side('top'), side('bottom')].includes(long))
    if (short === `${box}-inline`) return [`${box}-inline-start`, `${box}-inline-end`].includes(long) || (horizontal && [side('left'), side('right')].includes(long))
    // One logical side and one physical side are the same side in a horizontal writing mode.
    const pairs: [string, string][] = [
      [`${box}-block-start`, side('top')],
      [`${box}-block-end`, side('bottom')],
    ]
    if (horizontal && pairs.some(([a, b]) => (short === a && long === b) || (short === b && long === a))) return true
  }
  const parts = ['width', 'style', 'color']
  if (short === 'border') return /^border-(top|right|bottom|left|block|inline|block-start|block-end|inline-start|inline-end)(-(width|style|color))?$|^border-(width|style|color)$|^border-image(-.+)?$/.test(long) && (horizontal || !/^border-(block|inline)/.test(long))
  const sideBorder = /^border-(top|right|bottom|left)$/.exec(short)
  if (sideBorder) return parts.some((part) => long === `${short}-${part}`)
  const allSides = /^border-(width|style|color)$/.exec(short)
  if (allSides) return SIDES.some((name) => long === `border-${name}-${allSides[1]}`)
  const groups: Record<string, string[]> = {
    'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'],
    overflow: ['overflow-x', 'overflow-y'],
    gap: ['row-gap', 'column-gap', 'grid-row-gap', 'grid-column-gap'],
    'place-items': ['align-items', 'justify-items'],
    'place-content': ['align-content', 'justify-content'],
    'place-self': ['align-self', 'justify-self'],
    flex: ['flex-grow', 'flex-shrink', 'flex-basis'],
    'flex-flow': ['flex-direction', 'flex-wrap'],
    background: ['background-color', 'background-image', 'background-position', 'background-position-x', 'background-position-y', 'background-size', 'background-repeat', 'background-attachment', 'background-origin', 'background-clip'],
    font: ['font-family', 'font-size', 'font-style', 'font-weight', 'font-stretch', 'font-variant', 'line-height'],
    'text-decoration': ['text-decoration-line', 'text-decoration-color', 'text-decoration-style', 'text-decoration-thickness'],
    outline: ['outline-color', 'outline-style', 'outline-width'],
    'list-style': ['list-style-type', 'list-style-position', 'list-style-image'],
    transition: ['transition-property', 'transition-duration', 'transition-timing-function', 'transition-delay'],
    animation: ['animation-name', 'animation-duration', 'animation-timing-function', 'animation-delay', 'animation-iteration-count', 'animation-direction', 'animation-fill-mode', 'animation-play-state'],
    columns: ['column-width', 'column-count'],
    'grid-template': ['grid-template-rows', 'grid-template-columns', 'grid-template-areas'],
    'grid-row': ['grid-row-start', 'grid-row-end'],
    'grid-column': ['grid-column-start', 'grid-column-end'],
  }
  return groups[short]?.includes(long) ?? false
}

/** Whether every element and every state the stylesheet styles is laid out horizontally: no writing-mode turns it. */
function horizontalOnly(root: Root): boolean {
  let horizontal = true
  root.walkDecls(/^writing-mode$/i, (decl) => {
    if (!/^\s*horizontal-tb\s*$/i.test(decl.value)) horizontal = false
  })
  return horizontal
}

/** True when `winner` beats `loser` for every element `loser` reaches. */
function beats(winner: Item, loser: Item, selector: string, horizontal: boolean): boolean {
  if (winner === loser || !winner.selectors.includes(selector) || !implied(winner.context, loser.context)) return false
  const same = winner.prop === loser.prop
  if (!same && !shorthandCovers(winner.prop, loser.prop, horizontal)) return false
  if (winner.important !== loser.important) return winner.important
  if (winner.order < loser.order) return false
  // Two values of one property in one block are a fallback for older browsers (100vh, then 100dvh): both stay. So do
  // longhands before their shorthand in one block (top, left, then inset), the old way before the new.
  if (winner.rule === loser.rule) return same && squeeze(winner.decl.value) === squeeze(loser.decl.value)
  return true
}

function label(selectors: string[]): string {
  const text = selectors.join(', ')
  return text.length > 70 ? `${text.slice(0, 67)}…` : text
}

function add(findings: CssFinding[], kind: CssFindingKind, text: string, count = 1): void {
  const found = findings.find((finding) => finding.kind === kind && finding.text === text)
  if (found) found.count += count
  else findings.push({ kind, text, count })
}

/** Declarations that a later declaration of the same property, on the same selector, in a context at least as wide, overrides. */
function dropOverridden(root: Root, findings: CssFinding[]): void {
  const items = collectItems(root)
  const horizontal = horizontalOnly(root)
  const dead = items.filter((item) => item.selectors.every((selector) => items.some((other) => beats(other, item, selector, horizontal))))
  const byProperty = new Map<string, { count: number; selectors: string[] }>()
  for (const item of dead) {
    const key = item.prop
    const entry = byProperty.get(key) ?? { count: 0, selectors: [] }
    entry.count += 1
    if (!entry.selectors.includes(label(item.selectors))) entry.selectors.push(label(item.selectors))
    byProperty.set(key, entry)
    removeDeclaration(item.decl)
  }
  for (const [prop, entry] of byProperty) {
    const where = entry.selectors.slice(0, 3).join('; ') + (entry.selectors.length > 3 ? ` and ${entry.selectors.length - 3} more` : '')
    add(findings, 'overridden', `${prop} on ${where}`, entry.count)
  }
}

function keyframesName(rule: AtRule): string {
  return squeeze(rule.params).replace(/^["']|["']$/g, '')
}

function isKeyframes(node: ChildNode): node is AtRule {
  return node.type === 'atrule' && /^(-webkit-)?keyframes$/i.test((node as AtRule).name)
}

/** Of two @keyframes of one name, only the last counts. */
function dropDuplicateKeyframes(root: Root, findings: CssFinding[]): void {
  const all: { rule: AtRule; name: string; context: Context | null; order: number }[] = []
  const order = orderOf(root)
  root.walkAtRules((rule) => {
    if (isKeyframes(rule)) all.push({ rule, name: `${rule.name.toLowerCase()} ${keyframesName(rule)}`, context: contextOf(rule), order: order.get(rule) ?? 0 })
  })
  for (const item of all) {
    if (!item.context) continue
    const later = all.some((other) => other !== item && other.name === item.name && other.order > item.order && other.context && implied(other.context, item.context as Context))
    if (!later) continue
    add(findings, 'keyframes', `@keyframes ${keyframesName(item.rule)}`)
    removeWithComments(item.rule)
  }
}

/** The comments directly above a node, up to a blank line: they describe it and go with it. */
function leadingComments(node: ChildNode): Comment[] {
  const comments: Comment[] = []
  let current: ChildNode = node
  while (!/\n\s*\n/.test(current.raws.before ?? '')) {
    const previous = current.prev()
    if (!previous || previous.type !== 'comment') break
    comments.unshift(previous)
    current = previous
  }
  return comments
}

/**
 * A declaration goes with the comment right above it when that comment is about it alone: nothing follows the
 * declaration directly, or a blank line or another comment does. A comment above a group of declarations stays.
 */
function removeDeclaration(decl: Declaration): void {
  const next = decl.next()
  const alone = !next || next.type === 'comment' || /\n\s*\n/.test(next.raws.before ?? '')
  if (alone) for (const comment of leadingComments(decl)) comment.remove()
  decl.remove()
}

/** Nodes moved into a rule, written as its own lines: one indentation, no blank line, a comment's lines indented too. */
function asRuleLines(nodes: ChildNode[], into: Rule): ChildNode[] {
  const first = into.first?.raws.before?.replace(/^\n+/, '') ?? ''
  const indent = /^[ \t]*$/.test(first) && first ? first : '  '
  return nodes.map((node) => {
    const copy = node.clone()
    copy.raws.before = `\n${indent}`
    // A comment from the top level moves one indentation in, its later lines with it.
    if (copy.type === 'comment' && node.parent?.type !== 'rule') copy.text = copy.text.replace(/\n(?=[^\n])/g, `\n${indent}`)
    return copy
  })
}

function removeWithComments(node: ChildNode): void {
  for (const comment of leadingComments(node)) comment.remove()
  const parent = node.parent as Container | undefined
  node.remove()
  pruneEmpty(parent)
}

function pruneEmpty(container: Container | undefined): void {
  let current = container
  while (current && current.type === 'atrule' && (current.nodes ?? []).every((child) => child.type === 'comment')) {
    const parent = current.parent as Container | undefined
    removeWithComments(current as AtRule)
    current = parent
  }
}

function dropEmptyRules(root: Root): void {
  const empty: Rule[] = []
  root.walkRules((rule) => {
    if (rule.nodes.every((child) => child.type === 'comment') && contextOf(rule) !== null) empty.push(rule)
  })
  for (const rule of empty) removeWithComments(rule)
}

/** Properties that the cascade orders together: a shorthand and its longhands, a logical and a physical size. */
export function propertyFamilies(prop: string): string[] {
  if (prop.startsWith('--')) return [prop]
  const plain = prop.toLowerCase().replace(/^-(webkit|moz|ms|o)-/, '')
  if (plain === 'all') return ['*']
  if (['top', 'right', 'bottom', 'left'].includes(plain) || plain.startsWith('inset')) return ['inset']
  if (/^(min-|max-)?(width|height|inline-size|block-size)$/.test(plain)) return ['size']
  if (plain.startsWith('place-')) return ['align', 'justify']
  if (plain === 'line-height') return ['line', 'font']
  if (plain === 'white-space') return ['white', 'text']
  if (plain === 'word-wrap') return ['overflow']
  if (plain === 'columns') return ['column']
  if (/^(grid-)?(row-|column-)?gap$/.test(plain)) return ['gap', 'grid']
  if (plain.startsWith('page-break')) return ['break', 'page']
  return [plain.split('-')[0]]
}

function familiesOf(rule: Rule): Set<string> {
  const families = new Set<string>()
  for (const child of rule.nodes) if (child.type === 'decl') for (const family of propertyFamilies(child.prop)) families.add(family)
  return families
}

/** Whether any declaration between two positions sets a property of these families. Unknown at-rules in a rule count as everything. */
function conflictBetween(root: Root, from: number, to: number, families: Set<string>): boolean {
  let conflict = false
  let index = 0
  root.walk((node) => {
    const at = index
    index += 1
    if (conflict || at <= from || at >= to) return
    if (node.type === 'atrule' && node.parent?.type === 'rule') conflict = true
    if (node.type !== 'decl') return
    const parent = node.parent as ChildNode | undefined
    if (parent && parent.type === 'atrule' && OPAQUE.has((parent as AtRule).name.toLowerCase())) return
    if (parent && parent.parent && isKeyframes(parent.parent as ChildNode)) return
    const own = propertyFamilies(node.prop)
    if (own.includes('*') || families.has('*') || own.some((family) => families.has(family))) conflict = true
  })
  return conflict
}

function lastIndex(rule: Rule, order: Map<ChildNode, number>): number {
  let last = order.get(rule) ?? 0
  rule.walk((node) => {
    last = Math.max(last, order.get(node) ?? last)
  })
  return last
}

/**
 * Blocks of one selector in one context become one block, where moving the declarations cannot change which value
 * wins: no declaration between the two blocks touches the same properties.
 */
function mergeBlocks(root: Root, findings: CssFinding[]): void {
  for (let changed = true; changed; ) {
    changed = false
    const order = orderOf(root)
    const rules: { rule: Rule; key: string }[] = []
    root.walkRules((rule) => {
      if (!plainRule(rule)) return
      rules.push({ rule, key: `${contextKey(contextOf(rule) as Context)}|${selectorsOf(rule).join(', ')}` })
    })
    for (let i = 0; i < rules.length && !changed; i += 1) {
      const earlier = rules[i]
      const later = rules.slice(i + 1).find((other) => other.key === earlier.key)
      if (!later) continue
      const from = lastIndex(earlier.rule, order)
      const to = order.get(later.rule) ?? 0
      const comments = leadingComments(earlier.rule)
      // The comments above a block go with its declarations, as lines of the block they join.
      if (!conflictBetween(root, from, to, familiesOf(earlier.rule))) {
        later.rule.prepend(...asRuleLines([...comments, ...earlier.rule.nodes], later.rule))
        for (const comment of comments) comment.remove()
        const parent = earlier.rule.parent as Container | undefined
        earlier.rule.remove()
        pruneEmpty(parent)
      } else if (!conflictBetween(root, from, to, familiesOf(later.rule))) {
        const own = leadingComments(later.rule)
        earlier.rule.append(...asRuleLines([...own, ...later.rule.nodes], earlier.rule))
        for (const comment of own) comment.remove()
        const parent = later.rule.parent as Container | undefined
        later.rule.remove()
        pruneEmpty(parent)
      } else continue
      add(findings, 'merged', label(selectorsOf(earlier.rule)))
      changed = true
    }
  }
}

function finish(root: Root): string {
  dropEmptyRules(root)
  return `${root.toString().replace(/\n{3,}/g, '\n\n').trim()}\n`
}

/** Remove what the cascade already ignores, then join blocks of one selector where that is safe. */
export function mergeStylesheet(css: string): CssResult {
  const root = postcss.parse(css)
  const findings: CssFinding[] = []
  dropOverridden(root, findings)
  dropDuplicateKeyframes(root, findings)
  dropEmptyRules(root)
  mergeBlocks(root, findings)
  return { css: finish(root), findings }
}

function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\{#[\s\S]*?#\}/g, ' ')
}

function mentions(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`).test(text)
}

/** @keyframes that no animation names, here or in the other texts (layout styles, templates and their scripts). */
export function dropUnusedKeyframes(css: string, otherTexts: string[]): CssResult {
  const root = postcss.parse(css)
  const findings: CssFinding[] = []
  const uses: string[] = otherTexts.map(withoutComments)
  root.walkDecls((decl) => {
    const parent = decl.parent?.parent as ChildNode | undefined
    if (parent && isKeyframes(parent)) return
    uses.push(decl.value)
  })
  const all = uses.join('\n')
  const unused: AtRule[] = []
  root.walkAtRules((rule) => {
    if (isKeyframes(rule) && !mentions(all, keyframesName(rule))) unused.push(rule)
  })
  for (const rule of unused) {
    add(findings, 'unused-keyframes', `@keyframes ${keyframesName(rule)}`)
    removeWithComments(rule)
  }
  return { css: finish(root), findings }
}

// ---------------------------------------------------------------------------------------------------------------------
// What the pages decide: which selectors match nothing, which guards hold everywhere, which elements have no box.

const PSEUDO_ELEMENTS = /::?(before|after|marker|placeholder|selection|first-line|first-letter|backdrop|file-selector-button)\b/g
const STATES = /:(hover|focus-visible|focus-within|focus|active|visited|target|checked|open|popover-open|user-invalid|user-valid|placeholder-shown)\b/g

/** The selector a browser can look for: states and pseudo-elements taken off. Null when it cannot be looked for. */
export function probeSelector(selector: string): string | null {
  if (/::?(view-transition|-webkit-|-moz-|-ms-)/i.test(selector) || /:-(moz|webkit|ms)-/i.test(selector)) return null
  const probe = selector.replace(PSEUDO_ELEMENTS, '').replace(STATES, '').trim()
  if (!probe || /(^|[\s>+~(,])$/.test(probe) || /\(\s*\)/.test(probe)) return null
  return probe
}

export type RuleProbe = { selector: string; probe: string | null; names: string[] }

/** Every selector of the page rules, with what to look for and the class and id names in it. */
export function ruleProbes(css: string): RuleProbe[] {
  const root = postcss.parse(css)
  const seen = new Map<string, RuleProbe>()
  root.walkRules((rule) => {
    if (!plainRule(rule)) return
    for (const selector of selectorsOf(rule)) {
      if (seen.has(selector)) continue
      const names = [...selector.matchAll(/[.#](-?[_a-zA-Z][\w-]*)/g)].map((match) => match[1])
      seen.set(selector, { selector, probe: probeSelector(selector), names })
    }
  })
  return [...seen.values()]
}

/** Selectors that match nothing on any page and name a class or id that no template, script or other text holds. */
export function dropSelectors(css: string, unused: Set<string>): CssResult {
  const root = postcss.parse(css)
  const findings: CssFinding[] = []
  root.walkRules((rule) => {
    if (!plainRule(rule)) return
    const selectors = selectorsOf(rule)
    const kept = selectors.filter((selector) => !unused.has(selector))
    if (kept.length === selectors.length) return
    for (const selector of selectors.filter((item) => unused.has(item))) add(findings, 'unused-rule', selector)
    if (kept.length === 0) rule.removeAll()
    else rule.selectors = kept
  })
  return { css: finish(root), findings }
}

// A box property does nothing on an element with display: contents, which has no box. Inherited properties still reach
// its children, and an animation can still animate one, so only these go.
const BOX_PROPERTIES = /^(-webkit-)?(background(-.+)?|box-shadow|border(-.+)?|outline(-.+)?|padding(-.+)?|margin(-.+)?|(min-|max-)?(width|height|inline-size|block-size)|position|top|right|bottom|left|inset(-.+)?|z-index|view-transition-name|overflow|overflow-x|overflow-y|opacity|transform(-.+)?|translate|scale|rotate|filter|backdrop-filter|isolation|mix-blend-mode|clip-path|mask(-.+)?|box-sizing|aspect-ratio|contain|flex(-.+)?|order|align-(self|items|content)|justify-(self|items|content)|place-(self|items|content)|gap|row-gap|column-gap|grid(-.+)?)$/i

/** Declarations that cannot apply: box properties on selectors whose every element has display: contents. */
export function dropBoxless(css: string, boxless: Set<string>): CssResult {
  const root = postcss.parse(css)
  const findings: CssFinding[] = []
  root.walkRules((rule) => {
    if (!plainRule(rule)) return
    const selectors = selectorsOf(rule)
    if (!selectors.every((selector) => boxless.has(selector))) return
    for (const child of [...rule.nodes]) {
      if (child.type !== 'decl' || child.prop.startsWith('--') || /^display$/i.test(child.prop) || !BOX_PROPERTIES.test(child.prop)) continue
      add(findings, 'no-box', `${child.prop} on ${label(selectors)}`)
      child.remove()
    }
  })
  return { css: finish(root), findings }
}

type Specificity = [number, number, number]

/** The arguments of a pseudo-class like :is(…), split at their top-level commas. */
function splitArguments(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '(' || char === '[') depth += 1
    else if (char === ')' || char === ']') depth -= 1
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, index))
      start = index + 1
    }
  }
  parts.push(text.slice(start))
  return parts.map((part) => part.trim()).filter(Boolean)
}

function higher(a: Specificity, b: Specificity): Specificity {
  return compareSpecificity(a, b) >= 0 ? a : b
}

export function compareSpecificity(a: Specificity, b: Specificity): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

/** A selector's specificity as browsers count it: :is, :not and :has count their most specific argument, :where nothing. */
export function specificity(selector: string): Specificity {
  const result: Specificity = [0, 0, 0]
  let index = 0
  const text = selector.trim()
  while (index < text.length) {
    const char = text[index]
    if (char === '#') {
      result[0] += 1
      index += 1
      while (index < text.length && /[\w-]/.test(text[index])) index += 1
    } else if (char === '.') {
      result[1] += 1
      index += 1
      while (index < text.length && /[\w-]/.test(text[index])) index += 1
    } else if (char === '[') {
      result[1] += 1
      const end = text.indexOf(']', index)
      index = end < 0 ? text.length : end + 1
    } else if (char === ':') {
      const element = text[index + 1] === ':'
      index += element ? 2 : 1
      const start = index
      while (index < text.length && /[\w-]/.test(text[index])) index += 1
      const name = text.slice(start, index).toLowerCase()
      let args: string | null = null
      if (text[index] === '(') {
        let depth = 0
        const open = index
        for (; index < text.length; index += 1) {
          if (text[index] === '(') depth += 1
          else if (text[index] === ')') {
            depth -= 1
            if (depth === 0) break
          }
        }
        args = text.slice(open + 1, index)
        index += 1
      }
      if (element || /^(before|after|first-line|first-letter|marker|placeholder|selection|backdrop)$/.test(name)) result[2] += 1
      else if (name === 'where') continue
      else if (args !== null && /^(is|not|has|matches|-webkit-any)$/.test(name)) {
        const most = splitArguments(args).map(specificity).reduce(higher, [0, 0, 0] as Specificity)
        result[0] += most[0]
        result[1] += most[1]
        result[2] += most[2]
      } else result[1] += 1
    } else if (/[a-zA-Z]/.test(char)) {
      result[2] += 1
      while (index < text.length && /[\w-]/.test(text[index])) index += 1
    } else index += 1
  }
  return result
}

/** The ids, classes and element name of a selector's last compound, outside any pseudo-class. */
function subjectNames(selector: string): string[] {
  const compounds = selector.replace(/\((?:[^()]|\([^()]*\))*\)/g, '').trim().split(/\s*[\s>+~]\s*/)
  const last = compounds[compounds.length - 1] ?? ''
  return last.match(/[#.]?[a-zA-Z_][\w-]*/g)?.filter((name, index) => index === 0 || name[0] === '#' || name[0] === '.') ?? []
}

/**
 * Whether a rule's selector may be rewritten to one of lower specificity and still win where it won: no other rule that
 * may reach the same element and sets a property of the same family beats it after the rewrites when it did not before.
 * "May reach" is read from the last compound: a shared id, class or element name, or a compound without id or class.
 */
function lowersSafely(root: Root, rule: Rule, before: string, after: string, selectorsFor: (rule: Rule) => string[]): boolean {
  const old = specificity(before)
  const now = specificity(after)
  if (compareSpecificity(now, old) >= 0) return true
  const families = familiesOf(rule)
  const names = new Set(subjectNames(after))
  const order = orderOf(root)
  const own = order.get(rule) ?? 0
  let safe = true
  root.walkRules((other) => {
    if (!safe || other === rule || !plainRule(other)) return
    if (![...familiesOf(other)].some((family) => families.has(family) || family === '*' || families.has('*'))) return
    const later = (order.get(other) ?? 0) > own
    const wins = (theirs: Specificity, mine: Specificity) => compareSpecificity(theirs, mine) > 0 || (compareSpecificity(theirs, mine) === 0 && later)
    const originals = selectorsOf(other)
    selectorsFor(other).forEach((selector, index) => {
      if (!safe || !wins(specificity(selector), now) || wins(specificity(originals[index]), old)) return
      const subject = subjectNames(selector)
      if (!subject.some((name) => name[0] === '#' || name[0] === '.') || subject.some((name) => names.has(name))) safe = false
    })
  })
  return safe
}

/**
 * Rewrite selectors to ones of lower specificity, keeping each rewrite only where `lowersSafely` holds against the other
 * rules as they will be. A rejected rewrite can make another unsafe, so this repeats until nothing changes.
 */
function rewriteSelectors(root: Root, rewrite: (selector: string) => string): Map<Rule, string[]> {
  const planned = new Map<Rule, string[]>()
  root.walkRules((rule) => {
    if (!plainRule(rule)) return
    const selectors = selectorsOf(rule)
    const rewritten = selectors.map(rewrite)
    if (rewritten.some((selector, index) => selector !== selectors[index])) planned.set(rule, rewritten)
  })
  const selectorsFor = (rule: Rule) => planned.get(rule) ?? selectorsOf(rule)
  for (let round = 0; round < 10; round += 1) {
    let changed = false
    for (const [rule, rewritten] of planned) {
      const selectors = selectorsOf(rule)
      const kept = rewritten.map((selector, index) => (selector === selectors[index] || lowersSafely(root, rule, selectors[index], selector, selectorsFor) ? selector : selectors[index]))
      if (kept.some((selector, index) => selector !== rewritten[index])) {
        changed = true
        if (kept.every((selector, index) => selector === selectors[index])) planned.delete(rule)
        else planned.set(rule, kept)
      }
    }
    if (!changed) break
  }
  return planned
}

/** A guard at the start of a selector, on the page itself: body:has(.home-band), html:has(…), :root:has(…). */
export function pageGuards(css: string): string[] {
  const guards = new Set<string>()
  for (const probe of ruleProbes(css)) {
    const match = /^((?:html|body|:root)(?::has\((?:[^()]|\([^()]*\))*\))+)(?=\s|$)/.exec(probe.selector)
    if (match && !STATES.test(match[1])) guards.add(match[1])
    STATES.lastIndex = 0
  }
  return [...guards]
}

/** The guard taken off: `body:has(.home-band) .site-bar` becomes `.site-bar`, `body:has(.home-band)` becomes `body`. */
export function unguard(selector: string, guard: string): string {
  if (selector === guard) return guard.replace(/:has\(.*$/, '')
  if (!selector.startsWith(`${guard} `)) return selector
  return selector.slice(guard.length + 1).trim()
}

/** Rewrite the guards that hold on every page, then merge again, since the rules they hid are now the same rules. */
export function dropGuards(css: string, guards: string[], only?: Set<string>): CssResult {
  const root = postcss.parse(css)
  const findings: CssFinding[] = []
  const guardOf = (selector: string) => guards.find((item) => selector === item || selector.startsWith(`${item} `))
  const planned = rewriteSelectors(root, (selector) => {
    if (only && !only.has(selector)) return selector
    const guard = guardOf(selector)
    return guard ? unguard(selector, guard) : selector
  })
  for (const [rule, rewritten] of planned) {
    for (const [index, selector] of selectorsOf(rule).entries()) if (rewritten[index] !== selector) add(findings, 'guard', guardOf(selector) as string)
    rule.selectors = [...new Set(rewritten)]
  }
  const merged = mergeStylesheet(finish(root))
  return { css: merged.css, findings: [...findings, ...merged.findings] }
}

/** Selectors that repeat a class to win specificity: `.home-band.home-band`. */
export function doubledSelectors(css: string): string[] {
  return ruleProbes(css)
    .map((probe) => probe.selector)
    .filter((selector) => doubledPart(selector)?.startsWith('.'))
}

/** The class written once, then merged again. */
export function undouble(css: string, only?: Set<string>): CssResult {
  const root = postcss.parse(css)
  const findings: CssFinding[] = []
  const planned = rewriteSelectors(root, (selector) => (only && !only.has(selector) ? selector : selector.replace(/(\.[_a-zA-Z][\w-]*)(?:\1)+(?![\w-])/g, '$1')))
  for (const [rule, rewritten] of planned) {
    for (const [index, selector] of selectorsOf(rule).entries()) if (rewritten[index] !== selector) add(findings, 'doubled', selector)
    rule.selectors = [...new Set(rewritten)]
  }
  const merged = mergeStylesheet(finish(root))
  return { css: merged.css, findings: [...findings, ...merged.findings] }
}

/** The custom properties defined more than once in one context, with how often: the review's `--band-h` 9 times. */
export function repeatedDefinitions(css: string): { name: string; count: number }[] {
  const root = postcss.parse(css)
  const counts = new Map<string, number>()
  root.walkDecls((decl) => {
    if (!decl.prop.startsWith('--')) return
    counts.set(decl.prop, (counts.get(decl.prop) ?? 0) + 1)
  })
  return [...counts.entries()].filter(([, count]) => count > 1).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
}

/** A rule of the shared stylesheet that could move: a plain rule, named by its context and its selectors. */
export type MovableRule = { key: string; selectors: string[] }

function ruleKey(rule: Rule): string {
  return `${contextKey(contextOf(rule) as Context)}|${selectorsOf(rule).join(', ')}`
}

const PAGE_WIDE = /^(?:html|body|:root)(?![\w-])/

/** The rules that may move into a layout's style.css: plain, without !important, and not about the page as a whole. */
export function movableRules(css: string): MovableRule[] {
  const root = postcss.parse(css)
  const found: MovableRule[] = []
  root.walkRules((rule) => {
    if (!plainRule(rule) || contextOf(rule)?.same) return
    if (rule.nodes.some((child) => child.type === 'decl' && child.important)) return
    const selectors = selectorsOf(rule)
    if (selectors.some((selector) => PAGE_WIDE.test(selector) || /&|:host|::?view-transition/.test(selector))) return
    found.push({ key: ruleKey(rule), selectors })
  })
  return found
}

const LAYOUT_SCOPE: Specificity = [0, 1, 1]

function plus(a: Specificity, b: Specificity): Specificity {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

/**
 * Whether a rule of the shared stylesheet can move into a layout's style.css and win exactly where it won. There it is
 * nested under body[data-layout="…"], which adds to its specificity, and it comes after every shared rule and after
 * the layout's own. So a rule that used to beat it there, and would lose to it now, stops it: a shared rule written
 * later or more specific, or a rule of the layout that is not more specific by the scope's amount.
 */
function movesSafely(root: Root, rule: Rule, layoutRoot: Root, moving: Set<Rule>): boolean {
  const families = familiesOf(rule)
  const order = orderOf(root)
  const own = order.get(rule) ?? 0
  const overlaps = (other: Rule) => [...familiesOf(other)].some((family) => families.has(family) || family === '*' || families.has('*'))
  const sharesSubject = (mine: string, theirs: string) => {
    const names = new Set(subjectNames(mine))
    const subject = subjectNames(theirs)
    return !subject.some((name) => name[0] === '#' || name[0] === '.') || subject.some((name) => names.has(name))
  }
  for (const mine of selectorsOf(rule)) {
    const old = specificity(mine)
    const now = plus(old, LAYOUT_SCOPE)
    let safe = true
    root.walkRules((other) => {
      if (!safe || other === rule || moving.has(other) || !plainRule(other) || !overlaps(other)) return
      const later = (order.get(other) ?? 0) > own
      for (const theirs of selectorsOf(other)) {
        const spec = specificity(theirs)
        const wonBefore = compareSpecificity(spec, old) > 0 || (compareSpecificity(spec, old) === 0 && later)
        const losesNow = compareSpecificity(now, spec) >= 0
        if (wonBefore && losesNow && sharesSubject(mine, theirs)) safe = false
      }
    })
    layoutRoot.walkRules((other) => {
      if (!safe || !overlaps(other)) return
      for (const theirs of other.selectors.map(normalizeSelector)) {
        const spec = plus(specificity(theirs), LAYOUT_SCOPE)
        if (compareSpecificity(spec, old) >= 0 && compareSpecificity(now, spec) >= 0 && sharesSubject(mine, theirs)) safe = false
      }
    })
    if (!safe) return false
  }
  return true
}

/** The rule as it is written inside the at-rules that hold it, for another file. */
function standalone(rule: Rule): string {
  const comments = leadingComments(rule).map((comment) => comment.clone({ raws: { ...comment.raws, before: '' } }).toString())
  let text = [...comments, rule.clone({ raws: { ...rule.raws, before: '' } }).toString()].join('\n')
  let parent = rule.parent as Container | undefined
  while (parent && parent.type === 'atrule') {
    const at = parent as AtRule
    text = `@${at.name} ${at.params} {\n${text.split('\n').map((line) => `  ${line}`).join('\n')}\n}`
    parent = parent.parent as Container | undefined
  }
  return text
}

/**
 * Move rules of the shared stylesheet into the style.css of the one layout whose pages they reach (`targets`: a rule's
 * key to its layout), where moving them lets them win exactly where they won. They are added at the end of that file,
 * in the order they had. Returns the new shared stylesheet and what each layout's style.css gains.
 */
export function moveToLayouts(css: string, targets: Map<string, string>, layoutCss: Record<string, string>): CssResult & { moved: Record<string, string> } {
  const root = postcss.parse(css)
  const candidates: Rule[] = []
  root.walkRules((rule) => {
    if (plainRule(rule) && targets.has(ruleKey(rule))) candidates.push(rule)
  })
  const layoutRoots = new Map<string, Root>()
  const layoutRootOf = (layout: string) => {
    if (!layoutRoots.has(layout)) {
      let parsed: Root
      try {
        parsed = postcss.parse(layoutCss[layout] ?? '')
      } catch {
        parsed = postcss.parse('')
      }
      layoutRoots.set(layout, parsed)
    }
    return layoutRoots.get(layout) as Root
  }
  // Rules that move together keep their order and gain the same specificity, so they are judged against the rest only.
  let moving = new Set(candidates)
  for (let round = 0; round < 10; round += 1) {
    const kept = new Set([...moving].filter((rule) => movesSafely(root, rule, layoutRootOf(targets.get(ruleKey(rule)) as string), moving)))
    if (kept.size === moving.size) break
    moving = kept
  }
  const moved: Record<string, string> = {}
  const findings: CssFinding[] = []
  for (const rule of candidates) {
    if (!moving.has(rule)) continue
    const layout = targets.get(ruleKey(rule)) as string
    moved[layout] = `${moved[layout] ? `${moved[layout]}\n` : ''}${standalone(rule)}`
    add(findings, 'moved', `${label(selectorsOf(rule))} → ${layout}`)
    removeWithComments(rule)
  }
  return { css: finish(root), findings, moved }
}
