import type { FetchPage } from './web-render'

/**
 * What an import noted about a source site, kept in content/sources.yml beside the pages and pictures it took, so that the
 * coverage report can say for every address of the source's sitemap whether it is on this site, and if not, why.
 */
export type ImportNotes = {
  /** Addresses the first pass of setup wrote by hand (import_pages was told to skip them). */
  firstPass?: string[]
  /** Why import_pages left an address out, as its last call's rules said. */
  left?: Record<string, 'excluded' | 'no rule' | 'other language' | 'limit'>
  /** Addresses that could not be read, with the reason and how often it was tried. */
  failed?: Record<string, { reason: string; tries: number }>
  /** Event pages of the source (their address) and the event of this site they became. */
  events?: Record<string, string>
  /** Event pages of the source whose event this site had already: the slug of that event. */
  eventDuplicates?: Record<string, string>
  /** The calendar the events came from, and whether past events were asked for. */
  eventFeed?: { url: string; past: boolean }
}

export type SitemapGroup = 'posts' | 'pages' | 'events' | 'other'
export const GROUPS: SitemapGroup[] = ['posts', 'pages', 'events', 'other']

export type SitemapGroups = {
  origin: string
  /** False when the site has no sitemap; the groups are then made from the addresses given. */
  sitemap: boolean
  paths: Record<SitemapGroup, string[]>
  /** The sitemaps each group was read from, by their file name. */
  from: Record<SitemapGroup, string[]>
}

type Record_ = ImportNotes & { pages?: Record<string, string>; aliases?: Record<string, string> }

const FILES = /\.(?:jpe?g|png|gif|webp|svg|ico|pdf|zip|css|js|json|xml|mp3|mp4|woff2?|ics)(?:\?|$)/i
const LIST_PAGES = /^\/(?:tag|category|author|page|feed|wp-|search)\b|\/(?:feed|amp)$/i

