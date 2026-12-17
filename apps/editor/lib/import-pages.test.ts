import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { listPageSlugs, readPage, readYaml } from '@schlor/generator'
import { ensureGit } from './git'
import { toolsFor } from './tools'
import {
  firstParagraph,
  forgetImported,
  importedFrom,
  importPages,
  matchesPath,
  matchRule,
  normalPath,
  recordPath,
  rewriteLinks,
  slugFor,
  splitLanguage,
  splitTitle,
  tidyMarkdown,
  type ImportDeps,
  type PageRead,
} from './import-pages'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])

function site() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-import-'))
  ensureGit(root)
  return root
}

const pages: Record<string, PageRead> = {
  '/ueber-uns': {
    title: 'Über uns – Haus Muster',
    markdown: '# Über uns\n\n![Der Hof](https://old.example/img/hof.png)\n\nWir sind ein **Haus** in Wien.\n\nMehr im [Kalender](https://old.example/news/a) und bei [uns](https://old.example/nirgends).',
    date: '',
  },
  '/en/ueber-uns': { title: 'About – House', markdown: '# About us\n\nWe are a house in Vienna.', date: '' },
  '/news/a': { title: 'Sommerfest | Haus Muster', markdown: '# Sommerfest\n\nAm 5. Juli im Hof.', date: '2025-07-05' },
  '/news/b': { title: 'Neues Dach', markdown: 'Das Dach ist fertig. Mehr [über uns](https://old.example/ueber-uns).', date: '' },
}

function deps(overrides: Partial<ImportDeps> = {}): ImportDeps & { reads: string[] } {
  const reads: string[] = []
  return {
    reads,
    listPaths: async () => ({
      origin: 'https://old.example',
      sitemap: true,
      paths: ['/', '/ueber-uns', '/en/ueber-uns', '/en/only-english', '/news/a', '/news/b', '/wp-admin/x', '/kontakt', '/tag/foo', '/misc'],
    }),
    readPage: async (url) => {
      reads.push(url)
      const page = pages[new URL(url).pathname]
      if (!page) throw new Error(`Could not read ${url}.`)
      return page
    },
    fetchPicture: async (url) => ({ url, body: PNG }),
    ...overrides,
  }
}

const rules = [
  { match: '/news/', layout: 'article', dated: true },
  { match: '/ueber-uns', layout: 'article' },
  { match: '/kontakt', layout: 'article' },
]

test('addresses become languages, rules and page names', () => {
  assert.equal(normalPath('/a/b/?x=1#y'), '/a/b')
  assert.deepEqual(splitLanguage('/en/ueber-uns/', ['de', 'en']), { lang: 'en', rest: '/ueber-uns' })
  assert.deepEqual(splitLanguage('/ueber-uns', ['de', 'en']), { lang: 'de', rest: '/ueber-uns' })
  assert.deepEqual(splitLanguage('/fr/a', ['de', 'en']), { lang: 'de', rest: '/fr/a' })
  const list = [{ match: '/news/', layout: 'a' }, { match: '/about', layout: 'b' }, { match: '*', layout: 'c' }]
  assert.equal(matchRule(list, '/news/x')?.layout, 'a')
  assert.equal(matchRule(list, '/news')?.layout, 'a')
  assert.equal(matchRule(list, '/about')?.layout, 'b')
  assert.equal(matchRule(list, '/about/team')?.layout, 'c')
  assert.equal(matchRule([{ match: '/about', layout: 'b' }], '/other'), null)
  assert.equal(slugFor('/Über-uns/Straße'), 'uber-uns-strasse')
  assert.equal(slugFor('/news/2025/sommer fest'), 'news-2025-sommer-fest')
  assert.equal(slugFor('/1-habitat-hausprojekt-in-salzburg-steht-kurz-vor-der-realisierung'), '1-habitat-hausprojekt-in-salzburg-steht-kurz-vor-der')
})

