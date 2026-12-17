import type { Page } from 'playwright-core'

export type Box = { x: number; y: number; w: number; h: number }

export type Measured = {
  selector: string
  count: number
  error?: string
  label?: string
  box?: Box
  /** Where the first line of text sits, in the same coordinates as the box. */
  baseline?: number | null
  visible?: boolean
  styles?: Record<string, string>
}

export type Measurement = { width: number; height: number; scroll: number; items: Measured[]; normalized: Record<string, string> }

export const MAX_SELECTORS = 6
export const MAX_STYLES = 12

// Runs inside the page. The first match that is drawn is measured; the first line of its text gives the baseline,
// from where the browser put the glyphs and the font's ascent. Colors are written the way the browser computes them.
const MEASURE_SOURCE = `(args) => {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  const round = (n) => Math.round(n * 10) / 10
  const describe = (el) => {
    const id = el.id ? '#' + el.id : ''
    const raw = typeof el.className === 'string' ? el.className : (el.className && el.className.baseVal) || ''
    const cls = raw.trim() ? '.' + raw.trim().split(/\\s+/)[0] : ''
    return el.tagName.toLowerCase() + id + cls
  }
  const drawn = (el) => {
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none'
  }
  const visible = (el) => {
    if (!drawn(el)) return false
    const r = el.getBoundingClientRect()
    if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false
    if (getComputedStyle(el).visibility !== 'visible') return false
    let o = 1
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const s = getComputedStyle(node)
      if (s.display === 'none') return false
      o *= parseFloat(s.opacity)
    }
    return o > 0.05
  }
  const baseline = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent.search(/\\S/)
      if (at === -1 || !node.parentElement || !drawn(node.parentElement)) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + 1)
      const rect = range.getClientRects()[0]
      if (!rect) continue
      const s = getComputedStyle(node.parentElement)
      ctx.font = s.fontStyle + ' ' + s.fontWeight + ' ' + s.fontSize + ' ' + s.fontFamily
      const metrics = ctx.measureText(node.textContent.charAt(at))
      return round(rect.top + metrics.fontBoundingBoxAscent)
    }
    return null
  }
  const normalize = (value) => {
    if (!value) return value
    const probe = document.createElement('div')
    probe.style.color = ''
    probe.style.color = value
    if (!probe.style.color) return value
    document.body.appendChild(probe)
    const out = getComputedStyle(probe).color
    probe.remove()
    return out
  }
  const items = args.selectors.map((selector) => {
    let all
    try {
      all = [...document.querySelectorAll(selector)]
    } catch (error) {
      return { selector, count: 0, error: 'not a valid CSS selector' }
    }
    if (all.length === 0) return { selector, count: 0 }
    const el = all.find(visible) || all.find(drawn) || all[0]
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    const styles = {}
    for (const name of args.styles) styles[name] = cs.getPropertyValue(name).trim()
    return {
      selector,
      count: all.length,
      label: describe(el) + (all.length > 1 ? ' (' + (all.indexOf(el) + 1) + ' of ' + all.length + ')' : ''),
      box: { x: round(r.left), y: round(r.top), w: round(r.width), h: round(r.height) },
      baseline: baseline(el),
      visible: visible(el),
      styles,
    }
  })
  const normalized = {}
  for (const value of args.colors) normalized[value] = normalize(value)
  return { width: innerWidth, height: innerHeight, scroll: Math.round(scrollY), items, normalized }
}`

/** Measure elements of an open page, where it is now (scrolled, hovered). colors are values to write as the browser computes colors. */
export async function measurePage(page: Page, selectors: string[], styles: string[] = [], colors: string[] = []): Promise<Measurement> {
  const args = { selectors: selectors.slice(0, MAX_SELECTORS), styles: styles.slice(0, MAX_STYLES), colors }
  return (await page.evaluate(`(${MEASURE_SOURCE})(${JSON.stringify(args)})`)) as Measurement
}

export const px = (value: number): string => `${Math.round(value * 10) / 10}px`

const centre = (box: Box) => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 })

/** Whether a sits inside b, give or take half a pixel. */
export function inside(a: Box, b: Box, slack = 0.5): boolean {
  return a.x >= b.x - slack && a.y >= b.y - slack && a.x + a.w <= b.x + b.w + slack && a.y + a.h <= b.y + b.h + slack
}

/** How far a's centre is from b's, along an axis: positive is lower or further right. */
export function centreOffset(a: Box, b: Box, axis: 'vertical' | 'horizontal'): number {
  return axis === 'vertical' ? centre(a).y - centre(b).y : centre(a).x - centre(b).x
}

