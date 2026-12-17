import fs from 'node:fs'
import path from 'node:path'
import { readEventFields, readSiteConfig, readYaml, writeYaml, type EventDoc, type PlaceDoc } from '@schlor/generator'
import { groupEvents, parseIcalLocal, slugify, wallStamp, type IcalEvent } from '@schlor/importer/ical'
import { normal, readText, type ImportNotes, type SitemapGroups } from './import-coverage'
import { recordPath } from './import-pages'
import type { FetchPage } from './web-render'

export type ImportEventsInput = {
  source: string
  /** The address of the calendar feed, when it is known. Otherwise it is looked for. */
  feed?: string
  /** Past dates too. Only when the person asks. */
  past?: boolean
  /** Write events this import wrote before again. */
  refresh?: boolean
}

export type ImportEventsDeps = {
  fetchPage: FetchPage
  /** The source's sitemap in groups: its event pages are read when there is no feed, and for past events. */
  groups?(origin: string): Promise<SitemapGroups>
  /** The coverage report after the import. */
  coverage?(origin: string): Promise<string>
  now?: Date
}

/** Event pages read one by one, at most: a site without a feed, or past events. */
export const MAX_EVENT_PAGES = 150

type Occurrence = IcalEvent

const CALENDAR = /^﻿?\s*BEGIN:VCALENDAR/

