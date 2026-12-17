// CSS features that not every visitor's browser runs, used without an @supports fallback. On schlor, scroll timelines
// broke the header in Firefox and on Android, and a view transition name hid the submenus. Advice, never a refusal.

type Feature = { name: string; property: RegExp; supports: RegExp; advice: string }

const SCROLL_DRIVEN =
  'not every browser runs scroll-driven animations; where it does not, the animation runs once on the clock at page load and stays at its end. Put it inside @supports (animation-timeline: scroll()) and give the element a plain look outside it.'

const FEATURES: Feature[] = [
  { name: 'animation-timeline', property: /^animation-timeline$/, supports: /animation-timeline|scroll\(|view\(/, advice: SCROLL_DRIVEN },
  { name: 'animation-range', property: /^animation-range(?:-start|-end)?$/, supports: /animation-timeline|animation-range|scroll\(|view\(/, advice: SCROLL_DRIVEN },
  { name: 'view-timeline', property: /^view-timeline(?:-name|-axis|-inset)?$/, supports: /view-timeline|animation-timeline|view\(/, advice: SCROLL_DRIVEN },
  { name: 'scroll-timeline', property: /^scroll-timeline(?:-name|-axis)?$/, supports: /scroll-timeline|animation-timeline|scroll\(/, advice: SCROLL_DRIVEN },
  { name: 'timeline-scope', property: /^timeline-scope$/, supports: /timeline-scope|animation-timeline/, advice: SCROLL_DRIVEN },
  {
    name: 'view-transition-name',
    property: /^view-transition-name$/,
    supports: /view-transition/,
    advice:
      'not every browser knows it, and where it is known it makes the element a stacking context of its own, which can put a submenu or an overlay inside it behind other parts. Keep it off elements that hold a submenu, and inside @supports (view-transition-name: none).',
  },
]

const STARTING_STYLE =
  '@starting-style is not run by every browser: there the element appears without its entry transition, in its final look. Make sure that look is right without it.'
const HAS =
  'a browser without :has() drops the whole rule, so what it shows or hides stays as it was. Put it inside @supports selector(:has(a)) with a plain rule outside, or do it without :has().'

// Declarations that show, hide or place something: where :has() matters most.
const KEY_PROPERTIES = /^(?:display|visibility|opacity|position|transform|translate|overflow|pointer-events|max-height|height|z-index|inset|top|left|right|bottom)$/

/** The CSS a design file holds: all of a stylesheet, or the style elements of a template. */
export function cssOf(rel: string, content: string): string {
  if (rel.endsWith('.css')) return content
  if (rel.endsWith('.njk')) return [...content.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((match) => match[1]).join('\n')
  return ''
}

type Rule = { selector: string; property: string; supports: string[] }

/** Each declaration with the selector it is in and the @supports conditions around it. A plain reader for what designs hold. */
export function declarations(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: Rule[] = []
  const stack: string[] = []
  let buffer = ''
  for (const char of text) {
    if (char === '{') {
      stack.push(buffer.trim())
      buffer = ''
    } else if (char === '}') {
      flush(buffer, stack, out)
      buffer = ''
      stack.pop()
    } else if (char === ';') {
      flush(buffer, stack, out)
      buffer = ''
    } else buffer += char
  }
  return out
}

function flush(buffer: string, stack: string[], out: Rule[]): void {
  const match = /^\s*(-?[a-z][a-z-]*)\s*:/i.exec(buffer)
  if (!match || stack.length === 0) return
  const selector = [...stack].reverse().find((prelude) => !prelude.startsWith('@')) ?? ''
  if (!selector) return
  out.push({ selector, property: match[1].toLowerCase(), supports: stack.filter((prelude) => /^@supports\b/i.test(prelude)) })
}

export type SupportIssue = { feature: string; selectors: string[]; advice: string }

/** The features without broad support that a stylesheet uses without a fallback, with the rules that use them. */
export function cssSupportIssues(css: string): SupportIssue[] {
  if (!css.trim()) return []
  const rules = declarations(css)
  const found: SupportIssue[] = []
  for (const feature of FEATURES) {
    const bare = rules.filter((rule) => feature.property.test(rule.property) && !rule.supports.some((condition) => feature.supports.test(condition)))
    if (bare.length > 0) found.push({ feature: feature.name, selectors: [...new Set(bare.map((rule) => rule.selector))], advice: feature.advice })
  }
  const starting = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/@starting-style\b/g)]
  if (starting.length > 0) found.push({ feature: '@starting-style', selectors: [], advice: STARTING_STYLE })
  const keyHas = rules.filter((rule) => /:has\(/.test(rule.selector) && KEY_PROPERTIES.test(rule.property) && !rule.supports.some((condition) => /:has\(/.test(condition)))
  if (keyHas.length > 0) found.push({ feature: ':has()', selectors: [...new Set(keyHas.map((rule) => rule.selector))], advice: HAS })
  return found
}

export function describeIssue(issue: SupportIssue): string {
  if (issue.selectors.length === 0) return issue.advice
  const where = `${issue.selectors.slice(0, 3).join(', ')}${issue.selectors.length > 3 ? ` and ${issue.selectors.length - 3} more` : ''}`
  const what = issue.feature === ':has()' ? 'shows, hides or places something' : 'has no @supports fallback'
  return `${issue.feature} in ${where} ${what}: ${issue.advice}`
}

export function cssSupportFindings(css: string): string[] {
  return cssSupportIssues(css).map(describeIssue)
}

/** What a changed design file newly uses without a fallback (a feature, or a rule using it), that the old text did not. */
export function newCssSupportFindings(rel: string, before: string, after: string): string[] {
  const known = new Map(cssSupportIssues(cssOf(rel, before)).map((issue) => [issue.feature, new Set(issue.selectors)]))
  return cssSupportIssues(cssOf(rel, after)).flatMap((issue) => {
    const old = known.get(issue.feature)
    if (!old) return [describeIssue(issue)]
    const added = issue.selectors.filter((selector) => !old.has(selector))
    return added.length > 0 ? [describeIssue({ ...issue, selectors: added })] : []
  })
}
