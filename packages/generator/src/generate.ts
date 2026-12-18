import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import nunjucks from 'nunjucks'
import { addressPage, templateEnvironment } from './addresses'
import { type EventDoc, type Lang, type PlaceDoc, readYaml, renderContent } from './content'
import { buildMonths, toIcal, weekdayLabels, type CalendarEvent } from './calendar'
import {
  eventContentFile,
  markBody,
  markContent,
  pageContentFile,
  placeContentFile,
  plainContent,
  revealContentHints,
} from './hints'
import {
  layoutExists,
  layoutFolder,
  layoutTemplatePath,
  listLayoutNames,
  pageLayouts,
  readLayout,
  scopeLayoutCss,
} from './layouts'
import {
  languageIds,
  localeFor,
  readEventFields,
  readLabels,
  readSiteConfig,
  shownEventFields,
  type SiteConfig,
} from './model'
import { listPageSlugs, pageHasLanguage, readPage, writePage, type PageFile } from './pages'
import { describe, enhanceHead, enhancePictures, readPictureNotes, robotsTxt, sitemapXml, type MissingAlt, type PageMeta } from './baseline'
import { searchIndexJson, searchText, type SearchEntry } from './search'
import { atomFeed, breadcrumbLd, eventLds, organizationLd, postLd, websiteLd, type Json } from './structured'
import { fingerprintStyles } from './finish'
import { SizePlan } from './sizes'
import { sanitizeSvg } from './svg'
import { upgradeDesign } from './upgrade'
import { fontFaceCss, fontPreloadLinks, readFonts } from './fonts'
import { resolveSlots } from './slots'
import { markSection, sectionExists, sectionStyles, sectionTemplatePath } from './sections'
import { addBehaviorScripts, behaviorCss, writeBehaviorScripts } from './behaviors'
import { readTokens, tokensCss } from './tokens'

export type GenerateResult = {
  pages: number
  events: number
  outDir: string
  /** Pictures a page shows without saying what they show, with the pages that show them. */
  missingAlt: { picture: string; pages: string[] }[]
}

type NavItem = { href: string; label: Record<Lang, string>; children?: NavItem[] }
type NavFile = { menu?: NavItem[]; footer?: NavItem[] }

type HomeFile = { news?: string[] }

export type GenerateOptions = { hints?: boolean }

export function generate(root: string, outDir = path.join(root, 'dist'), options?: GenerateOptions): GenerateResult {
  const hints = options?.hints ?? path.resolve(outDir) === path.resolve(root, 'dist')
  const tmp = `${outDir}.tmp`
  fs.rmSync(tmp, { recursive: true, force: true })
  try {
    const result = generateInto(root, tmp, hints)
    fs.rmSync(outDir, { recursive: true, force: true })
    fs.renameSync(tmp, outDir)
    return { ...result, outDir }
  } catch (error) {
    fs.rmSync(tmp, { recursive: true, force: true })
    throw error
  }
}

