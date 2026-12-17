import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readYaml, writeYaml, type EventDoc, type PlaceDoc } from '@schlor/generator'
import { ensureGit } from './git'
import { coverage, formatCoverage, type SitemapGroups } from './import-coverage'
import { eventBody, eventsInPage, feedLinks, importEvents, matchPlace, parseLocation, sameAddress, tidyAddress } from './import-events'
import { recordPath } from './import-pages'
import type { FetchPage } from './web-render'

const FIXTURES = path.join(import.meta.dirname, '..', '..', '..', 'packages', 'importer', 'src', 'fixtures')
const feed = fs.readFileSync(path.join(FIXTURES, 'events-manager.ics'), 'utf8')
const NOW = new Date('2026-12-17T12:00:00Z')

/** A small web: address path (with its query) to what it answers. Every request is noted. */
function web(pages: Record<string, string>): FetchPage & { asked: string[] } {
  const asked: string[] = []
  const fetch_: FetchPage = async (url: string) => {
    asked.push(url)
    const parsed = new URL(url)
    const body = pages[`${parsed.pathname}${parsed.search}`] ?? pages[parsed.pathname]
    if (body === undefined) return new Response('not found', { status: 404 })
    return new Response(body, { status: 200, headers: { 'content-type': body.startsWith('BEGIN:VCALENDAR') ? 'text/calendar' : 'text/html' } })
  }
  return Object.assign(fetch_, { asked })
}

function site(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-events-'))
  ensureGit(root)
  writeYaml(path.join(root, 'design', 'site.yml'), { name: 'Haus', id: 'haus', timezone: 'Europe/Vienna', languages: [{ id: 'de', label: 'Deutsch' }, { id: 'en', label: 'English', optional: true }] })
  writeYaml(path.join(root, 'design', 'categories.yml'), [
    { id: 'beisl', de: 'Café/Beisl', en: 'Café/pub' },
    { id: 'mitmachen', de: 'Mitmachen', en: 'Hands-on' },
  ])
  writeYaml(path.join(root, 'design', 'fields.yml'), [
    { id: 'entry', label: { de: 'Eintritt', en: 'Admission' }, show: true, multiple: false, options: [{ id: 'free', label: { de: 'Freier Eintritt', en: 'Free' } }] },
  ])
  fs.rmSync(path.join(root, 'content', 'events'), { recursive: true, force: true })
  fs.rmSync(path.join(root, 'content', 'places'), { recursive: true, force: true })
  writeYaml(path.join(root, 'content', 'places', 'haus.yml'), { slug: 'haus', name: { de: 'Haus, Hofgasse 12', en: 'Haus, Hofgasse 12' }, address: 'Hofgasse 12, 1110 Wien', onPremises: true })
  writeYaml(path.join(root, 'content', 'events', 'tischtennis-abend.yml'), {
    slug: 'tischtennis-abend',
    title: { de: 'Tischtennis-Abend', en: 'Table tennis' },
    body: { de: 'Von Hand geschrieben.', en: 'Written by hand.' },
    place: 'haus',
    categories: ['beisl'],
    dates: [{ start: '2027-01-14T19:00', end: '2027-01-14T22:00' }],
  })
  return root
}

test('a front page names its calendar feed by a link, a webcal address or an .ics file', () => {
  const html = `<link rel="alternate" type="text/calendar" title="Termine" href="/kalender/feed.ics">
    <a href="webcal://haus.example/?ical=1">Abonnieren</a><a href="https://other.example/x.ics">fremd</a><a href="/events/a/">a</a>`
  assert.deepEqual(feedLinks(html, 'https://haus.example/'), ['https://haus.example/kalender/feed.ics', 'https://haus.example/?ical=1'])
})

