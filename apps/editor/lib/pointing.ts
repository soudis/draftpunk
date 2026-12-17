import type { UIMessage } from 'ai'

// Pointing at an element (Stage H, part 8). A click in the editor's preview attaches the element it hit to the
// message being written: the address the generator left on it, the page, the width, and a cropped picture. The
// person then says whether the request is about this one or all like it, which becomes the scope of the change.
// Pure, so the browser and the chat route share it.

export type PointChoice = 'one' | 'all'

export type PointData = {
  id: string
  /** The site address the preview showed, such as /kontakt/. */
  page: string
  lang?: string
  /** The preview's width and height in CSS pixels, and how far it was scrolled. */
  width: number
  height: number
  scrollY: number
  tag: string
  classes: string[]
  /** The first words the element shows. */
  text: string
  /** A CSS selector for the element on this page. */
  selector: string
  /** The template tag that wrote the element or its nearest marked ancestor (data-dp). */
  at?: string
  /** The content the element shows, all from one file (data-dp-slot), or the content hint of the text it is. */
  slot?: string
  /** The element's place among the copies one template tag wrote, such as 2/3 (data-dp-item). */
  item?: string
  /** How many elements on this page the same template tag wrote. */
  copies?: number
  /** The layout of the page (data-layout on body). */
  layout?: string
  choice?: PointChoice
  /** A JPEG data URL of the element as the page showed it, when the editor has a browser. */
  picture?: string
}

export const POINT_PART = 'data-point'

export type TemplatePart = { kind: 'shell' | 'layout' | 'section' | 'other'; name: string; file: string; line?: number }

/** The template part and line a data-dp mark names: `layout:home:17:1` → layout home, line 17. */
export function parseAt(at: string | undefined): TemplatePart | null {
  if (!at) return null
  const match = /^(.*?):(\d+):(\d+)$/.exec(at) ?? /^(.*?):(\d+)$/.exec(at)
  const part = match ? match[1] : at
  const line = match ? Number(match[2]) : undefined
  if (part === 'shell') return { kind: 'shell', name: 'shell', file: 'design/shell.njk', line }
  const named = /^(layout|section):(.+)$/.exec(part)
  if (named?.[1] === 'layout') return { kind: 'layout', name: named[2], file: `design/layouts/${named[2]}/template.njk`, line }
  if (named?.[1] === 'section') return { kind: 'section', name: named[2], file: `design/sections/${named[2]}/template.njk`, line }
  return { kind: 'other', name: part, file: `design/${part}.njk`, line }
}

/** The content a slot address or a content hint names, in words: slot cards, item 2 (content/pages/home.yml). */
export function describeSlot(slot: string | undefined): string | null {
  if (!slot) return null
  const [file, field, block, part] = slot.split('|')
  if (!file || !field) return null
  const parts = field.split('.')
  if (parts[0] === 'slots') parts.shift()
  if (parts.length > 1 && /^[a-z]{2}(?:-[a-z0-9]+)*$/.test(parts[parts.length - 1])) parts.pop()
  const words = parts.map((piece) => (/^\d+$/.test(piece) ? `item ${Number(piece) + 1}` : piece)).join(' › ')
  const head = parts.length === 1 && parts[0] === 'title' ? 'the title' : `slot ${words}`
  const where = [block !== undefined ? `paragraph ${Number(block) + 1}` : '', part !== undefined ? `list item ${Number(part) + 1}` : ''].filter(Boolean).join(', ')
  return `${head}${where ? `, ${where}` : ''} (${file})`
}

export type PointScope = { kind: 'page' | 'layout' | 'section' | 'site'; name?: string; page: string }

/** What "only this one" or "all like it" means for an element, following its address. */
export function pointScope(point: Pick<PointData, 'page' | 'at' | 'layout'>, choice: PointChoice): PointScope {
  if (choice === 'one') return { kind: 'page', page: point.page }
  const part = parseAt(point.at)
  if (part?.kind === 'layout') return { kind: 'layout', name: part.name, page: point.page }
  if (part?.kind === 'section') return { kind: 'section', name: part.name, page: point.page }
  if (part?.kind === 'shell') return { kind: 'site', page: point.page }
  if (point.layout) return { kind: 'layout', name: point.layout, page: point.page }
  return { kind: 'site', page: point.page }
}

/** The scope in a few words, for the chip and for the agent: page /kontakt/, layout home, section card, the whole site. */
export function scopeLabel(scope: PointScope): string {
  if (scope.kind === 'page') return `page ${scope.page}`
  if (scope.kind === 'layout') return `layout ${scope.name}`
  if (scope.kind === 'section') return `section ${scope.name}`
  return 'the whole site'
}