function siteOrigin(input: string): string {
  return new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`).origin
}

function sameSite(a: string, b: string): boolean {
  return a.replace(/^www\./, '') === b.replace(/^www\./, '')
}

/** Calendar feeds a front page names: a link of type text/calendar, a webcal: link, a link to an .ics file or an ?ical=1 address. */
export function feedLinks(html: string, pageUrl: string): string[] {
  const base = new URL(pageUrl)
  const found: string[] = []
  const add = (href: string | undefined) => {
    if (!href) return
    try {
      const url = new URL(href.replace(/&amp;|&#038;/g, '&').replace(/^webcals?:\/\//i, 'https://'), base)
      if (sameSite(url.hostname, base.hostname) && !found.includes(url.href)) found.push(url.href)
    } catch {
      // Not an address.
    }
  }
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    if (/type\s*=\s*["']text\/calendar["']/i.test(match[0])) add(/href\s*=\s*["']([^"']+)["']/i.exec(match[0])?.[1])
  }
  for (const match of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    const href = match[1]
    if (/^webcals?:/i.test(href) || /\.ics(?:[?#]|$)/i.test(href) || /[?&](?:amp;|#038;)?ical=1\b/i.test(href)) add(href)
  }
  return found
}

/** The addresses where the common calendar plugins put their feed: Events Manager, The Events Calendar, Event Organiser. */
export function knownFeeds(origin: string): string[] {
  return [`${origin}/events.ics`, `${origin}/?ical=1`, `${origin}/events/?ical=1`, `${origin}/feed/eo-events/`]
}

/** The calendar feed of a site, or null. The front page is read first; then the usual addresses are tried, one at a time. */
export async function findEventFeed(source: string, fetchPage: FetchPage): Promise<{ origin: string; feed: string | null; body: string }> {
  const asked = siteOrigin(source)
  const front = await readText(fetchPage, `${asked}/`, 'text/html,*/*;q=0.1', 1_000_000)
  const origin = front ? new URL(front.url).origin : asked
  const candidates = [...(front ? feedLinks(front.body, front.url) : []), ...knownFeeds(origin)]
  for (const url of [...new Set(candidates)].slice(0, 8)) {
    const read = await readText(fetchPage, url, 'text/calendar,*/*;q=0.1', 4_000_000)
    if (read && CALENDAR.test(read.body)) return { origin, feed: read.url, body: read.body }
  }
  return { origin, feed: null, body: '' }
}

/** A feed address asked for every date, past ones too (Events Manager reads scope; others ignore it and send what they send). */
export function pastFeed(feed: string): string {
  const url = new URL(feed)
  url.searchParams.set('scope', 'all')
  url.searchParams.set('limit', '0')
  return url.href
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&#8217;/g, '’')
    .replace(/&#(\d+);/g, (_whole, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_whole, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function typeIsEvent(type: unknown): boolean {
  const types = Array.isArray(type) ? type : [type]
  return types.some((item) => typeof item === 'string' && /Event$/.test(item))
}

function addressText(address: unknown): string {
  if (typeof address === 'string') return address
  if (!address || typeof address !== 'object') return ''
  const a = address as Record<string, unknown>
  const town = [a.postalCode, a.addressLocality].filter((part) => typeof part === 'string' && part.trim()).join(' ')
  return [a.streetAddress, town, a.addressCountry].filter((part) => typeof part === 'string' && part.trim()).join(', ')
}

/** A time from a page (ISO, maybe with an offset) as the site's wall clock. */
export function localTime(value: string, timeZone: string): string {
  const text = value.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(text)) return text.slice(0, 16)
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? '' : wallStamp(date, timeZone)
}

/** The events a page describes in its structured data (schema.org Event, as most calendar plugins and SEO plugins write it). */
export function eventsInPage(html: string, pageUrl: string, timeZone: string): Occurrence[] {
  const found: Occurrence[] = []
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item)
      return
    }
    if (!node || typeof node !== 'object') return
    const item = node as Record<string, unknown>
    if (item['@graph']) visit(item['@graph'])
    if (!typeIsEvent(item['@type'])) return
    const start = typeof item.startDate === 'string' ? localTime(item.startDate, timeZone) : ''
    const name = typeof item.name === 'string' ? decodeEntities(item.name).trim() : ''
    if (!start || !name) return
    const places = (Array.isArray(item.location) ? item.location : [item.location]).filter(Boolean) as Record<string, unknown>[]
    const place = places[0]
    const location = place ? [typeof place.name === 'string' ? decodeEntities(place.name) : '', addressText(place.address)].filter(Boolean).join(', ') : ''
    found.push({
      uid: typeof item.url === 'string' ? item.url : pageUrl,
      summary: name,
      description: typeof item.description === 'string' ? decodeEntities(item.description) : '',
      location,
      categories: [],
      url: typeof item.url === 'string' ? item.url : pageUrl,
      start,
      end: typeof item.endDate === 'string' ? localTime(item.endDate, timeZone) || undefined : undefined,
    })
  }
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visit(JSON.parse(match[1]))
    } catch {
      // Broken structured data says nothing.
    }
  }
  return found
}

// Places.

const COUNTRIES = /^(?:österreich|oesterreich|austria|deutschland|germany|schweiz|switzerland|suisse|italia|italien|france|frankreich)$/i
const STREET = /\p{L}[\p{L}.'-]*\.?\s+\d+[a-z]?(?:\s*[/-]\s*\d+[a-z]?)*\b/iu

export type PlaceGuess = { name: string; address: string; addressOnly: boolean }

function fold(text: string): string {
  return text
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\bstrasse\b|\bstr\b\.?|strasse\b/g, 'str')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** The parts of an address once each, a postcode next to its town ("1110 Wien"), and nothing that is only a country. */
export function tidyAddress(parts: string[]): string {
  const once: string[] = []
  for (const part of parts.map((item) => item.trim()).filter(Boolean)) if (!once.some((item) => fold(item) === fold(part))) once.push(part)
  const merged: string[] = []
  for (let i = 0; i < once.length; i += 1) {
    const part = once[i]
    if (/^\d{4,5}$/.test(part)) {
      const before = merged.at(-1)
      if (before && !/\d/.test(before) && !COUNTRIES.test(before)) {
        merged[merged.length - 1] = `${part} ${before}`
        continue
      }
      const after = once[i + 1]
      if (after && !/\d/.test(after) && !COUNTRIES.test(after)) {
        merged.push(`${part} ${after}`)
        i += 1
        continue
      }
    }
    merged.push(part)
  }
  return merged.every((part) => COUNTRIES.test(part)) ? '' : merged.join(', ')
}

/** A place from a feed's location text: "Name, street, town, …", or an address alone ("Rappachgasse 26, 1110 Wien"). */
export function parseLocation(text: string): PlaceGuess | null {
  const parts = text.split(',').map((part) => part.trim()).filter(Boolean)
  if (parts.length === 0) return null
  if (STREET.test(parts[0])) {
    const address = tidyAddress(parts)
    return { name: address, address, addressOnly: true }
  }
  const name = parts[0]
  return { name, address: tidyAddress(parts.slice(1).filter((part) => fold(part) !== fold(name))), addressOnly: false }
}

function streetKey(address: string | undefined): string {
  const street = (address ?? '').split(',').find((part) => STREET.test(part))
  return street ? fold(street) : ''
}

function postcode(address: string | undefined): string {
  return (address ?? '').split(',').filter((part) => !STREET.test(part)).join(' ').match(/\b\d{4,5}\b/)?.[0] ?? ''
}

/** Two addresses are one place when the street and number are the same, and the postcode too where both have one. */
export function sameAddress(a: string | undefined, b: string | undefined): boolean {
  const street = streetKey(a)
  if (!street || street !== streetKey(b)) return false
  const one = postcode(a)
  const two = postcode(b)
  return !one || !two || one === two
}

function placeNames(place: PlaceDoc): Set<string> {
  const names = new Set<string>()
  for (const name of Object.values(place.name ?? {})) {
    if (!name) continue
    names.add(fold(name))
    names.add(fold(name.split(',')[0]))
  }
  names.add(fold(place.slug.replace(/-/g, ' ')))
  return names
}

/** The place of this site a guess is: by its name (and the address, where both have one), or by the address alone. */
export function matchPlace(guess: PlaceGuess, places: PlaceDoc[], before: Set<string>): PlaceDoc | null {
  const ranked = [...places].sort((a, b) => Number(before.has(b.slug)) - Number(before.has(a.slug)) || Number(b.onPremises) - Number(a.onPremises) || a.slug.localeCompare(b.slug))
  if (!guess.addressOnly) {
    const name = fold(guess.name)
    return (
      ranked.find((place) => {
        if (!placeNames(place).has(name)) return false
        const theirs = place.address ?? Object.values(place.name ?? {})[0]
        return !streetKey(guess.address) || !streetKey(theirs) || sameAddress(guess.address, theirs)
      }) ?? null
    )
  }
  return ranked.find((place) => sameAddress(guess.address, place.address ?? Object.values(place.name ?? {}).join(', '))) ?? null
}

// Words.

const WORDS: Record<string, Set<string>> = {
  de: new Set('der die das und ist nicht mit für auf bei wir ein eine einen zu zum zur im den dem von gibt es sich auch oder wie wird werden sind ihr euch uns unser unsere alle vor nach über ohne ganz mehr kommt kommen eintritt uhr'.split(' ')),
  en: new Set('the and is not with for on at we a to of you all are your our us be will this that by from or more no just come free'.split(' ')),
}

function languageOf(paragraph: string): string | null {
  const counts: Record<string, number> = { de: 0, en: 0 }
  for (const word of paragraph.toLowerCase().split(/[^\p{L}']+/u)) for (const lang of ['de', 'en']) if (WORDS[lang].has(word)) counts[lang] += 1
  if (counts.de === counts.en) return null
  return counts.de > counts.en ? 'de' : 'en'
}

function escapeMarkdown(text: string): string {
  return text.replace(/([\\*_`])/g, '\\$1')
}

