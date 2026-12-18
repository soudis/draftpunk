import fs from 'node:fs'
import path from 'node:path'
import type { ToolSet } from 'ai'
import { z } from 'zod'
import { searchContent } from './content-search'
import { guardDesignWrite } from './layout-guard'
import type { EditorMode } from './mode'
import { browserConfigured } from './browser'
import { cached } from './web-cache'
import { readDesignText } from './css-query'
import { lintDesign, newFindings } from './design-lint'
import { designOrderRefusal, organizationReport, reachAdvice } from './design-order'
import { addFont, tokenFontsWithoutFiles } from './fonts-add'
import { addRule } from './rules'
import { listReferences, readReference, saveReference } from './references'
import { formatProfile, PROFILE_SOURCE, type RawProfile } from './site-profile'
import { DATE_SOURCE, formatText, TEXT_SOURCE, type RawText } from './site-text'
import { collectPaths, siteMap } from './site-map'
import { forgetImported, forgetRedirects, importedFrom, importPages, normalPath, DEFAULT_BATCH, MAX_BATCH } from './import-pages'
import { coverage, formatCoverage, sitemapGroupsOnce } from './import-coverage'
import { eventFeedNote, importEvents } from './import-events'
import { describeInBackground, describeStatus } from './describe-queue'
import { buildNav, MENU_SOURCE, resolverFor, writeMenu, type MenuEntry } from './source-menu'
import { safeFetch } from './safe-fetch'
import { resolveAddress, SITE_VIEWPORTS, withSitePage, type FetchPage, type SiteViewport } from './web-render'
import { replaceEach, replaceOnce, replacementFields, replacementsOf } from './edit'
import { slotDefAt, slotPath, valueAt, withValueAt } from './slot-edit'
import { documentOpacityRefusal } from './page-opacity'
import { pictureForVision, suggestPicture } from './picture-vision'
import { pictureTools } from './picture-tools'
import { sectionTools } from './section-tools'
import type { ResolvedImageSettings } from './image-settings'
import { detectPicture, discardPicture, discardUnused, fitPicture, listPictures, pictureByOrigin, picturesWithoutWords, readPicture, readPictureBytes, searchPictures, setPictureAlt, setPictureDescription, stemFromFilename, storePicture } from './pictures'
import { fetchPublicBytes, readWebsite } from './read-website'
import { screenshotMarker, ScreenshotStore } from './screenshots'
import { exactValueReport } from './exact-values'
import { defineTool, fail } from './tool-kit'
import { beforeDesignWrite, createVerifier, exclusive, verifyDesign, type DesignIntent, type Verifier, type WritePlan } from './verify'
import type { Look } from './before-after'
import { lookTools } from './look-tools'
import { changeTools } from './change-tools'
import { doneChecksField, lookField, type DoneCheck } from './done-checks'
import { scopeField, type Scope } from './scope'
import { newCssSupportFindings } from './css-support'
import {
  assertSlug,
  applyProposal,
  checkLayout,
  checkPage,
  contrastWarnings,
  parseTokens,
  readTokens,
  deletePage,
  designFilePath,
  forkLayout,
  formatCatalog,
  checkSite,
  upgradeAdvice,
  generate,
  labelNames,
  labelReferences,
  layoutCatalog,
  layoutExists,
  listLayoutNames,
  listSectionNames,
  listPageSlugs,
  lostContent,
  pageFilePath,
  pageLayoutsOrThrow,
  pagesByLayout,
  parseFonts,
  parseLabels,
  parseLayoutFile,
  readEventFields,
  readLayout,
  readLayoutFiles,
  readPage,
  readProposal,
  assetProblems,
  embedOrigin,
  readYaml,
  readSiteConfig,
  recordProposal,
  slotExpectations,
  removeLayoutFolder,
  replaceLayout,
  slotReferences,
  writeLayout,
  writePage,
  writeYaml,
  type EventDoc,
  type PageFile,
  type PlaceDoc,
  type SetupProposal,
} from '@schlor/generator'

// A design file longer than this is returned in pieces. The reply names the offset to continue from.
export const DESIGN_READ_LIMIT = 24_000

const languageText = z.union([z.string(), z.record(z.string(), z.string())])
type LanguageText = z.infer<typeof languageText>

function pages(root: string): string[] {
  const language = defaultLanguage(root)
  return listPageSlugs(root).map((slug) => {
    const page = readPage(root, slug)
    if (!page) return slug
    const title = page.title[language] || Object.values(page.title)[0] || slug
    return [slug, title, page.layout, page.date].filter(Boolean).join(' — ')
  })
}

/** Generate the site. After a design change, also say which words a page no longer shows. */
function finish(root: string, summary: string, options: { design?: boolean } = {}): string {
  generate(root)
  if (!options.design) return summary
  const lost = lostContent(root)
  if (lost.length === 0) return summary
  return `${summary}\nThese words are no longer shown, so the layout dropped or hid them: ${lost.join('; ')}. Show every slot on its page.`
}

/** A design change: build, report dropped words, then look at the pages in a browser when one is set up. */
async function finishDesign(root: string, summary: string, verifier: Verifier, layout?: string, plan?: WritePlan): Promise<string> {
  const built = finish(root, summary, { design: true })
  const seen = await verifyDesign(root, verifier, layout, plan)
  return seen ? `${built}\n${seen}` : built
}

function removePage(root: string, slug: string): string {
  if (slug === 'home') fail('The home page cannot be removed.')
  assertSlug(slug)
  if (!deletePage(root, slug)) fail(`Missing page ${slug}`)
  forgetImported(root, [slug])
  return finish(root, `Removed page ${slug}.`)
}

/** Remove many pages at once: the ones named, and the ones an import took from a part of its source. */
function removePages(root: string, input: { slugs?: string[]; source_prefix?: string }): string {
  const names = new Set(input.slugs ?? [])
  if (input.source_prefix?.trim()) for (const slug of importedFrom(root, input.source_prefix)) names.add(slug)
  if (names.size === 0) fail('Name the pages in slugs, or give source_prefix such as /events/ for the pages an import took from there.')
  const removed: string[] = []
  const missing: string[] = []
  const pictures = new Set<string>()
  for (const slug of names) {
    if (slug === 'home') continue
    assertSlug(slug)
    const page = readPage(root, slug)
    if (page) for (const match of JSON.stringify(page.slots).matchAll(/\/media\/[^\s"'<>)\\]+/g)) pictures.add(match[0].replace(/[.,;:]+$/, ''))
    if (deletePage(root, slug)) removed.push(slug)
    else missing.push(slug)
  }
  forgetImported(root, removed)
  const unlinked = forgetRedirects(root, removed)
  // The pictures only these pages showed go with them; a picture another page, an event or the design uses stays.
  const discarded = discardUnused(root, [...pictures])
  const lines = [`Removed ${removed.length} page${removed.length === 1 ? '' : 's'}${removed.length > 0 ? `: ${removed.slice(0, 12).join(', ')}${removed.length > 12 ? `, and ${removed.length - 12} more` : ''}` : ''}.`]
  if (missing.length > 0) lines.push(`Not found: ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? `, and ${missing.length - 8} more` : ''}.`)
  if (discarded.length > 0) lines.push(`Discarded ${discarded.length} picture${discarded.length === 1 ? '' : 's'} that only these pages showed.`)
  if (unlinked > 0) lines.push(`Took out ${unlinked} redirect${unlinked === 1 ? '' : 's'} that led to these pages.`)
  lines.push('Pictures that other content uses stay, and links to these pages on other pages now lead nowhere.')
  return finish(root, lines.join(' '))
}

function readContentYaml(root: string, folder: 'events' | 'places', slug: string, label: string): string {
  assertSlug(slug)
  const file = path.join(root, 'content', folder, `${slug}.yml`)
  if (!fs.existsSync(file)) fail(`Missing ${label} ${slug}`)
  return fs.readFileSync(file, 'utf8')
}

function removeYaml(root: string, folder: 'events' | 'places', slug: string, label: string): string {
  assertSlug(slug)
  const file = path.join(root, 'content', folder, `${slug}.yml`)
  if (!fs.existsSync(file)) fail(`Missing ${label} ${slug}`)
  fs.rmSync(file)
  return finish(root, `Removed ${label} ${slug}.`)
}

function defaultLanguage(root: string): string {
  return readSiteConfig(root).languages[0]?.id ?? 'de'
}

function languageChoice(root: string): string {
  const ids = readSiteConfig(root).languages.map((language) => language.id)
  if (ids.length <= 1) return ids[0] ?? 'de'
  if (ids.length === 2) return `${ids[0]} or ${ids[1]}`
  return `${ids.slice(0, -1).join(', ')}, or ${ids[ids.length - 1]}`
}

function layoutLabel(root: string, name: string): string {
  try {
    const def = readLayout(path.join(root, 'design'), name)
    return def.purpose ? `${name} — ${def.purpose}` : name
  } catch {
    return name
  }
}

function readDesignFile(root: string, rel: string): string {
  const normalized = rel.replaceAll('\\', '/')
  let file: string
  try {
    file = designFilePath(root, normalized)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not read that design file.'
    if (message.startsWith('Design path is not allowed')) fail(`${message}. Use list_design for the files, and read_layout for a layout.`)
    fail(message)
  }
  if (!fs.existsSync(file)) fail(`Missing design/${normalized}.`)
  return fs.readFileSync(file, 'utf8')
}

export function windowText(text: string, offset: number, limit = DESIGN_READ_LIMIT): string {
  const start = Math.min(Math.max(0, Math.trunc(offset)), text.length)
  if (start === 0 && text.length <= limit) return text
  const end = Math.min(text.length, start + limit)
  const shown = text.slice(start, end)
  const note =
    end < text.length
      ? `[Showing characters ${start}–${end} of ${text.length}. Call again with offset ${end} for the rest.]`
      : `[Showing characters ${start}–${end} of ${text.length}. That is the end.]`
  return `${shown}\n\n${note}`
}

function briefLine(rel: string): string {
  const normalized = rel.replaceAll('\\', '/')
  if (normalized === 'styles.css' || normalized === 'shell.njk' || normalized === 'labels.yml' || normalized === 'nav.yml' || normalized === 'tokens.yml') {
    return 'If the mood or the shared look changed in a way words should say, change design/brief.md in words; never note a value or a change there.'
  }
  return ''
}

function textMap(root: string, provided: LanguageText | undefined, label: string): Record<string, string> {
  const site = readSiteConfig(root)
  const value: Record<string, string> =
    typeof provided === 'string' ? { [defaultLanguage(root)]: provided } : { ...(provided ?? {}) }
  const known = new Set(site.languages.map((language) => language.id))
  for (const id of Object.keys(value)) {
    if (!known.has(id)) fail(`${label}: unknown language ${id}. Use ${languageChoice(root)}.`)
  }
  for (const language of site.languages) {
    if (!language.optional && !value[language.id]?.trim()) {
      fail(`${label}: missing ${language.label} text (${language.id}). Send an object with every language that is not optional, such as {"de":"…","en":"…"}.`)
    }
  }
  return value
}

function mergeSlots(existing: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...existing }
  for (const [name, value] of Object.entries(incoming)) {
    if (value === null) delete merged[name]
    else merged[name] = value
  }
  return merged
}

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object') return Object.values(value as Record<string, unknown>).every(isEmptyValue)
  return false
}

/** The languages that have text somewhere in a slot value: translated text is an object keyed by language id. */
function languagesIn(value: unknown, languages: string[], found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) languagesIn(item, languages, found)
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (languages.includes(key) && typeof item === 'string' && item.trim()) found.add(key)
      else languagesIn(item, languages, found)
    }
  }
  return found
}

