import type { Page } from 'playwright-core'
import { applyState, enterState, revealTarget, scrollTo, type PageState } from './page-states'

// What scrolling, hovering and focusing do to the parts of a page that stay on screen or move with the scroll: fixed and
// sticky elements and what is in them, elements with a scroll-driven animation, the logos, and the element a state names.

export type WatchItem = { x: number; y: number; w: number; h: number; o: number; v: boolean; inView: boolean; f: boolean }
export type WatchFrame = { y: number; items: (WatchItem | null)[] }
export type Watched = { labels: string[]; kinds: string[] }

const WATCH_LIMIT = 48

// Runs inside the page. Elements are kept in a list on the window, so each snapshot names them in the same order.
const WATCH_SOURCE = `(args) => {
  const reg = window.__draftpunkWatch || (window.__draftpunkWatch = { els: [], kinds: [], labels: [] })
  const describe = (el) => {
    const id = el.id ? '#' + el.id : ''
    const raw = typeof el.className === 'string' ? el.className : (el.className && el.className.baseVal) || ''
    const cls = raw.trim() ? '.' + raw.trim().split(/\\s+/)[0] : ''
    const words = el.tagName === 'A' || el.tagName === 'BUTTON' ? (el.textContent || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 24) : ''
    return el.tagName.toLowerCase() + id + cls + (words ? ' "' + words + '"' : '')
  }
  const add = (el, kind) => {
    if (reg.els.includes(el) || reg.els.length >= ${WATCH_LIMIT}) return
    reg.els.push(el)
    reg.kinds.push(kind)
    let label = describe(el)
    if (reg.labels.includes(label)) label += ' (' + (reg.labels.filter((item) => item.startsWith(label)).length + 1) + ')'
    reg.labels.push(label)
  }
  const logoLike = (el) => /logo/i.test([el.id, typeof el.className === 'string' ? el.className : '', el.getAttribute('alt') || '', el.getAttribute('src') || '', el.getAttribute('aria-label') || ''].join(' '))
  if (args.collect) {
    if (args.extra) {
      try {
        for (const el of [...document.querySelectorAll(args.extra)].slice(0, 3)) {
          add(el, 'target')
          for (const inner of [...el.querySelectorAll('*')].filter((item) => !item.parentElement.closest('svg')).slice(0, 20)) add(inner, 'target')
        }
      } catch (error) {}
    }
    for (const el of document.querySelectorAll('img, svg, a, [class*="logo" i], [id*="logo" i]')) {
      if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue
      const home = el.closest('a[href="/"], a[rel~="home"]')
      if (logoLike(el) || (home && (el.tagName === 'IMG' || el.tagName.toLowerCase() === 'svg'))) add(el, 'logo')
    }
    for (const el of document.querySelectorAll('body *')) {
      if (reg.els.length >= ${WATCH_LIMIT}) break
      const cs = getComputedStyle(el)
      if (cs.position === 'fixed' || cs.position === 'sticky') {
        add(el, 'fixed')
        for (const inner of [...el.querySelectorAll('img, svg, a, button')].filter((item) => !item.parentElement.closest('svg')).slice(0, 8)) add(inner, 'fixed-part')
      } else if (cs.animationName && cs.animationName !== 'none' && cs.animationTimeline && !/^auto$/.test(cs.animationTimeline)) {
        add(el, 'animated')
      }
    }
  }
  const vw = window.innerWidth
  const vh = window.innerHeight
  const items = reg.els.map((el) => {
    if (!el.isConnected) return null
    const r = el.getBoundingClientRect()
    let o = 1
    let shown = true
    let fixed = false
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const s = getComputedStyle(node)
      if (s.display === 'none') shown = false
      o *= parseFloat(s.opacity)
      if (s.position === 'fixed' || s.position === 'sticky') fixed = true
    }
    if (getComputedStyle(el).visibility !== 'visible') shown = false
    const inView = r.width > 1 && r.height > 1 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw
    const round = (n) => Math.round(n * 10) / 10
    return { x: round(r.left), y: round(r.top), w: round(r.width), h: round(r.height), o: Math.round(o * 100) / 100, v: shown && inView && o > 0.05, inView, f: fixed }
  })
  return { y: Math.round(window.scrollY), vw, vh, items, labels: reg.labels, kinds: reg.kinds }
}`

type RawWatch = { y: number; vw: number; vh: number; items: (WatchItem | null)[]; labels: string[]; kinds: string[] }

async function snapshot(page: Page, extra?: string): Promise<RawWatch> {
  return (await page.evaluate(`(${WATCH_SOURCE})(${JSON.stringify({ collect: true, extra: extra ?? null })})`)) as RawWatch
}

