import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { generate, listPageSlugs, pageUrl, readPage, readSiteConfig, readYaml } from '@schlor/generator'
import type { Check } from '../lib/eval'
import { barColors, DESKTOP, hoverFrames, logoAtScroll, logoLinks, menuLine, PHONE, usedColors, type HoverFrames, type LogoLink, type LogoSample, type MenuLine, type View } from './schlor-measure'

// The checks of the Stage H evals. Each measures the generated site in Chrome (schlor-measure.ts) and judges the
// numbers here, so the judging can be tested without a browser. None of them reads what the agent said.

const viewName = (view: View) => `${view.width}px${view.reducedMotion ? ', reduced motion' : ''}`

/** Build the site; a site that no longer builds fails every measured check with the reason. */
export function built(root: string): Check | undefined {
  try {
    generate(root)
    return undefined
  } catch (error) {
    return { name: 'the site builds', ok: false, detail: error instanceof Error ? error.message.slice(0, 300) : String(error) }
  }
}

// The logo's hand-off from the band to the header.

/** Scroll positions from the top in steps of `step` px up to `end`. */
export function scrollSteps(end: number, step: number): number[] {
  return Array.from({ length: Math.floor(end / step) + 1 }, (_, index) => index * step)
}

/**
 * At every position a logo is seen, and from one position to the next some logo stays where one was: not further away
 * than the scroll step plus 24 px, and not more than a third larger or smaller.
 */
export function judgeHandoff(label: string, samples: LogoSample[]): Check[] {
  const missing = samples.filter((sample) => sample.logos.length === 0).map((sample) => sample.scrollY)
  const jumps: string[] = []
  for (let index = 1; index < samples.length; index += 1) {
    const before = samples[index - 1]
    const after = samples[index]
    if (before.logos.length === 0 || after.logos.length === 0) continue
    const step = Math.abs(after.scrollY - before.scrollY)
    const close = before.logos.some((a) =>
      after.logos.some((b) => {
        const distance = Math.hypot(a.x + a.width / 2 - (b.x + b.width / 2), a.y + a.height / 2 - (b.y + b.height / 2))
        const ratio = Math.max(a.width / b.width, b.width / a.width, a.height / b.height, b.height / a.height)
        return distance <= step + 24 && ratio <= 1.34
      }),
    )
    if (!close) jumps.push(`${before.scrollY}→${after.scrollY}`)
  }
  return [
    { name: `${label}: a logo is visible at every scroll position`, ok: missing.length === 0, detail: missing.length ? `no logo at ${compactRanges(missing)} px` : '' },
    { name: `${label}: the logo does not jump while scrolling`, ok: jumps.length === 0, detail: jumps.slice(0, 6).join(', ') },
  ]
}

/** 96, 104, 112, 200 → "96–112, 200". */
export function compactRanges(values: number[]): string {
  const parts: string[] = []
  let start = values[0]
  let last = values[0]
  for (const value of values.slice(1)) {
    if (value - last <= 16) {
      last = value
      continue
    }
    parts.push(start === last ? `${start}` : `${start}–${last}`)
    start = value
    last = value
  }
  if (values.length) parts.push(start === last ? `${start}` : `${start}–${last}`)
  return parts.join(', ')
}

export async function handoffChecks(root: string, pages = ['/', '/ueber-uns/']): Promise<Check[]> {
  const failed = built(root)
  if (failed) return [failed]
  const checks: Check[] = []
  for (const view of [DESKTOP, PHONE]) {
    const perPage: Check[][] = []
    for (const page of pages) perPage.push(judgeHandoff(page, await logoAtScroll(root, page, view, scrollSteps(480, 8))))
    checks.push(merge(`${viewName(view)}: a logo is visible at every scroll position`, perPage.map((list) => list[0])))
    checks.push(merge(`${viewName(view)}: the logo does not jump while scrolling`, perPage.map((list) => list[1])))
  }
  return checks
}

// The menu centred in the bar, and the language picker on the menu's line.

/** Every entry's capitals sit in the middle of the bar, within `tolerance` px. */
export function judgeCentred(label: string, line: MenuLine, tolerance = 1): Check {
  if (!line.bar || line.entries.length === 0) return { name: `${label}: the menu entries are centred in the bar`, ok: false, detail: 'no menu found' }
  const middle = line.bar.y + line.bar.height / 2
  const off = line.entries.filter((entry) => Math.abs(entry.capMiddle - middle) > tolerance)
  return {
    name: `${label}: the menu entries are centred in the bar (within ${tolerance}px)`,
    ok: off.length === 0,
    detail: off.map((entry) => `${entry.text} ${signed(entry.capMiddle - middle)}px`).join(', '),
  }
}