test('the first heading is the title, the rest keeps no top heading, and a summary is plain text', () => {
  assert.deepEqual(splitTitle({ title: 'x', markdown: '# Hallo\n\nText', date: '' }), { title: 'Hallo', markdown: '\nText' })
  assert.equal(splitTitle({ title: 'Kontakt – Haus Muster', markdown: 'Text', date: '' }).title, 'Kontakt')
  assert.equal(splitTitle({ title: 'Aktuelles • SchloR', markdown: 'Text', date: '' }).title, 'Aktuelles')
  assert.equal(tidyMarkdown('Text\n\n### Schreibe einen Kommentar\n\nName'), 'Text')
  assert.equal(tidyMarkdown('# Eins\n\n\n\n## Zwei'), '## Eins\n\n## Zwei')
  assert.equal(firstParagraph('# T\n\n![a](x.png)\n\nEin **guter** [Satz](https://x.org).\n\nZwei'), 'Ein guter Satz.')
})

test('links to pages that exist here point at them', () => {
  const known = new Map([['/news/a', '/news-a/']])
  assert.equal(rewriteLinks('Siehe [a](https://www.old.example/news/a/#x) und [b](https://old.example/b) und [c](https://other.org/news/a).', 'https://old.example', known),
    'Siehe [a](/news-a/#x) und [b](https://old.example/b) und [c](https://other.org/news/a).')
})

test('a rule that does not fit the layout is refused before anything is read', async () => {
  const root = site()
  const fake = deps()
  await assert.rejects(importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'nope' }] }, fake), /does not exist/)
  await assert.rejects(importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article', body: 'missing' }] }, fake), /no slot missing/)
  await assert.rejects(importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article', lead: 'body' }] }, fake), /needs image/)
  assert.deepEqual(fake.reads, [])
})

test('pages are imported by rule, with pictures, languages, links and a record', async () => {
  const root = site()
  const fake = deps()
  const result = await importPages(root, { source: 'https://old.example', rules, skip: ['/kontakt'] }, fake)
  assert.match(result, /Imported 3 pages and 1 picture from https:\/\/old\.example/)
  assert.match(result, /\/ueber-uns → ueber-uns \(de, en\)/)
  assert.match(result, /Every page that matches your rules is imported/)
  assert.match(result, /1 pages were left out because the first pass already has them/)
  assert.match(result, /1 pages match no rule, for example \/misc/)
  assert.match(result, /1 pages exist only in another language/)

  const about = readPage(root, 'ueber-uns')!
  assert.deepEqual(about.title, { de: 'Über uns', en: 'About us' })
  const body = about.slots.body as Record<string, string>
  assert.match(body.de, /!\[Der Hof\]\(\/media\/hof\.png\)/)
  assert.doesNotMatch(body.de, /old\.example\/img/)
  assert.match(body.de, /\[Kalender\]\(\/news-a\/\)/)
  assert.match(body.de, /\[uns\]\(https:\/\/old\.example\/nirgends\)/)
  assert.equal(body.en, 'We are a house in Vienna.')
  assert.ok(fs.existsSync(path.join(root, 'media', 'hof.png')))

  const news = readPage(root, 'news-a')!
  assert.equal(news.date, '2025-07-05')
  assert.deepEqual(news.title, { de: 'Sommerfest' })
  assert.equal(readPage(root, 'news-b')!.title.de, 'Neues Dach')
  assert.equal(readPage(root, 'misc'), null)
  assert.equal(readPage(root, 'tag-foo'), null)

  const record = readYaml<{ source: string; pages: Record<string, string>; pictures: Record<string, string> }>(recordPath(root), {} as never)
  assert.equal(record.source, 'https://old.example')
  assert.equal(record.pages['/ueber-uns'], 'ueber-uns')
  assert.equal(record.pages['/en/ueber-uns'], 'ueber-uns')
  assert.equal(record.pictures['https://old.example/img/hof.png'], '/media/hof.png')
})

test('a second call leaves imported pages alone, and refresh reads them again', async () => {
  const root = site()
  await importPages(root, { source: 'https://old.example', rules, skip: ['/kontakt'] }, deps())
  const edited = readPage(root, 'news-b')!
  edited.title.de = 'Von Hand geändert'
  fs.writeFileSync(path.join(root, 'content', 'pages', 'news-b.yml'), fs.readFileSync(path.join(root, 'content', 'pages', 'news-b.yml'), 'utf8').replace('Neues Dach', 'Von Hand geändert'))
  const fake = deps()
  const again = await importPages(root, { source: 'https://old.example', rules, skip: ['/kontakt'] }, fake)
  assert.match(again, /No page was imported in this call/)
  assert.match(again, /3 pages were imported before/)
  assert.deepEqual(fake.reads, [])
  assert.equal(readPage(root, 'news-b')!.title.de, 'Von Hand geändert')
  const refreshed = await importPages(root, { source: 'https://old.example', rules, skip: ['/kontakt'], refresh: true }, deps())
  assert.match(refreshed, /Imported 3 pages and 0 pictures/)
  assert.equal(readPage(root, 'news-b')!.title.de, 'Neues Dach')
})