function generateInto(root: string, outDir: string, hints: boolean): GenerateResult {
  const designDir = path.join(root, 'design')
  upgradeDesign(root)
  const site = readSiteConfig(root)
  const env = templateEnvironment(designDir, hints)
  env.addGlobal('assets', site.assets)
  // {{ section('cta-band', slots.cta) }}: the section's template with the page's context and the section's own slots.
  env.addGlobal('section', function (this: { ctx?: Record<string, unknown> }, name: unknown, values: unknown) {
    const section = typeof name === 'string' ? name : ''
    if (!sectionExists(designDir, section)) throw new Error(`A template shows section ${String(name)}, which the design does not have`)
    const slots = values && typeof values === 'object' && !Array.isArray(values) ? values : {}
    return safe(markSection(env.render(sectionTemplatePath(section), { ...(this?.ctx ?? {}), slots }), section))
  })
  env.addFilter('plain', (value: unknown) => (typeof value === 'string' ? plainContent(value) : value))
  env.addFilter('formatDay', (iso: string, lang: Lang) => {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ''
    return new Intl.DateTimeFormat(localeFor(lang), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: site.timezone,
    }).format(date)
  })

  fs.mkdirSync(outDir, { recursive: true })
  copyMedia(path.join(root, 'media'), path.join(outDir, 'media'))
  const faces = readFonts(root)
  buildCss(designDir, path.join(outDir, 'assets', 'styles.css'), `${fontFaceCss(faces)}\n${assetsCss(site.assets)}`)

  const navFile = readYaml<NavFile | NavItem[]>(path.join(designDir, 'nav.yml'), [])
  const menu = Array.isArray(navFile) ? navFile : (navFile.menu ?? [])
  const footer = Array.isArray(navFile) ? [] : (navFile.footer ?? [])
  const pages = loadPages(root)
  const places = loadPlaces(root)
  const events = loadEvents(root)
  const home = readYaml<HomeFile>(path.join(root, 'content', 'home.yml'), {})
  const defaultLang = site.languages[0]?.id ?? 'de'
  const news = pages
    .filter((page) => page.lang === defaultLang && page.date)
    .sort((a, b) => (a.date! < b.date! ? 1 : -1))
  const selected = (home.news ?? []).map((slug) => news.find((page) => page.slug === slug)).filter((page): page is PageView => Boolean(page))
  const homeNews = (selected.length > 0 ? selected : news.slice(0, 3)).map((page) => page.slug)

  const fields = readEventFields(root)
  const preload = fontPreloadLinks(faces)
  const themeColor = readTokens(root).colors.primary
  const written: string[] = []
  // Every language that has posts has a feed, and every page of it points to the feed. A feed needs whole addresses.
  const feeds: Record<string, string> = {}
  if (site.url) {
    for (const language of site.languages) {
      if (pages.some((item) => item.lang === language.id && item.date)) feeds[language.id] = `${site.url}${routePath('/feed.xml', language.id, site)}`
    }
  }
  const seoSite = { ...site, feeds }
  const modified: Record<string, string> = {}
  const sizes = new SizePlan(root)
  const missing: MissingAlt = new Map()
  const notes = readPictureNotes(root)
  const behaviors = new Set<string>()
  const put = (urlPath: string, html: string, meta: PageMeta) => {
    writeHtml(outDir, urlPath, html, hints, behaviors, (shown) => enhanceHead(enhancePictures(shown, root, { lang: meta.lang, notes, sizes, page: meta.path, missing }), meta, seoSite, { preload, themeColor }))
    if (!meta.noindex) written.push(urlPath)
    if (meta.modified) modified[urlPath] = meta.modified
  }
  const logo = site.url && site.assets.logo ? `${site.url}${site.assets.logo}` : undefined
  // The search needs the design to have its page; a site made before it has none, and gets neither the page nor the index.
  const searchOn = layoutExists(designDir, 'search')
  let pageCount = 0
  for (const language of site.languages) {
    const lang = language.id
    env.addGlobal('labels', readLabels(root, lang))
    env.addGlobal('search', searchOn ? routePath('/suche/', lang, site) : '')
    const entries: SearchEntry[] = []
    for (const page of pages.filter((item) => item.lang === lang)) {
      const url = pageUrl(page.slug, lang, site)
      const html = renderPage(env, designDir, page, lang, site, menu, footer, pages, homeNews, events, places, hints)
      const description = pageDescription(designDir, page, lang)
      const structured: Json[] = []
      if (site.url && page.slug === 'home') {
        structured.push(
          websiteLd({ name: site.name, url: `${site.url}${url}`, lang, searchTarget: searchOn ? `${site.url}${routePath('/suche/', lang, site)}?q={search_term_string}` : undefined }),
          organizationLd({ name: site.name, url: `${site.url}${url}`, logo }),
        )
      }
      if (site.url && page.slug !== 'home') structured.push(breadcrumbLd(trailFor(site, menu, lang, page.slug, page.title, Boolean(page.date))))
      if (site.url && page.date) structured.push(postLd({ headline: page.title, url: `${site.url}${url}`, date: page.date, lang, description: description || undefined, publisher: { name: site.name, logo } }))
      put(url, html, {
        title: page.title,
        description,
        lang,
        path: url,
        ...modifiedOf(root, pageContentFile(page.slug)),
        ...(page.date ? { kind: 'post' as const, date: page.date } : {}),
        ...(structured.length > 0 ? { structured } : {}),
      })
      entries.push({ t: page.title, u: url, k: page.date ? 'post' : 'page', x: searchText(html), ...(page.date ? { d: page.date } : {}) })
      pageCount += 1
    }
    const blog = routePath('/blog/', lang, site)
    put(blog, renderArchive(env, lang, site, menu, footer, pages, hints), { title: heading(lang, 'Aktuelles', 'News'), description: `${heading(lang, 'Aktuelles', 'News')} · ${site.name}`, lang, path: blog })
    const calendar = routePath('/kalender/', lang, site)
    put(calendar, renderCalendar(env, lang, site, menu, footer, events, places, hints), { title: heading(lang, 'Kalender', 'Calendar'), description: `${heading(lang, 'Kalender', 'Calendar')} · ${site.name}`, lang, path: calendar })
    for (const event of events) {
      const eventPath = eventUrl(event.slug, lang, site)
      const html = renderEvent(env, event, lang, site, fields, menu, footer, places, hints)
      const eventDescription = describe(renderContent(event.body[lang] || ''))
      const eventPlace = places.get(event.place)
      put(eventPath, html, {
        title: event.title[lang] || event.slug,
        description: eventDescription,
        lang,
        path: eventPath,
        ...modifiedOf(root, eventContentFile(event.slug)),
        ...(site.url
          ? {
              structured: eventLds({
                name: event.title[lang] || event.slug,
                url: `${site.url}${eventPath}`,
                lang,
                description: eventDescription || undefined,
                dates: event.dates,
                place: eventPlace ? { name: placeText(eventPlace, lang, false) || undefined, address: placeAddress(eventPlace, false) } : undefined,
              }),
            }
          : {}),
      })
      if (event.title[lang]?.trim()) entries.push({ t: event.title[lang], u: eventPath, k: 'event', x: searchText(html) })
    }
    if (events.length > 0) {
      const index = routePath('/events/', lang, site)
      put(index, renderEventIndex(env, lang, site, menu, footer, events, hints), { title: heading(lang, 'Termine', 'Events'), description: `${heading(lang, 'Termine', 'Events')} · ${site.name}`, lang, path: index })
    }
    if (feeds[lang] && site.url) {
      const labels = readLabels(root, lang)
      const posts = entries.filter((entry) => entry.k === 'post' && entry.d)
      const feedPath = routePath('/feed.xml', lang, site)
      const summary = (text: string) => (text.length <= 300 ? text : `${text.slice(0, 300).replace(/\s+\S*$/, '')}…`)
      fs.mkdirSync(path.dirname(path.join(outDir, feedPath)), { recursive: true })
      fs.writeFileSync(
        path.join(outDir, feedPath),
        atomFeed({
          title: `${site.name} – ${labels.news || heading(lang, 'Aktuelles', 'News')}`,
          homeUrl: `${site.url}${routePath('/', lang, site)}`,
          selfUrl: feeds[lang],
          lang,
          author: site.name,
          entries: posts.map((entry) => ({ title: entry.t, url: `${site.url}${entry.u}`, date: entry.d as string, summary: summary(entry.x) })),
        }),
      )
    }
    if (searchOn) {
      const labels = readLabels(root, lang)
      const searchPath = routePath('/suche/', lang, site)
      put(searchPath, renderSearch(env, lang, site, menu, footer, hints), { title: labels.search_title || heading(lang, 'Suche', 'Search'), lang, path: searchPath, noindex: true })
      fs.writeFileSync(path.join(outDir, `search-index.${lang}.json`), searchIndexJson(entries))
    }
  }

  // A page that is not there is answered in the language of the address: /404.html, and /en/404.html for the others.
  for (const language of site.languages.map((entry) => entry.id)) {
    const labels = readLabels(root, language)
    const notFoundPath = `${prefixFor(language, site)}/404.html`
    env.addGlobal('labels', labels)
    env.addGlobal('search', searchOn ? routePath('/suche/', language, site) : '')
    writeHtml(outDir, notFoundPath, renderNotFound(env, language, site, menu, footer, hints, notFoundPath), hints, behaviors, (shown) =>
      enhanceHead(enhancePictures(shown, root, { lang: language, notes, sizes }), { title: labels.not_found_title ?? '404', lang: language, path: notFoundPath, noindex: true }, { name: site.name }, { preload, themeColor }),
    )
  }
  env.addGlobal('labels', readLabels(root, defaultLang))
  env.addGlobal('search', searchOn ? routePath('/suche/', defaultLang, site) : '')
  fs.writeFileSync(path.join(outDir, 'robots.txt'), robotsTxt(site))
  // The server reads this to let pages load from the sites the person allowed (design/site.yml embeds).
  fs.writeFileSync(path.join(outDir, 'embeds.json'), JSON.stringify(site.embeds))
  if (site.url) fs.writeFileSync(path.join(outDir, 'sitemap.xml'), sitemapXml({ url: site.url }, written, modified))

  const icalEvents = events.flatMap((event) =>
    event.dates.flatMap((date, index) => {
      const start = new Date(date.start)
      if (Number.isNaN(start.getTime())) return []
      const end = date.end ? new Date(date.end) : undefined
      return [{
        uid: `${event.slug}-${index}@${site.id}`,
        title: textFor(event.title, defaultLang),
        start,
        end: end && !Number.isNaN(end.getTime()) ? end : undefined,
        description: textFor(event.body, defaultLang),
        place: textFor(places.get(event.place)?.name ?? {}, defaultLang),
      }]
    }),
  )
  fs.mkdirSync(path.join(outDir, 'kalender'), { recursive: true })
  fs.writeFileSync(
    path.join(outDir, 'kalender', `${site.id}.ics`),
    toIcal(icalEvents, `-//${site.name}//website//${defaultLang.toUpperCase()}`),
  )

  const redirects = readYaml<{ from: string; to: string }[]>(path.join(root, 'content', 'redirects.yml'), [])
  for (const redirect of redirects) {
    const from = redirect.from.endsWith('/') ? redirect.from : `${redirect.from}/`
    writeHtml(
      outDir,
      from,
      `<!doctype html><meta charset="utf-8"><link rel="canonical" href="${redirect.to}"><meta http-equiv="refresh" content="0; url=${redirect.to}"><title>Weiterleitung</title><p><a href="${redirect.to}">Weiter</a></p>`,
      hints,
      behaviors,
    )
  }

  writeBehaviorScripts(outDir, behaviors)
  sizes.write(outDir)
  fingerprintStyles(outDir)
  return {
    pages: pageCount,
    events: events.length,
    outDir,
    missingAlt: [...missing.entries()].map(([picture, shown]) => ({ picture, pages: [...shown].sort() })).sort((a, b) => b.pages.length - a.pages.length || a.picture.localeCompare(b.picture)),
  }
}

