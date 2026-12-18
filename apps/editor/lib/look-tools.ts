import type { ToolSet } from 'ai'
import { z } from 'zod'
import { slotExpectations } from '@schlor/generator'
import { browserConfigured } from './browser'
import { describeMeasurement, MAX_SELECTORS, MAX_STYLES, measurePage } from './measure'
import { auditPage, DEFAULT_WATCH, pagePath } from './page-audit'
import { applyState, frameStrip, missingPage, openPreview, stateFields, stateLabel, statesOf, widthLabel, type ViewportName } from './page-states'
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

const widths = (viewport?: string): ViewportName[] => (viewport === 'mobile' ? ['mobile'] : viewport === 'desktop' ? ['desktop'] : ['mobile', 'desktop'])

export function lookTools(root: string, options: { screenshots: ScreenshotStore; vision?: boolean }): ToolSet {
  if (!browserConfigured()) return {}
  const { screenshots } = options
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
        const lines = audits.flatMap((audit) => audit.findings.map((finding) => `- ${audit.viewport === 'mobile' ? 'phone' : 'desktop'}: ${finding}`))
        const how = `${views.map((view) => (view === 'mobile' ? 'phone' : 'desktop')).join(' and ')} width, ${watch ? `scrolled ${watch.from}–${watch.to}px` : stateLabel(state)}`
        return lines.length === 0 ? `No problems found on ${urlPath} at ${how}.` : `On ${urlPath} at ${how}:\n${lines.join('\n')}`
      },
    }),
    ...(options.vision
      ? {
          preview_page: defineTool('preview_page', {
            description:
              'Look at a page of the draft: you get a picture of it, taken in a browser. Use it to judge how a page looks, such as layout, spacing and balance, after a design change or when asked to match a reference. A state shows what a visitor sees beyond the top of a page at rest: scroll to a position, scroll with scroll_to to get a strip of frames across a range (left to right, then down), open the menu ("menu") or what a click opens, hover or focus an element, or reduced_motion. The picture is shown to you once, in the next step, then dropped, so say what you see. page is a slug such as home, or an address such as /kalender/.',
            input: z.object({
              ...pageFields,
              viewport: z.enum(['mobile', 'desktop']).optional().describe('Optional. Default desktop.'),
              full: z.boolean().optional().describe('Optional. The whole page, to 2400px tall, instead of the first screen. Not with a state.'),
              ...stateFields,
            }),
            execute: async (input) => {
              const urlPath = lookAddress(root, input.page, input.lang)
              const view: ViewportName = input.viewport ?? 'desktop'
              const states = statesOf(input)
              const plain = states.length === 1 && stateLabel(states[0]) === 'at rest'
              if (plain || states.length === 1) {
                const audit = await auditPage(root, urlPath, view, {
                  screenshot: input.full && plain ? 'full' : 'viewport',
                  expectations: slotExpectations(root),
                  state: states[0],
                })
                if (!audit.screenshot) fail('The browser did not return a picture.')
                const id = screenshots.add(audit.screenshot)
                const problems = audit.findings.length > 0 ? ` Found: ${audit.findings.join(' ')}` : ''
                return `Picture of ${urlPath} at ${widthLabel(view)}, ${input.full && plain ? 'whole page' : stateLabel(states[0])}. ${screenshotMarker(id)}${problems}`
              }
              const preview = await openPreview(root, urlPath, view, { reducedMotion: input.reduced_motion })
              try {
                const frames: Buffer[] = []
                const notes: string[] = []
                for (const state of states) {
                  const problem = await applyState(preview.page, state)
                  if (problem) notes.push(problem)
                  frames.push(await preview.page.screenshot({ type: 'jpeg', quality: 80 }))
                }
                const id = screenshots.add(await frameStrip(frames, view))
                const at = states.map((state) => `${state.scroll ?? 0}px`).join(', ')
                const rest = stateLabel({ ...states[0], scroll: undefined })
                return `Strip of ${frames.length} frames of ${urlPath} at ${widthLabel(view)}, scrolled to ${at} (left to right, then down)${rest === 'at rest' ? '' : `, ${rest}`}. ${screenshotMarker(id)}${notes.length > 0 ? ` ${[...new Set(notes)].join(' ')}` : ''}`
              } finally {
                await preview.close()
              }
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
