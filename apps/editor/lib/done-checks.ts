import { z } from 'zod'
import { centreOffset, gapBetween, inside, measurePage, px, type Box, type Measured } from './measure'
import { applyState, missingPage, openPreview, type PageState, type ViewportName } from './page-states'
import { watchPositions } from './state-watch'

// A done check: something about the page that must be true once a design change is made, stated before the change
// (with the edit) and tested after it with the measuring tool, at a width and in a state.

const EDGES = ['width', 'height', 'top', 'bottom', 'left', 'right', 'centre_x', 'centre_y', 'baseline'] as const
type Edge = (typeof EDGES)[number]

export const doneCheckSchema = z.object({
  what: z.string().describe('Required. What must be true, in a few words: "the menu is centred vertically in the header".'),
  selector: z.string().describe('Required. CSS selector of the element the check is about.'),
  page: z.string().optional().describe('Optional. Page slug or address. Default: the first page the scope reaches.'),
  width: z.enum(['phone', 'mobile', 'desktop', 'both']).optional().describe('Optional. phone (375px), desktop (1280px) or both. Default both.'),
  scroll: z.number().min(0).optional().describe('Optional. Scroll position in px.'),
  scroll_to: z.number().min(0).optional().describe('Optional. With scroll: the check must hold at every position of this range.'),
  open: z.string().optional().describe('Optional. "menu" to open the site\'s menu first, as a visitor does, or a selector of what to click to open something.'),
  hover: z.string().optional().describe('Optional. Selector to hover first.'),
  focus: z.string().optional().describe('Optional. Selector to focus first.'),
  reduced_motion: z.boolean().optional(),
  centred_in: z.string().optional().describe('Check: the element is centred in this element, along axis.'),
  axis: z.enum(['vertical', 'horizontal', 'both']).optional().describe('With centred_in. Default both.'),
  same: z.enum(EDGES).optional().describe('Check: this measure is the same as for the element in as: width, height, top, bottom, left, right, centre_x, centre_y or baseline.'),
  as: z.string().optional().describe('With same: the other element.'),
  style: z.string().optional().describe('Check: this computed style, such as transform or color, is (or is not) a value.'),
  is: z.union([z.string(), z.number()]).optional().describe('With style: the value it must have. With gap_to: the gap in px.'),
  not: z.string().optional().describe('With style: a value it must not have, such as none.'),
  visible: z.boolean().optional().describe('Check: true when some match must be visible in the window, false when none may be.'),
  inside: z.string().optional().describe('Check: the element stays inside this element.'),
  gap_to: z.string().optional().describe('Check: the gap to this element is the px in is.'),
  within: z.number().min(0).optional().describe('Optional. Tolerance in px. Default 1 (0.5 for inside; 0.01 for a style that is a plain number, such as opacity).'),
})

export type DoneCheck = z.infer<typeof doneCheckSchema>

export const doneChecksField = z
  .array(doneCheckSchema)
  .max(3)
  .optional()
  .describe(
    'One to three done checks for a change to how the site looks, written before the change: what must be true afterwards, at a width and in a state. Each has what, selector, and one check: centred_in (with axis), same with as, style with is or not, visible, inside, or gap_to with is. Example: {"what":"menu centred vertically in the header","selector":"header nav","width":"desktop","centred_in":"header","axis":"vertical","within":0.5}. The harness runs them after the change and tells you which hold.',
  )

export const lookField = z
  .enum(['changed', 'same'])
  .optional()
  .describe(
    'Optional. "same" when no page may look different afterwards: a tidy-up, refactor or cleanup the person asked for, such as merging repeated rules, moving a rule to its layout, or removing unused code. Then "nothing changed visibly" means it worked, and any visible difference is reported as a failure to fix. Default "changed".',
  )

/** What is wrong with the form of a check, so the edit can be refused before anything is written. */
export function doneCheckProblem(check: DoneCheck): string | null {
  const kinds = [
    check.centred_in ? 'centred_in' : '',
    check.same ? 'same' : '',
    check.style ? 'style' : '',
    check.visible !== undefined ? 'visible' : '',
    check.inside ? 'inside' : '',
    check.gap_to ? 'gap_to' : '',
  ].filter(Boolean)
  const name = `Done check "${check.what}"`
  if (!check.selector?.trim()) return `${name} has no selector.`
  if (kinds.length === 0) return `${name} says nothing to test: give one of centred_in, same with as, style with is or not, visible, inside, or gap_to with is.`
  if (kinds.length > 1) return `${name} has more than one check (${kinds.join(', ')}). Write one check each.`
  if (check.same && !check.as) return `${name} has same without as.`
  if (check.style && check.is === undefined && check.not === undefined) return `${name} has style without is or not.`
  if (check.gap_to && (check.is === undefined || Number.isNaN(Number(check.is)))) return `${name} has gap_to without a number in is.`
  return null
}