export function normal(input: string): string {
  const bare = input.split(/[?#]/)[0] ?? ''
  const withSlash = bare.startsWith('/') ? bare : `/${bare}`
  return withSlash.replace(/\/+$/, '') || '/'
}

/** Which group a sitemap holds, by its name: WordPress, Yoast, Rank Math and most plugins name it after the kind of content. */
export function groupOfSitemap(url: string): SitemapGroup | null {
  const name = decodeURIComponent(url.split(/[?#]/)[0].split('/').pop() ?? '').toLowerCase()
  // Lists first: an event-categories sitemap holds categories, not events.
  if (/(?:^|[-_])(?:taxonom|categor|tags?(?:[-_.]|$)|post_tag|author|user|location|venue|organi[sz]er|place|ort(?:[-_.]|$))/.test(name)) return 'other'
  if (/event|tribe|veranstaltung|termin|ai1ec|calendar|kalender/.test(name)) return 'events'
  if (/posts-page/.test(name)) return 'pages'
  if (/(?:^|[-_])posts?(?:[-_.\d]|$)|(?:^|[-_])(?:news|blog|article)/.test(name)) return 'posts'
  if (/(?:^|[-_])pages?(?:[-_.\d]|$)/.test(name)) return 'pages'
  return null
}

/** Which group an address is in when no sitemap name says it: by the words of its path. */
export function groupOfPath(path: string): SitemapGroup {
  const lower = path.toLowerCase()
  if (LIST_PAGES.test(lower)) return 'other'
  if (/^\/(?:[a-z]{2}\/)?(?:events?|veranstaltungen|termine|kalender|calendar)\/./.test(lower)) return 'events'
  if (/^\/(?:[a-z]{2}\/)?(?:blog|news|aktuelles|posts?|artikel|beitraege|beiträge)\/./.test(lower) || /\/\d{4}\/\d{2}\//.test(lower)) return 'posts'
  return 'pages'
}

function sameSite(a: string, b: string): boolean {
  return a.replace(/^www\./, '') === b.replace(/^www\./, '')
}

function locs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((match) => match[1].replace(/&amp;/g, '&'))
}

/** A text the site sends, after its redirects (each hop through the same checked fetch), or null when it cannot be read. */
export async function readText(fetchPage: FetchPage, url: string, accept = 'application/xml,text/xml,text/plain,*/*;q=0.1', maxBytes = 2_000_000): Promise<{ body: string; url: string; type: string } | null> {
  let current = url
  try {
    for (let hop = 0; hop <= 5; hop += 1) {
      const response = await fetchPage(current, { headers: { accept }, maxBytes, redirect: 'manual' })
      const location = response.headers.get('location')
      if ([301, 302, 303, 307, 308].includes(response.status) && location) {
        current = new URL(location, current).href
        continue
      }
      return response.ok ? { body: await response.text(), url: current, type: response.headers.get('content-type') ?? '' } : null
    }
  } catch {
    return null
  }
  return null
}

async function text(fetchPage: FetchPage, url: string): Promise<string | null> {
  return (await readText(fetchPage, url))?.body ?? null
}

const MAX_SITEMAPS = 30

/**
 * The addresses of a site's sitemap, in groups: posts, pages, events and the rest (categories, tags, places). Every sitemap of
 * an index is read (up to 30), not only the first ones. Without a sitemap the addresses given (the links of the front page)
 * are grouped by their path.
 */
export async function readSitemapGroups(origin: string, fetchPage: FetchPage, fallback: string[] = []): Promise<SitemapGroups> {
  const base = new URL(origin)
  const paths: Record<SitemapGroup, Set<string>> = { posts: new Set(), pages: new Set(), events: new Set(), other: new Set() }
  const from: Record<SitemapGroup, Set<string>> = { posts: new Set(), pages: new Set(), events: new Set(), other: new Set() }
  const robots = (await text(fetchPage, `${base.origin}/robots.txt`)) ?? ''
  const declared = [...robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((match) => match[1])
  const queue = declared.length > 0 ? declared.slice(0, 3) : [`${base.origin}/sitemap.xml`]
  const seen = new Set<string>()
  let found = false
  while (queue.length > 0 && seen.size < MAX_SITEMAPS) {
    const next = queue.shift() as string
    if (seen.has(next)) continue
    seen.add(next)
    const xml = await text(fetchPage, next)
    if (!xml) continue
    if (/<sitemapindex/i.test(xml)) {
      queue.push(...locs(xml).filter((url) => !seen.has(url)))
      continue
    }
    const named = groupOfSitemap(next)
    for (const raw of locs(xml)) {
      let url: URL
      try {
        url = new URL(raw)
      } catch {
        continue
      }
      if (!sameSite(url.hostname, base.hostname) || FILES.test(url.pathname)) continue
      const path = normal(url.pathname)
      const group = named ?? groupOfPath(path)
      paths[group].add(path)
      from[group].add(next.split(/[?#]/)[0].split('/').pop() ?? next)
      found = true
    }
  }
  if (!found) for (const path of fallback) paths[groupOfPath(normal(path))].add(normal(path))
  // An address in two sitemaps counts once, in the first group that has it.
  const taken = new Set<string>()
  const out = {} as Record<SitemapGroup, string[]>
  for (const group of GROUPS) {
    out[group] = [...paths[group]].filter((path) => !taken.has(path)).sort()
    for (const path of out[group]) taken.add(path)
  }
  return {
    origin: base.origin,
    sitemap: found,
    paths: out,
    from: Object.fromEntries(GROUPS.map((group) => [group, [...from[group]]])) as Record<SitemapGroup, string[]>,
  }
}

const recent = new Map<string, { at: number; groups: Promise<SitemapGroups> }>()

/** The groups of a site, read once in 15 minutes: an import calls for them in every call. */
export function sitemapGroupsOnce(origin: string, fetchPage: FetchPage, fallback: string[] = [], now = Date.now()): Promise<SitemapGroups> {
  const kept = recent.get(origin)
  if (kept && now - kept.at < 15 * 60_000) return kept.groups
  const groups = readSitemapGroups(origin, fetchPage, fallback)
  recent.set(origin, { at: now, groups })
  groups.catch(() => recent.delete(origin))
  return groups
}

export type Reason = 'excluded' | 'no rule' | 'past event' | 'duplicate' | 'failed' | 'other language' | 'limit' | 'list' | 'not yet'

export type CoverageRow = {
  group: SitemapGroup
  atSource: number
  imported: number
  /** Addresses left out, by the reason. */
  left: Partial<Record<Reason, string[]>>
}

const REASON_TEXT: Record<Reason, string> = {
  excluded: 'excluded by a rule',
  'no rule': 'matching no rule',
  'past event': 'past events',
  duplicate: 'duplicates (another address of a page, or an event this site has already)',
  failed: 'failed to read',
  'other language': 'only in another language',
  limit: 'over the limit of 200 pages',
  list: 'lists the site makes itself (categories, tags, places, the calendar)',
  'not yet': 'not imported yet',
}

/** Whether a path has pages under it in its group, so that it is the list of them (/events above /events/x). */
function parents(paths: string[]): Set<string> {
  const set = new Set(paths)
  const out = new Set<string>()
  for (const path of paths) {
    const parts = path.split('/').filter(Boolean)
    for (let i = 1; i < parts.length; i += 1) {
      const parent = `/${parts.slice(0, i).join('/')}`
      if (set.has(parent)) out.add(parent)
    }
  }
  return out
}

/** For each group of the source's sitemap: how many addresses it has, how many are on this site, and why the others are not. */
export function coverage(groups: SitemapGroups, record: Record_, languages: string[]): CoverageRow[] {
  const firstPass = new Set(record.firstPass ?? [])
  const homes = new Set(['/', ...languages.map((lang) => `/${lang}`)])
  return GROUPS.map((group) => {
    const all = groups.paths[group]
    const listPages = group === 'events' ? parents(all) : new Set<string>()
    const row: CoverageRow = { group, atSource: all.length, imported: 0, left: {} }
    const leave = (reason: Reason, path: string) => {
      row.left[reason] = [...(row.left[reason] ?? []), path]
    }
    for (const path of all) {
      if (homes.has(path) || record.pages?.[path] || firstPass.has(path) || record.events?.[path]) {
        row.imported += 1
        continue
      }
      if (record.aliases?.[path] || record.eventDuplicates?.[path]) leave('duplicate', path)
      else if ((record.failed?.[path]?.tries ?? 0) >= 2) leave('failed', path)
      else if (listPages.has(path) || group === 'other') leave('list', path)
      else if (group === 'events' && record.eventFeed && !record.eventFeed.past) leave('past event', path)
      else if (record.left?.[path]) leave(record.left[path], path)
      else leave('not yet', path)
    }
    return row
  })
}

function examples(paths: string[], count = 3): string {
  return `${paths.slice(0, count).join(', ')}${paths.length > count ? ', …' : ''}`
}

/** The report the agent repeats: numbers counted here, never estimated. */
export function formatCoverage(groups: SitemapGroups, rows: CoverageRow[]): string {
  const lines = [
    groups.sitemap
      ? `Coverage of ${groups.origin}, counted by the tool from its sitemap. Tell the person these numbers as they are; do not round them or guess:`
      : `Coverage of ${groups.origin}, counted by the tool from the links of its front page (it has no sitemap, so there may be more). Tell the person these numbers as they are:`,
  ]
  let notYet = 0
  for (const row of rows) {
    if (row.atSource === 0) continue
    const out = Object.values(row.left).reduce((sum, list) => sum + (list?.length ?? 0), 0)
    const parts = (Object.entries(row.left) as [Reason, string[]][])
      .sort((a, b) => b[1].length - a[1].length)
      .map(([reason, list]) => `${REASON_TEXT[reason]}: ${list.length} (${examples(list)})`)
    const what = row.group === 'events' ? 'imported (as events or pages)' : 'imported'
    lines.push(`- ${row.group}: ${row.atSource} at the source, ${row.imported} ${what}, ${out} left out${parts.length > 0 ? ` — ${parts.join('; ')}` : ''}.`)
    notYet += row.left['not yet']?.length ?? 0
  }
  if (notYet > 0) lines.push(`${notYet} addresses are not imported and no rule left them out: give them a rule and call import_pages again, or say why they stay out.`)
  return lines.join('\n')
}