/**
 * The text of an event as markdown, per language. A description that has a German part and then an English part (or the other
 * way round), as many bilingual sites write it, is split there; otherwise it is all in the site's first language. Nothing is translated.
 */
export function eventBody(description: string, languages: string[]): Record<string, string> {
  const paragraphs = description
    .replace(/\r/g, '')
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .replace(/\s+/g, ' ')
        .replace(/([\p{Ll}])\.(\p{Lu})/gu, '$1. $2')
        .trim(),
    )
    .filter(Boolean)
  const [first] = languages
  const known = languages.filter((lang) => WORDS[lang])
  if (paragraphs.length === 0) return { [first]: '' }
  if (known.length >= 2) {
    const marks = paragraphs.map(languageOf)
    for (let k = 1; k < paragraphs.length; k += 1) {
      const before = new Set(marks.slice(0, k).filter((mark): mark is string => Boolean(mark)))
      const after = new Set(marks.slice(k).filter((mark): mark is string => Boolean(mark)))
      if (before.size !== 1 || after.size !== 1 || marks[k] === null) continue
      const a = [...before][0]
      const b = [...after][0]
      if (a === b || !languages.includes(a) || !languages.includes(b)) continue
      return { [a]: paragraphs.slice(0, k).map(escapeMarkdown).join('\n\n'), [b]: paragraphs.slice(k).map(escapeMarkdown).join('\n\n') }
    }
  }
  return { [first]: paragraphs.map(escapeMarkdown).join('\n\n') }
}