/** The scope as the design tools take it (edit_design, write_design, edit_layout, write_layout): a page by its address. */
export function toolScope(scope: PointScope): { kind: PointScope['kind']; name?: string } {
  if (scope.kind === 'page') return { kind: 'page', name: scope.page }
  if (scope.kind === 'site') return { kind: 'site' }
  return { kind: scope.kind, name: scope.name }
}

function scopeRule(point: PointData): string {
  if (!point.choice) {
    return 'Scope: not chosen. The person did not say whether they mean only this one or all like it; when the answer changes what you edit, ask.'
  }
  const scope = pointScope(point, point.choice)
  return `${scopeMeaning(point, scope)} Pass scope ${JSON.stringify(toolScope(scope))} to your design edits for it.`
}

function scopeMeaning(point: PointData, scope: PointScope): string {
  if (scope.kind === 'page') {
    const others = point.copies && point.copies > 1 ? ` The same template tag writes ${point.copies} elements on this page; leave the others as they are.` : ''
    return `Scope: ${scopeLabel(scope)}, only this element.${others} When its layout or section serves other pages too, do not restyle them: fork the layout for this page, or aim the rule at this element alone.`
  }
  if (scope.kind === 'layout') return `Scope: ${scopeLabel(scope)}: every element like this one that the layout writes, on every page that uses the layout.`
  if (scope.kind === 'section') return `Scope: ${scopeLabel(scope)}: every element like this one, wherever the section shows.`
  return `Scope: ${scopeLabel(scope)}: the shell writes this element on every page.`
}

/** The attachment as the agent reads it. */
export function pointText(point: PointData, index = 0, count = 1): string {
  const part = parseAt(point.at)
  const classes = point.classes.length > 0 ? ` class="${point.classes.join(' ')}"` : ''
  const words = point.text ? ` “${point.text}”` : ''
  const lines = [
    `[Pointed element${count > 1 ? ` ${index + 1} of ${count}` : ''}, chosen by the person in the preview]`,
    `Page: ${point.page}${point.lang ? ` (language ${point.lang})` : ''}, seen ${point.width} px wide${point.scrollY > 0 ? `, scrolled ${point.scrollY} px down` : ', at the top'}.`,
    `Element: <${point.tag}${classes}>${words}`,
  ]
  if (part) {
    const where = part.kind === 'shell' ? 'the shell' : part.kind === 'other' ? part.name : `${part.kind} ${part.name}`
    const copy = point.item ? `, copy ${point.item.replace('/', ' of ')} on this page` : point.copies && point.copies > 1 ? `, one of ${point.copies} on this page` : ''
    lines.push(`Written by: ${where}, ${part.file}${part.line ? ` line ${part.line}` : ''}${copy}.`)
  }
  const slot = describeSlot(point.slot)
  if (slot) lines.push(`Shows: ${slot}.`)
  lines.push(`Selector: ${point.selector}`)
  lines.push(scopeRule(point))
  return lines.join('\n')
}

/** The pointed elements a message carries. */
export function pointsOf(message: Pick<UIMessage, 'parts'>): PointData[] {
  return message.parts.flatMap((part) => (part.type === POINT_PART && isPoint((part as { data?: unknown }).data) ? [(part as { data: PointData }).data] : []))
}

function isPoint(value: unknown): value is PointData {
  return Boolean(value && typeof value === 'object' && typeof (value as PointData).page === 'string' && typeof (value as PointData).selector === 'string')
}

/**
 * Messages as the model gets them: each pointed element becomes text after the person's words, and its picture
 * goes with the latest message only, and only to a model that reads pictures.
 */
export function pointedMessages(messages: UIMessage[], options: { vision?: boolean } = {}): UIMessage[] {
  const latest = messages.map((message) => message.role).lastIndexOf('user')
  return messages.map((message, index) => {
    if (message.role !== 'user') return message
    const points = pointsOf(message)
    if (points.length === 0) return message
    const rest = message.parts.filter((part) => part.type !== POINT_PART)
    const added: UIMessage['parts'] = points.flatMap((point, at) => {
      const text = { type: 'text' as const, text: pointText(point, at, points.length) }
      const picture = options.vision && index === latest && point.picture?.startsWith('data:image/')
        ? [{ type: 'file' as const, mediaType: point.picture.slice(5, point.picture.indexOf(';')) || 'image/jpeg', url: point.picture }]
        : []
      return [text, ...picture]
    })
    return { ...message, parts: [...rest, ...added] }
  })
}

/** For the system prompt. */
export const POINTING_RULES = `## Pointed elements
- A message may carry elements the person pointed at in the preview, each with its page, width, the template part and line that wrote it, the content it shows, a selector, and a scope. Edit that element, not another that matches the words. Measure or preview it at the width and scroll it names.
- The scope says how far the change reaches: this element on this page, a layout, a section, or the whole site. Give your design edits for that element the scope value it names; do not reach further.`
