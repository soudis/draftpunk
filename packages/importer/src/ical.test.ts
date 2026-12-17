import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { eventSlug, groupEvents, parseIcal, parseIcalLocal, slugify, splitLanguages } from './ical'

const sample = `BEGIN:VCALENDAR
BEGIN:VEVENT
UID:239@schlor.org
DTSTART;TZID=Europe/Vienna:20261022T190000
DTEND;TZID=Europe/Vienna:20261022T220000
URL:https://schlor.org/events/ping-pong-beisl-at-schlor/
SUMMARY:Ping Pong Beisl at SchloR
DESCRIPTION:Herbst bei SchloR\\n\\nAutumn at SchloR
CATEGORIES:Café/Beisl,Mitmachen
LOCATION:Rappachgasse 26\\, 1110 Wien
END:VEVENT
END:VCALENDAR`

test('ical keeps the series fields and Vienna time', () => {
  const [event] = parseIcal(sample)
  assert.equal(event.summary, 'Ping Pong Beisl at SchloR')
  assert.equal(event.location.includes('Rappachgasse'), true)
  assert.deepEqual(event.categories, ['Café/Beisl', 'Mitmachen'])
  assert.equal(event.start, '2026-10-22T17:00:00.000Z')
  const text = splitLanguages('Herbst bei SchloR\n\nAutumn at SchloR')
  assert.equal(text.de, 'Herbst bei SchloR')
  assert.equal(text.en, 'Autumn at SchloR')
})

const fixture = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8')

test('an Events Manager feed is read as wall-clock times of the site, with its places and categories', () => {
  const events = parseIcalLocal(fixture('events-manager.ics'), 'Europe/Vienna')
  assert.equal(events.length, 4, 'the time zone block after the last event is not an event')
  const [first, market] = events
  assert.equal(first.start, '2027-01-14T19:00')
  assert.equal(first.end, '2027-01-14T22:00')
  assert.match(first.description, /mitspielen und was trinken\.Wir/, 'folded lines are joined')
  assert.deepEqual(first.categories, ['Café/Beisl', 'Freier Eintritt', 'Mitmachen'])
  assert.equal(market.summary, 'Wintermarkt & Keramik')
  assert.equal(market.location, 'Werkstatt, Hofgasse 12, Wien, Wien, 1110, Österreich')
  // The same feed read for another zone moves the times.
  assert.equal(parseIcalLocal(fixture('events-manager.ics'), 'Europe/London')[0].start, '2027-01-14T18:00')
})

test('times in UTC, whole days, a floating time and another zone become the site’s wall clock', () => {
  const events = parseIcalLocal(fixture('other-calendar.ics'), 'Europe/Vienna')
  const by = Object.fromEntries(events.map((event) => [event.summary, event]))
  assert.equal(by.Plenum.start, '2027-03-01T18:00')
  assert.equal(by.Plenum.rrule, 'FREQ=MONTHLY;COUNT=6')
  assert.equal(by.Hoffest.start, '2027-04-05')
  assert.equal(by.Hoffest.end, '2027-04-06')
  // A time without a zone is in the calendar's zone (Berlin), which shows the same clock as Vienna.
  assert.equal(by.Lesung.start, '2027-05-10T18:00')
  assert.equal(by['Call mit New York'].start, '2027-06-01T18:00')
  // The schloR migration still reads UTC stamps.
  assert.equal(parseIcal(fixture('events-manager.ics'))[0].start, '2027-01-14T18:00:00.000Z')
})

test('occurrences of one event page are one event with its dates in order, named after the page', () => {
  const series = groupEvents(parseIcalLocal(fixture('events-manager.ics'), 'Europe/Vienna'))
  assert.deepEqual(
    series.map((event) => [event.slug, event.dates.map((date) => date.start)]),
    [
      ['tischtennis-abend', ['2027-01-14T19:00', '2027-02-11T19:00']],
      ['wintermarkt', ['2026-12-20T13:00']],
      ['filmabend', ['2026-11-05T18:00']],
    ],
  )
  const lesung = groupEvents(parseIcalLocal(fixture('other-calendar.ics'), 'Europe/Vienna')).find((event) => event.summary === 'Lesung')
  assert.equal(lesung?.slug, 'lesung-im-hof', 'an address with an emoji gives a readable name')
  assert.equal(eventSlug({ uid: '', summary: 'Straßenfest im Hof', description: '', location: '', categories: [], start: '' }), 'strassenfest-im-hof')
  assert.equal(slugify('Ä Ö Ü – ß'), 'a-o-u-ss')
})