export function replaceLayout(root: string, from: string, to: string): string[] {
  if (from === to) return []
  const designDir = path.join(root, 'design')
  if (!layoutExists(designDir, to)) throw new Error(`Layout ${to} does not exist`)
  if ((['event', 'calendar', 'archive'] as string[]).includes(from)) {
    throw new Error(`Layout ${from} is part of the calendar and archive. Overwrite the file instead of removing it.`)
  }
  const updated: string[] = []
  for (const slug of listPageSlugs(root)) {
    const page = readPage(root, slug)
    if (!page || page.layout !== from) continue
    writePage(root, { ...page, layout: to })
    updated.push(slug)
  }
  fs.rmSync(layoutFolder(designDir, from), { recursive: true, force: true })
  return updated
}

export function pageLayoutsOrThrow(root: string, layout: string): void {
  const names = pageLayouts(path.join(root, 'design'))
  if (!names.includes(layout)) throw new Error(`Unknown layout ${layout}. Choose one of: ${names.join(', ')}`)
}

type PageView = { slug: string; lang: Lang; layout: string; title: string; date?: string; file: PageFile }

function loadPages(root: string): PageView[] {
  const views: PageView[] = []
  const languages = languageIds(root)
  for (const slug of listPageSlugs(root)) {
    const file = readPage(root, slug)
    if (!file) continue
    for (const lang of languages) {
      if (pageHasLanguage(file, lang)) views.push({ slug, lang, layout: file.layout, title: file.title[lang], date: file.date, file })
    }
  }
  return views
}

