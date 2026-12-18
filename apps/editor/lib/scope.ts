import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { layoutExists, listLayoutNames, listPageSlugs, listSectionNames, pagesByLayout, pageUrl, readSiteConfig, sectionExists } from '@schlor/generator'
import { sectionShownBy } from './section-tools'
import { fail } from './tool-kit'
import { pagesToCheck } from './verify'

// A scope says how far one design change reaches: a design token, the whole site, a section, a layout, or one page.
// The pages it reaches are listed before the change is written, and they are the pages that are looked at and checked.

export const SCOPE_KINDS = ['token', 'site', 'section', 'layout', 'page'] as const
export type ScopeKind = (typeof SCOPE_KINDS)[number]
export type Scope = { kind: ScopeKind; name?: string }

export const scopeField = z
  .object({
    kind: z.enum(SCOPE_KINDS).describe('token, site, section, layout or page.'),
    name: z.string().optional().describe('The token, section, layout or page (slug or address). Not for site.'),
  })
  .optional()
  .describe(
    'Optional. How far this change reaches: {"kind":"layout","name":"room"}, {"kind":"page","name":"home"}, {"kind":"token","name":"primary"}, {"kind":"section","name":"card"} or {"kind":"site"}. The pages it reaches are listed and checked. Default: the layout of a layout file, else the whole site.',
  )

const MAX_LISTED = 8
const MAX_CHECKED = 3

// Files that change no page: what they hold is read by the agent or the editor, not drawn.
const UNSEEN = new Set(['brief.md', 'rules.md'])

/** Whether a design file reaches no built page, so a write to it is never looked at or compared, whatever its scope. */
export const reachesNoPage = (target: string) => UNSEEN.has(target)

/** The scope a write has when it names none: the layout of a layout file, nothing for the brief or the rules, else the site. */
export function defaultScope(target: string): Scope | null {
  const layout = /^layouts\/([a-z0-9-]+)\//.exec(target)
  if (layout) return { kind: 'layout', name: layout[1] }
  const section = /^sections\/([a-z0-9-]+)\//.exec(target)
  if (section) return { kind: 'section', name: section[1] }
  if (UNSEEN.has(target)) return null
  return { kind: 'site' }
}

export type Reach = { scope: Scope; label: string; pages: string[]; checked: string[]; note?: string }

function urlsOf(root: string, slugs: string[]): string[] {
  const site = readSiteConfig(root)
  const lang = site.languages[0]?.id ?? 'de'
  return slugs.map((slug) => pageUrl(slug, lang, site))
}

