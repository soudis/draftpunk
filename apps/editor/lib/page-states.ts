import fs from 'node:fs'
import path from 'node:path'
import type { BrowserContext, Page } from 'playwright-core'
import sharp from 'sharp'
import { z } from 'zod'
import { decideRoute, getBrowser, PREVIEW_ORIGIN } from './browser'

export const VIEWPORTS = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 375, height: 812 },
} as const

export type ViewportName = keyof typeof VIEWPORTS

/** How a page is looked at besides its width: scrolled to a position, an element under the pointer or in focus, reduced motion. */
export type PageState = {
  scroll?: number
  hover?: string
  focus?: string
  reducedMotion?: boolean
}

export const MAX_FRAMES = 6
export const DEFAULT_FRAMES = 4

/** The state fields every looking tool takes, flat so a model writes them easily. */
export const stateFields = {
  scroll: z.number().min(0).optional().describe('Optional. Scroll position in px from the top. Default 0.'),
  scroll_to: z
    .number()
    .min(0)
    .optional()
    .describe('Optional. With scroll: look at frames across the scroll range from scroll to scroll_to, such as 0 to 600, to see what scrolling does.'),
  frames: z.number().int().min(2).max(MAX_FRAMES).optional().describe(`Optional. Frames across the scroll range, 2 to ${MAX_FRAMES}. Default ${DEFAULT_FRAMES}.`),
  hover: z.string().optional().describe('Optional. CSS selector of an element to put the pointer on, such as ".card" or "nav .menu-group".'),
  focus: z.string().optional().describe('Optional. CSS selector of an element to focus with the keyboard.'),
  reduced_motion: z.boolean().optional().describe('Optional. true to look with reduced motion on, as a visitor who asked for less motion. Default off.'),
}

export type StateInput = { scroll?: number; scroll_to?: number; frames?: number; hover?: string; focus?: string; reduced_motion?: boolean }

/** The scroll positions of a range, evenly spaced, ends included. */
export function scrollPositions(from: number, to: number, frames = DEFAULT_FRAMES): number[] {
  const count = Math.min(MAX_FRAMES, Math.max(2, Math.round(frames)))
  const start = Math.max(0, Math.round(Math.min(from, to)))
  const end = Math.max(0, Math.round(Math.max(from, to)))
  if (end === start) return [start]
  return Array.from({ length: count }, (_, index) => Math.round(start + ((end - start) * index) / (count - 1)))
}

/** The states one tool input asks for: one, or one per frame of a scroll range. */
export function statesOf(input: StateInput): PageState[] {
  const base: PageState = {
    ...(input.hover?.trim() ? { hover: input.hover.trim() } : {}),
    ...(input.focus?.trim() ? { focus: input.focus.trim() } : {}),
    ...(input.reduced_motion ? { reducedMotion: true } : {}),
  }
  if (input.scroll_to !== undefined && input.scroll_to !== (input.scroll ?? 0)) {
    return scrollPositions(input.scroll ?? 0, input.scroll_to, input.frames).map((scroll) => ({ ...base, scroll }))
  }
  return [{ ...base, ...(input.scroll ? { scroll: Math.round(input.scroll) } : {}) }]
}

/** A few words for a state, such as "scrolled 300px, hover .card". */
export function stateLabel(state: PageState): string {
  const parts: string[] = []
  if (state.scroll) parts.push(`scrolled ${state.scroll}px`)
  if (state.hover) parts.push(`hover ${state.hover}`)
  if (state.focus) parts.push(`focus ${state.focus}`)
  if (state.reducedMotion) parts.push('reduced motion')
  return parts.length > 0 ? parts.join(', ') : 'at rest'
}

export function widthLabel(viewport: ViewportName): string {
  return viewport === 'mobile' ? `phone (${VIEWPORTS.mobile.width}px)` : `desktop (${VIEWPORTS.desktop.width}px)`
}

export type Preview = {
  page: Page
  context: BrowserContext
  errors: string[]
  missing: string[]
  close: () => Promise<void>
}