function loadPlaces(root: string): Map<string, PlaceDoc> {
  const dir = path.join(root, 'content', 'places')
  const map = new Map<string, PlaceDoc>()
  if (!fs.existsSync(dir)) return map
  for (const name of fs.readdirSync(dir).filter((item) => item.endsWith('.yml'))) {
    const place = readYaml<PlaceDoc>(path.join(dir, name), {
      slug: name.replace(/\.yml$/, ''),
      name: { de: name, en: name },
      onPremises: true,
    })
    map.set(place.slug, place)
  }
  return map
}

function loadEvents(root: string): EventDoc[] {
  const dir = path.join(root, 'content', 'events')
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.yml'))
    .map((name) => readYaml<EventDoc>(path.join(dir, name), emptyEvent(name.replace(/\.yml$/, ''))))
    .sort((a, b) => (a.dates[0]?.start ?? '').localeCompare(b.dates[0]?.start ?? ''))
}

function emptyEvent(slug: string): EventDoc {
  return { slug, title: {}, body: {}, place: '', categories: [], dates: [] }
}

function renderPage(
  env: nunjucks.Environment,
  designDir: string,
  page: PageView,
  lang: Lang,
  site: SiteConfig,
  nav: NavItem[],
  footer: NavItem[],
  pages: PageView[],
  homeNews: string[],
  events: EventDoc[],
  places: Map<string, PlaceDoc>,
  hints: boolean,
): string {
  const file = pageContentFile(page.slug)
  const news = homeNews
    .map((slug) => pages.find((item) => item.slug === slug && item.lang === lang))
    .filter((item): item is PageView => Boolean(item))
    .map((item) => {
      const newsFile = pageContentFile(item.slug)
      return {
        title: newsFile ? tag(item.title, newsFile, `title.${lang}`, hints) : item.title,
        href: pageUrl(item.slug, lang, site),
        date: item.date,
      }
    })
  const upcoming = upcomingEvents(events, lang, site, places, hints).slice(0, 5)
  const hasPage = (language: string) => pages.some((item) => item.slug === page.slug && item.lang === language)
  if (!layoutExists(designDir, page.layout)) throw new Error(`Page ${page.slug} uses layout ${page.layout}, which does not exist`)
  const layout = readLayout(designDir, page.layout)
  const slots = resolveSlots(layout.slots, page.file.slots, lang, {
    text: (source, at) => (file && hints ? markContent(source, { file, field: at }) : source),
    markdown: (source, at) => safe(file && hints ? markBody(source, file, at) : renderContent(source)),
  })
  const context = baseContext(
    file ? tag(page.title, file, `title.${lang}`, hints) : page.title,
    lang,
    site,
    nav,
    footer,
    (language) => pageUrl(page.slug, language, site),
    hasPage,
    { news, upcoming, date: page.date, slots, breadcrumbs: page.slug === 'home' ? [] : trailFor(site, nav, lang, page.slug, page.title, Boolean(page.date), '') },
  )
  return withLayoutAttribute(env.render(layoutTemplatePath(page.layout), context), page.layout)
}