function read(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

/**
 * The layouts whose own files mention a name, and whether the shell or the shared styles do. A section that mentions it
 * counts for the layouts that show the section, or for the whole site when the shell does.
 */
function mentions(root: string, pattern: RegExp): { site: boolean; layouts: string[] } {
  const design = path.join(root, 'design')
  const inFiles = (dir: string) => ['template.njk', 'style.css'].some((file) => pattern.test(read(path.join(dir, file))))
  let site = pattern.test(read(path.join(design, 'shell.njk'))) || pattern.test(read(path.join(design, 'styles.css')))
  const layouts = new Set(listLayoutNames(design).filter((name) => inFiles(path.join(design, 'layouts', name))))
  for (const section of listSectionNames(design)) {
    if (!inFiles(path.join(design, 'sections', section))) continue
    const shown = sectionShownBy(design, section)
    if (shown.shell) site = true
    for (const layout of shown.layouts) layouts.add(layout)
  }
  return { site, layouts: [...layouts].sort() }
}

/**
 * A page given by its address, as the draft has it: with the slash a page address ends with. Null when the draft is
 * built and has no such page. Before the first build every address is taken as given.
 */
function draftAddress(root: string, address: string): string | null {
  const clean = address.split(/[?#]/)[0]
  const normal = clean.endsWith('/') || /\.[a-z0-9]+$/i.test(clean) ? clean : `${clean}/`
  const dist = path.join(root, 'dist')
  if (!fs.existsSync(dist)) return normal
  const file = path.join(dist, normal.endsWith('/') ? `${normal}index.html` : normal)
  if (path.relative(dist, file).startsWith('..')) return null
  return fs.existsSync(file) ? normal : null
}

const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function sitePages(root: string): string[] {
  return urlsOf(root, listPageSlugs(root))
}

function layoutPages(root: string, layouts: string[]): { pages: string[]; checked: string[] } {
  const byLayout = pagesByLayout(root)
  const pages = [...new Set(layouts.flatMap((name) => urlsOf(root, byLayout.get(name) ?? [])))]
  const checked = [...new Set(layouts.flatMap((name) => pagesToCheck(root, name)))].slice(0, MAX_CHECKED)
  return { pages: pages.length > 0 ? pages : checked, checked }
}

/**
 * The pages a scope reaches, and the few that are looked at. Refuses an unknown page, layout or a scope without a name,
 * so nothing is written for a scope that is wrong.
 */
export function scopeReach(root: string, scope: Scope, target?: string): Reach {
  const name = scope.name?.trim()
  if (scope.kind !== 'site' && !name) fail(`A scope of kind ${scope.kind} needs a name. Nothing was written.`)
  let reach: Reach
  switch (scope.kind) {
    case 'site':
      reach = { scope, label: 'the whole site', pages: sitePages(root), checked: pagesToCheck(root).slice(0, MAX_CHECKED) }
      break
    case 'page': {
      const site = readSiteConfig(root)
      const slug = (name as string).replace(/^\/+|\/+$/g, '') || 'home'
      const known = listPageSlugs(root)
      const url = (name as string).startsWith('/') ? draftAddress(root, name as string) : known.includes(slug) ? pageUrl(slug, site.languages[0]?.id ?? 'de', site) : null
      if (!url) fail(`There is no page ${name}. Name a page by slug, as list_pages shows it, or by address. Nothing was written.`)
      reach = { scope, label: `page ${name}`, pages: [url], checked: [url] }
      break
    }
    case 'layout': {
      if (!layoutExists(path.join(root, 'design'), name as string)) fail(`There is no layout ${name}. Use list_layouts. Nothing was written.`)
      reach = { scope, label: `layout ${name}`, ...layoutPages(root, [name as string]) }
      break
    }
    case 'section':
      if (sectionExists(path.join(root, 'design'), name as string)) {
        // A section of the design (design/sections/<name>/) reaches the pages of the layouts that show it.
        const shown = sectionShownBy(path.join(root, 'design'), name as string)
        if (shown.shell) reach = { scope, label: `section ${name} (in the shell, so every page)`, pages: sitePages(root), checked: pagesToCheck(root).slice(0, MAX_CHECKED) }
        else if (shown.layouts.length > 0) reach = { scope, label: `section ${name} (in layouts ${shown.layouts.join(', ')})`, ...layoutPages(root, shown.layouts) }
        else reach = { scope, label: `section ${name}`, pages: [], checked: [], note: 'No layout shows it yet, so no page is checked.' }
        break
      }
    // A name that is not a section of the design: a part of the page found by its class or id, as a token is found.
    // falls through
    case 'token': {
      const pattern =
        scope.kind === 'token'
          ? new RegExp(`-${escapePattern((name as string).replace(/^(?:colors?|fonts?|radius|widths?)[.-]/, ''))}(?![\\w-])`)
          : new RegExp(`(?<![\\w-])${escapePattern(name as string)}(?![\\w-])`)
      const found = mentions(root, pattern)
      const what = `${scope.kind} ${name}`
      if (found.site)
        reach = { scope, label: `${what} (in the shell or the shared styles, so every page)`, pages: sitePages(root), checked: pagesToCheck(root).slice(0, MAX_CHECKED) }
      else if (found.layouts.length > 0) reach = { scope, label: `${what} (in layouts ${found.layouts.join(', ')})`, ...layoutPages(root, found.layouts) }
      else
        reach = {
          scope,
          label: `${what}`,
          pages: sitePages(root),
          checked: pagesToCheck(root).slice(0, MAX_CHECKED),
          note: `No design file uses ${what} yet, so the pages of the whole site are checked.`,
        }
      break
    }
  }
  const wide = target === 'styles.css' || target === 'shell.njk' || target === 'tokens.yml' || target === 'fonts.yml'
  if (target && wide && scope.kind !== 'site' && scope.kind !== 'token') {
    reach.note = [reach.note, `design/${target} reaches every page, more than ${reach.label}; only the pages of the scope are checked.`].filter(Boolean).join(' ')
  }
  const layoutFile = target ? /^layouts\/([a-z0-9-]+)\//.exec(target) : null
  if (layoutFile && scope.kind === 'layout' && name !== layoutFile[1]) {
    reach.note = [reach.note, `The file is layout ${layoutFile[1]}'s, not ${name}'s.`].filter(Boolean).join(' ')
  }
  return reach
}

/** One line for the tool result: what the scope reaches and what is looked at. */
export function describeReach(reach: Reach): string {
  const listed = reach.pages.slice(0, MAX_LISTED).join(', ')
  const more = reach.pages.length > MAX_LISTED ? ` and ${reach.pages.length - MAX_LISTED} more` : ''
  const count = reach.pages.length === 1 ? '1 page' : `${reach.pages.length} pages`
  const checked = reach.checked.length > 0 ? ` Checked: ${reach.checked.join(', ')}.` : ' No page of it can be checked.'
  return `Scope ${reach.label}: reaches ${count}${reach.pages.length > 0 ? ` (${listed}${more})` : ''}.${checked}${reach.note ? ` ${reach.note}` : ''}`
}