/** Open a page of the generated site in the browser, served only from the site, at a width. */
export async function openPreview(root: string, urlPath: string, viewport: ViewportName, options: { reducedMotion?: boolean } = {}): Promise<Preview> {
  const dist = path.join(root, 'dist')
  const browser = await getBrowser()
  const context = await browser.newContext({
    viewport: VIEWPORTS[viewport],
    deviceScaleFactor: 1,
    reducedMotion: options.reducedMotion ? 'reduce' : 'no-preference',
  })
  const close = () => context.close().catch(() => undefined)
  try {
    // The same draft looks the same on every load: a page that picks a picture or an order at random picks the same one.
    await context.addInitScript(SEEDED_RANDOM)
    const page = await context.newPage()
    const errors: string[] = []
    const missing: string[] = []
    page.on('pageerror', (error) => errors.push(error.message.split('\n')[0]))
    page.on('console', (message) => {
      if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text().split('\n')[0])
    })
    await context.route('**/*', async (route) => {
      const decision = decideRoute(dist, route.request().url())
      if (decision.kind === 'file') return route.fulfill({ status: 200, contentType: decision.type, body: fs.readFileSync(decision.file) })
      if (decision.kind === 'missing') {
        missing.push(new URL(route.request().url()).pathname)
        return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' })
      }
      return route.abort()
    })
    await page.goto(`${PREVIEW_ORIGIN}${urlPath}`, { waitUntil: 'load', timeout: 15_000 })
    await page.evaluate('document.fonts ? document.fonts.ready.then(() => true) : true').catch(() => undefined)
    await settle(page)
    return { page, context, errors, missing, close }
  } catch (error) {
    await close()
    throw error
  }
}

// Runs before the page's own scripts: Math.random with a fixed seed (mulberry32).
const SEEDED_RANDOM = `(() => {
  let seed = 20241217
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
})()`

// Runs inside the page: two frames for scroll-driven styles, a moment for scroll handlers, then the transitions and
// animations that run on the document's clock, up to a limit. An endless animation and a scroll timeline are not waited for.
const SETTLE_SOURCE = `(async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(true)))
  await frame()
  await frame()
  await new Promise((resolve) => setTimeout(resolve, 60))
  const running = document.getAnimations().filter((animation) => {
    if (animation.playState !== 'running' || animation.timeline !== document.timeline) return false
    const end = animation.effect && animation.effect.getComputedTiming().endTime
    return typeof end === 'number' && Number.isFinite(end)
  })
  await Promise.race([
    Promise.all(running.map((animation) => animation.finished.catch(() => true))),
    new Promise((resolve) => setTimeout(resolve, 900)),
  ])
  await frame()
  return true
})()`

export async function settle(page: Page): Promise<void> {
  await page.evaluate(SETTLE_SOURCE).catch(() => undefined)
}

export async function scrollTo(page: Page, y: number): Promise<void> {
  await page.evaluate(`window.scrollTo({ top: ${Math.max(0, Math.round(y))}, left: 0, behavior: 'instant' })`)
  await settle(page)
}

/**
 * Put an open page into a state: back to the top with nothing hovered or focused, then scrolled, then the pointer or the
 * focus on the element. Says what could not be done (a selector that matches nothing), and never throws for it.
 */
export async function applyState(page: Page, state: PageState): Promise<string | null> {
  await page.mouse.move(0, 0).catch(() => undefined)
  await page.evaluate(`document.activeElement && document.activeElement.blur && document.activeElement.blur()`).catch(() => undefined)
  await scrollTo(page, state.scroll ?? 0)
  return enterState(page, state)
}

/** The element a state hovers or focuses, scrolled into view first so a picture before and after shows the same place. */
export async function revealTarget(page: Page, state: PageState): Promise<string | null> {
  const selector = state.hover ?? state.focus
  if (!selector) return null
  const found = await matchProblem(page, selector)
  if (found) return found
  await page
    .locator(selector)
    .first()
    .scrollIntoViewIfNeeded({ timeout: 3000 })
    .catch(() => undefined)
  await settle(page)
  return null
}

