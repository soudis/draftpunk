import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { checkPage, listPageSlugs, pageFilePath, pageUrl, readLayout, readPage, readSiteConfig, readYaml, writePage, writeYaml, type PageFile } from '@schlor/generator'
import type { ImportNotes } from './import-coverage'
import { limitPictureWidth, normalizeDescription, pictureHash, picturesByHash, stemFromFilename, storePicture } from './pictures'
import type { Embed } from './site-text'
import { fail } from './tool-kit'

export const MAX_PAGES = 200
export const MAX_PICTURES = 300
// A call reads pages until its time is used up, so a batch is as large as the time allows. The limit is only a ceiling.
export const DEFAULT_BATCH = 80
export const MAX_BATCH = 120
export const CALL_BUDGET_MS = 75_000
export const READ_CONCURRENCY = 5
export const PICTURE_CONCURRENCY = 4

/** How the pages whose address matches go into a layout: which slot takes the text, the first sentence, the first picture. */
export type ImportRule = {
  /** '/news/' or '/news/*' for everything under it, '/about' for one page, '*' for the rest. */
  match: string
  layout: string
  /** The markdown slot that takes the page's text. Default body. */
  body?: string
  /** A text slot that takes the first paragraph. */
  summary?: string
  /** An image slot that takes the first picture. */
  lead?: string
  /** The page is a news item: keep the day it was published. */
  dated?: boolean
}

export type ImportInput = {
  source: string
  rules: ImportRule[]
  /** Addresses to leave out, in the same form as a rule's match. They are checked before the rules, so a catch-all rule can stay. */
  exclude?: string[]
  /** Source addresses that already became pages in the first pass. */
  skip?: string[]
  limit?: number
  refresh?: boolean
}

/**
 * `finalUrl` is the address the page was read at after its redirects; a page that ended up elsewhere is another
 * address of that page. `fallbacks` gives, for a picture taken larger than the page showed it, the address the page
 * showed. `embeds` are the frames of the page (a video, a map), each a link in the text.
 */
export type PageRead = { title: string; markdown: string; date: string; finalUrl?: string; fallbacks?: Record<string, string>; embeds?: Embed[] }

export type ImportDeps = {
  listPaths(source: string): Promise<{ origin: string; paths: string[]; sitemap: boolean }>
  readPage(url: string): Promise<PageRead>
  fetchPicture(url: string): Promise<{ url: string; body: Uint8Array }>
  /** A picture that is already in the site from this address (saved earlier, in the first pass), or null. */
  knownPicture?(url: string): string | null
  /** How long a call may keep starting page reads. Default 75 seconds. */
  budgetMs?: number
  /** The coverage report of the source site, given when nothing is left for this call's rules. */
  coverage?(record: SourceRecord): Promise<string>
}

/** A page that could not be read is tried once more in the next call, then left out. */
export const READ_TRIES = 2

export type SourceRecord = ImportNotes & {
  source: string
  pages: Record<string, string>
  pictures: Record<string, string>
  aliases: Record<string, string>
  /** Pages written without a language the site requires, because the source has no text in it: page name to those languages. */
  untranslated?: Record<string, string[]>
}

const UTILITY = /^\/(?:wp-|feed\b|tag\/|category\/|author\/|page\/\d|search\b|cart\b|checkout\b|login\b|account\b|cdn-cgi\b)|\/(?:feed|amp)$/i

export function recordPath(root: string): string {
  return path.join(root, 'content', 'sources.yml')
}

