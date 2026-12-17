/**
 * The design brief says the mood and the shared look in a few lines of words (ADR 0027). It holds no
 * values and no selectors: those are read from the tokens and the styles. A brief that is already longer
 * or holds values stays editable: a write may keep what is there, and may only make a long brief shorter.
 */

/** About 1.5 KB. */
export const BRIEF_LIMIT = 1536

const PATTERNS: { kind: string; pattern: RegExp }[] = [
  {
    kind: 'size',
    pattern: /(?<![\w.#-])-?\d*\.?\d+\s?(?:px|rem|em|vh|vw|vmin|vmax|ch)\b/gi,
  },
  {
    kind: 'color',
    pattern: /(?<![\w&/])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi,
  },
  {
    kind: 'color',
    pattern: /\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\([^)]*\)/gi,
  },
  { kind: 'selector', pattern: /[^\s{}][^{}\n]*\{[^}]*:[^}]*\}/g },
  {
    kind: 'selector',
    pattern: /(?<![\w/.:@#&-])[.#][a-zA-Z_-][\w-]*(?:[.#:[][\w-]+[\]]?)*(?=$|[\s,;)`'"’”>:{[])/g,
  },
  {
    kind: 'selector',
    pattern: /\b[a-z][\w-]*::?(?:hover|focus|focus-visible|focus-within|active|visited|first-child|last-child|nth-child|before|after|not|has|is|where|root)\b/gi,
  },
  {
    kind: 'selector',
    pattern: /(?<!\])\[(?:data|aria)-[\w-]+(?:[~|^$*]?=[^\]]*)?\](?!\()/gi,
  },
  { kind: 'selector', pattern: /(?<![\w-])--[a-z][\w-]*/gi },
]

const isHexWord = (text: string) => /^#[0-9a-f]+$/i.test(text)

/** The values and selectors a brief holds, as written. */
export function briefValues(text: string): string[] {
  const found: string[] = []
  for (const { kind, pattern } of PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const value = match[0].trim()
      if (kind === 'selector' && isHexWord(value)) continue
      found.push(value.length > 40 ? `${value.slice(0, 37)}…` : value)
    }
  }
  return found
}

function added(before: string[], after: string[]): string[] {
  const left = new Map<string, number>()
  for (const value of before) left.set(value.toLowerCase(), (left.get(value.toLowerCase()) ?? 0) + 1)
  return after.filter((value) => {
    const key = value.toLowerCase()
    const count = left.get(key) ?? 0
    if (count > 0) {
      left.set(key, count - 1)
      return false
    }
    return true
  })
}

const bytes = (text: string) => Buffer.byteLength(text, 'utf8')

/** Why a write to design/brief.md is refused, or null. Only what the write adds is judged. */
export function briefRefusal(before: string, after: string): string | null {
  const problems: string[] = []
  const values = [...new Set(added(briefValues(before), briefValues(after)))]
  if (values.length > 0) {
    problems.push(
      `It would add ${values.slice(0, 6).join(', ')}${values.length > 6 ? ` and ${values.length - 6} more` : ''}. The brief holds no sizes, colors or selectors: tokens.yml and the styles hold those, and every chat reads them there. Say it in words (a warm red, generous space, square corners), or change the token or the style itself.`,
    )
  }
  const size = bytes(after)
  const was = bytes(before)
  if (size > BRIEF_LIMIT && (was <= BRIEF_LIMIT || size > was)) {
    problems.push(
      was > BRIEF_LIMIT
        ? `It would grow from ${was} to ${size} bytes. A brief over about 1.5 KB may only get shorter: take out what the tokens, the styles or a layout's purpose already say, and what is a record of past changes.`
        : `It would be ${size} bytes. The brief is a few lines on the mood and the look, at most about 1.5 KB. It is not a log of changes: say what the site should feel like, not what was changed.`,
    )
  }
  if (problems.length === 0) return null
  return `design/brief.md was not written. ${problems.join(' ')} A lasting preference of the person is a rule: add_rule. Nothing was written.`
}

/** What a brief holds that it should not, for check_design. */
export function briefFindings(text: string): string[] {
  const findings: string[] = []
  const size = bytes(text)
  if (size > BRIEF_LIMIT) findings.push(`design/brief.md is ${size} bytes; a brief is at most about 1.5 KB. A write may only shorten it. Keep the mood and the look in words and drop the record of changes.`)
  const values = [...new Set(briefValues(text))]
  if (values.length > 0)
    findings.push(
      `design/brief.md holds values or selectors (${values.slice(0, 6).join(', ')}${values.length > 6 ? ', …' : ''}). They may be stale: read the facts from tokens.yml and the styles, and say the look in words.`,
    )
  return findings
}