test('a location text becomes a place with a name and a tidy address', () => {
  assert.deepEqual(parseLocation('Rappachgasse 26, 1110 Wien, , '), { name: 'Rappachgasse 26, 1110 Wien', address: 'Rappachgasse 26, 1110 Wien', addressOnly: true })
  assert.deepEqual(parseLocation('SchloR, Rappachgasse 26, Wien, Wien, 1110, Wien, Österreich'), { name: 'SchloR', address: 'Rappachgasse 26, 1110 Wien, Österreich', addressOnly: false })
  assert.deepEqual(parseLocation('online, , '), { name: 'online', address: '', addressOnly: false })
  assert.deepEqual(parseLocation('Online, Online, Online, Österreich'), { name: 'Online', address: '', addressOnly: false })
  assert.equal(parseLocation(' , '), null)
  assert.equal(tidyAddress(['Friedhofstraße 6', 'Linz', '4040', 'Österreich']), 'Friedhofstraße 6, 4040 Linz, Österreich')
  assert.ok(sameAddress('Rappachgasse 26, Wien, 1110', 'Rappachgasse 26, 1110 Wien'))
  assert.ok(sameAddress('Hauptstraße 3, 1010 Wien', 'Hauptstr. 3, Wien'))
  assert.ok(!sameAddress('Rappachgasse 26, 1110 Wien', 'Rappachgasse 26, 4020 Linz'))
  assert.ok(!sameAddress('Karlsplatz, Wien', 'Karlsplatz, Wien'), 'no street number, no match by address alone')
})

test('places are matched by name and address, and an address alone finds the place that is there', () => {
  const schlor: PlaceDoc = { slug: 'schlor', name: { de: 'SchloR, Rappachgasse 26' }, address: 'Rappachgasse 26, 1110 Wien', onPremises: true }
  const elsewhere: PlaceDoc = { slug: 'schlor-linz', name: { de: 'SchloR' }, address: 'Landstraße 1, 4020 Linz', onPremises: false }
  const trap: PlaceDoc = { slug: 'trap', name: { de: 'TRap' }, address: 'Rappachgasse 26, 1110 Wien', onPremises: true }
  const places = [elsewhere, schlor, trap]
  const before = new Set(['schlor', 'schlor-linz'])
  const guess = (text: string) => parseLocation(text) ?? assert.fail(text)
  assert.equal(matchPlace(guess('SchloR, Rappachgasse 26, Wien, 1110, Österreich'), places, before)?.slug, 'schlor')
  assert.equal(matchPlace(guess('SchloR, Landstraße 1, Linz, 4020'), places, before)?.slug, 'schlor-linz')
  assert.equal(matchPlace(guess('Rappachgasse 26, 1110 Wien, , '), places, before)?.slug, 'schlor', 'the place the site had before wins over one made in this import')
  assert.equal(matchPlace(guess('TRap, Rappachgasse 26, Wien, 1110'), places, before)?.slug, 'trap')
  assert.equal(matchPlace(guess('CRAP, Rappachgasse 26, Wien, 1110'), places, before), null, 'another name at the same address is another place')
  assert.equal(matchPlace(guess('Online'), [...places, { slug: 'online', name: { de: 'online' }, onPremises: false }], before)?.slug, 'online')
})

test('a description in German and then English is split into the two languages, and nothing is translated', () => {
  const text = 'Winter: Tischtennis im Hof \n\nEinfach vorbeikommen und was trinken.Wir stellen die Platte auf.\n\nWinter: Table tennis at the house\n\nJust drop by and grab a drink.'
  const body = eventBody(text, ['de', 'en'])
  assert.equal(body.de, 'Winter: Tischtennis im Hof\n\nEinfach vorbeikommen und was trinken. Wir stellen die Platte auf.')
  assert.equal(body.en, 'Winter: Table tennis at the house\n\nJust drop by and grab a drink.')
  assert.deepEqual(eventBody('Nur ein Satz für alle Nutzer*innen.', ['de', 'en']), { de: 'Nur ein Satz für alle Nutzer\\*innen.' })
  assert.deepEqual(eventBody('Only English here, for all of you.', ['de']), { de: 'Only English here, for all of you.' })
  assert.deepEqual(eventBody('', ['de', 'en']), { de: '' })
})