export function checkWidths(check: DoneCheck): ViewportName[] {
  return check.width === 'phone' || check.width === 'mobile' ? ['mobile'] : check.width === 'desktop' ? ['desktop'] : ['mobile', 'desktop']
}

/** The states a check is tested in: one, or every so often across its scroll range. */
export function checkStates(check: DoneCheck): PageState[] {
  const base: PageState = {
    ...(check.open?.trim() ? { open: check.open.trim() } : {}),
    ...(check.hover ? { hover: check.hover } : {}),
    ...(check.focus ? { focus: check.focus } : {}),
    ...(check.reduced_motion ? { reducedMotion: true } : {}),
  }
  if (check.scroll_to !== undefined && check.scroll_to !== (check.scroll ?? 0)) {
    return watchPositions(check.scroll ?? 0, check.scroll_to, 13).map((scroll) => ({ ...base, scroll }))
  }
  return [{ ...base, ...(check.scroll ? { scroll: check.scroll } : {}) }]
}

const edgeOf = (item: Measured, edge: Edge): number | null => {
  const box = item.box as Box
  switch (edge) {
    case 'width':
      return box.w
    case 'height':
      return box.h
    case 'top':
      return box.y
    case 'bottom':
      return box.y + box.h
    case 'left':
      return box.x
    case 'right':
      return box.x + box.w
    case 'centre_x':
      return box.x + box.w / 2
    case 'centre_y':
      return box.y + box.h / 2
    case 'baseline':
      return item.baseline ?? null
  }
}

export type Verdict = { ok: boolean | null; detail: string }

/** How far a plain number, such as an opacity, may be off when a check names no tolerance. */
const UNITLESS_TOLERANCE = 0.01

/** Test one check against what was measured: the element first, then the other one the check names. */
export function judge(check: DoneCheck, items: Measured[], normalized: Record<string, string> = {}): Verdict {
  const [a, b] = items
  const missing = items.find((item) => item.error || item.count === 0 || !item.box)
  if (check.visible !== undefined) {
    if (a.error) return { ok: null, detail: `${a.selector} is ${a.error}` }
    const seen = Boolean(a.box && a.visible)
    return { ok: seen === check.visible, detail: a.count === 0 ? 'nothing matches' : seen ? 'visible' : 'not visible' }
  }
  if (missing) return { ok: null, detail: missing.error ? `${missing.selector} is ${missing.error}` : `nothing matches ${missing.selector}` }
  const tolerance = check.within ?? (check.inside ? 0.5 : 1)
  if (check.centred_in) {
    const axes = check.axis === 'vertical' || check.axis === 'horizontal' ? [check.axis] : (['vertical', 'horizontal'] as const)
    const offs = axes.map((axis) => ({ axis, off: centreOffset(a.box as Box, b.box as Box, axis) }))
    const words = offs.map(({ axis, off }) =>
      Math.abs(off) <= tolerance
        ? `${axis}ly ${px(Math.abs(off))} off`
        : axis === 'vertical'
          ? `${px(Math.abs(off))} ${off > 0 ? 'below' : 'above'} the vertical centre`
          : `${px(Math.abs(off))} ${off > 0 ? 'right' : 'left'} of the horizontal centre`,
    )
    return { ok: offs.every(({ off }) => Math.abs(off) <= tolerance), detail: words.join(', ') }
  }
  if (check.same) {
    const [p, q] = [edgeOf(a, check.same), edgeOf(b, check.same)]
    if (p === null || q === null) return { ok: null, detail: 'no text baseline to compare' }
    return { ok: Math.abs(p - q) <= tolerance, detail: `${check.same} ${px(p)} against ${px(q)}` }
  }
  if (check.style) {
    const value = (a.styles?.[check.style] ?? '').trim()
    const norm = (raw: string | number) => {
      const text = String(raw).trim()
      return (normalized[text] ?? text).replace(/\s+/g, ' ').toLowerCase()
    }
    const same = (raw: string | number) => {
      const asked = String(raw).trim()
      if (typeof raw === 'number' || /^-?\d+(\.\d+)?(px)?$/.test(asked)) {
        const n = Number.parseFloat(asked)
        if (/^-?\d+(\.\d+)?px$/.test(value)) return Math.abs(Number.parseFloat(value) - n) <= tolerance
        // A plain number (opacity, z-index, font-weight) is compared as one, with a tolerance of its own: 1px would make opacity 0 the same as 1.
        if (/^-?\d+(\.\d+)?$/.test(value) && !asked.endsWith('px')) return Math.abs(Number.parseFloat(value) - n) <= (check.within ?? UNITLESS_TOLERANCE)
        return false
      }
      return value.replace(/\s+/g, ' ').toLowerCase() === norm(raw)
    }
    const ok = (check.is === undefined || same(check.is)) && (check.not === undefined || !same(check.not))
    return { ok, detail: `${check.style} is ${value || '(none)'}` }
  }
  if (check.inside) {
    const ok = inside(a.box as Box, b.box as Box, tolerance)
    return { ok, detail: ok ? 'inside' : 'reaches outside' }
  }
  if (check.gap_to) {
    const gap = gapBetween(a.box as Box, b.box as Box)
    if (!gap) return { ok: false, detail: 'they overlap' }
    return { ok: Math.abs(gap.gap - Number(check.is)) <= tolerance, detail: `gap ${px(gap.gap)}` }
  }
  return { ok: null, detail: 'nothing to test' }
}

