import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { BrowserContext, Page } from 'playwright-core'
import sharp from 'sharp'
import { decideRoute, getBrowser, PREVIEW_ORIGIN } from '../browser'

/**
 * The pixel proof: every page of two builds of a site, in the same browser, at phone and desktop width, compared pixel
 * for pixel. A page is the same when every picture of it is. Time is held still (a fake clock, animations run to their
 * end) so that the same build gives the same pixels twice; what scrolls or hovers is shown in extra pictures.
 */

export const PROOF_WIDTHS = { phone: { width: 375, height: 812 }, desktop: { width: 1280, height: 800 } } as const
export type ProofWidth = keyof typeof PROOF_WIDTHS

// A very long page is cut here; the part below is not compared.
const MAX_HEIGHT = 16_000
const SCROLL_STEPS = [40, 80, 120, 160, 240, 400]
// A page that shuffles (a slideshow in a random order) shuffles the same way in both builds.
const SEEDED_RANDOM = `(() => {
  let seed = 20261217
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
})()`

/** What to take of each page: its full picture always, and scroll and hover pictures where the plan says. */
export type ProofPlan = {
  /** The time the pages see, the same in both builds: a page that shows the next date shows the same one. */
  time: number
  pages: string[]
  /** Pages that also get pictures at a few scroll positions, when they have scroll-driven animations. */
  scrollPages: string[]
  /** Per page, the elements to hover: a selector and which match on the page. */
  hovers: Record<string, string[]>
}

export type Box = { x: number; y: number; width: number; height: number }

/** One picture of a page, with where its photos are: the browser may draw a scaled photo a little differently each time. */
export type Shot = { key: string; page: string; width: ProofWidth; state: string; hash: string; file: string; pictures: Box[] }

export type PageProbe = { matched: Record<string, boolean>; invalid: string[]; boxless: Record<string, boolean>; guards: Record<string, boolean>; scrollAnimated: boolean }

export type RenderResult = { shots: Shot[]; failed: { page: string; width: ProofWidth; error: string }[]; probes: Record<string, PageProbe> }

/** How many pages are done of how many, in one pass over a build. */
export type Progress = (done: number, total: number) => void

/** All the pages a build has, as addresses: every HTML file, the 404 pages of every language too. */
export function sitePages(dist: string): string[] {
  const pages: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (dir !== dist || (entry.name !== 'media' && entry.name !== 'assets')) walk(full)
      } else if (entry.name.endsWith('.html')) {
        const rel = path.relative(dist, dir).split(path.sep).join('/')
        const folder = rel ? `/${rel}/` : '/'
        pages.push(entry.name === 'index.html' ? folder : `${folder}${entry.name}`)
      }
    }
  }
  walk(dist)
  return pages.sort()
}

/** Thrown when a cleanup is stopped: whatever it was doing ends without a result. */
export class CleanupStopped extends Error {
  constructor() {
    super('The cleanup was stopped.')
    this.name = 'CleanupStopped'
  }
}

export function stopIfAsked(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CleanupStopped()
}

// Runs in the page: every picture loads now, also the ones below the fold, and the page is walked down once, so that
// whatever a script does on the way (a picture fading in when it arrives) has happened in both builds alike.
const SETTLE = `(async () => {
  const wait = (ms) => new Promise((done) => window.__realTimeout(done, ms))
  for (const img of document.images) img.loading = 'eager'
  const step = Math.max(400, window.innerHeight * 0.8)
  for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 16000); y += step) { window.scrollTo(0, y); await wait(30) }
  window.scrollTo(0, 0)
  const loaded = () => [...document.images].every((img) => img.complete)
  for (let tries = 0; tries < 100 && !loaded(); tries += 1) await wait(50)
  await Promise.all([...document.images].map((img) => (img.decode ? img.decode().catch(() => {}) : null)))
  if (document.fonts) await document.fonts.ready
  await wait(50)
  return true
})()`

// Kept before the fake clock replaces it, for the waits above.
const REAL_TIMEOUT = 'window.__realTimeout = window.setTimeout.bind(window)'