test('the structured data of an event page gives its name, times as the site’s clock, and place', () => {
  const html = `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":"Event","name":"Lesung &amp; Musik","url":"https://haus.example/events/lesung/","startDate":"2027-01-10T19:00:00+01:00","endDate":"2027-01-10T21:00:00+01:00","description":"Im Saal.","location":{"@type":"Place","name":"Saal","address":{"@type":"PostalAddress","streetAddress":"Hofgasse 12","postalCode":"1110","addressLocality":"Wien"}}}]}</script>
    <script type="application/ld+json">{broken</script>`
  const [event] = eventsInPage(html, 'https://haus.example/events/lesung/', 'Europe/Vienna')
  assert.equal(event.summary, 'Lesung & Musik')
  assert.equal(event.start, '2027-01-10T19:00')
  assert.equal(event.end, '2027-01-10T21:00')
  assert.equal(event.location, 'Saal, Hofgasse 12, 1110 Wien')
  assert.equal(eventsInPage(html.replace('"Event"', '["Event","MusicEvent"]'), 'https://haus.example/x', 'Europe/London')[0].start, '2027-01-10T18:00')
})

test('import_events takes the upcoming events of the feed, finds the places, leaves the site’s own events alone, and counts', async () => {
  const root = site()
  const handWritten = fs.readFileSync(path.join(root, 'content', 'events', 'tischtennis-abend.yml'), 'utf8')
  const placeBefore = fs.readFileSync(path.join(root, 'content', 'places', 'haus.yml'), 'utf8')
  const fetchPage = web({ '/': '<html><body>Willkommen</body></html>', '/events.ics': feed })
  const groups: SitemapGroups = {
    origin: 'https://haus.example',
    sitemap: true,
    paths: { posts: [], pages: [], events: ['/events', '/events/alt-2019', '/events/filmabend', '/events/tischtennis-abend', '/events/wintermarkt'], other: ['/locations/hof'] },
    from: { posts: [], pages: [], events: ['event-sitemap.xml'], other: ['location-sitemap.xml'] },
  }
  const result = await importEvents(root, { source: 'haus.example' }, {
    fetchPage,
    now: NOW,
    groups: async () => groups,
    coverage: async () => formatCoverage(groups, coverage(groups, readYaml(recordPath(root), { pages: {}, aliases: {} }), ['de', 'en'])),
  })
  assert.deepEqual(fetchPage.asked, ['https://haus.example/', 'https://haus.example/events.ics'], 'the feed is found without reading event pages')
  assert.match(result, /^Imported 1 event with 1 date from the calendar feed https:\/\/haus\.example\/events\.ics, upcoming dates only\./)
  assert.match(result, /- wintermarkt: Wintermarkt & Keramik, 20\.12\.2026 13:00, at werkstatt/)
  assert.match(result, /1 event is on this site already and left as it is: tischtennis-abend \(\/events\/tischtennis-abend\)/)
  assert.match(result, /1 event in the feed has only past dates; past: true takes them/)
  assert.match(result, /no option of this site, so the events do not have them: Markt \(1\)/)
  assert.match(result, /- events: 5 at the source, 1 imported \(as events or pages\), 4 left out — past events: 2 \(\/events\/alt-2019, \/events\/filmabend\); lists the site makes itself .*: 1 \(\/events\); duplicates .*: 1 \(\/events\/tischtennis-abend\)\./)
  assert.match(result, /- other: 1 at the source, 0 imported, 1 left out — lists the site makes itself/)

  assert.equal(fs.readFileSync(path.join(root, 'content', 'events', 'tischtennis-abend.yml'), 'utf8'), handWritten, 'the site’s own event is unchanged')
  assert.equal(fs.readFileSync(path.join(root, 'content', 'places', 'haus.yml'), 'utf8'), placeBefore)
  const market = readYaml<EventDoc>(path.join(root, 'content', 'events', 'wintermarkt.yml'), {} as EventDoc)
  assert.deepEqual(market.dates, [{ start: '2026-12-20T13:00', end: '2026-12-20T20:00' }])
  assert.deepEqual(market.title, { de: 'Wintermarkt & Keramik' })
  assert.equal(market.place, 'werkstatt')
  assert.deepEqual(readYaml<PlaceDoc>(path.join(root, 'content', 'places', 'werkstatt.yml'), {} as PlaceDoc), {
    slug: 'werkstatt',
    name: { de: 'Werkstatt', en: 'Werkstatt' },
    address: 'Hofgasse 12, 1110 Wien, Österreich',
    onPremises: true,
  })
  const record = readYaml<Record<string, unknown>>(recordPath(root), {})
  assert.deepEqual(record.events, { '/events/wintermarkt': 'wintermarkt' })
  assert.deepEqual(record.eventDuplicates, { '/events/tischtennis-abend': 'tischtennis-abend' })

  // A second call writes nothing new and says so.
  const again = await importEvents(root, { source: 'haus.example' }, { fetchPage: web({ '/': '', '/events.ics': feed }), now: NOW })
  assert.match(again, /^No new event from the calendar feed/)
  assert.match(again, /1 events were imported before and are left as they are/)
})

