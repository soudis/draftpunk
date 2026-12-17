export type IcalEvent = {
  uid: string
  summary: string
  description: string
  location: string
  categories: string[]
  url?: string
  start: string
  end?: string
  /** A rule that repeats the event (RRULE). Only its first date is read. */
  rrule?: string
}

/** Events with their times as UTC stamps, a time without a zone read as Vienna time (the schloR migration). */
export function parseIcal(source: string): IcalEvent[] {
  return readEvents(source, (stamp) => toIsoStamp(stamp.value))
}

/**
 * Events with their times as the wall clock of `timeZone` ("2026-12-20T13:00"), as a site writes them; a day without a time
 * stays a day ("2026-12-20"). A time in another zone or in UTC is moved into `timeZone`. A time without a zone is taken in the
 * calendar's own zone (X-WR-TIMEZONE), or as it is.
 */
export function parseIcalLocal(source: string, timeZone: string): IcalEvent[] {
  const calendarZone = /^X-WR-TIMEZONE:(.+)$/m.exec(source.replace(/\r\n/g, '\n'))?.[1]?.trim()
  return readEvents(source, (stamp) => localStamp(stamp, timeZone, calendarZone))
}

type Stamp = { value: string; tzid?: string; date: boolean }

function readEvents(source: string, time: (stamp: Stamp) => string): IcalEvent[] {
  const unfolded = source.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '')
  return unfolded
    .split('BEGIN:VEVENT')
    .slice(1)
    .map((raw) => {
      const block = raw.split('END:VEVENT')[0]
      const start = stamp(block, 'DTSTART')
      const end = stamp(block, 'DTEND')
      return {
        uid: value(block, 'UID'),
        summary: decodeIcal(value(block, 'SUMMARY')),
        description: decodeIcal(value(block, 'DESCRIPTION')),
        location: decodeIcal(value(block, 'LOCATION')).replace(/,\s*,/g, ',').trim(),
        categories: decodeIcal(value(block, 'CATEGORIES'))
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
        url: value(block, 'URL') || undefined,
        start: start ? time(start) : '',
        end: end ? time(end) : undefined,
        rrule: value(block, 'RRULE') || undefined,
      }
    })
    .filter((event) => event.summary && event.start)
}

function stamp(block: string, name: string): Stamp | null {
  const match = block.match(new RegExp(`^${name}((?:;[^:\\n]*)?):([^\\n]*)`, 'm'))
  if (!match?.[2]?.trim()) return null
  const params = match[1] ?? ''
  const tzid = /;TZID=("?)([^;:"]+)\1/i.exec(params)?.[2]
  const raw = match[2].trim()
  return { value: raw, tzid, date: /VALUE=DATE(?:;|$)/i.test(params) || /^\d{8}$/.test(raw) }
}

export function splitLanguages(description: string): { de: string; en: string } {
  const match = description.split(/\n\n(?=Autumn|Winter|Spring|Summer|Just |The |A |An |Music )/)
  if (match.length > 1) return { de: match[0].trim(), en: match.slice(1).join('\n\n').trim() }
  return { de: description.trim(), en: '' }
}

function value(block: string, name: string): string {
  const match = block.match(new RegExp(`^${name}(?:;[^:\\n]*)?:([^\\n]*)`, 'm'))
  return match?.[1]?.trim() ?? ''
}

function decodeIcal(value: string): string {
  return value
    .replaceAll('\\n', '\n')
    .replaceAll('\\,', ',')
    .replaceAll('\\;', ';')
    .replaceAll('\\\\', '\\')
    .replaceAll('&amp;', '&')
    .replaceAll('&nbsp;', ' ')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
}

export function toIsoStamp(stamp: string): string {
  const dateOnly = stamp.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (dateOnly) return toIsoStamp(`${dateOnly[1]}${dateOnly[2]}${dateOnly[3]}T000000`)
  const match = stamp.match(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/)
  if (!match) return stamp
  const [, y, m, d, hh, mm, ss] = match
  return new Date(zonedToUtc({ y: Number(y), m: Number(m), d: Number(d), hh: Number(hh), mm: Number(mm), ss: Number(ss) }, 'Europe/Vienna')).toISOString()
}