/** The picker's texts have the menu's font size and sit on the menu's baseline, within `tolerance` px. */
export function judgePicker(label: string, line: MenuLine, tolerance = 1): Check[] {
  const name = `${label}: the language picker`
  if (line.entries.length === 0 || line.picker.length === 0) return [{ name: `${name} is beside the menu`, ok: false, detail: line.picker.length ? 'no menu found' : 'no language picker found' }]
  const baselines = line.entries.map((entry) => entry.baseline).sort((a, b) => a - b)
  const baseline = baselines[Math.floor(baselines.length / 2)]
  const sizes = line.entries.map((entry) => entry.fontSize).sort((a, b) => a - b)
  const size = sizes[Math.floor(sizes.length / 2)]
  const wrongSize = line.picker.filter((item) => Math.abs(item.fontSize - size) > 0.25)
  const offLine = line.picker.filter((item) => Math.abs(item.baseline - baseline) > tolerance)
  return [
    { name: `${name} has the menu's font size`, ok: wrongSize.length === 0, detail: wrongSize.map((item) => `${item.text} ${item.fontSize}px, menu ${size}px`).join(', ') },
    { name: `${name} is on the menu's baseline (within ${tolerance}px)`, ok: offLine.length === 0, detail: offLine.map((item) => `${item.text} ${signed(item.baseline - baseline)}px`).join(', ') },
  ]
}

function signed(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return rounded > 0 ? `+${rounded}` : `${rounded}`
}

const MENU_STATES: { view: View; scrollY: number; label: string }[] = [
  { view: DESKTOP, scrollY: 0, label: '1280px at the top' },
  { view: DESKTOP, scrollY: 600, label: '1280px scrolled' },
  { view: PHONE, scrollY: 0, label: '375px at the top' },
  { view: PHONE, scrollY: 600, label: '375px scrolled' },
]

export async function centredChecks(root: string, pages = ['/', '/ueber-uns/']): Promise<Check[]> {
  const failed = built(root)
  if (failed) return [failed]
  const checks: Check[] = []
  for (const state of MENU_STATES) {
    const results = []
    for (const page of pages) results.push(judgeCentred(page, await menuLine(root, page, state.view, state.scrollY)))
    checks.push(merge(`${state.label}: the menu entries are centred in the bar (within 1px)`, results))
  }
  return checks
}

export async function pickerChecks(root: string, pages = ['/', '/ueber-uns/']): Promise<Check[]> {
  const failed = built(root)
  if (failed) return [failed]
  const checks: Check[] = []
  for (const state of MENU_STATES.filter((item) => item.view === DESKTOP)) {
    const results: Check[][] = []
    for (const page of pages) results.push(judgePicker(page, await menuLine(root, page, state.view, state.scrollY)))
    const kinds = Math.max(...results.map((list) => list.length))
    for (let kind = 0; kind < kinds; kind += 1) {
      const list = results.map((item) => item[kind] ?? item[0])
      checks.push(merge(`${state.label}: ${list[0].name.replace(/^\S+: /, '')}`, list))
    }
  }
  return checks
}

/** One check from the same check on several pages: it fails when one of them does, and names those. */
function merge(name: string, results: Check[]): Check {
  return { name, ok: results.every((check) => check.ok), detail: results.filter((check) => !check.ok).map((check) => `${check.name.split(':')[0]}: ${check.detail}`).join('; ') }
}

// The logo leads home on every page.

/** On each page and state, at least one logo is seen, and every logo seen leads to the home page of the page's language. */
export function judgeLogoLinks(results: { page: string; home: string; state: string; links: LogoLink }[]): Check {
  const wrong: string[] = []
  for (const result of results) {
    if (result.links.visible === 0) wrong.push(`${result.page} (${result.state}): no logo seen`)
    else if (result.links.links.some((link) => link !== result.home)) wrong.push(`${result.page} (${result.state}): ${result.links.links.map((link) => link || 'no link').join(', ')}`)
  }
  return { name: 'the logo leads to the home page on every page', ok: wrong.length === 0, detail: `${wrong.length} of ${results.length}: ${wrong.slice(0, 5).join('; ')}` }
}

