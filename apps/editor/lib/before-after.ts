import sharp from 'sharp'
import { checkKey, checkStates, checkWidths, describeResults, runDoneChecks, type CheckResult, type DoneCheck } from './done-checks'
import { applyState, openPreview, stateLabel, statePicture, type PageState, type ViewportName } from './page-states'

// Pictures of the pages a reply's design changes reach, taken before its first design write and after each one, so the
// harness knows whether anything changed visibly. They are compared here and never shown to the model.

// A pixel whose channel moves by more than STRONG has changed. One that moves by FAINT or more has changed only when most
// of its block of BLOCK×BLOCK pixels changed too: a small recolouring (#cf4545 to #d65050 moves the channels by 7, 11
// and 11) fills its area, while antialiasing and font rendering touch scattered pixels along edges.
const STRONG = 24
const FAINT = 4
const BLOCK = 8
const DENSE = 0.75

export type ShotKey = { path: string; viewport: ViewportName; state: PageState }
type Picture = { width: number; height: number; data: Buffer }

export const shotId = (key: ShotKey) => `${key.path}|${key.viewport}|${JSON.stringify(key.state)}`

export async function decode(png: Buffer): Promise<Picture> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data }
}

export type Difference = { share: number; box: { x0: number; y0: number; x1: number; y1: number } | null; sizeChange?: string }

/**
 * How much of two pictures differs: the share of pixels that changed, and where. A channel off by more than a little
 * counts on its own; a faint change counts where it covers most of its block, as a uniform recolouring does. Pixels in
 * the mask (parts that change by themselves, such as a slideshow) are left out.
 */
export function compare(a: Picture, b: Picture, mask?: Picture): Difference {
  const width = Math.min(a.width, b.width)
  const height = Math.min(a.height, b.height)
  const delta = (p: Picture, q: Picture, x: number, y: number) => {
    const i = (y * p.width + x) * 3
    const j = (y * q.width + x) * 3
    return Math.max(Math.abs(p.data[i] - q.data[j]), Math.abs(p.data[i + 1] - q.data[j + 1]), Math.abs(p.data[i + 2] - q.data[j + 2]))
  }
  // Per pixel: 0 the same, 1 a faint change, 2 a clear change, 3 left out by the mask.
  const level = new Uint8Array(width * height)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (mask && x < mask.width && y < mask.height && delta(b, mask, x, y) >= FAINT) level[y * width + x] = 3
      else {
        const moved = delta(a, b, x, y)
        level[y * width + x] = moved > STRONG ? 2 : moved >= FAINT ? 1 : 0
      }
    }
  }
  let changed = 0
  let counted = 0
  let [x0, y0, x1, y1] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, -1, -1]
  for (let by = 0; by < height; by += BLOCK) {
    for (let bx = 0; bx < width; bx += BLOCK) {
      let eligible = 0
      let moved = 0
      for (let y = by; y < Math.min(by + BLOCK, height); y += 1) {
        for (let x = bx; x < Math.min(bx + BLOCK, width); x += 1) {
          const value = level[y * width + x]
          if (value === 3) continue
          eligible += 1
          if (value > 0) moved += 1
        }
      }
      counted += eligible
      const dense = eligible > 0 && moved >= DENSE * eligible
      for (let y = by; y < Math.min(by + BLOCK, height); y += 1) {
        for (let x = bx; x < Math.min(bx + BLOCK, width); x += 1) {
          const value = level[y * width + x]
          if (value !== 2 && !(value === 1 && dense)) continue
          changed += 1
          if (x < x0) x0 = x
          if (y < y0) y0 = y
          if (x > x1) x1 = x
          if (y > y1) y1 = y
        }
      }
    }
  }
  const sizeChange = a.width !== b.width || a.height !== b.height ? `the page went from ${a.height}px to ${b.height}px tall` : undefined
  return { share: changed / Math.max(1, counted), box: changed > 0 ? { x0, y0, x1, y1 } : null, sizeChange }
}

/** Pictures of an address at a width in several states, one page load per address, width and motion setting. */
export async function capture(root: string, keys: ShotKey[]): Promise<Map<string, Buffer | null>> {
  const groups = new Map<string, ShotKey[]>()
  for (const key of keys) {
    const group = `${key.path}|${key.viewport}|${key.state.reducedMotion ? 1 : 0}`
    groups.set(group, [...(groups.get(group) ?? []), key])
  }
  const out = new Map<string, Buffer | null>()
  await Promise.all(
    [...groups.values()].map(async (group) => {
      const { path, viewport, state } = group[0]
      const preview = await openPreview(root, path, viewport, { reducedMotion: state.reducedMotion })
      try {
        for (const key of group) {
          const problem = await applyState(preview.page, key.state)
          if (problem) {
            out.set(shotId(key), null)
            continue
          }
          out.set(shotId(key), await statePicture(preview.page, key.viewport, key.state))
        }
      } finally {
        await preview.close()
      }
    }),
  )
  return out
}