// Timed animations and transitions jump to their end, endless ones stand at their start. Animations driven by scrolling
// stay as the scroll position makes them. Says whether the page has those, and how many timed ones were still running.
const FINISH = `(() => {
  let scroll = false
  let running = 0
  for (const animation of document.getAnimations()) {
    const timeline = animation.timeline
    if (timeline && timeline !== document.timeline && !(timeline instanceof DocumentTimeline)) { scroll = true; continue }
    const timing = animation.effect && animation.effect.getComputedTiming ? animation.effect.getComputedTiming() : null
    const endless = !timing || timing.endTime === Infinity
    if (endless ? animation.playState === 'paused' && animation.currentTime === 0 : animation.playState === 'finished') continue
    running += 1
    try {
      if (endless) { animation.pause(); animation.currentTime = 0 } else animation.finish()
    } catch {}
  }
  return { scroll, running }
})()`

// Where the photos of the window are, in its pixels.
const PICTURE_BOXES = `[...document.querySelectorAll('img, picture, video, canvas')].map((element) => {
  const rect = element.getBoundingClientRect()
  const x = Math.max(0, Math.floor(rect.left)), y = Math.max(0, Math.floor(rect.top))
  const right = Math.min(window.innerWidth, Math.ceil(rect.right)), bottom = Math.min(window.innerHeight, Math.ceil(rect.bottom))
  return { x, y, width: right - x, height: bottom - y }
}).filter((box) => box.width > 0 && box.height > 0)`

function probeSource(selectors: string[], guards: string[]): string {
  return `((selectors, guards) => {
  const matched = {}, boxless = {}, invalid = [], guardResult = {}
  for (const selector of selectors) {
    let found
    try { found = document.querySelectorAll(selector) } catch { invalid.push(selector); continue }
    matched[selector] = found.length > 0
    if (found.length > 0) boxless[selector] = [...found].every((element) => getComputedStyle(element).display === 'contents')
  }
  for (const guard of guards) {
    try { guardResult[guard] = !!document.querySelector(guard) } catch { guardResult[guard] = false }
  }
  return { matched, boxless, invalid, guards: guardResult }
})(${JSON.stringify(selectors)}, ${JSON.stringify(guards)})`
}