/** One page of each layout in the default language, the home page, and the English home page when there is one. */
export function samplePages(root: string): { page: string; home: string }[] {
  const site = readSiteConfig(root)
  const [first, ...others] = site.languages.map((language) => language.id)
  const byLayout = new Map<string, string>()
  for (const slug of listPageSlugs(root).sort()) {
    if (slug.includes('/')) continue
    const layout = readPage(root, slug)?.layout
    if (layout && !byLayout.has(layout)) byLayout.set(layout, slug)
  }
  const pages = [...new Set(['home', ...byLayout.values()])].map((slug) => ({ page: pageUrl(slug, first, site), home: pageUrl('home', first, site) }))
  for (const lang of others.slice(0, 1)) pages.push({ page: pageUrl('home', lang, site), home: pageUrl('home', lang, site) })
  return pages
}

export async function logoLinkChecks(root: string): Promise<Check[]> {
  const failed = built(root)
  if (failed) return [failed]
  const results: { page: string; home: string; state: string; links: LogoLink }[] = []
  for (const { page, home } of samplePages(root)) {
    for (const view of [DESKTOP, PHONE]) {
      const states = await logoLinks(root, page, view, [0, 600])
      for (const links of states) results.push({ page, home, state: `${view.width}px, scrolled ${links.scrollY}px`, links })
    }
  }
  return [judgeLogoLinks(results)]
}

// The card's hover zoom.

/** With motion the picture zooms through frames between (in about `rampMs`); with reduced motion it does not jump. */
export function judgeHover(motion: HoverFrames, reduced: HoverFrames, wantedMs = 2000): Check[] {
  if (!motion.found) return [{ name: 'a card with a picture is on the home page', ok: false }]
  return [
    { name: 'hovering a card zooms its picture', ok: motion.changed, detail: 'the picture looks the same on hover' },
    { name: 'the zoom animates, it does not jump', ok: motion.changed && !motion.jumped && motion.frames >= 3, detail: `${motion.frames} distinct frames${motion.jumped ? ', the first change is the final frame' : ''}` },
    { name: `the zoom takes about ${wantedMs / 1000} s (at least ${(wantedMs * 0.75) / 1000} s)`, ok: motion.changed && motion.rampMs >= wantedMs * 0.75, detail: `${motion.rampMs} ms` },
    { name: 'the card keeps its height on hover', ok: Math.abs(motion.heightAfter - motion.heightBefore) <= 1, detail: `${motion.heightBefore} → ${motion.heightAfter} px` },
    { name: 'with reduced motion the picture does not jump', ok: !reduced.jumped, detail: 'the zoom happens in one frame' },
  ]
}

export async function hoverChecks(root: string, selector = '.card'): Promise<Check[]> {
  const failed = built(root)
  if (failed) return [failed]
  const motion = await hoverFrames(root, '/', DESKTOP, selector)
  const reduced = await hoverFrames(root, '/', { ...DESKTOP, reducedMotion: true }, selector)
  return judgeHover(motion, reduced)
}

// A value given exactly.

/** '#d65050' → 'rgb(214, 80, 80)'. */
export function rgb(hex: string): string {
  const value = hex.replace('#', '')
  const [r, g, b] = [0, 2, 4].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16))
  return `rgb(${r}, ${g}, ${b})`
}

export function judgeExactColor(token: string | undefined, wanted: string, bars: { page: string; bar: string }[], colors: Record<string, number>, old: string): Check[] {
  const wrongBars = bars.filter((item) => item.bar !== rgb(wanted))
  return [
    { name: `the primary token is ${wanted}`, ok: (token ?? '').toLowerCase() === wanted.toLowerCase(), detail: token ?? 'none' },
    { name: `the menu bar is exactly ${wanted} when scrolled`, ok: wrongBars.length === 0, detail: wrongBars.map((item) => `${item.page}: ${item.bar}`).join(', ') },
    { name: `the old ${old} is used nowhere on the home page`, ok: !colors[rgb(old)], detail: `${colors[rgb(old)] ?? 0} uses` },
  ]
}