// The import.

type Record_ = ImportNotes & { source?: string; pages?: Record<string, string>; pictures?: Record<string, string>; aliases?: Record<string, string> }

function readDir<T>(root: string, folder: 'events' | 'places', empty: (slug: string) => T): T[] {
  const dir = path.join(root, 'content', folder)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.yml'))
    .sort()
    .map((name) => readYaml<T>(path.join(dir, name), empty(name.replace(/\.yml$/, ''))))
}

function freeSlug(base: string, taken: (slug: string) => boolean): string {
  const stem = base || 'termin'
  if (!taken(stem)) return stem
  for (let i = 2; ; i += 1) if (!taken(`${stem}-${i}`)) return `${stem}-${i}`
}

function upcoming(date: { start: string; end?: string }, now: string): boolean {
  const last = date.end || date.start
  return last.length <= 10 ? last >= now.slice(0, 10) : last >= now
}

function sourcePath(url: string | undefined, origin: string): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url, origin)
    return sameSite(parsed.hostname, new URL(origin).hostname) ? normal(parsed.pathname) : null
  } catch {
    return null
  }
}

function shownDate(start: string): string {
  const [day, time] = start.split('T')
  const [y, m, d] = day.split('-')
  return `${Number(d)}.${Number(m)}.${y}${time ? ` ${time}` : ''}`
}