/**
 * How much an element moved or resized between two scroll positions, beyond moving with the page or staying put: the
 * largest amount any of its edges went past that.
 */
export function changeBetween(a: WatchItem, b: WatchItem, scrolled: number): number {
  const outside = (delta: number) => (delta > 0 ? delta : delta < -scrolled ? -scrolled - delta : 0)
  return Math.max(outside(b.y - a.y), outside(b.y + b.h - (a.y + a.h)), Math.abs(b.x - a.x), Math.abs(b.x + b.w - (a.x + a.w)))
}

/** What happened between two states of an element, in a few words. */
function howChanged(a: WatchItem, b: WatchItem): string {
  const size = (item: WatchItem) => `${Math.round(item.w)}×${Math.round(item.h)}`
  if (Math.abs(b.w - a.w) > 2 || Math.abs(b.h - a.h) > 2) return `${b.w * b.h > a.w * a.h ? 'grows' : 'shrinks'} from ${size(a)} to ${size(b)}`
  return `moves by ${Math.round(Math.hypot(b.x - a.x, b.y - a.y))}px`
}

const area = (item: WatchItem) => item.w * item.h

function overlapShare(a: WatchItem, b: WatchItem): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  if (w <= 0 || h <= 0) return 0
  const smaller = Math.min(area(a), area(b))
  return smaller > 0 && w * h > 100 ? (w * h) / smaller : 0
}

const LEAF_KINDS = new Set(['logo', 'fixed-part', 'animated', 'target'])

/** Whether the element at the first index holds the one at the second. */
export type Contains = (outer: number, inner: number) => boolean

/**
 * Elements a page draws over each other: only small parts (logos, links, pictures, animated elements), never a bar over
 * the text under it, and only the outermost of the parts that overlap, not each element inside them again.
 */
function overlapping(items: (WatchItem | null)[], kinds: string[], viewportArea: number, contains: Contains): [number, number][] {
  const pairs: [number, number][] = []
  const candidates = items.flatMap((item, index) => (item?.v && LEAF_KINDS.has(kinds[index]) && area(item) < viewportArea * 0.4 ? [index] : []))
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const [a, b] = [candidates[i], candidates[j]]
      if (contains(a, b) || contains(b, a)) continue
      if (overlapShare(items[a] as WatchItem, items[b] as WatchItem) > 0.3) pairs.push([a, b])
    }
  }
  const covers = (outer: number, inner: number) => outer === inner || contains(outer, inner)
  return pairs.filter(
    ([a, b]) => !pairs.some(([c, d]) => (c !== a || d !== b) && ((covers(c, a) && covers(d, b)) || (covers(c, b) && covers(d, a)))),
  )
}

/**
 * What the frames of a scroll show, in sentences: a part that is gone at one scroll position but there before and after,
 * a fixed part that fades out, no logo at a position between two that have one, and parts that start to overlap.
 * Positions where a part changes at once are found by the caller, which can look between frames.
 */
export function describeFrames(watched: Watched, frames: WatchFrame[], contains: Contains, viewportArea: number): string[] {
  const out: string[] = []
  if (frames.length < 2) return out
  const { labels, kinds } = watched
  const at = (frame: WatchFrame) => `${frame.y}px`
  const logos = labels.flatMap((_, index) => (kinds[index] === 'logo' ? [index] : []))
  if (logos.length > 0) {
    const any = frames.map((frame) => logos.some((index) => frame.items[index]?.v))
    const first = any.indexOf(true)
    const last = any.lastIndexOf(true)
    const gaps = frames.filter((_, index) => index > first && index < last && !any[index])
    if (first !== -1 && gaps.length > 0) {
      out.push(`No logo is visible at scroll ${gaps.map(at).join(', ')} (one is at ${at(frames[first])} and ${at(frames[last])}).`)
    }
  }
  labels.forEach((label, index) => {
    const seen = frames.map((frame) => frame.items[index])
    const shown = seen.map((item) => Boolean(item?.v))
    const first = shown.indexOf(true)
    const last = shown.lastIndexOf(true)
    if (first === -1) return
    const gap = frames.findIndex((_, position) => position > first && position < last && !shown[position])
    if (gap !== -1 && kinds[index] !== 'logo') {
      out.push(`${label} disappears at scroll ${at(frames[gap])} and is back at ${at(frames[last])}.`)
      return
    }
    // A fixed part stays on screen: when it is still placed in view but cannot be seen, it faded out or was hidden.
    const end = seen[seen.length - 1]
    if (first === 0 && last < frames.length - 1 && end?.f && end.inView && kinds[index] !== 'logo') {
      out.push(`${label} stays on screen but is not visible from scroll ${at(frames[last + 1])} on (opacity ${end.o}).`)
    }
  })
  const before = new Set(overlapping(frames[0].items, kinds, viewportArea, contains).map(([a, b]) => `${a}|${b}`))
  const reported = new Set<string>()
  for (const frame of frames.slice(1)) {
    for (const [a, b] of overlapping(frame.items, kinds, viewportArea, contains)) {
      const key = `${a}|${b}`
      if (before.has(key) || reported.has(key)) continue
      reported.add(key)
      out.push(`${labels[a]} overlaps ${labels[b]} at scroll ${at(frame)}.`)
    }
  }
  return out.slice(0, 6)
}