async function newContext(dist: string, width: ProofWidth): Promise<BrowserContext> {
  const browser = await getBrowser()
  const context = await browser.newContext({ viewport: PROOF_WIDTHS[width], deviceScaleFactor: 1, reducedMotion: 'no-preference', colorScheme: 'light' })
  await context.addInitScript(SEEDED_RANDOM)
  await context.addInitScript(REAL_TIMEOUT)
  await context.route('**/*', async (route) => {
    const decision = decideRoute(dist, route.request().url())
    if (decision.kind === 'file') return route.fulfill({ status: 200, contentType: decision.type, body: fs.readFileSync(decision.file) })
    if (decision.kind === 'missing') return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' })
    return route.abort()
  })
  return context
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** Until nothing is loading: no request open for a quarter of a second, or ten seconds at most. */
async function quiet(pending: () => number): Promise<void> {
  let calm = 0
  for (let waited = 0; waited < 10_000 && calm < 250; waited += 50) {
    await sleep(50)
    calm = pending() === 0 ? calm + 50 : 0
  }
}

/** Until no timed animation starts any more: a class a script sets late starts a transition late. */
async function still(page: Page): Promise<boolean> {
  let scroll = false
  for (let round = 0; round < 12; round += 1) {
    const state = (await page.evaluate(FINISH).catch(() => ({ scroll: false, running: 0 }))) as { scroll: boolean; running: number }
    scroll = scroll || state.scroll
    if (state.running === 0 && round > 0) break
    await sleep(40)
  }
  return scroll
}

async function settle(page: Page, pending: () => number): Promise<boolean> {
  await Promise.race([page.evaluate(SETTLE).catch(() => undefined), sleep(20_000)])
  await quiet(pending)
  await Promise.race([page.evaluate(SETTLE).catch(() => undefined), sleep(20_000)])
  // Timers the page set while loading run in a fixed order on the fake clock; a slideshow every few seconds does not turn.
  await page.clock.runFor(1500).catch(() => undefined)
  return still(page)
}

function hash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Take the pictures of one build. With `probe`, also ask every page which selectors match, which match only elements
 * without a box, and which guards hold: the cleanup decides with that what nothing uses.
 */
export async function renderBuild(
  dist: string,
  plan: ProofPlan,
  outDir: string,
  options: { probe?: { selectors: string[]; guards: string[] }; onProgress?: Progress; concurrency?: number; signal?: AbortSignal } = {},
): Promise<RenderResult> {
  stopIfAsked(options.signal)
  fs.mkdirSync(outDir, { recursive: true })
  const shots: Shot[] = []
  const failed: RenderResult['failed'] = []
  const probes: Record<string, PageProbe> = {}
  const widths = Object.keys(PROOF_WIDTHS) as ProofWidth[]
  // Page by page, so that the count of finished pages grows steadily.
  const jobs = plan.pages.flatMap((page) => widths.map((width) => ({ page, width })))
  const widthsDone = new Map<string, number>()
  let pagesDone = 0
  const queue = [...jobs]
  // One browser context for each page: the fake clock belongs to a context, and pages sharing one would move each other's time.
  await Promise.all(
    Array.from({ length: options.concurrency ?? 4 }, async () => {
      for (let job = queue.shift(); job && !options.signal?.aborted; job = queue.shift()) {
        const context = await newContext(dist, job.width)
        // Stopping closes the page being taken, so a stop does not wait for it.
        const stop = () => void context.close().catch(() => undefined)
        options.signal?.addEventListener('abort', stop)
        try {
          const taken = await renderPage(context, job.page, job.width, plan, outDir, options.probe)
          shots.push(...taken.shots)
          if (taken.probe) probes[`${job.page}@${job.width}`] = taken.probe
        } catch (error) {
          failed.push({ page: job.page, width: job.width, error: error instanceof Error ? error.message.split('\n')[0] : 'did not render' })
        } finally {
          options.signal?.removeEventListener('abort', stop)
          await context.close().catch(() => undefined)
        }
        const finished = (widthsDone.get(job.page) ?? 0) + 1
        widthsDone.set(job.page, finished)
        if (finished === widths.length) {
          pagesDone += 1
          options.onProgress?.(pagesDone, plan.pages.length)
        }
      }
    }),
  )
  stopIfAsked(options.signal)
  return { shots, failed, probes }
}

async function renderPage(
  context: BrowserContext,
  urlPath: string,
  width: ProofWidth,
  plan: ProofPlan,
  outDir: string,
  probe?: { selectors: string[]; guards: string[] },
): Promise<{ shots: Shot[]; probe?: PageProbe }> {
  const page = await context.newPage()
  try {
    // Time stands still from here: no timer fires unless settle() lets the clock run.
    await page.clock.install({ time: plan.time })
    await page.clock.pauseAt(plan.time + 60_000)
    let open = 0
    page.on('request', () => {
      open += 1
    })
    const close = () => {
      open = Math.max(0, open - 1)
    }
    page.on('requestfinished', close)
    page.on('requestfailed', close)
    await page.goto(`${PREVIEW_ORIGIN}${urlPath}`, { waitUntil: 'load', timeout: 20_000 })
    const scrollAnimated = await settle(page, () => open)
    const shots: Shot[] = []
    const name = urlPath.replace(/[^a-z0-9]+/gi, '_') || 'home'
    const take = async (state: string, full: boolean) => {
      await still(page)
      if (full) {
        // The whole page in one window as tall as the page: a picture taken beyond the window leaves out pictures the
        // browser has not drawn yet, and not always the same ones.
        const height = Math.min(MAX_HEIGHT, Number(await page.evaluate('document.documentElement.scrollHeight')))
        await page.setViewportSize({ width: PROOF_WIDTHS[width].width, height })
        await page.evaluate(SETTLE).catch(() => undefined)
        await still(page)
        await sleep(150)
      }
      const bytes = await page.screenshot({ type: 'png', caret: 'hide', animations: 'allow' })
      const pictures = ((await page.evaluate(PICTURE_BOXES).catch(() => [])) as Box[]) ?? []
      const file = path.join(outDir, `${name}-${width}-${state}.png`)
      fs.writeFileSync(file, bytes)
      shots.push({ key: `${urlPath}|${width}|${state}`, page: urlPath, width, state, hash: hash(bytes), file, pictures })
    }
    await take('top', false)
    let probed: PageProbe | undefined
    if (probe) {
      const raw = (await page.evaluate(probeSource(probe.selectors, probe.guards))) as Omit<PageProbe, 'scrollAnimated'>
      probed = { ...raw, scrollAnimated }
    }
    if (plan.scrollPages.includes(urlPath)) {
      for (const y of SCROLL_STEPS) {
        await page.evaluate(`window.scrollTo(0, ${y})`)
        // A script that watches the scroll (a header that sticks) answers in a moment of real time.
        await page.waitForTimeout(60)
        await take(`scroll-${y}`, false)
      }
      await page.evaluate('window.scrollTo(0, 0)')
    }
    for (const selector of plan.hovers[urlPath] ?? []) {
      const target = page.locator(selector).first()
      try {
        await target.scrollIntoViewIfNeeded({ timeout: 2000 })
        await target.hover({ timeout: 2000, force: true })
        await page.waitForTimeout(30)
        await take(`hover-${selector.replace(/[^a-z0-9]+/gi, '_').slice(0, 40)}`, false)
      } catch {
        // An element that cannot be hovered here (hidden at this width) is simply not compared in this state.
      }
      await page.mouse.move(0, 0)
    }
    await page.evaluate('window.scrollTo(0, 0)')
    await take('page', true)
    return { shots, probe: probed }
  } finally {
    await page.close().catch(() => undefined)
  }
}

export type ShotDifference = { key: string; page: string; width: ProofWidth; state: string; pixels: number; outside?: number; box?: Box; reason?: string; heights?: [number, number] }

/** How far around a picture a differing pixel still belongs to it: the smoothed edge of a rounded or scaled picture. */
const PICTURE_MARGIN = 2

/**
 * A faint difference: so few pixels, each by so few color levels, that no eye sees it. The browser smooths the edges of
 * an icon or a rounded corner a level differently when the page around it is built differently (schlor: the globe of
 * the menu at 1280 px, 7 pixels by 1 level, once a layout's copy of the lightbox script became the shared behavior).
 */
export const FAINT = { delta: 2, pixels: 64 }

export type Comparison = {
  pixels: number
  /** Differing pixels outside every picture (and its margin). */
  outside: number
  box?: Box
  reason?: string
  /** The heights of two pictures of different size, before and after. */
  heights?: [number, number]
  /** The largest difference of one color channel. */
  delta: number
  /** The pictures (by their index in `inside`) that hold differing pixels. */
  touched: number[]
}

/** How many pixels of two pictures differ, and where. Two pictures of different size differ everywhere. */
export async function comparePictures(a: string, b: string, inside: Box[] = []): Promise<Comparison> {
  const [left, right] = await Promise.all([sharp(a).ensureAlpha().raw().toBuffer({ resolveWithObject: true }), sharp(b).ensureAlpha().raw().toBuffer({ resolveWithObject: true })])
  if (left.info.width !== right.info.width || left.info.height !== right.info.height) {
    const pixels = Math.max(left.info.width * left.info.height, right.info.width * right.info.height)
    return { pixels, outside: pixels, reason: `the page is ${left.info.height} px high before and ${right.info.height} px after`, heights: [left.info.height, right.info.height], delta: 255, touched: [] }
  }
  const { width, height } = left.info
  let pixels = 0
  let outside = 0
  let delta = 0
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  const touched = new Set<number>()
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4
      const difference = Math.max(
        Math.abs(left.data[at] - right.data[at]),
        Math.abs(left.data[at + 1] - right.data[at + 1]),
        Math.abs(left.data[at + 2] - right.data[at + 2]),
        Math.abs(left.data[at + 3] - right.data[at + 3]),
      )
      if (difference === 0) continue
      pixels += 1
      if (difference > delta) delta = difference
      const holder = inside.findIndex(
        (box) => x >= box.x - PICTURE_MARGIN && x < box.x + box.width + PICTURE_MARGIN && y >= box.y - PICTURE_MARGIN && y < box.y + box.height + PICTURE_MARGIN,
      )
      if (holder < 0) outside += 1
      else touched.add(holder)
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  }
  const result = { pixels, outside, delta, touched: [...touched].sort((first, second) => first - second) }
  return pixels === 0 ? result : { ...result, box: { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } }
}