/** Mark the page with its layout, so the layout's own styles apply to it and to nothing else. */
function withLayoutAttribute(html: string, layout: string): string {
  return html.replace(/<body\b([^>]*)>/i, (_all, attrs: string) => `<body${attrs} data-layout="${layout}">`)
}

function renderNotFound(env: nunjucks.Environment, lang: Lang, site: SiteConfig, nav: NavItem[], footer: NavItem[], hints: boolean, own = '/404.html'): string {
  void hints
  const has = () => false
  return withLayoutAttribute(
    env.render(
      layoutTemplatePath('notfound'),
      baseContext(((env.getGlobal('labels') as Record<string, string> | undefined)?.not_found_title) ?? '404', lang, site, nav, footer, () => own, has, {}),
    ),
    'notfound',
  )
}

function renderSearch(env: nunjucks.Environment, lang: Lang, site: SiteConfig, nav: NavItem[], footer: NavItem[], hints: boolean): string {
  void hints
  const labels = env.getGlobal('labels') as Record<string, string> | undefined
  return withLayoutAttribute(
    env.render(layoutTemplatePath('search'), baseContext(labels?.search_title || heading(lang, 'Suche', 'Search'), lang, site, nav, footer, (language) => routePath('/suche/', language, site), () => true, {})),
    'search',
  )
}

const DESCRIPTION_SLOTS = ['lede', 'summary', 'intro', 'description', 'teaser']

/** What a page says about itself in a line: its lede, or else the start of its text. */
function pageDescription(designDir: string, page: PageView, lang: Lang): string {
  if (!layoutExists(designDir, page.layout)) return ''
  const schema = readLayout(designDir, page.layout).slots
  const text = (name: string): string => {
    const value = page.file.slots[name]
    if (!value || typeof value !== 'object') return typeof value === 'string' ? value : ''
    const found = (value as Record<string, unknown>)[lang]
    return typeof found === 'string' ? found : ''
  }
  for (const name of DESCRIPTION_SLOTS) {
    const def = schema[name]
    if (def && (def.type === 'text' || def.type === 'markdown') && text(name).trim()) return describe(def.type === 'markdown' ? renderContent(text(name)) : text(name))
  }
  const body = Object.entries(schema).find(([name, def]) => def.type === 'markdown' && text(name).trim())
  return body ? describe(renderContent(text(body[0]))) : ''
}

function renderArchive(env: nunjucks.Environment, lang: Lang, site: SiteConfig, nav: NavItem[], footer: NavItem[], pages: PageView[], hints: boolean): string {
  const items = pages
    .filter((page) => page.lang === lang && page.date)
    .sort((a, b) => (a.date! < b.date! ? 1 : -1))
    .map((page) => {
      const file = pageContentFile(page.slug)
      return {
        title: file ? tag(page.title, file, `title.${lang}`, hints) : page.title,
        href: pageUrl(page.slug, lang, site),
        date: page.date,
      }
    })
  const has = () => true
  return withLayoutAttribute(
    env.render(
      layoutTemplatePath('archive'),
      baseContext(heading(lang, 'Aktuelles', 'News'), lang, site, nav, footer, (language) => routePath('/blog/', language, site), has, { items }),
    ),
    'archive',
  )
}

function renderCalendar(
  env: nunjucks.Environment,
  lang: Lang,
  site: SiteConfig,
  nav: NavItem[],
  footer: NavItem[],
  events: EventDoc[],
  places: Map<string, PlaceDoc>,
  hints: boolean,
): string {
  const dated = calendarEvents(events, lang, site, hints)
  const months = buildMonths(dated, lang, new Date(), 5, site.timezone)
  const has = () => true
  return withLayoutAttribute(
    env.render(
      layoutTemplatePath('calendar'),
      baseContext(heading(lang, 'Kalender', 'Calendar'), lang, site, nav, footer, (language) => routePath('/kalender/', language, site), has, {
        months,
        weekdays: weekdayLabels(lang),
        upcoming: upcomingEvents(events, lang, site, places, hints),
        ical: `/kalender/${site.id}.ics`,
      }),
    ),
    'calendar',
  )
}