export type ScrollWatch = { findings: string[]; positions: number[] }

/** Positions every so often across a range, for watching rather than for pictures: up to 25. */
export function watchPositions(from: number, to: number, most = 25): number[] {
  const start = Math.max(0, Math.round(Math.min(from, to)))
  const end = Math.round(Math.max(from, to))
  if (end <= start) return [start]
  const step = Math.max(20, (end - start) / (most - 1))
  const out: number[] = []
  for (let y = start; y < end; y += step) out.push(Math.round(y))
  out.push(end)
  return [...new Set(out)]
}

/** Scroll an open page through the positions and say what happens to the parts that stay on screen or move with the scroll. */
// The jumps found the last time a page was watched, with the frames they were found between. The search for a jump
// scrolls back and forth many times; when the frames are the same as last time, its answer is the same too.
const lastJumps = new Map<string, { frames: string; jumps: string[] }>()
const MAX_REMEMBERED = 64

/** Watch a page while it is scrolled through the positions. key names the page, so a search for jumps is not repeated when nothing in the frames changed. */
export async function watchScroll(page: Page, positions: number[], extra?: string, key?: string): Promise<ScrollWatch> {
  const height = Number(await page.evaluate('document.documentElement.scrollHeight - window.innerHeight'))
  const reachable = [...new Set(positions.map((y) => Math.max(0, Math.min(y, Math.max(0, height)))))]
  const frames: WatchFrame[] = []
  let raw: RawWatch | undefined
  for (const y of reachable) {
    await scrollTo(page, y)
    raw = await snapshot(page, extra)
    frames.push({ y: raw.y, items: raw.items })
  }
  if (!raw || frames.length < 2) return { findings: [], positions: reachable }
  const watched = { labels: raw.labels, kinds: raw.kinds }
  const findings = describeFrames(watched, frames, await containment(page), raw.vw * raw.vh)
  const seen = JSON.stringify([watched, frames])
  const remembered = key ? lastJumps.get(key) : undefined
  const jumps = remembered && remembered.frames === seen ? remembered.jumps : await findJumps(page, watched, frames)
  if (key) {
    lastJumps.delete(key)
    lastJumps.set(key, { frames: seen, jumps })
    if (lastJumps.size > MAX_REMEMBERED) lastJumps.delete(lastJumps.keys().next().value as string)
  }
  findings.push(...jumps)
  await scrollTo(page, 0)
  return { findings: findings.slice(0, 8), positions: reachable }
}

const JUMP = 16

/** Between two frames where a part moved or resized a lot, look closer: a change that happens within a few px of scroll is a jump. */
async function findJumps(page: Page, watched: Watched, frames: WatchFrame[]): Promise<string[]> {
  const suspects: { index: number; from: number; to: number }[] = []
  for (let k = 0; k + 1 < frames.length && suspects.length < 4; k += 1) {
    const [a, b] = [frames[k], frames[k + 1]]
    watched.labels.forEach((_, index) => {
      const [p, q] = [a.items[index], b.items[index]]
      if (!p?.v || !q?.v || suspects.length >= 4 || suspects.some((item) => item.index === index)) return
      if (changeBetween(p, q, b.y - a.y) > JUMP * 1.5) suspects.push({ index, from: k, to: k + 1 })
    })
  }
  const out: string[] = []
  for (const suspect of suspects) {
    let [y0, y1] = [frames[suspect.from].y, frames[suspect.to].y]
    let [p, q] = [frames[suspect.from].items[suspect.index] as WatchItem, frames[suspect.to].items[suspect.index] as WatchItem]
    let smooth = false
    for (let round = 0; round < 7 && y1 - y0 > 4; round += 1) {
      const mid = Math.round((y0 + y1) / 2)
      await scrollTo(page, mid)
      const middle = (await snapshot(page)).items[suspect.index]
      if (!middle?.v) break
      const left = changeBetween(p, middle, mid - y0)
      const right = changeBetween(middle, q, y1 - mid)
      if (Math.max(left, right) < JUMP / 2) {
        smooth = true
        break
      }
      if (left >= right) [y1, q] = [mid, middle]
      else [y0, p] = [mid, middle]
    }
    const size = changeBetween(p, q, y1 - y0)
    if (!smooth && y1 - y0 <= 8 && size >= JUMP) {
      out.push(`${watched.labels[suspect.index]} ${howChanged(p, q)} at once between scroll ${y0}px and ${y1}px, not gradually.`)
    }
  }
  return out
}