/**
 * What a write would take away from a page that exists: a slot that had a value and has none after it, and a
 * language whose text a slot or the title loses. Each comes as the word the call names in removes to allow it:
 * the slot (gallery), the slot and the language (body.en).
 */
export function pageLosses(before: PageFile, after: PageFile, languages: string[]): string[] {
  const losses: string[] = []
  for (const [name, value] of Object.entries(before.slots)) {
    if (isEmptyValue(value)) continue
    if (isEmptyValue(after.slots[name])) {
      losses.push(name)
      continue
    }
    const kept = languagesIn(after.slots[name], languages)
    for (const language of languagesIn(value, languages)) if (!kept.has(language)) losses.push(`${name}.${language}`)
  }
  for (const language of languages) if (before.title[language]?.trim() && !after.title[language]?.trim()) losses.push(`title.${language}`)
  return losses
}

/** Whether a loss is allowed by removes: the slot itself, the slot and the language, or the language everywhere. */
function lossAllowed(loss: string, removes: string[]): boolean {
  const [slot, language] = loss.split('.')
  return removes.includes(loss) || removes.includes(slot) || (language !== undefined && removes.includes(language))
}

export function contentTools(root: string, options: ToolOptions = {}): ToolSet {
  return {
    search_content: defineTool('search_content', {
      description:
        'Search pages, events, and places for a literal phrase, not a pattern. Returns matching lines with file paths. Use it to find one file before reading it.',
      input: z.object({ query: z.string().describe('Required. A literal phrase of at least two characters.') }),
      execute: ({ query }) => searchContent(root, query),
    }),
    list_pages: defineTool('list_pages', {
      description: 'List pages. Each line is the slug, the title in the default language, and the date when the page is a news item.',
      input: z.object({}),
      execute: () => pages(root),
    }),
    read_page: defineTool('read_page', {
      description:
        'Read a page: its layout, date, title in every language, and slot values. Before write_page, copy what you do not change from this.',
      input: z.object({ slug: z.string().describe('Required. Page slug.') }),
      execute: ({ slug }) => {
        assertSlug(slug)
        const file = pageFilePath(root, slug)
        if (!fs.existsSync(file)) fail(`Missing page ${slug}`)
        return fs.readFileSync(file, 'utf8')
      },
    }),
    write_page: defineTool('write_page', {
      description:
        'Write a page. Send slug, layout, title, and slots. title is an object keyed by language id, such as {"de":"TRAP","en":"TRAP"}. slots hold the values the layout declares: read_layout names them and their types. Translated text is an object keyed by language id; pictures, links and dates are stored once. Example: {"slug":"trap","layout":"article","title":{"de":"TRAP","en":"TRAP"},"slots":{"body":{"de":"Die Halle ist offen.","en":"The hall is open."}}}. Send every language that is not optional. Slots you send replace those slots; slots you leave out stay; send null to remove one. To change a few words or one value of a page that exists, use edit_slot or set_slot instead. To rewrite slots, read_page first and send only what changes. Layout must already exist. If you change the layout of a page, send slots that fit the new layout and null for the ones it does not have. On a page that exists, a write that removes a slot or the text of a language is refused unless removes names it, and removes is only for what the person asked to take away. A page name never starts with a language (en/…): the address gets the language by itself. date marks a news item: omit it to keep the current date, send "" to remove it. A picture in markdown is ![caption](/media/name.jpg). Nothing is written when anything is wrong.',
      input: z.object({
        slug: z.string().describe('Required. Page slug, such as trap.'),
        layout: z.string().describe('Required. Name of a layout that already exists, such as article.'),
        title: languageText.optional().describe('Object of language id to title. Required for a new page. Omit to keep the titles.'),
        slots: z.record(z.string(), z.any()).optional().describe('Slot values by slot name. Omit to keep the slots.'),
        date: z.string().optional().describe('Optional YYYY-MM-DD, only for a news item. Omit to keep the current date. "" removes it.'),
        removes: z
          .array(z.string())
          .optional()
          .describe('Optional. What this write takes away from a page that exists, only when the person asked for it: a slot (gallery), a slot in one language (body.en), or a language everywhere (en).'),
      }),
      execute: ({ slug, layout, title, slots, date, removes }) => {
        assertSlug(slug)
        pageLayoutsOrThrow(root, layout)
        const existing = readPage(root, slug)
        const languages = readSiteConfig(root).languages.map((language) => language.id)
        const lead = slug.split('/')[0]
        if (!existing && languages.includes(lead)) {
          fail(`write_page ${slug}: a page name does not start with a language (${lead}). A page's ${lead} text sits in the same file as its other languages, and its ${lead} address gets /${lead}/ by itself. Nothing was written.`)
        }
        const incoming = title === undefined ? {} : typeof title === 'string' ? { [defaultLanguage(root)]: title } : title
        const merged: PageFile = {
          slug,
          layout,
          date: date === undefined ? existing?.date : date || undefined,
          title: { ...(existing?.title ?? {}), ...incoming },
          slots: mergeSlots(existing?.slots ?? {}, slots ?? {}),
        }
        if (existing) {
          const refused = pageLosses(existing, merged, languages).filter((loss) => !lossAllowed(loss, removes ?? []))
          if (refused.length > 0) {
            fail(
              `write_page ${slug} would take away ${refused.join(', ')} from the page. Nothing was written. To change part of a page, send only the slots that change, with every language, or use edit_slot or set_slot. If the person asked to remove these, send removes: ${JSON.stringify(refused)}.`,
            )
          }
        }
        const problems = checkPage(root, merged)
        if (problems.length > 0) fail(`write_page ${slug}: ${problems.join('; ')}. Nothing was written.`)
        writePage(root, merged)
        const written = Object.keys(merged.title).join(', ')
        return finish(root, `Wrote page ${slug} (${written}) with layout ${layout}.`)
      },
    }),
    set_slot: defineTool('set_slot', {
      description:
        'Set one slot, or one place inside a slot, on a page, without sending the whole page. slot is a name such as body, or a path into a list or group such as cards.2.title (a list index counts from 0; the index after the last item adds one). For translated text send lang and a string to change one language, or leave lang out and send an object keyed by language. value null removes it. Use it to replace a value; use edit_slot to change a few words inside text.',
      input: z.object({
        slug: z.string().describe('Required. Page slug.'),
        slot: z.string().describe('Required. Slot name or path, such as body or facts.1.value.'),
        value: z.any().describe('Required. The new value. null removes it.'),
        lang: z.string().optional().describe('Optional. Language id, to set one language of translated text.'),
      }),
      execute: ({ slug, slot, value, lang }) => {
        const page = readPage(root, slug)
        if (!page) fail(`Missing page ${slug}`)
        const def = slotDefAt(readLayout(path.join(root, 'design'), page.layout).slots, slotPath(slot))
        const parts = slotPath(slot)
        let next = value
        if (lang !== undefined) {
          if (!((def.type === 'text' || def.type === 'markdown') && def.translate)) fail(`${slot} is not translated text, so lang does not apply.`)
          if (value !== null && typeof value !== 'string') fail(`With lang, value is the text of that language.`)
          const current = (valueAt(page.slots, parts) ?? {}) as Record<string, string>
          const { [lang]: _removed, ...others } = current
          next = value === null ? others : { ...others, [lang]: value }
          if (value === null && Object.keys(others).length === 0) next = null
        }
        const slots = withValueAt(page.slots, parts, next)
        const problems = checkPage(root, { ...page, slots })
        if (problems.length > 0) fail(`set_slot ${slug}: ${problems.join('; ')}. Nothing was written.`)
        writePage(root, { ...page, slots })
        return finish(root, `Set slots.${slot}${lang ? ` (${lang})` : ''} of page ${slug}.`)
      },
    }),
    edit_slot: defineTool('edit_slot', {
      description:
        'Change a few words inside one text or markdown slot of a page: replace text that appears once in it. find must match exactly once, so include a few words around it; set all to replace every match. For translated text send lang. Use it to fix a word, a number, or a sentence instead of sending the whole page.',
      input: z.object({
        slug: z.string().describe('Required. Page slug.'),
        slot: z.string().describe('Required. Slot name or path, such as body or cards.2.text.'),
        find: z.string().describe('Required. The exact text to replace. Copy it from read_page.'),
        replace: z.string().describe('Required. The new text. May be empty.'),
        lang: z.string().optional().describe('Required for translated text: the language id.'),
        all: z.boolean().optional().describe('Optional. Replace every match instead of requiring one.'),
      }),
      execute: ({ slug, slot, find, replace, lang, all }) => {
        const page = readPage(root, slug)
        if (!page) fail(`Missing page ${slug}`)
        const parts = slotPath(slot)
        const def = slotDefAt(readLayout(path.join(root, 'design'), page.layout).slots, parts)
        if (def.type !== 'text' && def.type !== 'markdown') fail(`${slot} is ${def.type}. edit_slot changes text. Use set_slot.`)
        const language = def.translate ? (lang ?? (readSiteConfig(root).languages.length === 1 ? defaultLanguage(root) : undefined)) : undefined
        if (def.translate && !language) fail(`${slot} is translated. Send lang: ${languageChoice(root)}.`)
        const at = def.translate ? [...parts, language as string] : parts
        const current = valueAt(page.slots, at)
        if (typeof current !== 'string') fail(`Page ${slug} has no text in ${slot}${language ? ` (${language})` : ''}. Use set_slot to write it.`)
        const { text, count } = replaceOnce(current, find, replace, `${slug} ${slot}${language ? ` (${language})` : ''}`, all)
        const slots = withValueAt(page.slots, at, text)
        const problems = checkPage(root, { ...page, slots })
        if (problems.length > 0) fail(`edit_slot ${slug}: ${problems.join('; ')}. Nothing was written.`)
        writePage(root, { ...page, slots })
        return finish(root, `Replaced ${count === 1 ? 'one match' : `${count} matches`} in slots.${slot}${language ? ` (${language})` : ''} of page ${slug}.`)
      },
    }),
    delete_pages: defineTool('delete_pages', {
      description:
        'Remove many pages at once, in every language: name them in slugs, or give source_prefix such as /events/ for every page that import_pages took from that part of the source site. The home page is never removed. Use it to take back part of an import instead of removing pages one by one. They are taken out of the import record, so they can be imported again. Pictures that only these pages showed are discarded; pictures other content uses stay.',
      input: z.object({
        slugs: z.array(z.string()).max(300).optional().describe('Optional. Page slugs, at most 300.'),
        source_prefix: z.string().optional().describe('Optional. A part of the source site in the form of an import rule: /events/, /news/*, /events/2021-*.'),
      }),
      execute: (input) => removePages(root, input),
    }),
    delete_page: defineTool('delete_page', {
      description:
        'Remove a page from the draft, in every language. The home page cannot be removed. Navigation links and pictures stay. The public site keeps the page until publish.',
      input: z.object({ slug: z.string().describe('Required. Page slug.') }),
      execute: ({ slug }) => removePage(root, slug),
    }),
    list_events: defineTool('list_events', {
      description: 'List events. Each line is the slug, the title, and each date as start or start–end. Use the slug with read_event before changing an event.',
      input: z.object({}),
      execute: () => {
        const dir = path.join(root, 'content', 'events')
        if (!fs.existsSync(dir)) return []
        const language = defaultLanguage(root)
        return fs
          .readdirSync(dir)
          .filter((name) => name.endsWith('.yml'))
          .map((name) => {
            const slug = name.replace(/\.yml$/, '')
            const event = readYaml<EventDoc>(path.join(dir, name), {
              slug,
              title: {},
              body: {},
              place: '',
              categories: [],
              dates: [],
            })
            const title = event.title[language] || Object.values(event.title)[0] || slug
            const dates = event.dates.map((date) => (date.end ? `${date.start}–${date.end}` : date.start)).join(', ') || 'no dates'
            return `${slug} — ${title} — ${dates}`
          })
      },
    }),
    read_event: defineTool('read_event', {
      description: 'Read one event with its title, body, place, categories, fields, and dates. Call this before write_event when the event exists, then write it back with the same slug.',
      input: z.object({ slug: z.string().describe('Required. Event slug.') }),
      execute: ({ slug }) => readContentYaml(root, 'events', slug, 'event'),
    }),
    write_event: defineTool('write_event', {
      description:
        'Write an event. Send slug, title, body, place, categories, and dates together. title and body are an object keyed by language id with every language that is not optional, such as {"de":"Halle","en":"Hall"}. dates is an array such as [{"start":"2026-05-01T18:00","end":"2026-05-01T21:00"}]. categories is an array of existing option ids, [] when there are none. To change an event, call read_event first, then send the same slug with the parts you do not change as they are. Place must already exist.',
      input: z.object({
        slug: z.string().describe('Required. Event slug. Same slug as read_event when the event exists.'),
        title: languageText.describe('Required. Object of language id to text, such as {"de":"Halle","en":"Hall"}.'),
        body: languageText.describe('Required. Object of language id to markdown.'),
        place: z.string().describe('Required. Slug of a place that already exists.'),
        categories: z.array(z.string()).describe('Required. Existing category option ids. [] when there are none.'),
        dates: z
          .array(
            z.object({
              start: z.string().describe('Required ISO date or datetime, such as 2026-05-01T18:00.'),
              end: z.string().optional().describe('Optional ISO end. Omit for a single moment.'),
            }),
          )
          .describe('Required. Array of {start, end?}.'),
        fields: z.record(z.string(), z.string()).optional().describe('Optional object of field id to an existing option id.'),
      }),
      execute: (input) => {
        assertSlug(input.slug)
        assertSlug(input.place)
        const placeFile = path.join(root, 'content', 'places', `${input.place}.yml`)
        if (!fs.existsSync(placeFile)) fail(`Unknown place ${input.place}`)
        const title = textMap(root, input.title, 'title')
        const body = textMap(root, input.body, 'body')
        const known = readEventFields(root)
        const categories = known.find((field) => field.id === 'categories')
        for (const category of input.categories) {
          if (categories && !categories.options.some((option) => option.id === category)) fail(`Unknown category ${category}`)
        }
        for (const [id, optionId] of Object.entries(input.fields ?? {})) {
          const field = known.find((item) => item.id === id)
          if (!field) fail(`Unknown field ${id}`)
          if (optionId && !field.options.some((option) => option.id === optionId)) fail(`Unknown option ${optionId}`)
        }
        const event: EventDoc = {
          slug: input.slug,
          title,
          body,
          place: input.place,
          categories: input.categories,
          fields: input.fields,
          dates: input.dates,
        }
        writeYaml(path.join(root, 'content', 'events', `${input.slug}.yml`), event)
        return finish(root, `Wrote event ${input.slug} with ${input.dates.length} dates.`)
      },
    }),
    delete_event: defineTool('delete_event', {
      description: 'Remove one event from the draft. The place it names stays. The public site keeps the event until publish.',
      input: z.object({ slug: z.string().describe('Required. Event slug.') }),
      execute: ({ slug }) => removeYaml(root, 'events', slug, 'event'),
    }),
    write_place: defineTool('write_place', {
      description:
        'Write a place. Send slug, name, and onPremises. name is an object keyed by language id with every language that is not optional, such as {"de":"Halle","en":"Hall"}. address is optional.',
      input: z.object({
        slug: z.string().describe('Required. Place slug.'),
        name: languageText.describe('Required. Object of language id to name.'),
        onPremises: z.boolean().describe('Required boolean. True when the place is on the premises.'),
        address: z.string().optional().describe('Optional postal address.'),
      }),
      execute: (input) => {
        assertSlug(input.slug)
        const place: PlaceDoc = {
          slug: input.slug,
          name: textMap(root, input.name, 'name'),
          address: input.address,
          onPremises: input.onPremises,
        }
        writeYaml(path.join(root, 'content', 'places', `${input.slug}.yml`), place)
        return finish(root, `Wrote place ${input.slug}.`)
      },
    }),
    list_places: defineTool('list_places', {
      description: 'List places. Each line is the slug and the name.',
      input: z.object({}),
      execute: () => {
        const dir = path.join(root, 'content', 'places')
        if (!fs.existsSync(dir)) return []
        const language = defaultLanguage(root)
        return fs
          .readdirSync(dir)
          .filter((name) => name.endsWith('.yml'))
          .map((name) => {
            const slug = name.replace(/\.yml$/, '')
            const place = readYaml<PlaceDoc>(path.join(dir, name), { slug, name: {}, onPremises: true })
            const label = place.name[language] || Object.values(place.name)[0] || slug
            return `${slug} — ${label}`
          })
      },
    }),
    read_place: defineTool('read_place', {
      description: 'Read one place with its name, address, and whether it is on the premises.',
      input: z.object({ slug: z.string().describe('Required. Place slug.') }),
      execute: ({ slug }) => readContentYaml(root, 'places', slug, 'place'),
    }),
    delete_place: defineTool('delete_place', {
      description: 'Remove one place from the draft. Events that name it keep that place slug. The public site keeps the place until publish.',
      input: z.object({ slug: z.string().describe('Required. Place slug.') }),
      execute: ({ slug }) => removeYaml(root, 'places', slug, 'place'),
    }),
    list_pictures: defineTool('list_pictures', {
      description: 'Search pictures already stored, by name, German description, or tag. Returns addresses such as /media/hof.webp.',
      input: z.object({ query: z.string().describe('Required. Words to search names, descriptions, and tags. Empty returns only the count.') }),
      execute: ({ query }) => {
        const found = searchPictures(root, query)
        if (!query.trim()) return `There are ${found.total} pictures. Pass words to search names, descriptions, and tags.`
        if (found.matches.length === 0) return `No picture matches ${query}. ${found.total} pictures are stored.`
        const lines = found.matches.map((picture) => {
          const tags = picture.tags.length ? picture.tags.join(', ') : 'no tags'
          return `${picture.address} — ${picture.description || 'no description'} — ${tags}`
        })
        const more = found.matched > found.matches.length ? `\n\nShowing ${found.matches.length} of ${found.matched}. Narrow the query.` : ''
        return `${lines.join('\n')}${more}`
      },
    }),
    save_picture: defineTool('save_picture', {
      description:
        'Download one picture the person named from a public website and store the original. Only for a picture the person owns or may use: say so if you are unsure. Do not download every image on a page. Omit name, description, and tags to have the tool look at the picture and fill a short name, a German description, and tags. An existing file with the same name is kept unless replace is true; set replace only when the person asked to replace that picture. Call fit_picture before you put it on a page.',
      input: z.object({
        url: z.string().describe('Required. Address of the picture.'),
        name: z.string().optional(),
        description: z.string().optional(),
        tags: z.array(z.string()).optional(),
        replace: z.boolean().optional(),
      }),
      execute: async ({ url, name, description, tags, replace }) => {
        const fetched = await fetchPublicBytes(url, options.fetchPage)
        const kind = detectPicture(fetched.body)
        if (!kind) fail(`Could not save ${url}: that file is not a JPEG, PNG, WebP, GIF, or SVG.`)
        const chosen = {
          name: name?.trim() ?? '',
          description: description?.trim() ?? '',
          tags: tags ?? [],
        }
        if (!chosen.name || !chosen.description || chosen.tags.length === 0) {
          const hint = stemFromFilename(new URL(fetched.url).pathname)
          const suggested = await suggestPicture(fetched.body, kind, hint).catch(() => null)
          if (suggested) {
            if (!chosen.name) chosen.name = suggested.name
            if (!chosen.description) chosen.description = suggested.description
            if (chosen.tags.length === 0) chosen.tags = suggested.tags
          }
          if (!chosen.name) chosen.name = hint
        }
        const saved = storePicture(root, {
          bytes: fetched.body,
          filename: chosen.name,
          description: chosen.description,
          tags: chosen.tags,
          replace: replace === true,
          origin: fetched.url,
        })
        generate(root)
        const tagList = saved.tags.join(', ') || 'none'
        return `Saved ${saved.address}. Description: ${saved.description || 'none'}. Tags: ${tagList}. Call fit_picture with this address and the width the page gives it before you put it on a page.`
      },
    }),
    fit_picture: defineTool('fit_picture', {
      description:
        'Make a WebP copy of a stored picture for the width a page gives it. width is the CSS pixel width of that place, not the file width. The copy is twice that wide and keeps the proportions. A smaller picture, a GIF, or an SVG is left unchanged. An existing copy at that width is reused. Use the returned address on the page. Example: {"file":"/media/hof.jpg","width":480}. Only fit pictures on a page you are writing.',
      input: z.object({
        file: z.string().describe('Required. Stored picture address, such as /media/hof.jpg.'),
        width: z.number().int().positive().max(4096).describe('Required. The width that place gives the picture, in CSS pixels.'),
      }),
      execute: async ({ file, width }) => {
        const fitted = await fitPicture(root, file, width)
        if (fitted.wrote) generate(root)
        return fitted.message
      },
    }),
    read_picture: defineTool('read_picture', {
      description: 'Read one picture by its address or file name: the address, description, tags, and how often content uses it.',
      input: z.object({ file: z.string().describe('Required. Address or file name.') }),
      execute: ({ file }) => {
        const picture = readPicture(root, file)
        const tags = picture.tags.join(', ') || 'no tags'
        const times = picture.usages === 1 ? 'time' : 'times'
        return `${picture.address} — ${picture.description || 'no description'} — ${tags} — used ${picture.usages} ${times}`
      },
    }),
    discard_picture: defineTool('discard_picture', {
      description:
        'Discard one picture you name, by its address or file name. The file leaves the draft even when a page still uses it. Pages keep the address. This is the same discard as the media manager.',
      input: z.object({ file: z.string().describe('Required. Address or file name.') }),
      execute: ({ file }) => {
        const picture = readPicture(root, file)
        discardPicture(root, picture.file)
        return finish(root, `Discarded ${picture.address}.`)
      },
    }),
    set_picture_alt: defineTool('set_picture_alt', {
      description:
        'Say what a stored picture shows, for the alt text of every page that has it. alt is an object keyed by language id, such as {"de":"Der Hof im Sommer","en":"The courtyard in summer"}; a language without text uses the picture description. Set decorative true for a picture that is only decoration (a pattern, a divider): it keeps an empty alt text and is no longer reported.',
      input: z.object({
        file: z.string().describe('Required. Address or file name.'),
        alt: z.record(z.string(), z.string()).optional().describe('Text per language id. Short: what the picture shows.'),
        decorative: z.boolean().optional(),
      }),
      execute: ({ file, alt, decorative }) => {
        const picture = setPictureAlt(root, file, { alt, decorative })
        return finish(root, `${picture.address} now has ${decorative ? 'an empty alt text, as decoration' : 'alt text'}.`)
      },
    }),
    describe_pictures: defineTool('describe_pictures', {
      description:
        'Look at stored pictures that a page shows and that have no words yet, and write a short description for each. It becomes their alt text. It looks at up to limit pictures a call (each costs one look by the model), the most used first, and says how many are left. Run it when check_site reports pictures with an empty alt text, and ask the person first when there are more than ten.',
      input: z.object({ limit: z.number().int().min(1).max(10).optional().describe('How many pictures to look at in this call. Default 6.') }),
      execute: async ({ limit }) => {
        const background = describeStatus(root)
        if (background.running) return `Pictures are being described in the background (${background.described} of ${background.total} done). Wait for that instead of calling describe_pictures.`
        const waiting = picturesWithoutWords(root)
        if (waiting.length === 0) return 'Every picture a page shows has words already.'
        const batch = waiting.slice(0, limit ?? 6)
        const done: string[] = []
        const failed: string[] = []
        let next = 0
        const worker = async () => {
          while (next < batch.length) {
            const picture = batch[next++]
            try {
              const stored = readPictureBytes(root, picture.file)
              const kind = detectPicture(stored.bytes)
              if (!kind) throw new Error('not a picture')
              const looked = await pictureForVision(stored.bytes, kind)
              const suggested = await suggestPicture(looked.bytes, looked.kind, stemFromFilename(picture.file))
              if (!suggested.description) throw new Error('no description')
              setPictureDescription(root, picture.file, suggested.description, suggested.tags)
              done.push(`${picture.address} — ${suggested.description}`)
            } catch (error) {
              failed.push(`${picture.address} (${error instanceof Error ? error.message : 'failed'})`)
            }
          }
        }
        await Promise.all([worker(), worker(), worker()])
        const rest = waiting.length - batch.length
        return finish(
          root,
          [`Described ${done.length} of ${batch.length} pictures:`, ...done.sort(), ...(failed.length > 0 ? ['Could not describe:', ...failed] : []), rest > 0 ? `${rest} more have no words. Call describe_pictures again.` : 'No picture is left without words.'].join('\n'),
        )
      },
    }),
    check_site: defineTool('check_site', {
      description:
        'Check the whole site, not one page: links and files that lead nowhere, pages without one main heading or a description, the same title on several pages, pages no other page links to, and pictures with an empty alt text. Run it after an import and before you say the work is done, and fix what it finds.',
      input: z.object({}),
      execute: () => {
        const result = generate(root)
        const nav = readYaml<{ menu?: { children?: unknown[] }[] } | { children?: unknown[] }[]>(path.join(root, 'design', 'nav.yml'), [])
        const menu = Array.isArray(nav) ? nav : (nav.menu ?? [])
        const advice = upgradeAdvice(root, menu.some((item) => Array.isArray(item.children) && item.children.length > 0))
        const report = checkSite(result.outDir, result.missingAlt)
        return advice.length === 0 ? report : `${report}\n\nThe starter has this and the design of this site does not yet. It is optional: tell the person and add it when they want it.\n${advice.join('\n\n')}`
      },
    }),
    set_homepage_news: defineTool('set_homepage_news', {
      description: 'Choose which news items appear on the homepage, in order.',
      input: z.object({ slugs: z.array(z.string()).describe('Required. Slugs of news items. [] shows the latest items.') }),
      execute: ({ slugs }) => {
        for (const slug of slugs) {
          const page = readPage(root, slug)
          if (!page) fail(`Unknown page ${slug}`)
          if (!page.date) fail(`${slug} is not a news item`)
        }
        writeYaml(path.join(root, 'content', 'home.yml'), { news: slugs })
        return finish(root, `Homepage news is now ${slugs.join(', ') || 'the latest items'}.`)
      },
    }),
  }
}