/** The pictures a check needs: its page at its widths, in its state, or at the start, middle and end of its scroll range. */
export function checkShots(check: DoneCheck, path: string): ShotKey[] {
  const states = checkStates(check)
  const picked = states.length > 2 ? [states[0], states[Math.floor(states.length / 2)], states[states.length - 1]] : states
  return checkWidths(check).flatMap((viewport) => picked.map((state) => ({ path, viewport, state })))
}

/**
 * The latest comparison of a reply: blocking when the change is not done, because nothing changed visibly (unchanged)
 * or a done check fails (failing: what each failing check was for). A change meant to look the same fails like a done
 * check when it changed visibly: failing then names SAME_LOOK. The turn summary reads it too.
 */
export type GateResult = { id: number; blocking: boolean; report: string; unchanged: boolean; failing: string[] }

/** What a design write means to do to the look: change it (the default), or keep it the same, as a tidy-up does. */
export type Look = 'changed' | 'same'

/** The failing "check" of a change that was meant to look the same and did not. */
export const SAME_LOOK = 'the look stays the same'

type Shot = { key: ShotKey; png: Buffer | null }

const width = (viewport: ViewportName) => (viewport === 'mobile' ? 'phone' : 'desktop')

// The words a person reads are plain: what they will see, not how it was measured.
const PLAIN = 'tell the person in plain words what they will see that is wrong, without measurements, percentages, coordinates, selectors or file names'

/** What the agent is told when the change is not done. */
function notDone(unchanged: boolean, sameBroken: boolean): string {
  const fix = sameBroken ? 'undo or fix what changed' : 'fix it'
  const meant = unchanged ? ' If no visible change was meant (a tidy-up), say so, and give such an edit look "same" next time.' : ''
  return `So the change is not done: do not say it is. Look again (preview_page in the state that matters, measure, check_page) and ${fix}, or ${PLAIN}.${meant}`
}

/**
 * What the harness knows about this reply's design changes: the pictures from before the first write, the done checks
 * given so far, and the latest comparison. A reply whose latest comparison shows no visible change or a failing check
 * may not claim the change is done.
 */
export class ReplyGate {
  private before = new Map<string, Shot>()
  private checks = new Map<string, { check: DoneCheck; path: string }>()
  private runs = 0
  /** Whether a write of this reply was meant to change the look: after one, the pictures from before the reply no longer show how a later tidy-up must look. */
  private lookChanged = false
  /** What the writes since the latest comparison mean: same only when every one of them keeps the look. */
  private pending: Look | null = null
  /** For a change meant to look the same after one that changed the look: the pictures taken just before it. */
  private sameBefore: Map<string, Shot> | null = null
  latest?: GateResult
  /** The comparison the agent was already held back for, so it is told once. */
  heldFor = 0

  /** Whether a picture at rest of this address and width is wanted after a write: one the audit can take on its way. */
  wants(path: string, viewport: ViewportName): boolean {
    return this.before.has(shotId({ path, viewport, state: {} }))
  }

  /** Whether pictures from before this reply's first design change were taken. */
  get started(): boolean {
    return this.before.size > 0
  }

  /**
   * Before a write: remember its checks, and take the pictures that are not taken yet. A failing browser takes none.
   * look same compares with the pictures from before the reply while every write of it kept the look, and otherwise
   * with pictures taken just before this write.
   */
  async prepare(root: string, pages: string[], checks: DoneCheck[], pathOf: (page?: string) => string, look: Look = 'changed'): Promise<string | null> {
    const keys: ShotKey[] = pages.flatMap((path) => (['mobile', 'desktop'] as const).map((viewport) => ({ path, viewport, state: {} })))
    for (const check of checks) {
      let path: string
      try {
        path = pathOf(check.page)
      } catch {
        continue
      }
      this.checks.set(checkKey(check), { check, path })
      keys.push(...checkShots(check, path))
    }
    this.pending = this.pending === 'changed' || look === 'changed' ? 'changed' : 'same'
    const own = look === 'same' && this.lookChanged ? (this.sameBefore ??= new Map()) : null
    if (look === 'changed') this.lookChanged = true
    const fresh = keys.filter((key) => !this.before.has(shotId(key)) || (own && !own.has(shotId(key))))
    if (fresh.length === 0) return null
    try {
      const shots = await capture(root, fresh)
      for (const key of fresh) {
        const shot = { key, png: shots.get(shotId(key)) ?? null }
        if (!this.before.has(shotId(key))) this.before.set(shotId(key), shot)
        own?.set(shotId(key), shot)
      }
      return null
    } catch (error) {
      return `(The pictures before the change could not be taken: ${error instanceof Error ? error.message.split('\n')[0] : 'unknown error'}.)`
    }
  }