/**
 * What putting the page into a state (an element hovered or focused) changes: parts that appear, disappear, move or grow,
 * reach past the edge, or overlap. A change an element shares with the element around it is told once, for the outer one.
 */
export function describeStateChange(watched: Watched, rest: WatchFrame, after: WatchFrame, viewport: { width: number; height: number }, contains: Contains): string[] {
  const found: { index: number; kind: string; text: string }[] = []
  const size = (item: WatchItem) => `${Math.round(item.w)}×${Math.round(item.h)}`
  watched.labels.forEach((label, index) => {
    const [a, b] = [rest.items[index], after.items[index]]
    // An element first found in the second snapshot has nothing to compare with.
    if (!b || a === undefined) return
    if (!a?.v && b.v) {
      const edge = b.x + b.w > viewport.width + 1 ? `, and reaches past the right edge (to ${Math.round(b.x + b.w)}px of ${viewport.width}px)` : b.x < -1 ? ', and starts left of the screen' : ''
      found.push({ index, kind: 'appears', text: `${label} appears at x ${Math.round(b.x)}, y ${Math.round(b.y)}, ${size(b)}${edge}.` })
    } else if (a?.v && !b.v) found.push({ index, kind: 'disappears', text: `${label} disappears.` })
    else if (a?.v && b.v) {
      const moved = Math.hypot(b.x - a.x, b.y - a.y)
      const grown = Math.abs(b.w - a.w) + Math.abs(b.h - a.h)
      if (grown > 1) found.push({ index, kind: 'size', text: `${label} changes size from ${size(a)} to ${size(b)}.` })
      else if (moved > 1) found.push({ index, kind: 'moves', text: `${label} moves by ${Math.round(moved * 10) / 10}px.` })
      if (Math.abs(b.o - a.o) > 0.1) found.push({ index, kind: 'opacity', text: `${label} changes opacity from ${a.o} to ${b.o}.` })
    }
  })
  const out = found
    .filter((item) => !found.some((other) => other.kind === item.kind && other.index !== item.index && contains(other.index, item.index)))
    .map((item) => item.text)
  const before = new Set(overlapping(rest.items, watched.kinds, viewport.width * viewport.height, contains).map(([a, b]) => `${a}|${b}`))
  for (const [a, b] of overlapping(after.items, watched.kinds, viewport.width * viewport.height, contains)) {
    if (!before.has(`${a}|${b}`)) out.push(`${watched.labels[a]} overlaps ${watched.labels[b]}.`)
  }
  return out.length > 8 ? [...out.slice(0, 8), `… and ${out.length - 8} more changes.`] : out
}

async function containment(page: Page): Promise<Contains> {
  const matrix = (await page.evaluate(
    `(() => { const els = window.__draftpunkWatch.els; return els.map((a) => els.map((b) => a !== b && a.contains(b))) })()`,
  )) as boolean[][]
  return (outer, inner) => Boolean(matrix[outer]?.[inner])
}

/** Put an open page into a hover or focus state and say what changes against the page at rest. */
export async function watchState(page: Page, state: PageState): Promise<{ findings: string[]; problem: string | null }> {
  const target = state.hover ?? state.focus
  await applyState(page, { ...state, hover: undefined, focus: undefined })
  const hidden = await revealTarget(page, state)
  if (hidden) return { findings: [], problem: hidden }
  const rest = await snapshot(page, target)
  const problem = await enterState(page, state)
  if (problem) return { findings: [], problem }
  const after = await snapshot(page, target)
  const contains = await containment(page)
  const viewport = { width: after.vw, height: after.vh }
  return {
    findings: describeStateChange({ labels: after.labels, kinds: after.kinds }, { y: rest.y, items: rest.items }, { y: after.y, items: after.items }, viewport, contains),
    problem: null,
  }
}