test('a long list goes in calls of the limit, and the next call continues', async () => {
  const root = site()
  const first = await importPages(root, { source: 'https://old.example', rules, skip: ['/kontakt'], limit: 2 }, deps())
  assert.match(first, /Imported 2 pages/)
  assert.match(first, /1 more pages match your rules\. Call import_pages again/)
  const second = await importPages(root, { source: 'https://old.example', rules, skip: ['/kontakt'], limit: 2 }, deps())
  assert.match(second, /Imported 1 page and/)
  assert.match(second, /Every page that matches your rules is imported/)
  assert.match(second, /1 earlier pages now link to the new pages/)
  assert.match((readPage(root, 'news-b')!.slots.body as Record<string, string>).de, /\[über uns\]\(\/ueber-uns\/\)/)
})

test('a page someone changed since the import is not relinked: it stays exactly as they left it', async () => {
  const root = site()
  await importPages(root, { source: 'https://old.example', rules, skip: ['/kontakt'], limit: 2 }, deps())
  const file = path.join(root, 'content', 'pages', 'news-b.yml')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Das Dach ist fertig.', 'Das Dach ist fertig, schreibt die Kollegin.'))
  const edited = fs.readFileSync(file, 'utf8')
  const second = await importPages(root, { source: 'https://old.example', rules, skip: ['/kontakt'], limit: 2 }, deps())
  assert.match(second, /1 earlier pages link to the source address of a new page and were left as they are, because they changed since the import wrote them/)
  assert.equal(fs.readFileSync(file, 'utf8'), edited)
})