export type ProofResult = {
  /** Every picture of the page is the same. */
  same: string[]
  differs: ShotDifference[]
  /** Pages that did not render in one of the builds, or whose picture is missing in one. */
  unknown: { page: string; width?: ProofWidth; reason: string }[]
  /**
   * Pages the same but for a few pixels inside photos, no more than two takes of the page before the change differ
   * by themselves. They are counted as the same and named.
   */
  noisy: { page: string; pixels: number; noise: number }[]
  /** Pages the same but for a faint difference (see FAINT), named by their picture that differs most. */
  faint: { page: string; width: ProofWidth; state: string; pixels: number; delta: number }[]
}

/** Every picture taken of one build, by key. A key has several takes when its page was taken again. */
export type Takes = Map<string, { hashes: Set<string>; file: string; files: string[]; pictures: Box[]; page: string; width: ProofWidth; state: string }>

export function addTakes(takes: Takes, result: RenderResult): Takes {
  for (const shot of result.shots) {
    const known = takes.get(shot.key)
    if (known) {
      if (!known.hashes.has(shot.hash)) known.files.push(shot.file)
      known.hashes.add(shot.hash)
      known.file = shot.file
      known.pictures = shot.pictures
    } else takes.set(shot.key, { hashes: new Set([shot.hash]), file: shot.file, files: [shot.file], pictures: shot.pictures, page: shot.page, width: shot.width, state: shot.state })
  }
  return takes
}