function renderEvent(
  env: nunjucks.Environment,
  event: EventDoc,
  lang: Lang,
  site: SiteConfig,
  fields: ReturnType<typeof readEventFields>,
  nav: NavItem[],
  footer: NavItem[],
  places: Map<string, PlaceDoc>,
  hints: boolean,
): string {
  const place = places.get(event.place)
  const file = eventContentFile(event.slug)
  const bodySource = event.body[lang] || ''
  const has = (language: string) => Boolean((event.body[language] ?? '').trim())
  const body = safe(file && hints ? markBody(bodySource, file, `body.${lang}`) : renderContent(bodySource))
  return withLayoutAttribute(
    env.render(
      layoutTemplatePath('event'),
      baseContext(eventTitle(event, lang, hints), lang, site, nav, footer, (language) => eventUrl(event.slug, language, site), has, {
        body,
        dates: event.dates,
        place: placeText(place, lang, hints) || event.place,
        address: placeAddress(place, hints),
        categories: event.categories,
        shownFields: shownEventFields(event, fields, lang),
      }),
    ),
    'event',
  )
}

function renderEventIndex(env: nunjucks.Environment, lang: Lang, site: SiteConfig, nav: NavItem[], footer: NavItem[], events: EventDoc[], hints: boolean): string {
  const items = events.map((event) => ({
    title: eventTitle(event, lang, hints),
    href: eventUrl(event.slug, lang, site),
    date: event.dates[0]?.start.slice(0, 10),
  }))
  const has = () => true
  return withLayoutAttribute(
    env.render(
      layoutTemplatePath('archive'),
      baseContext(heading(lang, 'Termine', 'Events'), lang, site, nav, footer, (language) => routePath('/events/', language, site), has, { items }),
    ),
    'archive',
  )
}

function baseContext(
  title: string,
  lang: Lang,
  site: SiteConfig,
  nav: NavItem[],
  footer: NavItem[],
  hrefFor: (lang: string) => string,
  hasContent: (lang: string) => boolean,
  extra: Record<string, unknown>,
) {
  const prefix = prefixFor(lang, site)
  const alternates = site.languages
    .filter((language) => language.id !== lang && hasContent(language.id))
    .map((language) => ({ href: hrefFor(language.id), label: language.label, hreflang: language.id }))
  return {
    title,
    lang,
    name: site.name,
    prefix,
    nav: localizeNav(nav, lang, prefix),
    footer: localizeNav(footer, lang, prefix),
    alternate: alternates[0]?.href ?? hrefFor(otherLang(lang, site)),
    showAlternate: alternates.length > 0,
    alternates,
    year: new Date().getFullYear(),
    ...extra,
  }
}

function localizeNav(items: NavItem[], lang: Lang, prefix: string): { href: string; label: string; children?: { href: string; label: string }[] }[] {
  return items.map((item) => ({
    href: item.href.startsWith('http') ? item.href : `${prefix}${item.href}`,
    label: item.label[lang] || item.label.de,
    children: item.children ? localizeNav(item.children, lang, prefix) : undefined,
  }))
}

function upcomingEvents(events: EventDoc[], lang: Lang, site: SiteConfig, places: Map<string, PlaceDoc>, hints: boolean) {
  const now = Date.now()
  return events
    .flatMap((event) =>
      event.dates
        .filter((date) => new Date(date.start).getTime() >= now - 24 * 60 * 60 * 1000)
        .map((date) => ({
          title: eventTitle(event, lang, hints),
          href: eventUrl(event.slug, lang, site),
          start: date.start,
          place: placeText(places.get(event.place), lang, hints) || event.place,
        })),
    )
    .sort((a, b) => a.start.localeCompare(b.start))
}

function calendarEvents(events: EventDoc[], lang: Lang, site: SiteConfig, hints: boolean): CalendarEvent[] {
  return events.flatMap((event) =>
    event.dates.flatMap((date) => {
      const start = new Date(date.start)
      if (Number.isNaN(start.getTime())) return []
      const end = date.end ? new Date(date.end) : undefined
      return [{
        slug: event.slug,
        title: eventTitle(event, lang, hints),
        href: eventUrl(event.slug, lang, site),
        start,
        end: end && !Number.isNaN(end.getTime()) ? end : undefined,
      }]
    }),
  )
}