async function matchProblem(page: Page, selector: string): Promise<string | null> {
  try {
    if ((await page.locator(selector).count()) === 0) return `Nothing on the page matches ${selector}.`
  } catch {
    return `${selector} is not a valid CSS selector.`
  }
  return null
}

/** Hover or focus the element a state names, where the page is now. */
export async function enterState(page: Page, state: PageState): Promise<string | null> {
  for (const [kind, selector] of [
    ['hover', state.hover],
    ['focus', state.focus],
  ] as const) {
    if (!selector) continue
    const problem = await matchProblem(page, selector)
    if (problem) return problem
    const target = page.locator(selector).first()
    try {
      if (kind === 'hover') await target.hover({ timeout: 3000 })
      else {
        // A key press first, so the browser treats the focus as keyboard focus and shows :focus-visible.
        await page.keyboard.press('Shift')
        await target.focus({ timeout: 3000 })
      }
    } catch {
      return `${selector} could not be ${kind === 'hover' ? 'hovered' : 'focused'} (it is hidden or covered).`
    }
    await settle(page)
  }
  return null
}

const MAX_REST_HEIGHT = 2400

// Runs inside the page: every picture loads now, and is waited for up to three seconds.
const EAGER_PICTURES = `(async () => {
  const pictures = [...document.images]
  for (const img of pictures) if (img.loading === 'lazy') img.loading = 'eager'
  const loaded = pictures.map((img) => (img.complete ? Promise.resolve() : new Promise((resolve) => { img.addEventListener('load', resolve, { once: true }); img.addEventListener('error', resolve, { once: true }) })))
  await Promise.race([Promise.all(loaded), new Promise((resolve) => setTimeout(resolve, 3000))])
  await Promise.all(pictures.map((img) => (img.decode ? img.decode().catch(() => undefined) : undefined)))
  return true
})()`

/** A picture of an open page as it is, for comparing: the whole page to 2400px at rest, the window in any other state. */
export async function statePicture(page: Page, viewport: ViewportName, state: PageState): Promise<Buffer> {
  const size = VIEWPORTS[viewport]
  const atRest = !state.scroll && !state.hover && !state.focus
  if (atRest) {
    // A picture of the whole page would load lazy pictures while it is taken, some in time and some not.
    await page.evaluate(EAGER_PICTURES).catch(() => undefined)
    await settle(page)
  }
  const height = atRest ? Math.min(MAX_REST_HEIGHT, Number(await page.evaluate('document.documentElement.scrollHeight'))) : size.height
  return page.screenshot({ type: 'png', fullPage: atRest, clip: atRest ? { x: 0, y: 0, width: size.width, height } : undefined })
}

/** Frames side by side, left to right then down, as one picture: two columns at desktop width (half size), four at phone width. */
export async function frameStrip(frames: Buffer[], viewport: ViewportName): Promise<Buffer> {
  const size = VIEWPORTS[viewport]
  const scale = viewport === 'desktop' ? 0.5 : 1
  const width = Math.round(size.width * scale)
  const height = Math.round(size.height * scale)
  const columns = Math.min(frames.length, viewport === 'desktop' ? 2 : 4)
  const rows = Math.ceil(frames.length / columns)
  const gap = 8
  const tiles = await Promise.all(frames.map((frame) => sharp(frame).resize(width, height, { fit: 'cover', position: 'top' }).toBuffer()))
  return sharp({
    create: { width: columns * width + (columns - 1) * gap, height: rows * height + (rows - 1) * gap, channels: 3, background: '#808080' },
  })
    .composite(tiles.map((input, index) => ({ input, left: (index % columns) * (width + gap), top: Math.floor(index / columns) * (height + gap) })))
    .jpeg({ quality: 72 })
    .toBuffer()
}