function suspects(before: Takes, after: Takes, pages: Set<string>): Set<string> {
  const bad = new Set<string>()
  for (const [key, take] of before) {
    if (!pages.has(take.page)) continue
    const other = after.get(key)
    if (!other || ![...other.hashes].some((hash) => take.hashes.has(hash))) bad.add(take.page)
  }
  return bad
}

type Take = Takes extends Map<string, infer T> ? T : never

/**
 * Whether one picture of a page is the same before and after. A take that matches any take before is. Else, when the
 * page before the change did not give the same pixels twice, the difference may be that noise: the browser does not
 * always draw a scaled photo with the same pixels. It counts as noise when every differing pixel is in a photo that also
 * differs between the takes before, no color moves further than it moved there, and there are no more than twice as
 * many differing pixels.
 */
export async function judge(key: string, take: Take, other: Take): Promise<'same' | Verdict> {
  if ([...other.hashes].some((hash) => take.hashes.has(hash))) return 'same'
  // The closest pair of takes: a photo the browser draws in one of two ways is compared with its own way.
  let compared: Comparison | undefined
  for (const before of take.files.length > 0 ? take.files : [take.file]) {
    for (const after of other.files.length > 0 ? other.files : [other.file]) {
      const pair = await comparePictures(before, after, take.pictures)
      if (!compared || pair.pixels < compared.pixels) compared = pair
      if (pair.pixels === 0) return 'same'
    }
  }
  if (!compared || compared.pixels === 0) return 'same'
  if (take.files.length > 1 && compared.outside === 0 && !compared.reason) {
    let noise: Comparison | undefined
    for (let first = 0; first < take.files.length; first += 1) {
      for (let second = first + 1; second < take.files.length; second += 1) {
        const pair = await comparePictures(take.files[first], take.files[second], take.pictures)
        if (pair.reason) continue
        noise = noise
          ? { ...noise, pixels: Math.max(noise.pixels, pair.pixels), outside: Math.max(noise.outside, pair.outside), delta: Math.max(noise.delta, pair.delta), touched: [...new Set([...noise.touched, ...pair.touched])] }
          : pair
      }
    }
    if (
      noise &&
      noise.pixels > 0 &&
      compared.touched.every((index) => noise.touched.includes(index)) &&
      compared.delta <= noise.delta &&
      compared.pixels <= noise.pixels * 2
    ) {
      return { page: take.page, pixels: compared.pixels, noise: noise.pixels }
    }
  }
  if (!compared.reason && compared.delta <= FAINT.delta && compared.pixels <= FAINT.pixels) return { page: take.page, width: take.width, state: take.state, pixels: compared.pixels, delta: compared.delta }
  return { key, page: take.page, width: take.width, state: take.state, pixels: compared.pixels, outside: compared.outside, box: compared.box, reason: compared.reason, heights: compared.heights }
}

/**
 * Compare a build with the pictures of the build before it. The browser does not always draw a scaled picture with the
 * same pixels twice, so a page that differs is taken again in both builds, up to `retakes` times, and counts as the
 * same when any take of it matches any take before. A real change never matches.
 */