function measuredSelectors(check: DoneCheck): string[] {
  const other = check.centred_in ?? check.as ?? check.inside ?? check.gap_to
  return other && check.visible === undefined && !check.style ? [check.selector, other] : [check.selector]
}

export type CheckResult = { check: DoneCheck; ok: boolean | null; detail: string }

/** Run checks on the generated site. pageFor turns a check's page (or none) into an address. Never throws for one check. */
export async function runDoneChecks(root: string, checks: DoneCheck[], pageFor: (page?: string) => string): Promise<CheckResult[]> {
  return Promise.all(
    checks.map(async (check): Promise<CheckResult> => {
      const parts: string[] = []
      let ok: boolean | null = true
      let urlPath = ''
      try {
        urlPath = pageFor(check.page)
      } catch (error) {
        return { check, ok: null, detail: error instanceof Error ? error.message : 'unknown page' }
      }
      const missing = missingPage(root, urlPath)
      if (missing) return { check, ok: null, detail: missing }
      for (const viewport of checkWidths(check)) {
        const states = checkStates(check)
        const preview = await openPreview(root, urlPath, viewport, { reducedMotion: check.reduced_motion })
        try {
          let verdict: Verdict = { ok: true, detail: '' }
          let where = ''
          for (const state of states) {
            const problem = await applyState(preview.page, state)
            if (problem) {
              verdict = { ok: null, detail: problem }
              break
            }
            const colors = [check.is, check.not].filter((value): value is string => typeof value === 'string')
            const measured = await measurePage(preview.page, measuredSelectors(check), check.style ? [check.style] : [], colors)
            verdict = judge(check, measured.items, measured.normalized)
            where = states.length > 1 ? ` at scroll ${state.scroll ?? 0}px` : ''
            if (verdict.ok !== true) break
          }
          const label = viewport === 'mobile' ? 'phone' : 'desktop'
          parts.push(`${label}: ${verdict.detail}${verdict.ok === true && states.length > 1 ? ` across scroll ${states[0].scroll ?? 0}–${states[states.length - 1].scroll ?? 0}px` : where}`)
          if (verdict.ok === false) ok = false
          else if (verdict.ok === null && ok !== false) ok = null
        } finally {
          await preview.close()
        }
      }
      return { check, ok, detail: `${urlPath}, ${parts.join('; ')}` }
    }),
  )
}

export function describeResults(results: CheckResult[]): string[] {
  return results.map((result) => `${result.ok === true ? 'holds' : result.ok === false ? 'FAILS' : 'could not test'}: ${result.check.what} (${result.detail})`)
}

/** The same check given twice in one reply counts once. */
export function checkKey(check: DoneCheck): string {
  return JSON.stringify(Object.entries(check).filter(([key, value]) => key !== 'what' && value !== undefined).sort())
}