function readRecord(root: string, origin: string): SourceRecord {
  const stored = readYaml<Partial<SourceRecord>>(recordPath(root), {})
  if (stored.source !== origin) return { source: origin, pages: {}, pictures: {}, aliases: {} }
  // A page that was deleted since is no longer imported: it does not count against the limit, and it can be imported again.
  const live = new Set(listPageSlugs(root))
  const pages = Object.fromEntries(Object.entries(stored.pages ?? {}).filter(([, slug]) => live.has(slug)))
  const aliases = Object.fromEntries(
    Object.entries(stored.aliases ?? {}).filter(([, target]) => {
      const slug = (stored.pages ?? {})[target]
      return slug === undefined || live.has(slug)
    }),
  )
  const kept = new Set(Object.values(pages))
  const untranslated = Object.fromEntries(Object.entries(stored.untranslated ?? {}).filter(([slug]) => kept.has(slug)))
  // A picture that was discarded since is fetched again when a page asks for it.
  const pictures = Object.fromEntries(Object.entries(stored.pictures ?? {}).filter(([, address]) => typeof address === 'string' && fs.existsSync(path.join(root, address.replace(/^\//, '')))))
  // What other imports (events) and the coverage noted is kept as it is.
  const { untranslated: _untranslated, ...notes } = stored
  return { ...notes, source: origin, pages, pictures, aliases, ...(Object.keys(untranslated).length > 0 ? { untranslated } : {}) }
}

/** The pages of this site that were imported from a part of the source (an address in the form of a rule's match). */
export function importedFrom(root: string, pattern: string): string[] {
  const languages = readSiteConfig(root).languages.map((language) => language.id)
  const stored = readYaml<Partial<SourceRecord>>(recordPath(root), {})
  const slugs = new Set<string>()
  for (const [address, slug] of Object.entries(stored.pages ?? {})) if (matchesPath(pattern, splitLanguage(address, languages).rest)) slugs.add(slug)
  return [...slugs]
}

/** Take deleted pages out of the record of an import, so it stays true. */
export function forgetImported(root: string, slugs: string[]): void {
  const gone = new Set(slugs)
  const stored = readYaml<Partial<SourceRecord>>(recordPath(root), {})
  if (!stored.pages) return
  const pages = Object.fromEntries(Object.entries(stored.pages).filter(([, slug]) => !gone.has(slug)))
  if (Object.keys(pages).length === Object.keys(stored.pages).length) return
  const untranslated = stored.untranslated ? Object.fromEntries(Object.entries(stored.untranslated).filter(([slug]) => !gone.has(slug))) : undefined
  writeYaml(recordPath(root), { ...stored, pages, ...(untranslated ? { untranslated } : {}) })
}

export function redirectsPath(root: string): string {
  return path.join(root, 'content', 'redirects.yml')
}

type Redirect = { from: string; to: string }

/** A source address as a path of this site: decoded, with a slash at the end. Null for one that cannot be a folder. */
function redirectFrom(address: string): string | null {
  const decoded = safeDecode(normalPath(address))
  if (decoded === '/' || /[?#\\]|\.\.|\/\//.test(decoded) || [...decoded].some((char) => char.charCodeAt(0) < 32)) return null
  return `${decoded}/`
}

/**
 * Every old address of an imported page whose new address differs leads to the new one, so links to the old site
 * and bookmarks keep working. An entry that is there already, and an address a page of this site has, are left alone.
 */
export function writeRedirects(root: string, record: SourceRecord): number {
  const site = readSiteConfig(root)
  const languages = site.languages.map((language) => language.id)
  const taken = new Set<string>(['/blog/', '/kalender/', '/events/', '/suche/'])
  for (const slug of listPageSlugs(root)) for (const lang of languages) taken.add(safeDecode(pageUrl(slug, lang, site)))
  const stored = readYaml<Redirect[]>(redirectsPath(root), [])
  const list = Array.isArray(stored) ? stored.filter((item) => item && typeof item.from === 'string' && typeof item.to === 'string') : []
  const known = new Set(list.map((item) => (item.from.endsWith('/') ? item.from : `${item.from}/`)))
  const live = new Set(listPageSlugs(root))
  const added: Redirect[] = []
  const add = (address: string, slug: string) => {
    if (!live.has(slug)) return
    const from = redirectFrom(address)
    if (!from || known.has(from) || taken.has(from)) return
    const to = pageUrl(slug, splitLanguage(address, languages).lang, site)
    if (safeDecode(to) === from) return
    known.add(from)
    added.push({ from, to })
  }
  for (const [address, slug] of Object.entries(record.pages)) add(address, slug)
  for (const [address, target] of Object.entries(record.aliases)) {
    const slug = record.pages[target]
    if (slug) add(address, slug)
  }
  if (added.length === 0) return 0
  writeYaml(redirectsPath(root), [...list, ...added])
  return added.length
}

/** Take out the redirects that lead to pages that were just removed: they would lead nowhere. */
export function forgetRedirects(root: string, slugs: string[]): number {
  const stored = readYaml<Redirect[]>(redirectsPath(root), [])
  if (!Array.isArray(stored) || stored.length === 0) return 0
  const site = readSiteConfig(root)
  const gone = new Set(slugs.flatMap((slug) => site.languages.map((language) => pageUrl(slug, language.id, site))))
  const kept = stored.filter((item) => !gone.has(item?.to))
  if (kept.length === stored.length) return 0
  writeYaml(redirectsPath(root), kept)
  return stored.length - kept.length
}

export function normalPath(input: string): string {
  const bare = input.split(/[?#]/)[0] ?? ''
  const withSlash = bare.startsWith('/') ? bare : `/${bare}`
  return withSlash.replace(/\/+$/, '') || '/'
}

/** The language a source address is in, by its first part, and the address without it. */
export function splitLanguage(address: string, languages: string[]): { lang: string; rest: string } {
  const [first] = languages
  const parts = normalPath(address).split('/').filter(Boolean)
  const lead = parts[0]?.toLowerCase()
  if (lead && languages.includes(lead)) return { lang: lead, rest: `/${parts.slice(1).join('/')}` }
  return { lang: first, rest: parts.length === 0 ? '/' : `/${parts.join('/')}` }
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/**
 * Whether an address fits a pattern. '*' fits every address; '/news/' and '/news/*' fit everything under it;
 * a pattern with a * inside, such as '/events/2021-*', fits what the star stands for; any other pattern is one address.
 * Addresses are compared as people write them, so %-codes and capitals do not matter.
 */
export function matchesPath(pattern: string, rest: string): boolean {
  const match = decoded(pattern.trim()).toLowerCase()
  const address = decoded(rest).toLowerCase()
  if (match === '*') return true
  const inner = match.endsWith('/*') ? match.slice(0, -2) : match.endsWith('/') ? match.slice(0, -1) : null
  if (inner !== null && !inner.includes('*')) return address === (inner || '') || address.startsWith(`${inner}/`)
  if (match.includes('*')) {
    const expression = match.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
    return new RegExp(`^${expression}$`).test(address) || new RegExp(`^${expression}$`).test(address.replace(/\/+$/, ''))
  }
  return normalPath(match) === normalPath(address)
}

export function matchRule(rules: ImportRule[], rest: string): ImportRule | null {
  return rules.find((rule) => matchesPath(rule.match, rest)) ?? null
}

export function slugFor(rest: string): string {
  const joined = rest
    .split('/')
    .filter(Boolean)
    .join('-')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (joined.length <= 60) return joined
  const cut = joined.slice(0, 60)
  const word = cut.lastIndexOf('-')
  return (word >= 30 ? cut.slice(0, word) : cut).replace(/-+$/, '')
}

/** The page's title and its text without that title. The first heading is the title; otherwise the browser tab's title without the site name. */
export function splitTitle(read: PageRead): { title: string; markdown: string } {
  const lines = read.markdown.split('\n')
  const index = lines.findIndex((line) => /^# \S/.test(line))
  if (index >= 0 && lines.slice(0, index).every((line) => !line.trim() || /^!\[/.test(line))) {
    const title = unescapeMarkdown(lines[index].replace(/^# /, '').trim())
    return { title, markdown: [...lines.slice(0, index), ...lines.slice(index + 1)].join('\n') }
  }
  const tab = read.title.split(/\s+[|–—•·-]\s+/)[0]?.trim() ?? ''
  return { title: tab || read.title.trim(), markdown: read.markdown }
}

const AFTER_THE_TEXT = /^#{1,6}\s*(?:schreibe einen kommentar|hinterlasse einen kommentar|leave a (?:reply|comment)|kommentare?|comments?|ähnliche beiträge|related (?:posts|articles))\s*$/i

/** A page body holds no top heading of its own: the page title is the h1. What a blog adds under the text (the comment form, related posts) is cut. */
export function tidyMarkdown(markdown: string): string {
  const lines = markdown.split('\n')
  const end = lines.findIndex((line) => AFTER_THE_TEXT.test(line.trim()))
  return (end >= 0 ? lines.slice(0, end) : lines)
    .map((line) => (/^# \S/.test(line) ? `#${line}` : line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Plain text from markdown text: an escaped * or _ (a gender star, a word with an underscore) is the character itself. */
export function unescapeMarkdown(text: string): string {
  return text.replace(/\\([\\*_])/g, '$1')
}

export function firstParagraph(markdown: string): string {
  for (const block of markdown.split(/\n{2,}/)) {
    const text = block.trim()
    if (!text || /^(?:#|!\[|[-*>|]|\d+\.\s|---)/.test(text)) continue
    // Escaped characters are set aside while the markup is taken out, and put back as themselves.
    const aside: Record<string, string> = { '*': '\u0001a', _: '\u0001b', '\\': '\u0001c' }
    const back: Record<string, string> = { a: '*', b: '_', c: '\\' }
    return text
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\\([\\*_])/g, (_whole, char: string) => aside[char])
      .replace(/[*_`]+/g, '')
      .replace(/\u0001([abc])/g, (_whole, key: string) => back[key])
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300)
  }
  return ''
}

const PICTURE_MARKDOWN = /!\[([^\]]*)\]\(([^)\s]+)\)/g

export function pictureRefs(markdown: string): { alt: string; src: string }[] {
  return [...markdown.matchAll(PICTURE_MARKDOWN)].map((match) => ({ alt: match[1], src: match[2] }))
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

function sameHost(a: string, b: string): boolean {
  return a.replace(/^www\./, '') === b.replace(/^www\./, '')
}

/** Links to pages of the source site that became pages here point at the new pages. */
export function rewriteLinks(markdown: string, origin: string, known: Map<string, string>): string {
  const base = new URL(origin)
  return markdown.replace(/\]\((https?:\/\/[^)\s]+)\)/g, (whole, href: string) => {
    try {
      const url = new URL(href)
      if (!sameHost(url.hostname, base.hostname)) return whole
      const target = known.get(normalPath(url.pathname))
      return target ? `](${target}${url.hash})` : whole
    } catch {
      return whole
    }
  })
}

async function pool<T>(items: T[], size: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next]
        next += 1
        await run(item)
      }
    }),
  )
}

type Group = { rest: string; paths: Record<string, string> }
type Staged = { group: Group; rule: ImportRule; slug: string; reads: Record<string, PageRead>; failed: string[]; started: boolean; alias?: Record<string, string> }

function checkRules(root: string, rules: ImportRule[]): void {
  if (rules.length === 0) fail('Give at least one rule: which pages go into which layout.')
  const design = path.join(root, 'design')
  for (const rule of rules) {
    let slots: Record<string, { type: string }>
    try {
      slots = readLayout(design, rule.layout).slots
    } catch {
      fail(`Rule ${rule.match}: the layout ${rule.layout} does not exist. Look at the catalog or call read_layout first.`)
    }
    const need = (name: string | undefined, types: string[], what: string) => {
      if (!name) return
      const slot = slots[name]
      if (!slot) fail(`Rule ${rule.match}: ${rule.layout} has no slot ${name}. Its slots: ${Object.keys(slots).join(', ') || 'none'}.`)
      if (!types.includes(slot.type)) fail(`Rule ${rule.match}: the slot ${name} is ${slot.type}, and ${what} needs ${types.join(' or ')}.`)
    }
    need(rule.body ?? 'body', ['markdown'], 'the text')
    need(rule.summary, ['text'], 'the first paragraph')
    need(rule.lead, ['image'], 'the first picture')
  }
}

/** Take pages of a source site into the site by rule: read them, save their pictures, write them, and say what did not fit. */
export async function importPages(root: string, input: ImportInput, deps: ImportDeps): Promise<string> {
  checkRules(root, input.rules)
  const site = readSiteConfig(root)
  const languages = site.languages.map((language) => language.id)
  const defaultLang = languages[0]
  const listing = await deps.listPaths(input.source)
  if (listing.paths.length === 0) fail(`Found no pages on ${input.source}. Check the address, or read the pages one by one.`)
  const origin = listing.origin
  const record = readRecord(root, origin)
  const skip = new Set((input.skip ?? []).map((address) => splitLanguage(address, languages).rest))

  const groups = new Map<string, Group>()
  for (const address of listing.paths) {
    if (UTILITY.test(address)) continue
    const { lang, rest } = splitLanguage(address, languages)
    if (rest === '/') continue
    const group = groups.get(rest) ?? { rest, paths: {} }
    group.paths[lang] = normalPath(address)
    groups.set(rest, group)
  }

  const unmatched: string[] = []
  const missingDefault: string[] = []
  let covered = 0
  let already = 0
  let excluded = 0
  let aliased = 0
  const exclusions = input.exclude ?? []
  const pending: { group: Group; rule: ImportRule }[] = []
  // Why each address is left out, as this call's rules say, for the coverage report.
  const left: NonNullable<ImportNotes['left']> = {}
  const failed = { ...(record.failed ?? {}) }
  const firstPass = new Set(record.firstPass ?? [])
  let gaveUp = 0
  const note = (group: Group, reason: NonNullable<ImportNotes['left']>[string]) => {
    for (const address of Object.values(group.paths)) left[address] = reason
  }
  for (const group of [...groups.values()].sort((a, b) => a.rest.localeCompare(b.rest))) {
    if (!group.paths[defaultLang]) {
      missingDefault.push(Object.values(group.paths)[0])
      note(group, 'other language')
      continue
    }
    if (skip.has(group.rest)) {
      covered += 1
      for (const address of Object.values(group.paths)) firstPass.add(address)
      continue
    }
    if (exclusions.some((pattern) => matchesPath(pattern, group.rest))) {
      excluded += 1
      note(group, 'excluded')
      continue
    }
    const rule = matchRule(input.rules, group.rest)
    if (!rule) {
      unmatched.push(group.rest)
      note(group, 'no rule')
      continue
    }
    if ((failed[group.paths[defaultLang]]?.tries ?? 0) >= READ_TRIES && !input.refresh) {
      gaveUp += 1
      continue
    }
    if (record.aliases[group.paths[defaultLang]] && !input.refresh) {
      aliased += 1
      continue
    }
    if (record.pages[group.paths[defaultLang]] && !input.refresh) {
      already += 1
      continue
    }
    pending.push({ group, rule })
  }

  const limit = Math.min(Math.max(input.limit ?? DEFAULT_BATCH, 1), MAX_BATCH)
  const recordedSlugs = new Set(Object.values(record.pages))
  let room = Math.max(0, MAX_PAGES - recordedSlugs.size)
  const batch: { group: Group; rule: ImportRule }[] = []
  for (const item of pending) {
    if (batch.length >= limit) break
    if (!record.pages[item.group.paths[defaultLang]]) {
      if (room <= 0) break
      room -= 1
    }
    batch.push(item)
  }
  const stoppedByLimit = pending.length > batch.length && room <= 0
  if (stoppedByLimit) for (const item of pending.slice(batch.length)) note(item.group, 'limit')

  // Phase 1: choose the page names, then read the pages, a few at a time.
  const staged: Staged[] = []
  const skipped: string[] = []
  const taken = new Set(recordedSlugs)
  for (const item of batch) {
    const defaultPath = item.group.paths[defaultLang]
    const known = record.pages[defaultPath]
    const slug = known ?? slugFor(safeDecode(item.group.rest))
    if (!slug) {
      skipped.push(`${defaultPath}: no usable page name`)
      continue
    }
    if (!known && (readPage(root, slug) || taken.has(slug))) {
      skipped.push(`${defaultPath}: a page named ${slug} exists already (written in the first pass? pass its address in skip)`)
      continue
    }
    taken.add(slug)
    staged.push({ group: item.group, rule: item.rule, slug, reads: {}, failed: [], started: false })
  }
  // No read is started after the call's time is used up; a page that was not started waits for the next call.
  const deadline = Date.now() + (deps.budgetMs ?? CALL_BUDGET_MS)
  await pool(
    staged.flatMap((entry) => Object.entries(entry.group.paths).map(([lang, address]) => ({ entry, lang, address }))),
    READ_CONCURRENCY,
    async ({ entry, lang, address }) => {
      if (!entry.started && Date.now() >= deadline) return
      entry.started = true
      try {
        const read = await deps.readPage(new URL(address, origin).href)
        const ended = read.finalUrl ? normalPath(new URL(read.finalUrl).pathname) : normalPath(address)
        if (ended !== normalPath(address) && new URL(read.finalUrl ?? address, origin).origin === new URL(origin).origin) {
          // Another address of a page: it is not a page of its own. Its target is the page.
          record.aliases[address] = ended
          entry.alias ??= {}
          entry.alias[lang] = ended
          return
        }
        entry.reads[lang] = read
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'could not be read'
        entry.failed.push(`${address}: ${reason}`)
        if (lang === defaultLang) failed[address] = { reason: reason.slice(0, 160), tries: (failed[address]?.tries ?? 0) + 1 }
      }
    },
  )
  const waiting = staged.filter((entry) => !entry.started)
  if (waiting.length > 0) staged.splice(0, staged.length, ...staged.filter((entry) => entry.started))

  // Phase 2: save the pictures the pages use. The page reader took the largest size the page offered (at most
  // about 2000 pixels); when that cannot be saved, the size the page showed is. A picture that is already in the site
  // under another address (the same bytes) is used, not saved again.
  const pictureSkips = { read: 0, over: 0 }
  let newPictures = 0
  let samePictures = 0
  let pictureRoom = Math.max(0, MAX_PICTURES - Object.keys(record.pictures).length)
  const pictureMap = new Map<string, string | null>()
  let hashes: Map<string, string> | null = null
  const saveOne = async (src: string, alt: string, fallback?: string): Promise<string | null> => {
    const candidates = fallback && fallback !== src ? [src, fallback] : [src]
    for (const candidate of candidates) {
      const known = record.pictures[candidate] ?? deps.knownPicture?.(candidate)
      if (known) {
        record.pictures[src] = known
        return known
      }
    }
    if (pictureRoom <= 0) {
      pictureSkips.over += 1
      return null
    }
    pictureRoom -= 1
    for (const candidate of candidates) {
      try {
        const fetched = await deps.fetchPicture(candidate)
        const bytes = await limitPictureWidth(fetched.body)
        hashes ??= picturesByHash(root)
        const hash = pictureHash(bytes)
        const same = hashes.get(hash)
        if (same) {
          record.pictures[src] = same
          if (candidate !== src) record.pictures[candidate] = same
          samePictures += 1
          pictureRoom += 1
          return same
        }
        const saved = storePicture(root, {
          bytes,
          filename: stemFromFilename(safeDecode(new URL(fetched.url).pathname)),
          description: normalizeDescription(alt),
          tags: [],
          origin: fetched.url,
        })
        hashes.set(hash, saved.address)
        record.pictures[src] = saved.address
        if (candidate !== src) record.pictures[candidate] = saved.address
        newPictures += 1
        return saved.address
      } catch {
        continue
      }
    }
    pictureRoom += 1
    pictureSkips.read += 1
    return null
  }
  const aliasNotes: string[] = []
  const readable = staged.filter((entry) => {
    if (entry.reads[defaultLang]) return true
    const alias = entry.alias?.[defaultLang]
    if (alias) {
      aliasNotes.push(`${entry.group.paths[defaultLang]} is another address of ${alias}`)
      return false
    }
    skipped.push(entry.failed.find((line) => line.startsWith(entry.group.paths[defaultLang])) ?? `${entry.group.paths[defaultLang]}: could not be read`)
    return false
  })
  const wanted = new Map<string, { alt: string; fallback?: string }>()
  for (const entry of readable) {
    for (const read of Object.values(entry.reads)) {
      for (const picture of pictureRefs(read.markdown)) if (!wanted.has(picture.src)) wanted.set(picture.src, { alt: picture.alt, fallback: read.fallbacks?.[picture.src] })
    }
  }
  await pool([...wanted], PICTURE_CONCURRENCY, async ([src, { alt, fallback }]) => {
    pictureMap.set(src, await saveOne(src, alt, fallback))
  })

  // Phase 3: every address that now has a page, so links can point at it, and then the pages themselves.
  const known = new Map<string, string>()
  const remember = (address: string, slug: string, lang: string) => known.set(normalPath(address), pageUrl(slug, lang, site))
  for (const [address, slug] of Object.entries(record.pages)) remember(address, slug, splitLanguage(address, languages).lang)
  for (const entry of readable) for (const [lang, address] of Object.entries(entry.group.paths)) if (entry.reads[lang]) remember(address, entry.slug, lang)
  // An address that is only another address of a page leads to that page.
  for (const [address, target] of Object.entries(record.aliases)) {
    const url = known.get(normalPath(target))
    if (url) known.set(normalPath(address), url)
  }

  const missingLang: string[] = []
  const untranslated: { slug: string; langs: string[] }[] = []
  const framed: { address: string; hosts: string[] }[] = []
  const required = site.languages.filter((language) => !language.optional).map((language) => language.id)
  const done: Staged[] = []
  for (const entry of readable) {
    const page: PageFile = { slug: entry.slug, layout: entry.rule.layout, title: {}, slots: {} }
    const body: Record<string, string> = {}
    const summary: Record<string, string> = {}
    let lead: string | undefined
    for (const language of languages) {
      const read = entry.reads[language]
      if (!read) {
        if (entry.group.paths[language]) missingLang.push(entry.group.paths[language])
        continue
      }
      const split = splitTitle(read)
      page.title[language] = split.title
      let markdown = split.markdown.replace(PICTURE_MARKDOWN, (_whole, alt: string, src: string) => {
        const address = pictureMap.get(src) ?? record.pictures[src]
        return address ? `![${alt}](${address})` : ''
      })
      if (entry.rule.lead && !lead) lead = pictureRefs(markdown)[0]?.src
      if (lead) {
        const escaped = lead.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        markdown = markdown.replace(new RegExp(`!\\[[^\\]]*\\]\\(${escaped}\\)\\n*`), '')
      }
      markdown = tidyMarkdown(rewriteLinks(markdown, origin, known))
      body[language] = markdown
      if (entry.rule.summary) summary[language] = firstParagraph(markdown)
      if (entry.rule.dated && read.date && !page.date && language === defaultLang) page.date = read.date
    }
    page.slots[entry.rule.body ?? 'body'] = body
    if (entry.rule.summary) page.slots[entry.rule.summary] = summary
    if (entry.rule.lead && lead) page.slots[entry.rule.lead] = lead
    // A language the source has no text in is left empty, and the page is written all the same: the person decides
    // whether it is translated or the language made optional. Until then it is listed, and it blocks publishing.
    const lacking = required.filter((language) => !entry.reads[language])
    const problems = checkPage(root, page).filter((problem) => !lacking.some((language) => problem.endsWith(`.${language} is required`)))
    if (problems.length > 0) {
      skipped.push(`${entry.group.paths[defaultLang]}: ${problems.slice(0, 2).join('; ')}`)
      continue
    }
    writePage(root, page)
    noteWritten(root, record, entry.slug)
    for (const [lang, address] of Object.entries(entry.group.paths)) if (entry.reads[lang]) record.pages[address] = entry.slug
    record.untranslated ??= {}
    if (lacking.length > 0) {
      record.untranslated[entry.slug] = lacking
      untranslated.push({ slug: entry.slug, langs: lacking })
    } else delete record.untranslated[entry.slug]
    if (Object.keys(record.untranslated).length === 0) delete record.untranslated
    const hosts = [...new Set(Object.values(entry.reads).flatMap((read) => (read.embeds ?? []).map((embed) => embed.host)))]
    if (hosts.length > 0) framed.push({ address: entry.group.paths[defaultLang], hosts })
    delete failed[entry.group.paths[defaultLang]]
    done.push(entry)
  }

  // Phase 4: a page imported earlier may link to one that exists now.
  const { relinked, keptAsEdited } = relinkEarlier(root, record, origin, known, new Set(done.map((entry) => entry.slug)))
  record.left = left
  record.failed = failed
  record.firstPass = [...firstPass].sort()
  writeYaml(recordPath(root), record)
  const redirected = writeRedirects(root, record)

  const remaining = pending.length - batch.length + waiting.length
  // A page that failed in this call for the first time is tried again in the next one.
  const retry = staged.filter((entry) => !entry.reads[defaultLang] && !entry.alias?.[defaultLang] && (failed[entry.group.paths[defaultLang]]?.tries ?? 0) < READ_TRIES).length
  const lines = [
    done.length === 0
      ? 'No page was imported in this call.'
      : `Imported ${done.length} page${done.length === 1 ? '' : 's'} and ${newPictures} picture${newPictures === 1 ? '' : 's'} from ${origin}.`,
    ...done.slice(0, 20).map((entry) => `- ${entry.group.paths[defaultLang]} → ${entry.slug} (${languages.filter((language) => entry.reads[language]).join(', ')})`),
  ]
  if (done.length > 20) lines.push(`… and ${done.length - 20} more.`)
  if (stoppedByLimit) lines.push('', `Stopped at the limit of ${MAX_PAGES} pages for one source site. ${remaining} matching pages were left out.`)
  else if (remaining > 0) lines.push('', `${remaining} more pages match your rules. Call import_pages again with the same rules to continue.`)
  else if (retry > 0) lines.push('', `${retry} pages could not be read in this call. Call import_pages again with the same rules: they are tried once more.`)
  else if (done.length > 0 || already > 0) lines.push('', `Every page that matches your rules is imported${gaveUp > 0 || skipped.length > 0 ? ', except the ones that could not be read (below)' : ''}.`)
  const report: string[] = []
  if (excluded > 0) report.push(`${excluded} pages were left out because they match exclude.`)
  if (aliased > 0 || aliasNotes.length > 0) {
    const notes = aliasNotes.slice(0, 3)
    report.push(`${aliased + aliasNotes.length} addresses are only other addresses (redirects) of pages and were not imported twice${notes.length > 0 ? `, for example: ${notes.join('; ')}` : ''}.`)
  }
  if (already > 0) report.push(`${already} pages were imported before and are left as they are (refresh: true reads them again and overwrites them).`)
  if (covered > 0) report.push(`${covered} pages were left out because the first pass already has them.`)
  if (unmatched.length > 0) report.push(`${unmatched.length} pages match no rule, for example ${unmatched.slice(0, 4).join(', ')}.`)
  if (missingDefault.length > 0) report.push(`${missingDefault.length} pages exist only in another language and have no ${defaultLang} page, for example ${missingDefault.slice(0, 3).join(', ')}.`)
  if (missingLang.length > 0) report.push(`${missingLang.length} translated versions could not be read, so those pages miss that language, for example ${missingLang.slice(0, 3).join(', ')}.`)
  for (const line of skipped.slice(0, 12)) report.push(line)
  if (skipped.length > 12) report.push(`… and ${skipped.length - 12} more pages that failed.`)
  if (gaveUp > 0) report.push(`${gaveUp} pages could not be read in ${READ_TRIES} calls and are left out (refresh: true tries them again).`)
  if (pictureSkips.read > 0) report.push(`${pictureSkips.read} pictures could not be saved (too large, not a supported format, or not reachable) and are not on the pages.`)
  if (samePictures > 0) report.push(`${samePictures} pictures were already in the site under another address (the same picture) and were used from there, not saved twice.`)
  if (pictureSkips.over > 0) report.push(`${pictureSkips.over} pictures were left out: ${MAX_PICTURES} pictures is the limit for one source site.`)
  if (relinked > 0) report.push(`${relinked} earlier pages now link to the new pages.`)
  if (keptAsEdited > 0) report.push(`${keptAsEdited} earlier pages link to the source address of a new page and were left as they are, because they changed since the import wrote them (or were written before the import kept track).`)
  if (!listing.sitemap) report.push('The site has no sitemap, so the list of pages came from the links on its front page and may be incomplete.')
  if (report.length > 0) lines.push('', 'Not imported:', ...report.map((line) => `- ${line}`))
  if (untranslated.length > 0) {
    const langs = [...new Set(untranslated.flatMap((item) => item.langs))].join(', ')
    lines.push(
      '',
      `Written without ${langs}, because the source has no text in it: ${untranslated.length} page${untranslated.length === 1 ? '' : 's'}, for example ${untranslated.slice(0, 4).map((item) => item.slug).join(', ')}. They block publishing until they are translated or ${langs} is made optional: ask the person which.`,
    )
  }
  if (framed.length > 0) {
    lines.push(
      '',
      `${framed.length} page${framed.length === 1 ? ' shows' : 's show'} something in a frame (a video, a map, a booking calendar) that has no text to import; a link to it stands in its place: ${framed.slice(0, 6).map((item) => `${item.address} (${item.hosts.join(', ')})`).join('; ')}${framed.length > 6 ? `; and ${framed.length - 6} more` : ''}.`,
    )
  }
  if (redirected > 0) lines.push('', `${redirected} old address${redirected === 1 ? '' : 'es'} of the source now lead${redirected === 1 ? 's' : ''} to the new page${redirected === 1 ? '' : 's'} (content/redirects.yml).`)
  if (done.length > 0) lines.push('', 'The new pages are not in the menu yet. Pictures are stored at the largest size the source page offered, at most 2048 pixels wide; fit_picture makes smaller copies.')
  if (((remaining === 0 && retry === 0) || stoppedByLimit) && deps.coverage) {
    const coverage = await deps.coverage(record).catch(() => '')
    if (coverage) lines.push('', coverage)
  }
  return lines.join('\n')
}

function mapStrings(value: unknown, change: (text: string) => string): { value: unknown; changed: boolean } {
  if (typeof value === 'string') {
    const next = change(value)
    return { value: next, changed: next !== value }
  }
  if (Array.isArray(value)) {
    let changed = false
    const out = value.map((item) => {
      const result = mapStrings(item, change)
      changed = changed || result.changed
      return result.value
    })
    return { value: out, changed }
  }
  if (value && typeof value === 'object') {
    let changed = false
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      const result = mapStrings(item, change)
      changed = changed || result.changed
      out[key] = result.value
    }
    return { value: out, changed }
  }
  return { value, changed: false }
}

/** What a page's file holds, to tell later whether a person changed it since the import wrote it. */
function fileHash(root: string, slug: string): string | null {
  try {
    return createHash('sha1').update(fs.readFileSync(pageFilePath(root, slug))).digest('hex').slice(0, 16)
  } catch {
    return null
  }
}

function noteWritten(root: string, record: SourceRecord, slug: string): void {
  const hash = fileHash(root, slug)
  if (!hash) return
  record.written ??= {}
  record.written[slug] = hash
}

/**
 * Links in pages imported earlier that lead to the source address of a page that exists now point at that page. Only pages
 * that are still as the import wrote them are changed: a page someone edited since is theirs, and stays as it is.
 */
function relinkEarlier(root: string, record: SourceRecord, origin: string, known: Map<string, string>, justWritten: Set<string>): { relinked: number; keptAsEdited: number } {
  let relinked = 0
  let keptAsEdited = 0
  for (const slug of new Set(Object.values(record.pages))) {
    if (justWritten.has(slug)) continue
    const page = readPage(root, slug)
    if (!page) continue
    const result = mapStrings(page.slots, (text) => rewriteLinks(text, origin, known))
    if (!result.changed) continue
    if (!record.written?.[slug] || record.written[slug] !== fileHash(root, slug)) {
      keptAsEdited += 1
      continue
    }
    writePage(root, { ...page, slots: result.value as Record<string, unknown> })
    noteWritten(root, record, slug)
    relinked += 1
  }
  return { relinked, keptAsEdited }
}