test('a page that cannot be read, a name that is taken and a picture that fails are reported', async () => {
  const root = site()
  const fake = deps({
    readPage: async (url) => {
      if (new URL(url).pathname === '/news/b') throw new Error('Could not read it: it did not answer in time.')
      return pages[new URL(url).pathname] ?? { title: 'x', markdown: 'Text', date: '' }
    },
    fetchPicture: async () => {
      throw new Error('too large')
    },
  })
  const result = await importPages(root, { source: 'https://old.example', rules }, fake)
  assert.match(result, /\/news\/b: .*did not answer in time/)
  assert.match(result, /\/kontakt: a page named kontakt exists already/)
  assert.match(result, /1 pictures could not be saved/)
  const body = (readPage(root, 'ueber-uns')!.slots.body as Record<string, string>).de
  assert.doesNotMatch(body, /!\[/)
})

test('a site without a sitemap says that its list may be incomplete', async () => {
  const root = site()
  const result = await importPages(root, { source: 'https://old.example', rules: [{ match: '/news/', layout: 'article' }] }, deps({ listPaths: async () => ({ origin: 'https://old.example', sitemap: false, paths: ['/news/a'] }) }))
  assert.match(result, /no sitemap/)
})

test('a lead picture and a summary are taken out of the page', async () => {
  const root = site()
  const layouts = path.join(root, 'design', 'layouts', 'story')
  fs.mkdirSync(layouts, { recursive: true })
  fs.writeFileSync(path.join(layouts, 'layout.yml'), 'purpose: "A story with a lead picture and a summary."\nslots:\n  body:\n    type: markdown\n    required: true\n  intro: text\n  hero: image\n')
  fs.writeFileSync(path.join(layouts, 'template.njk'), '<main><h1>{{ title }}</h1><img src="{{ slots.hero }}" alt="">{{ slots.intro }}{{ slots.body | safe }}</main>\n')
  fs.writeFileSync(path.join(layouts, 'style.css'), '')
  await importPages(root, { source: 'https://old.example', rules: [{ match: '/ueber-uns', layout: 'story', summary: 'intro', lead: 'hero' }], limit: 5 }, deps())
  const story = readPage(root, 'ueber-uns')!
  assert.equal(story.slots.hero, '/media/hof.png')
  assert.equal((story.slots.intro as Record<string, string>).de, 'Wir sind ein Haus in Wien.')
  assert.doesNotMatch((story.slots.body as Record<string, string>).de, /hof\.png/)
})

test('a picture is taken at the size the reader chose, the size the page showed is the fallback, and a picture is saved once', async () => {
  const root = site()
  const asked: string[] = []
  const fake = deps({
    listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/galerie'] }),
    readPage: async () => ({
      title: 'Galerie',
      markdown: '![a](https://old.example/up/Hof.png)\n\n![b](https://old.example/up/Hof.png)\n\n![c](https://old.example/up/Dach.png)',
      date: '',
      fallbacks: { 'https://old.example/up/Dach.png': 'https://old.example/up/Dach-150x150.png' },
    }),
    fetchPicture: async (url) => {
      asked.push(url)
      if (url.endsWith('/Dach.png')) throw new Error('That picture is larger than 8 MB.')
      return { url, body: url.includes('Dach') ? new Uint8Array([...PNG, 5]) : PNG }
    },
  })
  await importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article' }] }, fake)
  // The upload behind a WordPress size (Hof-300x200.png to Hof.png) is no longer guessed.
  assert.deepEqual(asked, ['https://old.example/up/Hof.png', 'https://old.example/up/Dach.png', 'https://old.example/up/Dach-150x150.png'])
  const body = (readPage(root, 'galerie')!.slots.body as Record<string, string>).de
  assert.equal(body.match(/\/media\/hof\.png/g)?.length, 2)
  assert.match(body, /!\[c\]\(\/media\/dach-150x150\.png\)/)
})

test('a picture wider than about 2000 pixels is kept 2048 pixels wide', async () => {
  const root = site()
  const sharp = (await import('sharp')).default
  const wide = new Uint8Array(await sharp({ create: { width: 4608, height: 300, channels: 3, background: '#d65050' } }).jpeg().toBuffer())
  await importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article' }] }, deps({
    listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/foto'] }),
    readPage: async () => ({ title: 'Foto', markdown: '![x](https://old.example/up/gross.jpg)', date: '' }),
    fetchPicture: async (url) => ({ url, body: wide }),
  }))
  const meta = await sharp(fs.readFileSync(path.join(root, 'media', 'gross.jpg'))).metadata()
  assert.equal(meta.width, 2048)
  assert.equal(meta.format, 'jpeg')
})

test('the same picture under another address is found by its bytes and saved once', async () => {
  const root = site()
  const { storePicture } = await import('./pictures')
  const earlier = storePicture(root, { bytes: PNG, filename: 'schon-da', description: '', tags: [] })
  const other = new Uint8Array([...PNG, 9])
  const text = await importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article' }] }, deps({
    listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/galerie'] }),
    readPage: async () => ({ title: 'Galerie', markdown: '![a](https://old.example/a/hof.png)\n\n![b](https://old.example/b/hof-kopie.png)\n\n![c](https://old.example/c/neu.png)\n\n![d](https://old.example/d/neu-kopie.png)', date: '' }),
    fetchPicture: async (url) => ({ url, body: url.includes('neu') ? other : PNG }),
  }))
  const body = (readPage(root, 'galerie')!.slots.body as Record<string, string>).de
  assert.equal(body.match(new RegExp(earlier.address.replace(/[.]/g, '\\.'), 'g'))?.length, 2)
  // The two copies of the new picture are fetched at once, so either name may be the one that is saved; one is.
  const files = fs.readdirSync(path.join(root, 'media')).filter((file) => file.endsWith('.png'))
  assert.equal(files.length, 2)
  assert.ok(files.includes('schon-da.png'))
  assert.ok(files.includes('neu.png') || files.includes('neu-kopie.png'), files.join(', '))
  assert.match(text, /3 pictures were already in the site under another address/)
})