export async function prove(input: {
  before: { dist: string; takes: Takes; dir: string }
  after: { dist: string; dir: string }
  plan: ProofPlan
  retakes?: number
  /** Pages done of all pages; `again` while pages that differed are taken once more, in both builds. */
  onProgress?: (done: number, total: number, again: boolean) => void
  signal?: AbortSignal
}): Promise<ProofResult & { takes: Takes }> {
  const { before, after, plan, signal } = input
  const takes: Takes = new Map()
  const first = await renderBuild(after.dist, plan, path.join(after.dir, 'take-0'), { onProgress: (done, total) => input.onProgress?.(done, total, false), signal })
  addTakes(takes, first)
  const failures = [...first.failed]
  const pages = new Set(plan.pages)
  for (let round = 1; round <= (input.retakes ?? 3); round += 1) {
    const again = suspects(before.takes, takes, pages)
    if (again.size === 0) break
    const subset: ProofPlan = { ...plan, pages: plan.pages.filter((page) => again.has(page)) }
    // Each page is taken in both builds: half of the count is the build before, half the build after.
    const count = subset.pages.length
    input.onProgress?.(0, count, true)
    addTakes(before.takes, await renderBuild(before.dist, subset, path.join(before.dir, `retake-${Date.now()}-${round}`), { onProgress: (done) => input.onProgress?.(Math.floor(done / 2), count, true), signal }))
    const retaken = await renderBuild(after.dist, subset, path.join(after.dir, `take-${round}`), { onProgress: (done) => input.onProgress?.(Math.floor((count + done) / 2), count, true), signal })
    addTakes(takes, retaken)
    // A page that rendered on a later take is no longer a failure.
    for (const page of again) {
      if (retaken.failed.every((failure) => failure.page !== page)) {
        for (let index = failures.length - 1; index >= 0; index -= 1) if (failures[index].page === page) failures.splice(index, 1)
      }
    }
  }
  const unknown: ProofResult['unknown'] = failures.map((failure) => ({ page: failure.page, width: failure.width, reason: `did not render at ${failure.width === 'phone' ? '375' : '1280'} px: ${failure.error}` }))
  const verdicts: Verdict[] = []
  for (const [key, take] of before.takes) {
    if (!pages.has(take.page)) continue
    const other = takes.get(key)
    if (!other) {
      if (!unknown.some((item) => item.page === take.page)) unknown.push({ page: take.page, width: take.width, reason: `has no ${take.state} picture at ${take.width === 'phone' ? '375' : '1280'} px after the change` })
      continue
    }
    const verdict = await judge(key, take, other)
    if (verdict !== 'same') verdicts.push(verdict)
  }
  return { ...tally(plan.pages, verdicts, unknown), takes }
}

type Noise = ProofResult['noisy'][number]
type Faint = ProofResult['faint'][number]
export type Verdict = ShotDifference | Noise | Faint

/**
 * The pages of a proof by what their pictures gave. A page is the same unless a picture of it differs or is missing;
 * a page whose photos differ only by their own noise is the same, and named once, by its picture that moved most.
 */
export function tally(pages: string[], verdicts: Verdict[], unknown: ProofResult['unknown']): ProofResult {
  const differs = verdicts.filter((verdict): verdict is ShotDifference => 'key' in verdict)
  const bad = new Set([...differs.map((item) => item.page), ...unknown.map((item) => item.page)])
  const noisy: Noise[] = []
  const faint: Faint[] = []
  const keep = <T extends { page: string; pixels: number }>(into: T[], verdict: T) => {
    const known = into.find((item) => item.page === verdict.page)
    if (!known) into.push({ ...verdict })
    else if (verdict.pixels > known.pixels) Object.assign(known, verdict)
  }
  for (const verdict of verdicts) {
    if (bad.has(verdict.page)) continue
    if ('noise' in verdict) keep(noisy, verdict)
    else if ('delta' in verdict) keep(faint, verdict)
  }
  // A page with noise in one picture and a faint difference in another is named once, with its noise.
  return { same: pages.filter((page) => !bad.has(page)).sort(), differs, unknown, noisy, faint: faint.filter((item) => !noisy.some((noise) => noise.page === item.page)) }
}

/** A difference in words: which page, at which width and in which state, how many pixels, where. */
export function describeDifference(difference: ShotDifference): string {
  const state =
    difference.state === 'page' ? '' : difference.state === 'top' ? ' (first screen)' : difference.state.startsWith('scroll-') ? ` scrolled ${difference.state.slice(7)} px` : ` with the pointer on ${difference.state.slice(6)}`
  const width = difference.width === 'phone' ? '375' : '1280'
  if (difference.reason) return `${difference.page} at ${width} px${state}: ${difference.reason}`
  const where = difference.box ? ` in ${difference.box.width}×${difference.box.height} px from ${difference.box.x},${difference.box.y}` : ''
  return `${difference.page} at ${width} px${state}: ${difference.pixels} pixels differ${where}`
}
