// A value the person gives exactly (a hex color, a size) is used as given. The harness reads those values from the
// person's message and, after a design change, puts them beside the values the change writes, so a swapped value
// (#cf4545 for #d65050 "for contrast") shows in the tool result instead of in the person's next correction.

const HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![0-9a-z_-])/gi
const SIZE = /(?<![\w#.-])-?(?:\d+(?:[.,]\d+)?|\.\d+)\s?(?:px|rem|em|vh|vw|vmin|vmax|ch|pt|%)(?![\w-])/gi

/** A hex color in one form: lowercase, six or eight digits. */
function normalHex(value: string): string {
  const digits = value.slice(1).toLowerCase()
  if (digits.length === 3 || digits.length === 4) return `#${[...digits].map((digit) => digit + digit).join('')}`
  return `#${digits}`
}

function normalSize(value: string): string {
  return value.replace(/\s+/g, '').replace(',', '.').toLowerCase()
}

/** The hex colors and sizes in a text, each once, in a form that compares. */
export function exactValues(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(HEX)) found.add(normalHex(match[0]))
  for (const match of text.matchAll(SIZE)) found.add(normalSize(match[0]))
  return [...found]
}

const isColor = (value: string) => value.startsWith('#')

/**
 * What the tool result says about exact values: each value the person gave, and whether this change writes it, and
 * the values of the same kind the change writes that the person did not give. Empty when the person gave none.
 * `before` and `after` are the text the change replaced and the text it wrote.
 */
export function exactValueReport(asked: string[], before: string, after: string): string {
  if (asked.length === 0) return ''
  const old = new Set(exactValues(before))
  const written = exactValues(after).filter((value) => !old.has(value))
  const kinds = new Set(asked.map(isColor))
  const parts = asked.map((value) => `${value} ${written.includes(value) ? 'written as given' : 'not written by this change'}`)
  const other = written.filter((value) => !asked.includes(value) && kinds.has(isColor(value)))
  const extra = other.length > 0 ? ` This change also writes ${other.slice(0, 8).join(', ')}, which the person did not give: if it stands in for one of theirs, use theirs as given and say what you see instead.` : ''
  return `\nExact values from the person's message: ${parts.join('; ')}.${extra}`
}