test('old addresses that changed lead to the new pages, and an entry there already or an address a page has is left alone', async () => {
  const root = site()
  fs.mkdirSync(path.join(root, 'content'), { recursive: true })
  fs.writeFileSync(path.join(root, 'content', 'redirects.yml'), '- from: /alt/\n  to: /ueber-uns/\n- from: /crap/ateliers/\n  to: /von-hand/\n')
  const text = await importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article' }] }, deps({
    listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/ueber-uns', '/en/ueber-uns', '/crap/ateliers', '/crap/werkstatt', '/home/ueber-uns', '/%C3%BCber/stra%C3%9Fe'] }),
    readPage: async (url) => {
      const address = new URL(url).pathname
      if (address === '/home/ueber-uns') return { ...pages['/ueber-uns'], finalUrl: 'https://old.example/ueber-uns/' }
      return pages[address] ?? { title: address, markdown: `Text von ${address}.`, date: '' }
    },
  }))
  const redirects = readYaml<{ from: string; to: string }[]>(path.join(root, 'content', 'redirects.yml'), [])
  assert.deepEqual(redirects.sort((a, b) => a.from.localeCompare(b.from)), [
    { from: '/alt/', to: '/ueber-uns/' },
    { from: '/crap/ateliers/', to: '/von-hand/' },
    { from: '/crap/werkstatt/', to: '/crap-werkstatt/' },
    { from: '/home/ueber-uns/', to: '/ueber-uns/' },
    { from: '/über/straße/', to: '/uber-strasse/' },
  ])
  assert.match(text, /3 old addresses of the source now lead to the new pages/)
  // A second call adds nothing twice.
  await importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article' }] }, deps({
    listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/crap/werkstatt'] }),
  }))
  assert.equal(readYaml<unknown[]>(path.join(root, 'content', 'redirects.yml'), []).length, 5)
  // Removing pages takes out the redirects that led to them.
  const tools = toolsFor('edit', root)
  assert.match(String(await tools.delete_pages.execute!({ slugs: ['crap-werkstatt'] }, { toolCallId: 'x', messages: [] as never[] })), /Took out 1 redirect that led to these pages/)
  assert.equal(readYaml<{ from: string }[]>(path.join(root, 'content', 'redirects.yml'), []).some((item) => item.from === '/crap/werkstatt/'), false)
})

test('a page with no text in a required language is written and listed as untranslated, not refused', async () => {
  const root = site()
  const config = path.join(root, 'design', 'site.yml')
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace('optional: true', 'optional: false'))
  const text = await importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article' }] }, deps({
    listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/ueber-uns', '/en/ueber-uns', '/kontakt-neu'] }),
    readPage: async (url) => pages[new URL(url).pathname] ?? { title: 'Kontakt', markdown: 'Schreib uns.', date: '' },
  }))
  const page = readPage(root, 'kontakt-neu')!
  assert.deepEqual(page.title, { de: 'Kontakt' })
  assert.match(text, /Written without en, because the source has no text in it: 1 page, for example kontakt-neu\. They block publishing until they are translated or en is made optional/)
  const record = readYaml<{ untranslated?: Record<string, string[]> }>(recordPath(root), {})
  assert.deepEqual(record.untranslated, { 'kontakt-neu': ['en'] })
  assert.deepEqual(readPage(root, 'ueber-uns')!.title, { de: 'Über uns', en: 'About us' })
})

test('a page with a frame keeps a link in its place, and the result lists it', async () => {
  const root = site()
  const text = await importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article' }] }, deps({
    listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/hoffest'] }),
    readPage: async () => ({
      title: 'Hoffest',
      markdown: 'Unser Fest.\n\n[Hoffest (youtube.com)](https://www.youtube.com/watch?v=abc)',
      date: '',
      embeds: [{ url: 'https://www.youtube.com/watch?v=abc', title: 'Hoffest', host: 'youtube.com' }],
    }),
  }))
  assert.match((readPage(root, 'hoffest')!.slots.body as Record<string, string>).de, /\[Hoffest \(youtube\.com\)\]\(https:\/\/www\.youtube\.com\/watch\?v=abc\)/)
  assert.match(text, /1 page shows something in a frame \(a video, a map, a booking calendar\) that has no text to import; a link to it stands in its place: \/hoffest \(youtube\.com\)/)
})

