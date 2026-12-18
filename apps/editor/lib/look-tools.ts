import type { ToolSet } from 'ai'
import { z } from 'zod'
import { slotExpectations } from '@schlor/generator'
import { browserConfigured } from './browser'
import { describeMeasurement, MAX_SELECTORS, MAX_STYLES, measurePage } from './measure'
import { auditPage, DEFAULT_WATCH, pagePath } from './page-audit'
import type { Page } from 'playwright-core'
import { applyState, frameStrip, MAX_FRAMES, missingPage, openPreview, stateFields, stateLabel, statesOf, VIEWPORTS, widthLabel, type ViewportName } from './page-states'
import { screenshotMarker, type ScreenshotStore } from './screenshots'
import { defineTool, fail } from './tool-kit'

// The tools that look at the draft in a browser: check_page (what is wrong, in words), preview_page (a picture, or a
// strip of frames across a scroll), and measure (boxes, baselines, styles and how elements relate, in px).

const pageFields = {
  page: z.string().describe('Required. A page slug such as home, or an address such as /kalender/.'),
  lang: z.string().optional().describe('Optional. Language id. Default is the first language.'),
}

/** The address of a page to look at; a tool fails when the draft has no page there, instead of looking at "Not found". */
function lookAddress(root: string, page: string, lang?: string): string {
  const urlPath = pagePath(root, page, lang)
  const missing = missingPage(root, urlPath)
  if (missing) fail(missing)
  return urlPath
}

/**
 * The findings of a look split into the ones not told yet this turn and the ones told before. seen holds what the turn's
 * checks already said (page, width and finding), so a problem the page had all along is told once, not with every picture.
 */
function splitSeen(seen: Set<string> | undefined, path: string, viewport: ViewportName, findings: string[]): { fresh: string[]; told: string[] } {
  if (!seen) return { fresh: findings, told: [] }
  const fresh: string[] = []
  const told: string[] = []
  for (const finding of findings) {
    const key = `${path}|${viewport}|${finding}`
    if (seen.has(key)) told.push(finding)
    else {
      seen.add(key)
      fresh.push(finding)
    }
  }
  return { fresh, told }
}

// Room kept above a part that is shown, for a header that stays on screen.
const SHOW_MARGIN = 96

/** The scroll positions that show the first match of a selector whole: one, centred, when it fits the window, else frames down it. */
export async function partPositions(page: Page, selector: string, height: number): Promise<number[] | string> {
  const box = (await page
    .evaluate(
      `(() => {
        let el
        try { el = document.querySelector(${JSON.stringify(selector)}) } catch { return 'invalid' }
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { top: r.top + window.scrollY, height: r.height, max: document.documentElement.scrollHeight - window.innerHeight }
      })()`,
    )
    .catch(() => 'invalid')) as { top: number; height: number; max: number } | null | 'invalid'
  if (box === 'invalid') return `${selector} is not a valid CSS selector.`
  if (!box) return `Nothing on the page matches ${selector}.`
  const clamp = (y: number) => Math.round(Math.max(0, Math.min(y, Math.max(0, box.max))))
  if (box.height <= height - SHOW_MARGIN) return [clamp(box.top - Math.max(SHOW_MARGIN, (height - box.height) / 2))]
  const step = height - SHOW_MARGIN - 40
  const out: number[] = []
  for (let y = box.top - SHOW_MARGIN; out.length < MAX_FRAMES; y += step) {
    out.push(clamp(y))
    if (y + height >= box.top + box.height) break
  }
  return [...new Set(out)]
}

const shortly = (finding: string) => (finding.length > 80 ? `${finding.slice(0, 77)}…` : finding)

const widths = (viewport?: string): ViewportName[] => (viewport === 'mobile' ? ['mobile'] : viewport === 'desktop' ? ['desktop'] : ['mobile', 'desktop'])