  /**
   * After a write: compare every picture with its before, run every check of the reply, and say whether it may be called
   * done. pictures are the ones the audits take on their way; the checks do not wait for them.
   */
  async review(root: string, pictures: Promise<Map<string, Buffer>> = Promise.resolve(new Map())): Promise<GateResult | null> {
    if (this.before.size === 0 && this.checks.size === 0) return null
    const same = this.pending === 'same'
    const base = same && this.sameBefore ? this.sameBefore : this.before
    this.pending = null
    this.sameBefore = null
    const keys = [...base.values()].filter((item) => item.png).map((item) => item.key)
    const [shots, results] = await Promise.all([
      pictures
        .then(async (ready) => new Map([...ready, ...(await capture(root, keys.filter((key) => !ready.has(shotId(key)))))]))
        .catch(() => null),
      runDoneChecks(
        root,
        [...this.checks.values()].map((item) => ({ ...item.check, page: item.path })),
        (page) => page as string,
      ).catch(() => null),
    ])
    const lines: string[] = []
    let blocking = false
    let unchanged = false
    const failing: string[] = []
    if (shots) {
      const changed: string[] = []
      const unchangedPages: string[] = []
      for (const key of keys) {
        const after = shots.get(shotId(key))
        const before = base.get(shotId(key))?.png
        if (!after || !before) continue
        const old = await decode(before)
        let diff = compare(old, await decode(after))
        if (diff.share > 0 && !diff.sizeChange) {
          // Look once more. A busy browser may catch a picture or a transition half done: when the second look matches
          // the first, nothing changed. Otherwise what differs between the two looks changes by itself and is left out.
          const again = await capture(root, [key]).then((shot) => shot.get(shotId(key)) ?? null).catch(() => null)
          if (again) {
            const second = await decode(again)
            const plain = compare(old, second)
            diff = plain.share === 0 && !plain.sizeChange ? plain : compare(old, second, await decode(after))
          }
        }
        const where = `${key.path} at ${width(key.viewport)}, ${stateLabel(key.state)}`
        if (diff.share === 0 && !diff.sizeChange) unchangedPages.push(where)
        else {
          const box = diff.box ? `, in x ${diff.box.x0}–${diff.box.x1}, y ${diff.box.y0}–${diff.box.y1}` : ''
          const share = diff.share > 0 && diff.share < 0.001 ? 'under 0.1%' : `${Math.round(diff.share * 1000) / 10}%`
          changed.push(`${where} (${share} of the picture${box}${diff.sizeChange ? `; ${diff.sizeChange}` : ''})`)
        }
      }
      if (same && changed.length === 0 && unchangedPages.length > 0) {
        lines.push(`Before and after: nothing changed visibly on ${unchangedPages.join('; ')}, as this change meant.`)
      } else if (same && changed.length > 0) {
        blocking = true
        failing.push(SAME_LOOK)
        lines.push(`This change was meant to look the same, but it changed visibly on ${changed.join('; ')}.${unchangedPages.length > 0 ? ` No visible change on ${unchangedPages.join('; ')}.` : ''}`)
      } else if (changed.length === 0 && unchangedPages.length > 0) {
        blocking = true
        unchanged = true
        lines.push(`Before and after: nothing changed visibly on ${unchangedPages.join('; ')}.`)
      } else if (changed.length > 0) {
        lines.push(`Before and after, since this reply's first design change: changed on ${changed.join('; ')}.${unchangedPages.length > 0 ? ` No visible change on ${unchangedPages.join('; ')}.` : ''}`)
      }
    } else lines.push('(The pictures after the change could not be taken.)')
    if (results && results.length > 0) {
      lines.push(`Done checks:\n- ${describeResults(results).join('\n- ')}`)
      failing.push(...results.filter((result: CheckResult) => result.ok === false).map((result: CheckResult) => result.check.what))
      if (failing.length > 0) blocking = true
    } else if (!results && this.checks.size > 0) lines.push('(The done checks could not be run.)')
    if (blocking) lines.push(notDone(unchanged, failing.includes(SAME_LOOK)))
    this.runs += 1
    this.latest = { id: this.runs, blocking, report: lines.join('\n'), unchanged, failing }
    return this.latest
  }

  /** The latest report, when it says the change is not done and the agent has not yet been held back for it. */
  pendingHold(): GateResult | null {
    return this.latest?.blocking && this.heldFor !== this.latest.id ? this.latest : null
  }
}