test('pages removed at once take the pictures only they showed with them', async () => {
  const root = site()
  const { storePicture } = await import('./pictures')
  await importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article' }] }, deps({
    listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/events/a', '/events/b', '/bleibt'] }),
    readPage: async (url) => {
      const address = new URL(url).pathname
      const own = `![x](https://old.example/up${address.replace(/\//g, '-')}.png)`
      return { title: address, markdown: `${own}\n\n![geteilt](https://old.example/up/geteilt.png)`, date: '' }
    },
    fetchPicture: async (url) => ({ url, body: new Uint8Array([...PNG, url.length, url.charCodeAt(url.length - 5)]) }),
  }))
  storePicture(root, { bytes: new Uint8Array([...PNG, 7, 7, 7]), filename: 'logo', tags: [] })
  fs.writeFileSync(path.join(root, 'design', 'site.yml'), `${fs.readFileSync(path.join(root, 'design', 'site.yml'), 'utf8')}\nassets:\n  logo: /media/logo.png\n`)
  const before = fs.readdirSync(path.join(root, 'media')).filter((file) => file.endsWith('.png')).sort()
  assert.deepEqual(before, ['-bleibt.png', '-events-a.png', '-events-b.png', 'geteilt.png', 'logo.png'].map((file) => file.replace(/^-/, 'up-')).sort())
  const tools = toolsFor('edit', root)
  const result = String(await tools.delete_pages.execute!({ source_prefix: '/events/*' }, { toolCallId: 'x', messages: [] as never[] }))
  assert.match(result, /Removed 2 pages/)
  assert.match(result, /Discarded 2 pictures that only these pages showed/)
  assert.deepEqual(fs.readdirSync(path.join(root, 'media')).filter((file) => file.endsWith('.png')).sort(), ['geteilt.png', 'logo.png', 'up-bleibt.png'])
})

test('a picture name written with percent codes is read as the word it spells', async () => {
  const root = site()
  await importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article' }] }, deps({
    listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/essen'] }),
    readPage: async () => ({ title: 'Essen', markdown: '![x](https://old.example/up/Ern%C3%A4hrung.png)', date: '' }),
  }))
  assert.ok(fs.existsSync(path.join(root, 'media', 'ernahrung.png')))
})

test('a call stops starting page reads when its time is used up, and the next call continues without doubling anything', async () => {
  const root = site()
  const paths = Array.from({ length: 30 }, (_value, index) => `/seite-${String(index).padStart(2, '0')}`)
  let running = 0
  let most = 0
  const reads: string[] = []
  const slow = {
    ...deps(),
    listPaths: async () => ({ origin: 'https://old.example', paths, sitemap: true }),
    readPage: async (url: string) => {
      running += 1
      most = Math.max(most, running)
      reads.push(url)
      await new Promise((resolve) => setTimeout(resolve, 30))
      running -= 1
      return { title: `Titel ${url}`, markdown: `Text von ${url}`, date: '' }
    },
    budgetMs: 100,
  }
  const rules = [{ match: '*', layout: 'article' }]
  const first = await importPages(root, { source: 'https://old.example', rules }, slow)
  assert.match(first, /Imported \d+ pages?/)
  const firstDone = reads.length
  assert.ok(firstDone > 0 && firstDone < 30, `read ${firstDone}`)
  assert.ok(most > 1 && most <= 5, `at most ${most} at once`)
  assert.match(first, /\d+ more pages match your rules\. Call import_pages again/)
  let calls = 1
  let text = first
  while (/more pages match/.test(text) && calls < 10) {
    text = await importPages(root, { source: 'https://old.example', rules }, slow)
    calls += 1
  }
  assert.match(text, /Every page that matches your rules is imported/)
  assert.equal(new Set(reads).size, 30)
  assert.equal(reads.length, 30)
  assert.equal(listPageSlugs(root).filter((slug) => slug.startsWith('seite-')).length, 30)
})