export function lookTools(root: string, options: { screenshots: ScreenshotStore; vision?: boolean; seen?: Set<string> }): ToolSet {
  if (!browserConfigured()) return {}
  const { screenshots, seen } = options
  return {
    check_page: defineTool('check_page', {
      description:
        'Open a page of the draft in a browser and list what is wrong with how it looks: text that is hard to read, a page that scrolls sideways, pictures that did not load, words that are not visible, an invisible page, script errors, and while scrolling the first screens: a part that disappears, overlaps another or jumps. Give scroll and scroll_to to watch another range, open ("menu") to check the menu opened as a visitor opens it, hover or focus to see what an element does under the pointer or the keyboard (what appears, moves, grows, reaches past the edge), reduced_motion to look as a visitor who asked for less motion. Checks phone width (375px) and desktop width (1280px) unless you choose one. page is a slug such as home, or an address such as /kalender/.',
      input: z.object({
        ...pageFields,
        viewport: z.enum(['mobile', 'desktop', 'both']).optional().describe('Optional. Default both.'),
        ...stateFields,
      }),
      execute: async (input) => {
        const urlPath = lookAddress(root, input.page, input.lang)
        const views = widths(input.viewport)
        const ranged = input.scroll_to !== undefined && input.scroll_to !== (input.scroll ?? 0)
        const state = { ...statesOf({ ...input, scroll_to: undefined })[0], ...(ranged ? { scroll: undefined } : {}) }
        // The first screens are watched unless a range is given, or the page is looked at in another state.
        const watch = ranged ? { from: input.scroll ?? 0, to: input.scroll_to as number, most: 25 } : stateLabel(state) === 'at rest' ? DEFAULT_WATCH : undefined
        const expectations = slotExpectations(root)
        const audits = await Promise.all(views.map((view) => auditPage(root, urlPath, view, { expectations, watch, state })))
        const lines: string[] = []
        const still: string[] = []
        for (const audit of audits) {
          const width = audit.viewport === 'mobile' ? 'phone' : 'desktop'
          const { fresh, told } = splitSeen(seen, urlPath, audit.viewport, audit.findings)
          lines.push(...fresh.map((finding) => `- ${width}: ${finding}`))
          still.push(...told.map((finding) => `${width}: ${shortly(finding)}`))
        }
        const how = `${views.map((view) => (view === 'mobile' ? 'phone' : 'desktop')).join(' and ')} width, ${watch ? `scrolled ${watch.from}–${watch.to}px` : stateLabel(state)}`
        // What was told before this turn is named shortly, so a fix can be seen to have worked or not.
        const before = still.length > 0 ? `\nStill there, told before: ${[...new Set(still)].join('; ')}.` : ''
        if (lines.length === 0) return still.length === 0 ? `No problems found on ${urlPath} at ${how}.` : `Nothing new on ${urlPath} at ${how}.${before}`
        return `On ${urlPath} at ${how}:\n${lines.join('\n')}${before}`
      },
    }),
    ...(options.vision
      ? {
          preview_page: defineTool('preview_page', {
            description:
              'Look at a page of the draft: you get a picture of it, taken in a browser. Use it to judge how a page looks, such as layout, spacing and balance, after a design change or when asked to match a reference. To look at one part of a page, give show with its CSS selector: the picture shows that part whole, scrolled to it (a part taller than the window comes as a strip of frames), so there is no need to guess scroll positions. viewport "both" gives a picture at phone and at desktop width in one call. A state shows what a visitor sees beyond the top of a page at rest: scroll to a position, scroll with scroll_to to get a strip of frames across a range (left to right, then down), open the menu ("menu") or what a click opens, hover or focus an element, or reduced_motion. Look at several places in one call (show, both, scroll_to) rather than in one call each. The picture is shown to you once, in the next step, then dropped, so say what you see. page is a slug such as home, or an address such as /kalender/.',
            input: z.object({
              ...pageFields,
              viewport: z.enum(['mobile', 'desktop', 'both']).optional().describe('Optional. Default desktop. "both" gives a picture at each width.'),
              show: z.string().optional().describe('Optional. CSS selector of the part to look at, such as ".cta" or "main section:last-of-type": scrolled to and shown whole. Not with scroll, scroll_to or full.'),
              full: z.boolean().optional().describe('Optional. The whole page, to 2400px tall, instead of the first screen. Not with a state.'),
              ...stateFields,
            }),
            execute: async (input) => {
              const urlPath = lookAddress(root, input.page, input.lang)
              const show = input.show?.trim()
              if (show && (input.scroll !== undefined || input.scroll_to !== undefined || input.full)) fail('Give show, or scroll, scroll_to or full, not together.')
              const views: ViewportName[] = input.viewport === 'both' ? ['mobile', 'desktop'] : [input.viewport ?? 'desktop']
              const states = statesOf(input)
              const plain = states.length === 1 && stateLabel(states[0]) === 'at rest'

              const picture = async (view: ViewportName): Promise<string> => {
                const audit = await auditPage(root, urlPath, view, {
                  screenshot: input.full && plain ? 'full' : 'viewport',
                  expectations: slotExpectations(root),
                  state: states[0],
                  menu: false,
                })
                if (!audit.screenshot) fail('The browser did not return a picture.')
                const id = screenshots.add(audit.screenshot)
                // A picture tells only problems not told before this turn; check_page tells what is still there.
                const { fresh } = splitSeen(seen, urlPath, view, audit.findings)
                const problems = fresh.length > 0 ? ` Found: ${fresh.join(' ')}` : ''
                return `Picture of ${urlPath} at ${widthLabel(view)}, ${input.full && plain ? 'whole page' : stateLabel(states[0])}. ${screenshotMarker(id)}${problems}`
              }

              // Frames in one open page: one picture when there is one frame, a strip when there are more.
              const strip = async (view: ViewportName, positions: (page: Page, height: number) => Promise<number[] | string>, what: (at: string, count: number) => string): Promise<string> => {
                const preview = await openPreview(root, urlPath, view, { reducedMotion: input.reduced_motion })
                try {
                  const found = await positions(preview.page, VIEWPORTS[view].height)
                  if (typeof found === 'string') fail(found)
                  const base = { ...states[0], scroll: undefined }
                  const frames: Buffer[] = []
                  const notes: string[] = []
                  for (const scroll of found) {
                    const problem = await applyState(preview.page, { ...base, ...(scroll ? { scroll } : {}) })
                    if (problem) notes.push(problem)
                    frames.push(await preview.page.screenshot({ type: 'jpeg', quality: 80 }))
                  }
                  const id = screenshots.add(frames.length === 1 ? frames[0] : await frameStrip(frames, view))
                  const rest = stateLabel(base)
                  const at = found.map((scroll) => `${scroll}px`).join(', ')
                  return `${what(at, frames.length)}${rest === 'at rest' ? '' : `, ${rest}`}. ${screenshotMarker(id)}${notes.length > 0 ? ` ${[...new Set(notes)].join(' ')}` : ''}`
                } finally {
                  await preview.close()
                }
              }

              const one = async (view: ViewportName): Promise<string> => {
                if (show) {
                  return strip(
                    view,
                    (page, height) => partPositions(page, show, height),
                    (at, count) => `${count === 1 ? 'Picture' : `Strip of ${count} frames`} of ${show} on ${urlPath} at ${widthLabel(view)}, scrolled to ${at}${count === 1 ? '' : ' (left to right, then down)'}`,
                  )
                }
                if (plain || states.length === 1) return picture(view)
                return strip(
                  view,
                  async () => states.map((state) => state.scroll ?? 0),
                  (at, count) => `Strip of ${count} frames of ${urlPath} at ${widthLabel(view)}, scrolled to ${at} (left to right, then down)`,
                )
              }

              return (await Promise.all(views.map(one))).join('\n')
            },
          }),
        }
      : {}),
    measure: defineTool('measure', {
      description:
        'Measure elements of a page of the draft in a browser, at a width, scroll position and state (such as the menu open, with open "menu"): each element’s box (x, y, width, height in px, in the window), the baseline of its first line of text, the computed styles you ask for, and how each pair relates: centred in (vertically and horizontally, within 0.5px, with the insets), as wide or as tall as, the gap between them, and how far their centres, tops and baselines are apart. Any number you tell the person about the page comes from this tool, and you tell the person numbers only when they ask for them. selector picks the first visible match.',
      input: z.object({
        ...pageFields,
        selectors: z.array(z.string()).min(1).max(MAX_SELECTORS).describe(`Required. 1 to ${MAX_SELECTORS} CSS selectors, such as ["header nav", "header"].`),
        styles: z.array(z.string()).max(MAX_STYLES).optional().describe('Optional. Computed styles to read, such as ["font-size", "padding-top", "transform"].'),
        viewport: z.enum(['mobile', 'desktop']).optional().describe('Optional. Default desktop.'),
        scroll: stateFields.scroll,
        open: stateFields.open,
        hover: stateFields.hover,
        focus: stateFields.focus,
        reduced_motion: stateFields.reduced_motion,
      }),
      execute: async (input) => {
        const urlPath = lookAddress(root, input.page, input.lang)
        const view: ViewportName = input.viewport ?? 'desktop'
        const state = statesOf(input)[0]
        const preview = await openPreview(root, urlPath, view, { reducedMotion: input.reduced_motion })
        try {
          const problem = await applyState(preview.page, state)
          if (problem) fail(problem)
          const measured = await measurePage(preview.page, input.selectors, input.styles ?? [])
          return [`${urlPath} at ${widthLabel(view)}, ${stateLabel(state)} (window ${measured.width}×${measured.height}, scrolled ${measured.scroll}px):`, ...describeMeasurement(measured)].join('\n')
        } finally {
          await preview.close()
        }
      },
    }),
  }
}