test('past events come only when asked, and an event takes the site’s categories and fields by their names', async () => {
  const root = site()
  fs.rmSync(path.join(root, 'content', 'events', 'tischtennis-abend.yml'))
  const fetchPage = web({ '/': '', '/events.ics': feed })
  const result = await importEvents(root, { source: 'https://haus.example', past: true }, { fetchPage, now: NOW })
  assert.ok(fetchPage.asked.includes('https://haus.example/events.ics?scope=all&limit=0'), 'the feed is asked for every date')
  assert.match(result, /^Imported 3 events with 4 dates .* past dates included\./)
  const tennis = readYaml<EventDoc>(path.join(root, 'content', 'events', 'tischtennis-abend.yml'), {} as EventDoc)
  assert.deepEqual(tennis.categories, ['beisl', 'mitmachen'])
  assert.deepEqual(tennis.fields, { entry: 'free' })
  assert.equal(tennis.place, 'haus', 'the address alone finds the place that is there')
  assert.deepEqual(tennis.title, { de: 'Tischtennis-Abend', en: 'Tischtennis-Abend' })
  assert.match(tennis.body.en ?? '', /^Winter 26\/27: Table tennis at the house/)
  assert.deepEqual(tennis.dates.map((date) => date.start), ['2027-01-14T19:00', '2027-02-11T19:00'])
  const film = readYaml<EventDoc>(path.join(root, 'content', 'events', 'filmabend.yml'), {} as EventDoc)
  assert.equal(film.place, 'kino-ost')
  assert.equal(readYaml<PlaceDoc>(path.join(root, 'content', 'places', 'kino-ost.yml'), {} as PlaceDoc).onPremises, false)
})

test('without a feed the event pages of the sitemap are read for their structured data, the upcoming ones kept', async () => {
  const root = site()
  const page = (name: string, start: string) =>
    `<script type="application/ld+json">{"@type":"Event","name":"${name}","startDate":"${start}","location":{"name":"Saal","address":"Hofgasse 12, 1110 Wien"}}</script>`
  const fetchPage = web({ '/': '<html></html>', '/events/lesung': page('Lesung', '2027-01-10T19:00:00+01:00'), '/events/alt': page('Alt', '2020-01-10T19:00:00+01:00') })
  const groups: SitemapGroups = {
    origin: 'https://haus.example',
    sitemap: true,
    paths: { posts: [], pages: [], events: ['/events', '/events/alt', '/events/lesung'], other: [] },
    from: { posts: [], pages: [], events: [], other: [] },
  }
  const result = await importEvents(root, { source: 'haus.example' }, { fetchPage, now: NOW, groups: async () => groups })
  assert.match(result, /^Imported 1 event with 1 date from 2 event pages of https:\/\/haus\.example, upcoming dates only\./)
  assert.ok(!fetchPage.asked.includes('https://haus.example/events'), 'the list of events is not read as an event')
  const lesung = readYaml<EventDoc>(path.join(root, 'content', 'events', 'lesung.yml'), {} as EventDoc)
  assert.equal(lesung.place, 'saal')
  assert.equal(readYaml<PlaceDoc>(path.join(root, 'content', 'places', 'saal.yml'), {} as PlaceDoc).onPremises, true, 'at the address of a place on the premises')

  const none = await importEvents(site(), { source: 'haus.example' }, { fetchPage: web({ '/': '' }), now: NOW })
  assert.match(none, /^Found no calendar feed \(iCal\) on https:\/\/haus\.example\./)
})