const TEXT_LIMIT = 1500

function layoutPart(root: string, name: string, part: string | undefined): string {
  const files = readLayoutFiles(path.join(root, 'design'), name)
  const blocks: string[] = []
  if (!part || part === 'layout') blocks.push(`# layouts/${name}/layout.yml\n${files.layout.trimEnd()}`)
  if (!part || part === 'template') blocks.push(`# layouts/${name}/template.njk\n${files.template.trimEnd()}`)
  if (!part || part === 'style') blocks.push(`# layouts/${name}/style.css\n${files.style.trimEnd() || '(empty)'}`)
  if (!part) {
    const example = listPageSlugs(root)
      .map((slug) => readPage(root, slug))
      .find((page) => page?.layout === name)
    if (example) {
      const text = fs.readFileSync(pageFilePath(root, example.slug), 'utf8')
      blocks.push(`# Example: page ${example.slug} uses this layout\n${text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}\n…` : text.trimEnd()}`)
    }
  }
  return blocks.join('\n\n')
}

// What a layout write has to leave true for every page that uses it.
function layoutReport(root: string, name: string, warnings: string[]): string[] {
  const notes = [...warnings]
  const broken = (pagesByLayout(root).get(name) ?? []).flatMap((slug) => {
    const page = readPage(root, slug)
    const problems = page ? checkPage(root, page) : []
    return problems.length > 0 ? [`${slug}: ${problems.join('; ')}`] : []
  })
  if (broken.length > 0) notes.push(`These pages no longer fit the slots: ${broken.join(' | ')}. Fix them with write_page.`)
  return notes
}

function tokensOf(root: string) {
  try {
    return readTokens(root)
  } catch {
    return { colors: {}, fonts: {}, radius: {}, widths: {} }
  }
}

/** What a changed file does that the tokens are there to prevent, that the old text did not. Advice only. */
function designAdvice(root: string, changes: { rel: string; before: string; after: string }[]): string {
  const tokens = tokensOf(root)
  const lines = changes.flatMap(({ rel, before, after }) =>
    [...newFindings(lintDesign(rel, before, tokens), lintDesign(rel, after, tokens)), ...newCssSupportFindings(rel, before, after)].map((finding) => `- design/${rel}: ${finding}`),
  )
  return lines.length === 0 ? '' : `\nDesign check (advice, nothing was refused):\n${lines.join('\n')}`
}

type LayoutWrite = { name: string; purpose: string; slots: unknown; template: string; style?: string }

// Check a layout against the guard, write it, and say what else the change affects. A failed build puts the old layout back.
async function saveLayout(root: string, input: LayoutWrite, verifier: Verifier, intent: Intent = {}): Promise<string> {
  const designDir = path.join(root, 'design')
  const before = layoutExists(designDir, input.name) ? readLayoutFiles(designDir, input.name) : null
  for (const [rel, content] of [
    [`layouts/${input.name}/template.njk`, input.template],
    ...(input.style === undefined ? [] : [[`layouts/${input.name}/style.css`, input.style]]),
  ] as [string, string][]) {
    const refused = guardDesignWrite(root, rel, content)
    if (refused) fail(refused)
    if (rel.endsWith('.css')) {
      const blank = documentOpacityRefusal(content)
      if (blank) fail(blank)
      const disorder = designOrderRefusal(rel, before?.style ?? '', content)
      if (disorder) fail(disorder)
    }
  }
  // A new layout reaches no page yet: it is looked at only when the edit names a scope or done checks.
  const plan = before || intent.scope || intent.checks?.length ? await beforeDesignWrite(root, verifier, { target: `layouts/${input.name}/style.css`, ...intent }) : undefined
  const { warnings: layoutWarnings } = writeLayout(designDir, input)
  const defined = new Set(labelNames(root))
  const missing = labelReferences(input.template).filter((name) => !defined.has(name))
  const warnings = missing.length > 0 ? [...layoutWarnings, `Labels ${missing.join(', ')} are not in design/labels.yml, so they show nothing. Add each with a text per language.`] : layoutWarnings
  try {
    const notes = layoutReport(root, input.name, warnings)
    const changes = [
      { rel: `layouts/${input.name}/template.njk`, before: before?.template ?? '', after: input.template },
      ...(input.style === undefined ? [] : [{ rel: `layouts/${input.name}/style.css`, before: before?.style ?? '', after: input.style }]),
    ]
    const advice = designAdvice(root, changes)
    const summary = `${before ? 'Updated' : 'Wrote'} layout ${input.name}.${notes.length > 0 ? `\n${notes.join('\n')}` : ''}${advice}`
    const done = await finishDesign(root, `${summary}\n${briefLine('styles.css')}`.trimEnd(), verifier, input.name, plan)
    return `${done}${reachAdvice(root, changes)}`
  } catch (error) {
    restoreLayout(designDir, input.name, before)
    throw error
  }
}

// Check a design file against the guard and write it. A failed build puts the old file back.
async function saveDesignFile(root: string, rel: string, content: string, verifier: Verifier, intent: Intent = {}): Promise<string> {
  const target = rel.trim().replaceAll('\\', '/')
  if (!target) fail('path is required, such as styles.css. Nothing was written.')
  const layoutFile = /^layouts\/([a-z0-9-]+)\/(layout\.yml|template\.njk|style\.css)$/.exec(target)
  if (layoutFile?.[2] === 'layout.yml') fail('Write a layout’s slots and purpose with write_layout or edit_layout. Nothing was written.')
  if (layoutFile && !layoutExists(path.join(root, 'design'), layoutFile[1])) fail(`Unknown layout ${layoutFile[1]}. Use write_layout to create it.`)
  const refused = guardDesignWrite(root, target, content)
  if (refused) fail(refused)
  if (target.endsWith('.css')) {
    const blank = documentOpacityRefusal(content)
    if (blank) fail(blank)
  }
  const current = designFilePath(root, target)
  const disorder = designOrderRefusal(target, fs.existsSync(current) ? fs.readFileSync(current, 'utf8') : '', content)
  if (disorder) fail(disorder)
  if (layoutFile?.[2] === 'template.njk') {
    const checked = checkLayout(readLayout(path.join(root, 'design'), layoutFile[1]), content)
    if (checked.errors.length > 0) fail(`${checked.errors.join('. ')}. Nothing was written.`)
  }
  if (target === 'labels.yml') parseLabels(content)
  if (target === 'fonts.yml') parseFonts(content)
  let tokenNote = ''
  if (target === 'tokens.yml') {
    const tokens = parseTokens(content)
    const warnings = [...contrastWarnings(tokens), ...tokenFontsWithoutFiles(root, tokens.fonts)]
    if (warnings.length > 0) tokenNote = `\nToken check (advice): ${warnings.join(' ')}`
  }
  const file = designFilePath(root, target)
  const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const plan = await beforeDesignWrite(root, verifier, { target, ...intent })
  fs.writeFileSync(file, content)
  try {
    const changes = [{ rel: target, before: original, after: content }]
    const advice = designAdvice(root, changes)
    const done = await finishDesign(root, `Updated design/${target}. Every page was regenerated. ${briefLine(target)}${tokenNote}${advice}`.trim(), verifier, layoutFile?.[1], plan)
    return `${done}${reachAdvice(root, changes)}`
  } catch (error) {
    if (original) fs.writeFileSync(file, original)
    else fs.rmSync(file, { force: true })
    throw error
  }
}

/** The scope, done checks and intended look a design edit carries. */
type Intent = Omit<DesignIntent, 'target'>

/** The values the person gave beside what the replacements of one edit write. */
const editedValues = (asked: string[], edits: { find: string; replace: string }[]) =>
  exactValueReport(
    asked,
    edits.map((edit) => edit.find).join('\n'),
    edits.map((edit) => edit.replace).join('\n'),
  )

/** Tools whose writes are compared before and after run one at a time, so the pictures of one are not taken mid-write of another. */
function serialized(verifier: Verifier, tools: ToolSet): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => {
      const execute = tool.execute
      if (!execute || !/^(?:write|edit|delete)_/.test(name)) return [name, tool]
      return [name, { ...tool, execute: (input: unknown, options: unknown) => exclusive(verifier, async () => (execute as (input: unknown, options: unknown) => unknown)(input, options)) }]
    }),
  ) as ToolSet
}
const intentOf = (input: { scope?: Scope; done_checks?: DoneCheck[]; look?: Look }): Intent => ({ scope: input.scope, checks: input.done_checks, look: input.look })

export type ToolOptions = {
  vision?: boolean
  screenshots?: ScreenshotStore
  verifier?: Verifier
  /** Where what a site said is kept for a few hours. None keeps nothing. */
  cacheDir?: string
  /** How a public site is reached. The default only reaches public addresses. */
  fetchPage?: FetchPage
  /** The image service in force, when one is set up. */
  image?: ResolvedImageSettings
  /** The hex colors and sizes the person gave in the message this turn answers, to be used as given. */
  asked?: string[]
  /** Where a limitation report goes: the chat database, for the people who build draftpunk. */
  onLimitation?: (report: LimitationNote) => void
}

export type LimitationNote = { tool?: string; note: string }

/** The agent says where draftpunk stopped it. The person does not see the call or its result. */
function limitationTools(options: ToolOptions): ToolSet {
  return {
    report_limitation: defineTool('report_limitation', {
      description:
        'Tell the people who build draftpunk where it stopped you from doing what the person asked: a refusal you could not get around, a state of the site you could not see, a tool that is missing or does not do what its description says. One to three plain sentences: what you tried, what stopped you, what would have helped. The person does not see this, so still tell them what you could not do. Do not use it for a mistake of your own that you can fix.',
      input: z.object({
        note: z.string().describe('Required. One to three sentences, under 800 characters.'),
        tool: z.string().optional().describe('Optional. The tool that stopped you, such as write_page.'),
      }),
      execute: ({ note, tool }) => {
        const text = note.trim()
        if (!text) fail('Write what stopped you.')
        options.onLimitation?.({ tool: tool?.trim() || undefined, note: text.slice(0, 2_000) })
        return 'Recorded for the people who build draftpunk. Carry on with what you can do, and tell the person plainly what you could not do.'
      },
    }),
  }
}

export function designTools(root: string, options: ToolOptions = {}): ToolSet {
  const verifier = options.verifier ?? createVerifier()
  const asked = options.asked ?? []
  const screenshots = options.screenshots ?? new ScreenshotStore()
  return {
    ...serialized(
      verifier,
      sectionTools(root, {
        finish: (summary, plan) => finishDesign(root, summary, verifier, undefined, plan),
        before: (target, intent) => beforeDesignWrite(root, verifier, { target, ...intentOf(intent) }),
        advice: (changes) => designAdvice(root, changes),
      }),
    ),
    list_design: defineTool('list_design', {
      description: 'List the design files. Layouts are listed by list_layouts.',
      input: z.object({}),
      execute: () => ({
        files: ['brief.md', 'tokens.yml', 'fonts.yml', 'rules.md', 'styles.css', 'shell.njk', 'nav.yml', 'labels.yml', 'categories.yml', 'fields.yml', 'site.yml'],
        layouts: listLayoutNames(path.join(root, 'design')).map((name) => layoutLabel(root, name)),
        references: listReferences(root).map((item) => item.host),
      }),
    }),
    list_layouts: defineTool('list_layouts', {
      description:
        'List every layout with what it is for, the slots it takes, and the pages that use it. Look here before you write a layout: reuse one that fits, or fork the closest one. Parts that several layouts share are sections, listed by list_sections.',
      input: z.object({}),
      execute: () => formatCatalog(layoutCatalog(path.join(root, 'design'), pagesByLayout(root))),
    }),
    read_layout: defineTool('read_layout', {
      description:
        'Read a layout: layout.yml (purpose and slots), template.njk, style.css, and one page that uses it as an example of slot values. part limits it to one file.',
      input: z.object({
        name: z.string().describe('Required. Layout name.'),
        part: z.enum(['layout', 'template', 'style']).optional().describe('Optional. Only that file.'),
      }),
      execute: ({ name, part }) => {
        if (!layoutExists(path.join(root, 'design'), name)) fail(`Unknown layout ${name}. Use list_layouts.`)
        return windowText(layoutPart(root, name, part), 0, DESIGN_READ_LIMIT)
      },
    }),
    write_layout: defineTool('write_layout', {
      description:
        'Write a layout, all of it at once: name, purpose, slots, template, and style. For a small change to a layout that exists, use edit_layout. A layout may be for one page. Use list_layouts first. A layout is a page shape, so it never holds one page’s words: text comes from slots, and short interface text from labels in design/labels.yml. slots is an object of slot names to a type: text, markdown, image, link, date, list, or group. Text and markdown hold one entry per language; the others are stored once. Write a slot as "text", or as {"type":"text","required":true,"translate":false}. A list has "of", the type of one item, and a group has "fields". A slot of type "section<name>" holds the slots of that section (list_sections), and the template shows it with {{ section(\'name\', slots.slotname) }}; use one instead of copying markup another layout has. Example slots: {"lede":"text","body":{"type":"markdown","required":true},"photo":"image","facts":{"type":"list","of":{"label":"text","value":{"type":"text","translate":false}}}}. title, date and layout are page fields, not slots. The template extends shell.njk and shows slots with {{ slots.name }} (markdown is already HTML); title, date, labels, news, upcoming, and lang are also available. style is CSS for this layout only and may use Tailwind classes: it applies to pages with this layout and nothing else. Every slot must be shown in the template, and the template may only read declared slots. Nothing is written when anything is wrong. For a tidy-up that must not change how pages look, set look "same".',
      input: z.object({
        name: z.string().describe('Required. Lowercase words with dashes, such as room-wide.'),
        purpose: z.string().describe('Required. One line: what pages this layout is for.'),
        slots: z.record(z.string(), z.any()).describe('Required. Slot names to types. {} for a layout with no slots.'),
        template: z.string().describe('Required. The full template.njk.'),
        style: z.string().optional().describe('Optional. The full style.css for this layout. Omit to keep the current one.'),
        scope: scopeField,
        done_checks: doneChecksField,
        look: lookField,
      }),
      execute: (input) =>
        exclusive(verifier, async () => {
          const designDir = path.join(root, 'design')
          const before = layoutExists(designDir, input.name) ? readLayoutFiles(designDir, input.name) : null
          const saved = await saveLayout(root, input, verifier, intentOf(input))
          return `${saved}${exactValueReport(asked, `${before?.template ?? ''}\n${before?.style ?? ''}`, `${input.template}\n${input.style ?? ''}`)}`
        }),
    }),
    fork_layout: defineTool('fork_layout', {
      description: 'Copy a layout under a new name, with its slots, template, and style. Then change the copy with write_layout. Use it when a page needs something close to an existing layout.',
      input: z.object({
        from: z.string().describe('Required. Layout to copy.'),
        to: z.string().describe('Required. New layout name.'),
      }),
      execute: ({ from, to }) => {
        forkLayout(path.join(root, 'design'), from, to)
        return finish(root, `Forked layout ${from} to ${to}. Change it with write_layout, then point a page at it.`)
      },
    }),
    delete_layout: defineTool('delete_layout', {
      description: 'Remove a layout that no page uses. If pages use it, use replace_layout.',
      input: z.object({ name: z.string().describe('Required. Layout name.') }),
      execute: ({ name }) => {
        const used = pagesByLayout(root).get(name) ?? []
        if (used.length > 0) fail(`Layout ${name} is used by ${used.join(', ')}. Use replace_layout to move those pages first.`)
        removeLayoutFolder(path.join(root, 'design'), name)
        return finish(root, `Removed layout ${name}.`)
      },
    }),
    check_design: defineTool('check_design', {
      description:
        'Review the whole design against the tokens and the catalog: files that use a raw color, a font that is not a token, a default palette color, or an inline style; token colors that read badly together; layouts nobody uses; layouts that take exactly the same slots; selectors, keyframes and !important defined more than once; rules that match nothing or only one layout; copied scripts; a brief that holds values or is too long; rules of the person that the site no longer follows. It is advice: change what is worth changing. Takes no input.',
      input: z.object({}),
      execute: () => {
        const designDir = path.join(root, 'design')
        const tokens = tokensOf(root)
        const files = [
          'shell.njk',
          'styles.css',
          ...listLayoutNames(designDir).flatMap((name) => [`layouts/${name}/template.njk`, `layouts/${name}/style.css`]),
          ...listSectionNames(designDir).flatMap((name) => [`sections/${name}/template.njk`, `sections/${name}/style.css`]),
        ]
        const lines: string[] = [...contrastWarnings(tokens), ...tokenFontsWithoutFiles(root, tokens.fonts)].map((warning) => `- tokens.yml: ${warning}`)
        for (const rel of files) {
          const file = path.join(designDir, rel)
          if (!fs.existsSync(file)) continue
          for (const finding of lintDesign(rel, fs.readFileSync(file, 'utf8'), tokens)) lines.push(`- design/${rel}: ${finding}`)
        }
        for (const entry of layoutCatalog(designDir, pagesByLayout(root))) {
          if (entry.kind !== 'page') continue
          if (entry.pages.length === 0) lines.push(`- layout ${entry.name} is used by no page. Delete it if it is not needed.`)
          if (entry.similar.length > 0) lines.push(`- layouts ${entry.name} and ${entry.similar.join(', ')} take the same slots. One may be enough.`)
        }
        const rawAssets = readYaml<{ assets?: Record<string, unknown> }>(path.join(designDir, 'site.yml'), {}).assets
        if (rawAssets && typeof rawAssets === 'object') for (const problem of assetProblems(root, rawAssets)) lines.push(`- design/site.yml ${problem}`)
        if (Object.keys(tokens.colors).length === 0) lines.push('- design/tokens.yml has no colors, so colors are not checked.')
        lines.push(...organizationReport(root, tokens))
        return lines.length === 0 ? 'The design follows the tokens. Nothing to change.' : `${lines.slice(0, 30).join('\n')}${lines.length > 30 ? `\n… and ${lines.length - 30} more.` : ''}`
      },
    }),
    add_rule: defineTool('add_rule', {
      description:
        'Keep a lasting preference of the person as a rule for the whole site, one short line, such as “Buttons are always square.” or “No full-bleed photos.” Call it when they say always, never, or I do not like, about how the site should look, or when they agree to keep a preference after correcting the same kind of thing twice. The rules are listed in the system prompt, and later chats follow them. A rule that is already there is not added twice.',
      input: z.object({ rule: z.string().describe('Required. One short line, under 180 characters.') }),
      execute: ({ rule }) => {
        const { rules, added } = addRule(root, rule)
        return added ? `Added a rule. There are ${rules.length}: ${rules.join(' | ')}` : 'That rule is already there.'
      },
    }),
    set_asset: defineTool('set_asset', {
      description:
        'Give the whole site a picture by name: logo, favicon, social (the picture shown when a page is shared), or any other such as hero-pattern. Save the picture first with save_picture (and fit_picture for a logo, which needs twice its width on a screen). Templates show it with {{ assets.logo }} and styles with var(--asset-logo), so a design file never holds an address. The starter header shows assets.logo in place of the site name when it is set, and the generator adds favicon and social to every page. Leave picture out to remove one.',
      input: z.object({
        name: z.string().describe('Required. Lowercase words with dashes: logo, favicon, social, hero-pattern.'),
        picture: z.string().optional().describe('Optional. The address of a picture in the site, such as /media/logo-320.webp. Leave it out to remove the asset.'),
      }),
      execute: async ({ name, picture }) => {
        const file = path.join(root, 'design', 'site.yml')
        const site = readYaml<Record<string, unknown>>(file, {})
        const assets: Record<string, unknown> = { ...(site.assets && typeof site.assets === 'object' ? (site.assets as Record<string, unknown>) : {}) }
        if (!picture?.trim()) {
          if (!(name in assets)) fail(`There is no asset ${name}. The site has: ${Object.keys(assets).join(', ') || 'none'}.`)
          delete assets[name]
        } else {
          const problems = assetProblems(root, { [name]: picture.trim() })
          if (problems.length > 0) fail(problems.join(' '))
          assets[name] = picture.trim()
        }
        if (Object.keys(assets).length > 0) site.assets = assets
        else delete site.assets
        writeYaml(file, site)
        const used = picture?.trim() ? `Set asset ${name} to ${picture.trim()}. Show it with {{ assets.${name} }} in a template or var(--asset-${name}) in a style.` : `Removed asset ${name}.`
        return await finishDesign(root, used, verifier)
      },
    }),
    allow_embed: defineTool('allow_embed', {
      description:
        'Let the pages load from another site, so something that site offers can be embedded: a calendar or events widget, a booking or donation form, a map, a video. Call it only when the person asks to embed something from that site, with the address its embed code loads from; then add the embed code to a template with edit_layout. A visitor\'s browser then contacts that site and sends it their address, so say so in your reply in one plain sentence and suggest naming the site in the privacy statement. A site that is not allowed stays refused. remove: true takes a site off the list (the embed code goes first).',
      input: z.object({
        address: z.string().describe('Required. The site, such as https://schlorida.net. Only https.'),
        remove: z.boolean().optional().describe('Optional. true takes the site off the list.'),
      }),
      execute: async ({ address, remove }) => {
        const origin = embedOrigin(address)
        if (!origin) fail(`${address} is not the https address of a site, such as https://schlorida.net.`)
        const file = path.join(root, 'design', 'site.yml')
        const site = readYaml<Record<string, unknown>>(file, {})
        const current = (Array.isArray(site.embeds) ? site.embeds : []).map(embedOrigin).filter((item): item is string => item !== null)
        if (remove) {
          if (!current.includes(origin)) fail(`${origin} is not on the list. The pages may load from: ${current.join(', ') || 'no other site'}.`)
          const kept = current.filter((item) => item !== origin)
          if (kept.length > 0) site.embeds = kept
          else delete site.embeds
          writeYaml(file, site)
          return await finishDesign(root, `Removed ${origin}: the pages may no longer load from it, and a design file that does is refused.`, verifier)
        }
        if (current.includes(origin)) return `${origin} is already allowed. The pages may load from: ${current.join(', ')}.`
        site.embeds = [...current, origin]
        writeYaml(file, site)
        return await finishDesign(
          root,
          `Allowed ${origin}: a template may now load a script, style, picture or frame from it, and the published pages let a visitor's browser contact it. Add the embed code with edit_layout. Tell the person in one sentence that visitors' browsers will contact ${new URL(origin).hostname}, and that the privacy statement should name it.`,
          verifier,
        )
      },
    }),
    add_font: defineTool('add_font', {
      description:
        'Add a font family to the site, as files in the site. It downloads an open-licence family (from the Fontsource catalog) once, here on the server, so a visitor never contacts anyone else, which the law needs. Use it when a design calls for a font the site does not have. weights default to 400 and 700. subsets default to latin, which covers German; add latin-ext for Polish, Czech or Turkish. as names the font token to set to this family (sans, serif, or another name), so classes like font-serif use it. The starter has Source Sans 3 and Source Serif 4.',
      input: z.object({
        family: z.string().describe('Required. The family name, such as Lora or Source Sans 3.'),
        weights: z.array(z.number().int()).optional().describe('Optional. Weights such as [400, 700]. Each file is about 20 KB, so ask for what is used.'),
        italic: z.boolean().optional().describe('Optional. Also the italic of each weight.'),
        subsets: z.array(z.string()).optional().describe('Optional. Default ["latin"].'),
        as: z.string().optional().describe('Optional. The font token to set: sans, serif, or another name.'),
        preload: z.boolean().optional().describe('Optional. Preload the regular weight, which is on the first screen. Default true.'),
      }),
      execute: async (input) => finish(root, await addFont(root, input, options.fetchPage)),
    }),
    replace_layout: defineTool('replace_layout', {
      description:
        'Remove a layout and point every page that used it at another layout. The pages keep their slot values, so the other layout has to take the same slots; write_page fixes any that do not fit.',
      input: z.object({
        from: z.string().describe('Required. Layout to remove.'),
        to: z.string().describe('Required. Layout that stays.'),
      }),
      execute: async ({ from, to }) => {
        const updated = replaceLayout(root, from, to)
        const problems = updated.flatMap((slug) => {
          const page = readPage(root, slug)
          const found = page ? checkPage(root, page) : []
          return found.length > 0 ? [`${slug}: ${found.join('; ')}`] : []
        })
        const note = problems.length > 0 ? `\nThese pages do not fit ${to} yet: ${problems.join(' | ')}. Fix them with write_page.` : ''
        return await finishDesign(root, `Moved ${updated.join(', ') || 'no pages'} from ${from} to ${to}.${note}`, verifier, to)
      },
    }),
    read_design: defineTool('read_design', {
      description:
        'Read a design file. Path is relative to design/, for example styles.css or shell.njk. Read a layout with read_layout. In a stylesheet, read the rules you need: selector gives every rule that names it (.site-header also finds .site-header a and .site-header:hover), search every rule that holds a word or value (--color-accent, position: sticky), each with its line and the @media it is in. A long stylesheet read without them gives an outline of its rules; full true gives the whole file. search also finds lines in other files. A file longer than 24000 characters comes back in pieces; the reply names the offset to continue from.',
      input: z.object({
        path: z.string().describe('Required. Path relative to design/, such as styles.css.'),
        selector: z.string().optional().describe('Optional. In a stylesheet, the rules that name this selector.'),
        search: z.string().optional().describe('Optional. The rules (in a stylesheet) or lines (in another file) that hold this text.'),
        full: z.boolean().optional().describe('Optional. The whole file, in pieces when it is long.'),
        offset: z.number().int().min(0).optional().describe('Optional character offset to continue a long file.'),
      }),
      execute: ({ path: rel, ...read }) => {
        const text = readDesignFile(root, rel)
        return readDesignText(rel.trim().replaceAll('\\', '/'), text, read, DESIGN_READ_LIMIT, (offset) => windowText(text, offset))
      },
    }),
    write_design: defineTool('write_design', {
      description:
        'Overwrite a design file with the full new content: brief.md, tokens.yml, fonts.yml, rules.md, styles.css, shell.njk, nav.yml, labels.yml, categories.yml, fields.yml, or site.yml. Write a layout with write_layout. For a small change, use edit_design. This restyles every page. The shell and styles must not name one page, hold a picture address, or hold words: interface text goes in labels.yml. A stylesheet that sets opacity 0 on html or body is refused. A stylesheet write that adds an !important, a doubled selector such as .a.a, or a second definition of a selector, custom property or keyframes in the same media context is refused: change the existing definition instead. brief.md is a few lines of words, at most about 1.5 KB, with no sizes, colors or selectors. brief.md and rules.md change no page, so they are not compared before and after. For a tidy-up that must not change how pages look, set look "same".',
      input: z.object({
        path: z.string().describe('Required. Path relative to design/, such as styles.css.'),
        content: z.string().min(1).describe('Required. The full new content of the file.'),
        scope: scopeField,
        done_checks: doneChecksField,
        look: lookField,
      }),
      execute: (input) =>
        exclusive(verifier, async () => {
          const file = designFilePath(root, input.path.trim().replaceAll('\\', '/'))
          const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
          return `${await saveDesignFile(root, input.path, input.content, verifier, intentOf(input))}${exactValueReport(asked, before, input.content)}`
        }),
    }),
    edit_layout: defineTool('edit_layout', {
      description:
        'Change part of a layout: replace text in its template, its style, or its layout.yml (purpose and slots). find must match exactly once, so include a few words around it; set all to replace every match. For several changes to the same file, send them together in edits: they are applied in order, written once and checked once. Use this for a small change instead of write_layout, which sends the whole layout again. The same checks as write_layout apply. For a tidy-up that must not change how pages look, set look "same".',
      input: z.object({
        name: z.string().describe('Required. Layout name.'),
        part: z.enum(['template', 'style', 'layout']).describe('Required. Which file: template.njk, style.css, or layout.yml.'),
        ...replacementFields('read_layout'),
        scope: scopeField,
        done_checks: doneChecksField,
        look: lookField,
      }),
      execute: (input) => exclusive(verifier, async () => {
        const { name, part } = input
        const edits = replacementsOf(input)
        const designDir = path.join(root, 'design')
        if (!layoutExists(designDir, name)) fail(`Unknown layout ${name}. Use list_layouts.`)
        const files = readLayoutFiles(designDir, name)
        const file = part === 'layout' ? 'layout.yml' : part === 'template' ? 'template.njk' : 'style.css'
        const source = part === 'layout' ? files.layout : part === 'template' ? files.template : files.style
        const { text, count } = replaceEach(source, edits, `layouts/${name}/${file}`)
        const current = parseLayoutFile(files.layout)
        const next = part === 'layout' ? parseLayoutFile(text) : current
        const saved = await saveLayout(
          root,
          {
            name,
            purpose: next.purpose,
            slots: next.slots,
            template: part === 'template' ? text : files.template,
            style: part === 'style' ? text : files.style,
          },
          verifier,
          intentOf(input),
        )
        return `Replaced ${count === 1 ? 'one match' : `${count} matches`} in layouts/${name}/${file}. ${saved}${editedValues(asked, edits)}`
      }),
    }),
    edit_design: defineTool('edit_design', {
      description:
        'Change part of a design file: replace text in styles.css, shell.njk, nav.yml, labels.yml, brief.md, or a layout’s template.njk or style.css. find must match exactly once, so include a few words around it; set all to replace every match. For several changes to the same file, send them together in edits: they are applied in order, written once and checked once, and if one does not match nothing is written. Use this for a small change instead of write_design, which sends the whole file again. The same checks as write_design apply. For a tidy-up that must not change how pages look, set look "same".',
      input: z.object({
        path: z.string().describe('Required. Path relative to design/, such as styles.css.'),
        ...replacementFields('read_design'),
        scope: scopeField,
        done_checks: doneChecksField,
        look: lookField,
      }),
      execute: (input) => exclusive(verifier, async () => {
        const target = input.path.trim().replaceAll('\\', '/')
        const edits = replacementsOf(input)
        const { text, count } = replaceEach(readDesignFile(root, target), edits, `design/${target}`)
        return `Replaced ${count === 1 ? 'one match' : `${count} matches`} in design/${target}. ${await saveDesignFile(root, target, text, verifier, intentOf(input))}${editedValues(asked, edits)}`
      }),
    }),
    ...lookTools(root, { screenshots, vision: options.vision, seen: verifier.seen }),
    site_map: defineTool('site_map', {
      description:
        'List the pages of a public website: the links on its front page to the same site, with their words, and the pages in its sitemap, grouped when there are many. Use it to choose which pages to read.',
      input: z.object({ url: z.string().describe('Required. Address of the site or of a page of it.') }),
      execute: ({ url }) =>
        cached(options.cacheDir, `site_map ${url}`, async () => {
          const map = await siteMap(url, options.fetchPage)
          // Whether the site has a calendar, so setup can offer its events.
          const events = await eventFeedNote(url, options.fetchPage ?? safeFetch, readSiteConfig(root).timezone).catch(() => '')
          return events ? `${map}\n\n${events}` : map
        }),
    }),
    import_events: defineTool('import_events', {
      description:
        'Take the events of a source site into the calendar of this site: it finds the site\'s calendar feed (iCal; WordPress Events Manager, The Events Calendar and others publish one), or reads its event pages when there is none, and writes each event with its dates into content/events and its place into content/places. A place this site has already is found by its name and address and used, not written again; an event this site has already is left as it is. Categories become the options of this site that have the same name; others are listed. Upcoming dates only, unless past is true, which is only when the person asks for past events. Only for a source site the person named for this. Leave the event pages out of import_pages (exclude /events/*): the calendar shows the events. The result ends with the coverage report of the source site.',
      input: z.object({
        source: z.string().describe('Required. Address of the source site.'),
        feed: z.string().optional().describe('Optional. Address of the calendar feed (.ics, webcal:), when the person gave it or the site names it. Otherwise it is looked for.'),
        past: z.boolean().optional().describe('Optional. Past events too. Only when the person asks for them.'),
        refresh: z.boolean().optional().describe('Optional. Write events this import wrote before again.'),
      }),
      execute: async (input) => {
        const fetchPage = options.fetchPage ?? safeFetch
        const languages = readSiteConfig(root).languages.map((language) => language.id)
        const summary = await importEvents(root, input, {
          fetchPage,
          groups: (origin) => sitemapGroupsOnce(origin, fetchPage),
          coverage: async (origin) => {
            const groups = await sitemapGroupsOnce(origin, fetchPage)
            return formatCoverage(groups, coverage(groups, readYaml(path.join(root, 'content', 'sources.yml'), { pages: {}, aliases: {} }), languages))
          },
        })
        return finish(root, summary)
      },
    }),
    ...(browserConfigured()
      ? {
          inspect_website: defineTool('inspect_website', {
            description:
              'Open a public page in a browser and describe how it looks: colors by role (page, text, headings, links, header, footer, buttons), fonts and sizes, corners and shadows, menu, and the sections from top to bottom with their colors and sizes. Use it for a site whose design the person likes or wants matched. It does not give the page’s words: use read_page_text for those. Keep a site the person likes with save_reference.',
            input: z.object({
              url: z.string().describe('Required. Address of the page.'),
              view: z.enum(['desktop', 'mobile']).optional().describe('Optional. Default desktop.'),
            }),
            execute: async ({ url, view }) => {
              const viewport: SiteViewport = view ?? 'desktop'
              const wantsPicture = options.vision === true
              const look = async () =>
                withSitePage(url, { viewport, fetchPage: options.fetchPage }, async (page, final) => {
                  const raw = (await page.evaluate(PROFILE_SOURCE)) as RawProfile
                  const text = formatProfile(final, raw, SITE_VIEWPORTS[viewport].height)
                  if (!wantsPicture) return { text, picture: undefined }
                  const height = Math.min(2400, Number(await page.evaluate('document.documentElement.scrollHeight')))
                  const picture = await page.screenshot({ type: 'jpeg', quality: 70, fullPage: true, clip: { x: 0, y: 0, width: SITE_VIEWPORTS[viewport].width, height } })
                  return { text, picture }
                })
              const result = wantsPicture ? await look() : { text: await cached(options.cacheDir, `inspect ${viewport} ${url}`, async () => (await look()).text), picture: undefined }
              const marker = result.picture ? ` ${screenshotMarker(screenshots.add(result.picture))}` : ''
              return `${result.text}${marker}`
            },
          }),
          read_page_text: defineTool('read_page_text', {
            description:
              'Open a public page in a browser and read its text as markdown: headings, paragraphs, lists, links with their addresses, and pictures with their addresses. Menus, headers and footers are left out. Email addresses that the page hides from robots are decoded. A long page comes back in pieces; the reply names the offset to continue from.',
            input: z.object({
              url: z.string().describe('Required. Address of the page.'),
              offset: z.number().int().min(0).optional().describe('Optional character offset to continue a long page.'),
            }),
            execute: async ({ url, offset }) => {
              const text = await cached(options.cacheDir, `text ${url}`, () =>
                withSitePage(url, { fetchPage: options.fetchPage }, async (page, final) => formatText(final, (await page.evaluate(TEXT_SOURCE)) as RawText)),
              )
              return windowText(text, offset ?? 0, 14_000)
            },
          }),
          import_pages: defineTool('import_pages', {
            description:
              'Take the pages of a source site into this site by rule, a batch at a time: it reads each page in a browser, saves the pictures the page uses, writes the page, and points links between imported pages at the new pages. Only for a source site the person named for this, and only for the texts and pictures they said to take. Leave parts out with exclude (for example the events, when they were not asked for) instead of listing every page you want. Read two or three pages of each kind first, then give rules: the first rule whose match fits a page decides its layout. match is "/news/" or "/news/*" for everything under that path, "/about" for one page, "/events/2021-*" for a pattern, "*" for the rest. A page that is only another address (a redirect) of a page is not imported twice. body names the markdown slot for the text (default body), summary a text slot for the first paragraph, lead an image slot for the first picture, dated is for news items. The page title comes from the first heading. Pages in a language the site has (a /en/ prefix) join the page of the same address; nothing is translated. Pass skip with the source addresses you already wrote in the first pass. A call reads pages, five at a time, for about a minute and does as many as that allows; when the result says more pages match, call again with the same rules. Pages already imported are left alone unless refresh is true. The result lists what did not fit. Example: {"source":"https://old.example","rules":[{"match":"/news/","layout":"article","dated":true},{"match":"*","layout":"article"}],"skip":["/contact"]}.',
            input: z.object({
              source: z.string().describe('Required. Address of the source site.'),
              rules: z
                .array(
                  z.object({
                    match: z.string().describe('Required. A path such as /news/ or /about, or *.'),
                    layout: z.string().describe('Required. A layout that already exists.'),
                    body: z.string().optional().describe('Optional. The markdown slot for the text. Default body.'),
                    summary: z.string().optional().describe('Optional. A text slot for the first paragraph.'),
                    lead: z.string().optional().describe('Optional. An image slot for the first picture.'),
                    dated: z.boolean().optional().describe('Optional. Keep the day the page was published.'),
                  }),
                )
                .min(1)
                .max(40)
                .describe('Required. The rules, most specific first.'),
              exclude: z.array(z.string()).max(60).optional().describe('Optional. Addresses to leave out, as in a rule: /events/*, /blog, /category/*, /events/2021-*. Checked before the rules, so a * rule can stay.'),
              skip: z.array(z.string()).optional().describe('Optional. Source addresses already used in the first pass.'),
              limit: z.number().int().min(1).max(MAX_BATCH).optional().describe(`Optional. Pages in this call. Default ${DEFAULT_BATCH}.`),
              refresh: z.boolean().optional().describe('Optional. Read imported pages again and overwrite them. Only when the person asks.'),
            }),
            execute: async (input) => {
              const fetchPage = options.fetchPage ?? safeFetch
              const languages = readSiteConfig(root).languages.map((language) => language.id)
              const before = new Set(listPictures(root).map((picture) => picture.file))
              const summary = await importPages(root, input, {
                listPaths: (source) => collectPaths(source, options.fetchPage),
                coverage: async (record) => {
                  const groups = await sitemapGroupsOnce(record.source, fetchPage)
                  return formatCoverage(groups, coverage(groups, record, languages))
                },
                readPage: (url) =>
                  withSitePage(url, { fetchPage: options.fetchPage }, async (page, final) => {
                    const raw = (await page.evaluate(TEXT_SOURCE)) as RawText
                    if (raw.empty || !raw.markdown.trim()) throw new Error(`${url} shows no text to read.`)
                    const date = String(await page.evaluate(DATE_SOURCE).catch(() => ''))
                    return { title: raw.title, markdown: raw.markdown, date, finalUrl: final, fallbacks: raw.fallbacks, embeds: raw.embeds }
                  }),
                fetchPicture: (url) => fetchPublicBytes(url, options.fetchPage),
                knownPicture: (url) => pictureByOrigin(root, url),
              })
              // New pictures without words are described in the background; the chat goes on meanwhile.
              const saved = listPictures(root).filter((picture) => !before.has(picture.file)).map((picture) => picture.file)
              const describing = options.vision ? describeInBackground(root, saved).started : false
              const note = describing
                ? '\n\nThe new pictures that have no words are being described in the background (the top bar shows how far); each description becomes their alt text. Do not call describe_pictures for them.'
                : ''
              return finish(root, `${summary}${note}`)
            },
          }),
          copy_menu: defineTool('copy_menu', {
            description:
              'Give this site the menu of a source site, as the person asked: its main entries and their sub-entries in the same order, each pointing at the page of this site that the source page became (see import_pages) or at a page named after it. Source pages that this site has no page for are left out and listed. An entry that leads to another site stays an outbound link. Labels in a second language are taken from the source only when its menu there has the same shape; nothing is translated. Call it after the pages are written or imported. It replaces the menu in design/nav.yml and keeps the footer.',
            input: z.object({ source: z.string().describe('Required. Address of the source site.') }),
            execute: async ({ source }) => {
              const site = readSiteConfig(root)
              const languages = site.languages.map((language) => language.id)
              const origin = new URL(/^https?:\/\//i.test(source.trim()) ? source.trim() : `https://${source.trim()}`).origin
              const menus: Record<string, MenuEntry[]> = {}
              for (const lang of languages) {
                const home = lang === languages[0] ? `${origin}/` : `${origin}/${lang}/`
                try {
                  menus[lang] = await withSitePage(home, { fetchPage: options.fetchPage }, async (page) => (await page.evaluate(MENU_SOURCE)) as MenuEntry[])
                } catch (error) {
                  if (lang === languages[0]) throw error
                }
              }
              if (!menus[languages[0]]?.length) fail(`No menu was found on ${origin}/. Name the pages in design/nav.yml yourself.`)
              // A menu entry may lead through a redirect (a /home/ address) to the page that was imported: follow it for the entries that found no page.
              const direct = resolverFor(root)
              const redirected = new Map<string, string>()
              const unresolved = new Set<string>()
              for (const menu of Object.values(menus)) {
                for (const entry of menu) {
                  for (const item of [entry, ...entry.children]) {
                    try {
                      const url = new URL(item.href)
                      if (url.origin === origin && !direct(normalPath(url.pathname), item.label)) unresolved.add(url.href)
                    } catch {
                      // Not an address; buildNav leaves it out.
                    }
                  }
                }
              }
              for (const href of [...unresolved].slice(0, 80)) {
                const ended = await resolveAddress(options.fetchPage ?? safeFetch, href)
                if ('url' in ended) redirected.set(normalPath(new URL(href).pathname), normalPath(new URL(ended.url).pathname))
              }
              const resolve = (address: string, label?: string) => direct(address, label) ?? (redirected.has(address) ? direct(redirected.get(address) as string, label) : null)
              const built = buildNav(menus, { origin, languages, resolve })
              if (built.menu.length === 0) fail('None of its menu entries has a page on this site yet. Write or import the pages first.')
              writeMenu(root, built.menu)
              const lines = built.menu.map((item) => `- ${item.label[languages[0]]} → ${item.href}${item.children ? ` (${item.children.map((child) => child.label[languages[0]]).join(', ')})` : ''}`)
              const notes = [
                built.left.length > 0 ? `Left out, no page on this site: ${built.left.slice(0, 20).join('; ')}${built.left.length > 20 ? `; and ${built.left.length - 20} more` : ''}.` : '',
                built.copied.length > 0 ? `The source has no menu of the same shape in ${built.copied.join(', ')}, so those labels are the ${languages[0]} ones. Write them in that language with edit_design if the person wants.` : '',
              ].filter(Boolean)
              return finish(root, [`The menu now follows ${origin}:`, ...lines, ...notes].join('\n'))
            },
          }),
          save_reference: defineTool('save_reference', {
            description:
              'Keep a site the person likes as a reference: how it looks, and what they like about it, in design/references. Later chats read it with read_reference to match that look. Call it after inspect_website when the person says they like the site or want something like it.',
            input: z.object({
              url: z.string().describe('Required. Address of the page that was inspected.'),
              note: z.string().min(3).describe('Required. What the person likes about it, in their words, and which parts to copy or leave.'),
            }),
            execute: async ({ url, note }) => {
              const profile = await cached(options.cacheDir, `inspect desktop ${url}`, () =>
                withSitePage(url, { fetchPage: options.fetchPage }, async (page, final) => formatProfile(final, (await page.evaluate(PROFILE_SOURCE)) as RawProfile)),
              )
              const host = saveReference(root, { url, note, profile })
              return finish(root, `Saved design/references/${host}.md.`)
            },
          }),
        }
      : {
          read_website: defineTool('read_website', {
            description:
              'Read one public page. Returns its HTML with scripts and style blocks removed, absolute addresses, one address per picture, mailto links for protected addresses, and a short colors-and-fonts note. A long page is cut and says so. Call it again for each further page.',
            input: z.object({ url: z.string().describe('Required. Address of the page.') }),
            execute: ({ url }) => readWebsite(url, options.fetchPage),
          }),
        }),
    read_reference: defineTool('read_reference', {
      description: 'Read a saved reference: a site the person likes, how it looks, and what they like about it. The references are listed in the system prompt.',
      input: z.object({ site: z.string().describe('Required. The site name, such as schlor.org.') }),
      execute: ({ site }) => readReference(root, site),
    }),
  }
}