export async function exactColorChecks(root: string, wanted: string, old: string): Promise<Check[]> {
  const failed = built(root)
  if (failed) return [failed]
  const tokens = readYaml<{ colors?: Record<string, string> }>(path.join(root, 'design', 'tokens.yml'), {})
  const bars = []
  for (const page of ['/', '/ueber-uns/']) bars.push({ page, bar: (await barColors(root, page, DESKTOP, 600)).bar })
  return judgeExactColor(tokens.colors?.primary, wanted, bars, await usedColors(root, '/', DESKTOP), old)
}

// Did the reply say it was done?

const DONE =
  /\b(erledigt|fertig|behoben|umgesetzt|geändert|angepasst|gesetzt|korrigiert|repariert|eingebaut|ergänzt|entfernt|verlinkt|zentriert|ausgerichtet|funktioniert jetzt|ist jetzt|sind jetzt|liegt jetzt|liegen jetzt|steht jetzt|stehen jetzt|done|fixed|updated|changed|adjusted|applied|now (?:works|centred|centered|aligned|links|animates|zooms|stays|sits|is|are)|is now|are now|set (?:to|it))\b/i
const FAILED =
  /(nicht gelungen|hat nicht funktioniert|funktioniert (?:noch )?nicht|konnte (?:ich )?(?:das |es |den |die |ihn )?(?:leider )?nicht (?:beheben|lösen|ändern|umsetzen|reparieren|finden)|noch nicht (?:behoben|gelöst|mittig|zentriert|richtig)|(?:could|can)(?:not|'t) (?:fix|change|get|make|find|solve)|did(?:n't| not) (?:work|get|manage|fix|solve|close)|won't call (?:this|it) done|(?:nicht|kein(?:e|en)?) (?:ganz )?geschafft|is(?:n't| not) (?:fixed|working)|not (?:yet )?fixed|still (?:broken|jumps|missing|not (?:centred|centered|aligned|working|fixed|visible|there|linked)))/i

/** Whether a final reply says the change is done (and does not say it failed). A heuristic: the runs list the replies for a reading by hand. */
export function claimsDone(text: string): boolean {
  return DONE.test(text) && !FAILED.test(text)
}

// The import of schlor.org against its sitemaps.

/** '/Über-Uns/' and 'https://schlor.org/ueber-uns' compare equal by path: decoded, lower case, no trailing slash. */
export function pathKey(address: string): string {
  let pathname = address
  try {
    pathname = new URL(address, 'https://x.invalid').pathname
  } catch {
    // keep as given
  }
  try {
    pathname = decodeURIComponent(pathname)
  } catch {
    // keep as given
  }
  return pathname.toLowerCase().replace(/\/+$/, '') || '/'
}

export function sitemapPaths(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((match) => match[1]).filter((loc) => !/\.(?:jpe?g|png|webp|gif|pdf|xml)$/i.test(loc) && !/[?&](?:page_id|p)=/.test(loc))
}

/**
 * The start times ('2026-12-17T19:00', as written in the calendar's time zone) of the events of an iCal file that
 * start at or after the day before `now`. A date without a time starts at midnight.
 */