// Nunjucks escapes everything it prints. A value that is already HTML must say so.
function safe(html: string): unknown {
  return (nunjucks.runtime as unknown as { markSafe: (value: string) => unknown }).markSafe(html)
}

function tag(text: string, file: string, field: string, hints: boolean): string {
  if (!hints || !text) return text
  return markContent(text, { file, field })
}

function eventTitle(event: EventDoc, lang: string, hints: boolean): string {
  const text = event.title[lang]
  const file = eventContentFile(event.slug)
  if (!text) return event.slug
  if (!file) return text
  return tag(text, file, `title.${lang}`, hints)
}

function placeText(place: PlaceDoc | undefined, lang: string, hints: boolean): string {
  if (!place) return ''
  let text = ''
  let field = ''
  if (place.name?.[lang]?.trim()) {
    text = place.name[lang]
    field = `name.${lang}`
  } else {
    const found = Object.entries(place.name ?? {}).find(([, value]) => value?.trim())
    if (!found) return ''
    text = found[1]
    field = `name.${found[0]}`
  }
  const file = placeContentFile(place.slug)
  if (!file) return text
  return tag(text, file, field, hints)
}

function placeAddress(place: PlaceDoc | undefined, hints: boolean): string | undefined {
  if (!place?.address) return undefined
  const file = placeContentFile(place.slug)
  if (!file) return place.address
  return tag(place.address, file, 'address', hints)
}

function prefixFor(lang: string, site: SiteConfig): string {
  return lang === site.languages[0]?.id ? '' : `/${lang}`
}

function routePath(urlPath: string, lang: string, site: SiteConfig): string {
  const prefix = prefixFor(lang, site)
  if (urlPath === '/') return prefix ? `${prefix}/` : '/'
  return `${prefix}${urlPath}`
}

/** Where the generated page of a slug and language is written. */
export function pageOutputFile(root: string, outDir: string, slug: string, lang: Lang): string {
  const url = pageUrl(slug, lang, readSiteConfig(root))
  return path.join(outDir, url.endsWith('/') ? `${url}index.html` : url)
}

export function pageUrl(slug: string, lang: Lang, site: SiteConfig): string {
  if (slug === 'home') return routePath('/', lang, site)
  return routePath(`/${slug}/`, lang, site)
}

function eventUrl(slug: string, lang: Lang, site: SiteConfig): string {
  return routePath(`/events/${slug}/`, lang, site)
}

function otherLang(lang: string, site: SiteConfig): string {
  const ids = site.languages.map((language) => language.id)
  const index = ids.indexOf(lang)
  return ids[(index + 1) % Math.max(ids.length, 1)] ?? lang
}

/** The day a content file last changed, as the sitemap tells it. */
function modifiedOf(root: string, file: string | null): { modified?: string } {
  if (!file) return {}
  try {
    return { modified: fs.statSync(path.join(root, file)).mtime.toISOString().slice(0, 10) }
  } catch {
    return {}
  }
}

/** The way down to a page: home, its parent in the menu (or the news, for a post), and the page itself. */
function trailFor(site: SiteConfig, menu: NavItem[], lang: Lang, slug: string, title: string, post: boolean, origin = site.url ?? ''): { name: string; url: string }[] {
  const defaultLang = site.languages[0]?.id ?? 'de'
  const whole = (urlPath: string) => `${origin}${urlPath}`
  const home = { name: heading(lang, 'Start', 'Home'), url: whole(routePath('/', lang, site)) }
  const own = { name: title, url: whole(pageUrl(slug, lang, site)) }
  const target = pageUrl(slug, defaultLang, site)
  const parent = menu.find((item) => item.children?.some((child) => child.href === target))
  if (parent) return [home, { name: parent.label[lang] || parent.label[defaultLang] || parent.href, url: whole(routePath(parent.href, lang, site)) }, own]
  if (post) return [home, { name: heading(lang, 'Aktuelles', 'News'), url: whole(routePath('/blog/', lang, site)) }, own]
  return [home, own]
}

function heading(lang: string, german: string, english: string): string {
  if (lang === 'de') return german
  if (lang === 'en') return english
  return english
}

function textFor(values: Record<string, string>, lang: string): string {
  return values[lang]?.trim() || Object.values(values).find((value) => value?.trim()) || ''
}