type Wall = { y: number; m: number; d: number; hh: number; mm: number; ss: number }

/** The moment (ms) at which the wall clock of `timeZone` shows `wall`. */
export function zonedToUtc(wall: Wall, timeZone: string): number {
  const desired = Date.UTC(wall.y, wall.m - 1, wall.d, wall.hh, wall.mm, wall.ss)
  let guess = desired
  for (let i = 0; i < 4; i++) {
    const seen = wallTime(new Date(guess), timeZone)
    guess += desired - Date.UTC(seen.y, seen.m - 1, seen.d, seen.hh, seen.mm, seen.ss)
  }
  return guess
}

/** The wall clock of `timeZone` at a moment, as a site writes it: "2026-12-20T13:00". */
export function wallStamp(date: Date, timeZone: string): string {
  const w = wallTime(date, timeZone)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${w.y}-${two(w.m)}-${two(w.d)}T${two(w.hh)}:${two(w.mm)}`
}

function localStamp(stamp: Stamp, timeZone: string, calendarZone?: string): string {
  const match = stamp.value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/)
  if (!match) return stamp.value
  const [, y, m, d, hh, mm, ss, utc] = match
  if (stamp.date || hh === undefined) return `${y}-${m}-${d}`
  const wall = { y: Number(y), m: Number(m), d: Number(d), hh: Number(hh), mm: Number(mm), ss: Number(ss ?? 0) }
  const zone = utc ? 'UTC' : (stamp.tzid ?? calendarZone)
  if (!zone || zone === timeZone || !validZone(zone)) return `${y}-${m}-${d}T${hh}:${mm}`
  return wallStamp(new Date(zone === 'UTC' ? Date.UTC(wall.y, wall.m - 1, wall.d, wall.hh, wall.mm, wall.ss) : zonedToUtc(wall, zone)), timeZone)
}

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

function wallTime(date: Date, timeZone: string): Wall {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  return { y: pick('year'), m: pick('month'), d: pick('day'), hh: pick('hour'), mm: pick('minute'), ss: pick('second') }
}

/** An event with all its dates: the occurrences of one event page (or one title) are one event. */
export type Series = IcalEvent & { slug: string; dates: { start: string; end?: string }[] }

export function groupEvents(events: IcalEvent[]): Series[] {
  const grouped = new Map<string, Series>()
  for (const event of events) {
    const slug = eventSlug(event)
    const current = grouped.get(slug)
    const date = { start: event.start, end: event.end }
    if (!current) {
      grouped.set(slug, { ...event, slug, dates: [date] })
      continue
    }
    current.dates.push(date)
  }
  return [...grouped.values()].map((event) => ({
    ...event,
    dates: usefulDates(event.dates),
  }))
}

/** Each start once, in order; a date that runs for days is dropped when the event also has short ones (an exhibition's opening hours). */
export function usefulDates(dates: { start: string; end?: string }[]): { start: string; end?: string }[] {
  const seen = new Set<string>()
  const unique = dates.filter((date) => {
    if (seen.has(date.start)) return false
    seen.add(date.start)
    return true
  })
  const short = unique.filter((date) => {
    if (!date.end) return true
    return new Date(date.end).getTime() - new Date(date.start).getTime() < 18 * 60 * 60 * 1000
  })
  const chosen = short.length > 0 ? short : unique.slice(0, 1)
  return chosen.sort((a, b) => a.start.localeCompare(b.start))
}

export function eventSlug(event: IcalEvent): string {
  if (event.url) {
    try {
      const leaf = decodeURIComponent(new URL(event.url).pathname.split('/').filter(Boolean).at(-1) ?? '')
      if (leaf && /^[a-z0-9-]+$/.test(leaf)) return leaf
      const made = slugify(leaf)
      if (made) return made
    } catch {
      // Not an address: the title names it.
    }
  }
  return slugify(event.summary) || 'event'
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '')
}