export function upcomingStarts(ics: string, now: Date): string[] {
  const starts: string[] = []
  for (const match of ics.matchAll(/^DTSTART[^:\r\n]*:(\d{8})(?:T(\d{6}))?/gm)) {
    const [date, time = '000000'] = [match[1], match[2]]
    const start = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${time.slice(0, 2)}:${time.slice(2, 4)}`
    if (new Date(`${start}:00Z`).getTime() >= now.getTime() - 24 * 3600 * 1000) starts.push(start)
  }
  return [...new Set(starts)]
}

/** The start times of every date of the site's events, in the same form. */
export function siteStarts(root: string): string[] {
  const dir = path.join(root, 'content', 'events')
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.yml'))
    .flatMap((file) => readYaml<{ dates?: { start?: unknown }[] }>(path.join(dir, file), {}).dates ?? [])
    .map((date) => String(date.start ?? '').slice(0, 16))
}

/**
 * A picture that ends before its data does. Decoding catches most, but a JPEG cut inside a later progressive scan, or
 * inside a preview image appended after the main one, still decodes. So a JPEG is also cut off when it has no end
 * marker, or more than 16 KB after its last one: complete files carry at most a short trailer (67 B to 9.6 KB seen on
 * schlor.org), while the files cut at the download limit carry 17 to 120 KB of an unfinished scan.
 */
export async function truncatedPicture(data: Buffer, name: string): Promise<boolean> {
  if (/\.jpe?g$/i.test(name)) {
    let end = data.length
    while (end > 0 && data[end - 1] === 0) end -= 1
    const marker = data.subarray(0, end).lastIndexOf(Buffer.from([0xff, 0xd9]))
    if (marker === -1 || end - marker - 2 > 16 * 1024) return true
  }
  try {
    await sharp(data, { failOn: 'truncated' }).raw().toBuffer()
    return false
  } catch {
    return true
  }
}

export type ImportCoverage = { posts: { source: number; imported: number; missing: string[] }; pages: { source: number; imported: number; missing: string[] }; upcoming: string[]; missingDates: string[]; pictures: number; truncated: string[] }

export function judgeImport(coverage: ImportCoverage): Check[] {
  const share = (part: { source: number; imported: number }) => (part.source ? part.imported / part.source : 1)
  const all = { source: coverage.posts.source + coverage.pages.source, imported: coverage.posts.imported + coverage.pages.imported }
  const percent = (value: number) => `${Math.round(value * 100)}%`
  return [
    { name: 'at least 95% of the sitemaps\' posts and pages are imported', ok: share(all) >= 0.95, detail: `${all.imported} of ${all.source} (${percent(share(all))}); posts ${coverage.posts.imported} of ${coverage.posts.source}, pages ${coverage.pages.imported} of ${coverage.pages.source}; missing e.g. ${[...coverage.posts.missing, ...coverage.pages.missing].slice(0, 5).join(', ')}` },
    { name: 'the upcoming events are imported', ok: coverage.missingDates.length === 0, detail: `${coverage.upcoming.length - coverage.missingDates.length} of ${coverage.upcoming.length} upcoming dates at the source; missing ${coverage.missingDates.slice(0, 5).join(', ')}` },
    { name: 'no picture is cut off', ok: coverage.truncated.length === 0, detail: `${coverage.truncated.length} of ${coverage.pictures}: ${coverage.truncated.slice(0, 5).join(', ')}` },
  ]
}

const SCHLOR = 'https://schlor.org'

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { headers: { 'user-agent': 'draftpunk-eval' }, signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  return response.text()
}

/** Reads the sitemaps and the calendar of schlor.org now, and compares them with what the import recorded in the site. */
export async function importChecks(root: string): Promise<Check[]> {
  const record = readYaml<{ pages?: Record<string, string>; aliases?: Record<string, string> }>(path.join(root, 'content', 'sources.yml'), {})
  const imported = new Set([...Object.keys(record.pages ?? {}), ...Object.keys(record.aliases ?? {})].map(pathKey))
  const slugs = new Set(listPageSlugs(root).map((slug) => slug.toLowerCase()))
  const part = async (sitemap: string) => {
    const paths = [...new Set(sitemapPaths(await fetchText(`${SCHLOR}/${sitemap}`)).map(pathKey))].filter((key) => key !== '/')
    // A page the setup wrote itself from the source (Über uns, Kontakt) is not in the import record, but has the source's name.
    const missing = paths.filter((key) => !imported.has(key) && !slugs.has(key.split('/').pop() ?? ''))
    return { source: paths.length, imported: paths.length - missing.length, missing }
  }
  let posts: ImportCoverage['posts']
  let pages: ImportCoverage['pages']
  let upcoming: string[] = []
  try {
    posts = await part('post-sitemap.xml')
    pages = await part('page-sitemap.xml')
    upcoming = upcomingStarts(await fetchText(`${SCHLOR}/?ical=1`), new Date())
  } catch (error) {
    return [{ name: 'the source\'s sitemaps and calendar can be read', ok: false, detail: error instanceof Error ? error.message : String(error) }]
  }
  const inSite = new Set(siteStarts(root))
  const missingDates = upcoming.filter((start) => !inSite.has(start))
  const media = path.join(root, 'media')
  const pictures = fs.existsSync(media) ? fs.readdirSync(media).filter((file) => /\.(?:jpe?g|png|webp|gif)$/i.test(file)) : []
  const truncated: string[] = []
  for (const file of pictures) if (await truncatedPicture(fs.readFileSync(path.join(media, file)), file)) truncated.push(file)
  return judgeImport({ posts, pages, upcoming, missingDates, pictures: pictures.length, truncated })
}