test('pictures are saved a few at a time, and each one once', async () => {
  const root = site()
  const base = deps()
  let running = 0
  let most = 0
  const fetched: string[] = []
  const pictures = {
    ...base,
    listPaths: async () => ({ origin: 'https://old.example', paths: ['/galerie'], sitemap: true }),
    readPage: async () => ({ title: 'Galerie', markdown: Array.from({ length: 10 }, (_value, index) => `![Bild ${index}](https://old.example/up/bild-${index}.png)`).join('\n\n'), date: '' }),
    fetchPicture: async (url: string) => {
      running += 1
      most = Math.max(most, running)
      fetched.push(url)
      await new Promise((resolve) => setTimeout(resolve, 20))
      running -= 1
      return { url, body: PNG }
    },
  }
  await importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article' }] }, pictures)
  assert.equal(fetched.length, 10)
  assert.equal(new Set(fetched).size, 10)
  assert.ok(most > 1 && most <= 4, `at most ${most} at once`)
})

test('an address fits a pattern with a star anywhere, a prefix, or one address, whatever its %-codes and capitals', () => {
  assert.equal(matchesPath('*', '/irgendwas/tief'), true)
  assert.equal(matchesPath('/events/*', '/events/2021-fest'), true)
  assert.equal(matchesPath('/events/', '/events'), true)
  assert.equal(matchesPath('/events/*', '/eventsfoo'), false)
  assert.equal(matchesPath('/events/2021-*', '/events/2021-habitat-stammtisch'), true)
  assert.equal(matchesPath('/events/2021-*', '/events/2022-fest'), false)
  assert.equal(matchesPath('*-kampagne-*', '/update-dk-kampagne-11-1-2021'), true)
  assert.equal(matchesPath('/events/📗-baustelle', '/events/%f0%9f%93%97-baustelle'), true)
  assert.equal(matchesPath('/Über-uns', '/%C3%BCber-uns'), true)
  assert.equal(matchesPath('/about', '/about/team'), false)
  assert.equal(matchesPath('/about', '/about/'), true)
  assert.equal(matchRule([{ match: '/events/2021-*', layout: 'a' }, { match: '*', layout: 'b' }], '/events/2021-x')?.layout, 'a')
})

test('exclude leaves parts out, so a catch-all rule can stay', async () => {
  const root = site()
  const d = deps()
  const text = await importPages(root, { source: 'https://old.example', rules: [{ match: '*', layout: 'article' }], exclude: ['/news/*', '/en/*'], skip: ['/kontakt'] }, d)
  assert.match(text, /left out because they match exclude/)
  assert.equal(d.reads.some((url) => url.includes('/news/')), false)
  assert.equal(d.reads.some((url) => url.includes('/ueber-uns')), true)
  assert.equal(readPage(root, 'news-a'), null)
})

test('an address that only redirects to another page is not a page of its own, and is not read again', async () => {
  const root = site()
  let reads = 0
  const d = deps({
    listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/ueber-uns', '/home/ueber-uns', '/news/a'] }),
    readPage: async (url) => {
      reads += 1
      const path = new URL(url).pathname
      const page = pages[path === '/home/ueber-uns' ? '/ueber-uns' : path]
      return { ...page, finalUrl: path === '/home/ueber-uns' ? 'https://old.example/ueber-uns/' : url }
    },
  })
  const rule = [{ match: '*', layout: 'article' }]
  const first = await importPages(root, { source: 'https://old.example', rules: rule }, d)
  assert.match(first, /1 addresses are only other addresses \(redirects\) of pages and were not imported twice, for example: \/home\/ueber-uns is another address of \/ueber-uns/)
  assert.equal(readPage(root, 'home-ueber-uns'), null)
  assert.ok(readPage(root, 'ueber-uns'))
  const record = readYaml<{ aliases: Record<string, string> }>(recordPath(root), { aliases: {} })
  assert.deepEqual(record.aliases, { '/home/ueber-uns': '/ueber-uns' })
  const before = reads
  const second = await importPages(root, { source: 'https://old.example', rules: rule }, d)
  assert.equal(reads, before)
  assert.match(second, /Every page that matches your rules is imported/)
})