function restoreLayout(designDir: string, name: string, before: { layout: string; template: string; style: string } | null): void {
  const folder = path.join(designDir, 'layouts', name)
  if (!before) {
    fs.rmSync(folder, { recursive: true, force: true })
    return
  }
  fs.writeFileSync(path.join(folder, 'layout.yml'), before.layout)
  fs.writeFileSync(path.join(folder, 'template.njk'), before.template)
  fs.writeFileSync(path.join(folder, 'style.css'), before.style)
}

export function setupTools(root: string): ToolSet {
  return {
    propose_setup: defineTool('propose_setup', {
      description: 'Record a setup proposal, or part of one, without writing it onto the site. Each call adds the parts it carries to what is recorded, and a part sent again replaces the earlier one, so a long proposal goes in several calls. The person accepts it before it is applied.',
      input: z.object({ proposal: z.record(z.string(), z.unknown()).describe('Required. The proposal.') }),
      execute: ({ proposal }) => {
        const problems = recordProposal(root, proposal as SetupProposal)
        if (problems.length === 0) return 'Recorded the proposal. It is not on the site until it is accepted.'
        return `Recorded the proposal, but it cannot be accepted as it is. Fix this with the next propose_setup call:\n- ${problems.join('\n- ')}`
      },
    }),
    accept_setup: defineTool('accept_setup', {
      description:
        'Write an accepted setup decision onto the site. Pass the decision in proposal. Set useRecorded when the person accepts the recorded proposal. Set finish when setup is done. A directive that already names a decision is acceptance for that decision: pass it and leave finish false.',
      input: z.object({
        proposal: z.record(z.string(), z.unknown()).optional(),
        useRecorded: z.boolean().optional(),
        finish: z.boolean().optional(),
      }),
      execute: ({ proposal, useRecorded, finish: done }) => {
        const recorded = useRecorded ? readProposal(root) : {}
        const notes = applyProposal(root, { ...recorded, ...(proposal ?? {}) } as SetupProposal, done === true)
        return finish(root, `Accepted ${notes}.`)
      },
    }),
  }
}

export function toolsFor(mode: EditorMode, root: string, options: ToolOptions = {}): ToolSet {
  const edit = { ...contentTools(root, options), ...designTools(root, options), ...pictureTools(root, options), ...changeTools(root), ...limitationTools(options) }
  return mode === 'setup' ? { ...edit, ...setupTools(root) } : edit
}