function writeHtml(outDir: string, urlPath: string, html: string, hints: boolean, behaviors: Set<string>, post: (html: string) => string = (shown) => shown): void {
  const rel = urlPath.endsWith('/') ? `${urlPath}index.html` : urlPath
  const file = path.join(outDir, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const done = addBehaviorScripts(post(hints ? addressPage(revealContentHints(html)) : html))
  for (const name of done.used) behaviors.add(name)
  fs.writeFileSync(file, done.html)
}

function copyMedia(from: string, to: string): void {
  if (!fs.existsSync(from)) return
  fs.mkdirSync(to, { recursive: true })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name === 'pictures.yml') continue
    const src = path.join(from, entry.name)
    const dest = path.join(to, entry.name)
    if (entry.isDirectory()) copyMedia(src, dest)
    else if (entry.isFile() && /\.svg$/i.test(entry.name)) copySvg(src, dest)
    else if (entry.isFile()) fs.copyFileSync(src, dest)
  }
}

/** Whatever way an SVG came into the site's files, the one a visitor gets has been cleaned. One that cannot be cleaned is not published. */
function copySvg(from: string, to: string): void {
  try {
    fs.writeFileSync(to, sanitizeSvg(fs.readFileSync(from, 'utf8')).svg)
  } catch {
    // not a safe SVG: left out of the output, and check_site reports the picture as a dead file
  }
}

/** The site's pictures as custom properties, so a stylesheet can use one (background-image: var(--asset-pattern)) without holding an address. */
export function assetsCss(assets: Record<string, string>): string {
  const lines = Object.entries(assets).map(([name, address]) => `  --asset-${name}: url("${address}");`)
  return lines.length === 0 ? '' : `:root {\n${lines.join('\n')}\n}`
}

function buildCss(designDir: string, outFile: string, fontCss = ''): void {
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  const cli = tailwindCli()
  const original = fs.readFileSync(path.join(designDir, 'styles.css'), 'utf8')
  const input = path.join(designDir, '.styles.generated.css')
  const entry = tailwindEntry().replaceAll('\\', '/')
  const imported = original.includes('@import "tailwindcss";')
    ? original.replace('@import "tailwindcss";', `@import "${entry}";`)
    : `@import "${entry}";\n${original}`
  const theme = tokensCss(readTokens(path.dirname(designDir)))
  const layoutStyles = listLayoutNames(designDir)
    .map((name) => {
      const file = path.join(layoutFolder(designDir, name), 'style.css')
      return fs.existsSync(file) ? scopeLayoutCss(name, fs.readFileSync(file, 'utf8')) : ''
    })
    .filter(Boolean)
    .join('\n')
  // Sections and behaviors add nothing to a design that has none, so an older site's stylesheet stays as it was.
  const shared = [sectionStyles(designDir), behaviorCss(designDir)].filter(Boolean).join('\n')
  fs.writeFileSync(input, `${imported}\n${fontCss}\n${theme}\n${layoutStyles}\n${shared ? `${shared}\n` : ''}`)
  try {
    const result = spawnSync(process.execPath, [cli, '--input', input, '--output', outFile], {
      cwd: designDir,
      encoding: 'utf8',
    })
    if (result.status !== 0) {
      throw new Error(`Tailwind failed: ${result.stderr || result.stdout}`)
    }
  } finally {
    fs.rmSync(input, { force: true })
  }
}

function tailwindEntry(): string {
  const relative = path.join('tailwindcss', 'index.css')
  const starts = [process.cwd(), path.dirname(fileURLToPath(import.meta.url))]
  for (const start of starts) {
    let dir = start
    for (let i = 0; i < 8; i++) {
      const direct = path.join(dir, 'node_modules', relative)
      if (fs.existsSync(direct)) return direct
      const pnpmDir = path.join(dir, 'node_modules', '.pnpm')
      if (fs.existsSync(pnpmDir)) {
        for (const entry of fs.readdirSync(pnpmDir)) {
          if (!entry.startsWith('tailwindcss@')) continue
          const nested = path.join(pnpmDir, entry, 'node_modules', relative)
          if (fs.existsSync(nested)) return nested
        }
      }
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  throw new Error('Tailwind CSS is not installed')
}

function tailwindCli(): string {
  // A static require.resolve is compiled into a numeric module id, which is not a file path.
  const relative = path.join('@tailwindcss', 'cli', 'dist', 'index.mjs')
  const starts = [process.cwd(), path.dirname(fileURLToPath(import.meta.url))]
  for (const start of starts) {
    let dir = start
    for (let i = 0; i < 8; i++) {
      const direct = path.join(dir, 'node_modules', relative)
      if (fs.existsSync(direct)) return direct
      const pnpmDir = path.join(dir, 'node_modules', '.pnpm')
      if (fs.existsSync(pnpmDir)) {
        for (const entry of fs.readdirSync(pnpmDir)) {
          if (!entry.startsWith('@tailwindcss+cli@')) continue
          const nested = path.join(pnpmDir, entry, 'node_modules', relative)
          if (fs.existsSync(nested)) return nested
        }
      }
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  throw new Error('The Tailwind CLI is not installed')
}