test('a page deleted since the import is not counted against the limit, can be imported again, and a part of an import can be taken back at once', async () => {
  const root = site()
  const rule = [{ match: '*', layout: 'article' }]
  await importPages(root, { source: 'https://old.example', rules: rule, skip: ['/kontakt'], exclude: ['/en/*'] }, deps())
  assert.ok(readPage(root, 'news-a'))
  assert.deepEqual(importedFrom(root, '/news/*').sort(), ['news-a', 'news-b'])
  const tools = toolsFor('edit', root)
  const result = String(await tools.delete_pages.execute!({ source_prefix: '/news/*' }, { toolCallId: 'x', messages: [] as never[] }))
  assert.match(result, /Removed 2 pages: news-a, news-b/)
  assert.equal(readPage(root, 'news-a'), null)
  const record = readYaml<{ pages: Record<string, string> }>(recordPath(root), { pages: {} })
  assert.equal(Object.values(record.pages).includes('news-a'), false)
  assert.ok(readPage(root, 'ueber-uns'))
  const again = await importPages(root, { source: 'https://old.example', rules: rule, skip: ['/kontakt'], exclude: ['/en/*'] }, deps())
  assert.match(again, /Imported 2 pages/)
  // A page removed with delete_page leaves the record too, and the home page is never removed by delete_pages.
  await tools.delete_page.execute!({ slug: 'news-a' }, { toolCallId: 'y', messages: [] as never[] })
  assert.equal(Object.values(readYaml<{ pages: Record<string, string> }>(recordPath(root), { pages: {} }).pages).includes('news-a'), false)
  assert.match(String(await tools.delete_pages.execute!({ slugs: ['home', 'news-b', 'gibts-nicht'] }, { toolCallId: 'z', messages: [] as never[] })), /Removed 1 page: news-b\. Not found: gibts-nicht/)
  assert.ok(readPage(root, 'home'))
  await assert.rejects(() => tools.delete_pages.execute!({}, { toolCallId: 'w', messages: [] as never[] }), /Name the pages/)
  forgetImported(root, ['nothing-here'])
})

test('deleted pages in an old record do not use up the limit of pages for one source', async () => {
  const root = site()
  const fake = Object.fromEntries(Array.from({ length: 250 }, (_value, index) => [`/alt/${index}`, `gone-${index}`]))
  fs.mkdirSync(path.join(root, 'content'), { recursive: true })
  fs.writeFileSync(recordPath(root), `source: https://old.example\npages:\n${Object.entries(fake).map(([address, slug]) => `  ${address}: ${slug}`).join('\n')}\npictures: {}\n`)
  const text = await importPages(root, { source: 'https://old.example', rules: [{ match: '/ueber-uns', layout: 'article' }] }, deps())
  assert.match(text, /Imported 1 page/)
  assert.equal(text.includes('Stopped at the limit'), false)
})

test('a page named like a page the site makes itself is not written', async () => {
  const root = site()
  const text = await importPages(
    root,
    { source: 'https://old.example', rules: [{ match: '*', layout: 'article' }] },
    deps({
      listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/blog', '/kalender', '/ueber-uns'] }),
      readPage: async (url) => ({ title: new URL(url).pathname.slice(1), markdown: `Ein Text über ${url}.`, date: '' }),
    }),
  )
  assert.equal(readPage(root, 'blog'), null)
  assert.equal(readPage(root, 'kalender'), null)
  assert.ok(readPage(root, 'ueber-uns'))
  assert.match(text, /\/blog: the name blog is made by the site/)
})

test('a picture saved earlier from the same address is used, not fetched and saved again', async () => {
  const root = site()
  const { storePicture, pictureByOrigin } = await import('./pictures')
  const first = storePicture(root, { bytes: PNG, filename: 'hof', description: 'Der Hof', tags: ['hof'], origin: 'https://old.example/img/hof.png' })
  assert.equal(pictureByOrigin(root, 'https://old.example/img/hof.png'), first.address)
  assert.equal(pictureByOrigin(root, 'https://old.example/img/anderes.png'), null)
  const fetched: string[] = []
  const d = deps({
    listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/ueber-uns'] }),
    fetchPicture: async (url) => {
      fetched.push(url)
      return { url, body: PNG }
    },
    knownPicture: (url) => pictureByOrigin(root, url),
  })
  await importPages(root, { source: 'https://old.example', rules: [{ match: '/ueber-uns', layout: 'article' }] }, d)
  assert.deepEqual(fetched, [])
  const body = (readPage(root, 'ueber-uns')?.slots.body as Record<string, string>).de
  assert.ok(body.includes(`![Der Hof](${first.address})`))
  assert.equal(fs.readdirSync(path.join(root, 'media')).filter((file) => file.startsWith('hof')).length, 1)
})