/** The space between two boxes that do not overlap: along x when they sit side by side, along y when one is above the other. */
export function gapBetween(a: Box, b: Box): { axis: 'horizontal' | 'vertical'; gap: number } | null {
  if (a.x + a.w <= b.x || b.x + b.w <= a.x) return { axis: 'horizontal', gap: a.x + a.w <= b.x ? b.x - (a.x + a.w) : a.x - (b.x + b.w) }
  if (a.y + a.h <= b.y || b.y + b.h <= a.y) return { axis: 'vertical', gap: a.y + a.h <= b.y ? b.y - (a.y + a.h) : a.y - (b.y + b.h) }
  return null
}

function centring(a: string, b: string, inner: Box, outer: Box): string {
  const parts: string[] = []
  for (const axis of ['vertical', 'horizontal'] as const) {
    const off = centreOffset(inner, outer, axis)
    if (Math.abs(off) <= 0.5) parts.push(`centred ${axis}ly within 0.5px`)
    else if (axis === 'vertical') parts.push(`${px(Math.abs(off))} ${off > 0 ? 'below' : 'above'} the vertical centre`)
    else parts.push(`${px(Math.abs(off))} ${off > 0 ? 'right' : 'left'} of the horizontal centre`)
  }
  const insets = `insets top ${px(inner.y - outer.y)}, bottom ${px(outer.y + outer.h - inner.y - inner.h)}, left ${px(inner.x - outer.x)}, right ${px(outer.x + outer.w - inner.x - inner.w)}`
  return `${a} in ${b}: ${parts.join(', ')}; ${insets}.`
}

function sizes(a: string, b: string, p: Box, q: Box): string {
  const dw = p.w - q.w
  const dh = p.h - q.h
  const wide = Math.abs(dw) <= 0.5 ? `as wide as ${b}` : `${px(Math.abs(dw))} ${dw > 0 ? 'wider' : 'narrower'} than ${b}`
  const tall = Math.abs(dh) <= 0.5 ? 'as tall' : `${px(Math.abs(dh))} ${dh > 0 ? 'taller' : 'shorter'}`
  return `${a} is ${wide}, ${tall}`
}

/** What two measured elements are to each other, in a line: centred in, as wide as, the gap and how their lines align. */
export function relationLine(a: Measured, b: Measured): string | null {
  if (!a.box || !b.box || !a.label || !b.label) return null
  const [p, q] = [a.box, b.box]
  const [na, nb] = [a.selector, b.selector]
  if (inside(p, q)) return centring(na, nb, p, q)
  if (inside(q, p)) return centring(nb, na, q, p)
  const gap = gapBetween(p, q)
  const parts = [sizes(na, nb, p, q)]
  if (gap?.axis === 'horizontal') {
    parts.push(`side by side with a gap of ${px(gap.gap)}`)
    const dc = centreOffset(p, q, 'vertical')
    parts.push(Math.abs(dc) <= 0.5 ? 'centres level within 0.5px' : `${na}'s centre is ${px(Math.abs(dc))} ${dc > 0 ? 'lower' : 'higher'}`)
    parts.push(`tops differ by ${px(Math.abs(p.y - q.y))}`)
    if (a.baseline != null && b.baseline != null) parts.push(`baselines by ${px(Math.abs(a.baseline - b.baseline))}`)
  } else if (gap?.axis === 'vertical') {
    parts.push(`${p.y < q.y ? 'above' : 'below'} it with a gap of ${px(gap.gap)}`)
    const dc = centreOffset(p, q, 'horizontal')
    parts.push(Math.abs(dc) <= 0.5 ? 'centres in line within 0.5px' : `${na}'s centre is ${px(Math.abs(dc))} ${dc > 0 ? 'further right' : 'further left'}`)
    parts.push(`left edges differ by ${px(Math.abs(p.x - q.x))}`)
  } else parts.push('they overlap')
  return `${parts.join('; ')}.`
}

/** The measurement as short lines: each element, then how each pair relates. */
export function describeMeasurement(measurement: Measurement): string[] {
  const lines: string[] = []
  for (const item of measurement.items) {
    if (item.error) lines.push(`${item.selector}: ${item.error}.`)
    else if (item.count === 0 || !item.box) lines.push(`${item.selector}: nothing matches.`)
    else {
      const { x, y, w, h } = item.box
      const styles = Object.entries(item.styles ?? {}).map(([name, value]) => `${name} ${value || '(none)'}`)
      const baseline = item.baseline != null ? `, text baseline at y ${px(item.baseline)}` : ''
      const hidden = item.visible ? '' : ', not visible'
      lines.push(`${item.selector} = ${item.label}: x ${px(x)}, y ${px(y)}, ${px(w)} × ${px(h)}${baseline}${hidden}${styles.length > 0 ? `; ${styles.join(', ')}` : ''}.`)
    }
  }
  const found = measurement.items.filter((item) => item.box)
  for (let i = 0; i < found.length; i += 1) {
    for (let j = i + 1; j < found.length; j += 1) {
      const line = relationLine(found[i], found[j])
      if (line) lines.push(line)
    }
  }
  return lines
}