/** Take a source site's events into content/events and their places into content/places, from its calendar feed or its event pages. */
export async function importEvents(root: string, input: ImportEventsInput, deps: ImportEventsDeps): Promise<string> {
  const site = readSiteConfig(root)
  const languages = site.languages.map((language) => language.id)
  const timeZone = site.timezone
  const nowStamp = wallStamp(deps.now ?? new Date(), timeZone)
  const notes: string[] = []

  // 1. The dates: from the feed, then from the event pages the feed does not cover.
  let origin = siteOrigin(input.source)
  let feed: string | null = null
  let feedBody = ''
  if (input.feed?.trim()) {
    const read = await readText(deps.fetchPage, new URL(input.feed.trim().replace(/^webcals?:\/\//i, 'https://'), `${origin}/`).href, 'text/calendar,*/*;q=0.1', 4_000_000)
    if (!read || !CALENDAR.test(read.body)) throw new Error(`${input.feed} is not a calendar feed (iCal). Leave feed out, and the tool looks for one.`)
    feed = read.url
    feedBody = read.body
  } else {
    const found = await findEventFeed(input.source, deps.fetchPage)
    origin = found.origin
    feed = found.feed
    feedBody = found.body
  }
  const occurrences: Occurrence[] = feed ? parseIcalLocal(feedBody, timeZone) : []
  if (feed && input.past) {
    const all = await readText(deps.fetchPage, pastFeed(feed), 'text/calendar,*/*;q=0.1', 8_000_000)
    if (all && CALENDAR.test(all.body)) occurrences.push(...parseIcalLocal(all.body, timeZone))
  }
  let pagesRead = 0
  let pagesLeft = 0
  if ((!feed || input.past) && deps.groups) {
    const covered = new Set(occurrences.map((item) => sourcePath(item.url, origin)).filter(Boolean))
    const groups = await deps.groups(origin).catch(() => null)
    const all = groups?.paths.events ?? []
    const parentsOf = new Set(all.filter((item) => all.some((other) => other.startsWith(`${item}/`))))
    const toRead = all.filter((item) => !covered.has(item) && !parentsOf.has(item))
    pagesLeft = Math.max(0, toRead.length - MAX_EVENT_PAGES)
    const queue = toRead.slice(0, MAX_EVENT_PAGES)
    let next = 0
    const worker = async () => {
      while (next < queue.length) {
        const address = `${origin}${queue[next++]}`
        const read = await readText(deps.fetchPage, address, 'text/html,*/*;q=0.1', 1_500_000)
        pagesRead += 1
        if (read) occurrences.push(...eventsInPage(read.body, read.url, timeZone))
      }
    }
    await Promise.all([worker(), worker(), worker()])
  }
  if (!feed && occurrences.length === 0) {
    return [
      `Found no calendar feed (iCal) on ${origin}${pagesRead > 0 ? `, and its ${pagesRead} event pages hold no dates the tool can read` : ''}.`,
      'Ask the person for the address of the feed (often a link "iCal", "Abonnieren" or "Export" on the calendar page) and call import_events with feed, or write the events with write_event.',
    ].join(' ')
  }

  // 2. Events: one per event page (or title), with the dates that are still to come unless past ones were asked for.
  const repeating = new Set(occurrences.filter((item) => item.rrule).map((item) => item.summary))
  const series = groupEvents(occurrences)
  let pastOnly = 0
  const kept = series
    .map((event) => ({ ...event, dates: input.past ? event.dates : event.dates.filter((date) => upcoming(date, nowStamp)) }))
    .filter((event) => {
      if (event.dates.length > 0) return true
      pastOnly += 1
      return false
    })

  // 3. Places, matched by name and address; then the events, unless this site has them.
  const stored = readYaml<Record_>(recordPath(root), {})
  const record: Record_ = { ...stored, source: stored.source || origin }
  const ours = stored.source === undefined || stored.source === '' || stored.source === origin
  const events = { ...(record.events ?? {}) }
  const duplicates = { ...(record.eventDuplicates ?? {}) }
  const places = readDir<PlaceDoc>(root, 'places', (slug) => ({ slug, name: {}, onPremises: false }))
  const before = new Set(places.map((place) => place.slug))
  const existing = readDir<EventDoc>(root, 'events', (slug) => ({ slug, title: {}, body: {}, place: '', categories: [], dates: [] }))
  const written = new Set(Object.values(record.events ?? {}))
  const fields = readEventFields(root)
  const options = new Map<string, { field: string; option: string }>()
  for (const field of fields) {
    for (const option of field.options) {
      for (const label of [option.id, ...Object.values(option.label ?? {})]) if (label && !options.has(fold(label))) options.set(fold(label), { field: field.id, option: option.id })
    }
  }
  const unknownCategories = new Map<string, number>()
  const newPlaces: PlaceDoc[] = []
  const matchedPlaces = new Set<string>()
  const done: { event: EventDoc; source: string | null }[] = []
  const already: string[] = []
  const same: string[] = []
  const missingLanguage = new Set<string>()
  let fallbackPlace: PlaceDoc | null = null

  const placeFor = (location: string): string => {
    const guess = parseLocation(location)
    if (!guess) {
      // An event without a place is at the project's own place, when the site has one.
      fallbackPlace ??= places.find((place) => place.onPremises) ?? null
      if (fallbackPlace) return fallbackPlace.slug
      const made: PlaceDoc = { slug: freeSlug(slugify(site.name), (slug) => places.some((place) => place.slug === slug)), name: Object.fromEntries(languages.map((lang) => [lang, site.name])), onPremises: true }
      places.push(made)
      newPlaces.push(made)
      fallbackPlace = made
      return made.slug
    }
    const found = matchPlace(guess, places, before)
    if (found) {
      if (before.has(found.slug)) matchedPlaces.add(found.slug)
      return found.slug
    }
    const onPremises = places.some((place) => place.onPremises && sameAddress(guess.address, place.address))
    const made: PlaceDoc = {
      slug: freeSlug(slugify(guess.addressOnly ? guess.address.split(',')[0] : guess.name), (slug) => places.some((place) => place.slug === slug)),
      name: Object.fromEntries(languages.map((lang) => [lang, guess.name])),
      ...(guess.address ? { address: guess.address } : {}),
      onPremises,
    }
    places.push(made)
    newPlaces.push(made)
    return made.slug
  }

  for (const event of kept) {
    const source = sourcePath(event.url, origin)
    const key = source ?? `uid:${event.uid || event.slug}`
    const days = new Set(event.dates.map((date) => date.start.slice(0, 10)))
    const title = fold(event.summary)
    const twin = existing.find(
      (other) =>
        !written.has(other.slug) &&
        (other.slug === event.slug || (Object.values(other.title ?? {}).some((text) => fold(text) === title) && (other.dates ?? []).some((date) => days.has(String(date.start).slice(0, 10))))),
    )
    if (twin) {
      duplicates[key] = twin.slug
      same.push(`${twin.slug}${source ? ` (${source})` : ''}`)
      continue
    }
    const mine = events[key]
    if (mine && existing.some((other) => other.slug === mine) && !input.refresh) {
      already.push(mine)
      continue
    }
    const slug = mine ?? freeSlug(event.slug, (candidate) => existing.some((other) => other.slug === candidate) || done.some((item) => item.event.slug === candidate))
    const categories: string[] = []
    const eventFields: Record<string, string> = {}
    for (const label of event.categories) {
      const hit = options.get(fold(label))
      if (!hit) unknownCategories.set(label, (unknownCategories.get(label) ?? 0) + 1)
      else if (hit.field === 'categories') {
        if (!categories.includes(hit.option)) categories.push(hit.option)
      } else eventFields[hit.field] ??= hit.option
    }
    const body = eventBody(event.description, languages)
    const title_: Record<string, string> = {}
    for (const lang of languages) if (lang === languages[0] || body[lang]) title_[lang] = event.summary
    for (const language of site.languages) if (!language.optional && !body[language.id]) missingLanguage.add(language.label)
    const doc: EventDoc = {
      slug,
      title: title_,
      body,
      place: placeFor(event.location),
      categories,
      ...(Object.keys(eventFields).length > 0 ? { fields: eventFields } : {}),
      dates: event.dates.map((date) => (date.end ? { start: date.start, end: date.end } : { start: date.start })),
    }
    done.push({ event: doc, source: key })
  }

  for (const place of newPlaces) writeYaml(path.join(root, 'content', 'places', `${place.slug}.yml`), place)
  for (const { event, source } of done) {
    writeYaml(path.join(root, 'content', 'events', `${event.slug}.yml`), event)
    if (source) events[source] = event.slug
  }
  if (ours) {
    record.events = events
    record.eventDuplicates = duplicates
    record.eventFeed = { url: feed ?? `${origin} (event pages)`, past: Boolean(input.past || stored.eventFeed?.past) }
    writeYaml(recordPath(root), record)
  }

  // 4. What happened, in numbers.
  const dates = done.reduce((sum, item) => sum + item.event.dates.length, 0)
  const from = feed ? `the calendar feed ${feed}` : `${pagesRead} event pages of ${origin}`
  const lines = [
    done.length === 0
      ? `No new event from ${from}.`
      : `Imported ${done.length} event${done.length === 1 ? '' : 's'} with ${dates} date${dates === 1 ? '' : 's'} from ${from}${input.past ? ', past dates included' : ', upcoming dates only'}.`,
    ...done.slice(0, 15).map(({ event }) => `- ${event.slug}: ${event.title[languages[0]]}, ${shownDate(event.dates[0].start)}${event.dates.length > 1 ? ` and ${event.dates.length - 1} more` : ''}, at ${event.place}`),
  ]
  if (done.length > 15) lines.push(`… and ${done.length - 15} more.`)
  const placeLines: string[] = []
  if (newPlaces.length > 0) placeLines.push(`${newPlaces.length} new: ${newPlaces.map((place) => `${place.slug} (${place.name[languages[0]]}${place.address && place.address !== place.name[languages[0]] ? `, ${place.address}` : ''}${place.onPremises ? ', on the premises' : ''})`).join('; ')}`)
  if (matchedPlaces.size > 0) placeLines.push(`${matchedPlaces.size} this site had already: ${[...matchedPlaces].join(', ')}`)
  if (placeLines.length > 0) lines.push('', `Places: ${placeLines.join('. ')}.`)
  const left: string[] = []
  if (same.length > 0) left.push(`${same.length} event${same.length === 1 ? ' is' : 's are'} on this site already and left as ${same.length === 1 ? 'it is' : 'they are'}: ${same.slice(0, 6).join(', ')}${same.length > 6 ? ', …' : ''}.`)
  if (already.length > 0) left.push(`${already.length} events were imported before and are left as they are (refresh: true writes them again): ${already.slice(0, 6).join(', ')}.`)
  if (pastOnly > 0) left.push(`${pastOnly} event${pastOnly === 1 ? '' : 's'} in the feed ${pastOnly === 1 ? 'has' : 'have'} only past dates${input.past ? '' : '; past: true takes them, only when the person asks'}.`)
  if (!input.past) left.push('Past events are not taken unless the person asks for them (past: true).')
  if (unknownCategories.size > 0) {
    left.push(
      `Categories that are no option of this site, so the events do not have them: ${[...unknownCategories].map(([label, count]) => `${label} (${count})`).join(', ')}. Ask the person before adding them as options to design/fields.yml or categories.yml, then call import_events again with refresh.`,
    )
  }
  if (repeating.size > 0) left.push(`${repeating.size} events repeat by a rule in the feed, and only the dates the feed lists were taken: ${[...repeating].slice(0, 3).join(', ')}.`)
  if (missingLanguage.size > 0) left.push(`Some events have no ${[...missingLanguage].join(' or ')} text, because the source has none; nothing was translated.`)
  if (pagesLeft > 0) left.push(`${pagesLeft} more event pages were not read: ${MAX_EVENT_PAGES} is the limit for one call.`)
  if (!ours) left.push(`The import record names another source site (${stored.source}), so these events are not in it.`)
  if (left.length > 0) lines.push('', 'Not imported:', ...left.map((line) => `- ${line}`))
  if (deps.coverage && ours) {
    const report = await deps.coverage(origin).catch(() => '')
    if (report) lines.push('', report)
  }
  return lines.join('\n')
}

/** A line for site_map: whether a site publishes a calendar, and how many upcoming events it lists. */
export async function eventFeedNote(source: string, fetchPage: FetchPage, timeZone: string, now = new Date()): Promise<string> {
  const found = await findEventFeed(source, fetchPage)
  if (!found.feed) return ''
  const nowStamp = wallStamp(now, timeZone)
  const series = groupEvents(parseIcalLocal(found.body, timeZone))
    .map((event) => event.dates.filter((date) => upcoming(date, nowStamp)).length)
    .filter((count) => count > 0)
  const dates = series.reduce((sum, count) => sum + count, 0)
  return `Events: the site publishes a calendar feed (${found.feed}) with ${series.length} upcoming event${series.length === 1 ? '' : 's'} (${dates} date${dates === 1 ? '' : 's'}). import_events takes them into the calendar, with their places; past events only when the person asks.`
}
