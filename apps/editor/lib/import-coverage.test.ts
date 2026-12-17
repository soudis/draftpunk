import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readYaml } from '@schlor/generator'
import { ensureGit } from './git'
import { coverage, formatCoverage, groupOfPath, groupOfSitemap, readSitemapGroups, type SitemapGroups } from './import-coverage'
import { importPages, recordPath, type ImportDeps, type SourceRecord } from './import-pages'
import type { FetchPage } from './web-render'

function web(pages: Record<string, string>): FetchPage & { asked: string[] } {
  const asked: string[] = []
  const fetch_: FetchPage = async (url: string) => {
    asked.push(url)
    const body = pages[new URL(url).pathname]
    return body === undefined ? new Response('', { status: 404 }) : new Response(body, { status: 200 })
  }
  return Object.assign(fetch_, { asked })
}

const urlset = (paths: string[]) => `<?xml version="1.0"?><urlset>${paths.map((item) => `<url><loc>https://haus.example${item}</loc></url>`).join('')}</urlset>`

test('a sitemap is named after the kind of content it holds, and an address without one by its path', () => {
  assert.equal(groupOfSitemap('https://a.example/post-sitemap.xml'), 'posts')
  assert.equal(groupOfSitemap('https://a.example/post-sitemap2.xml'), 'posts')
  assert.equal(groupOfSitemap('https://a.example/wp-sitemap-posts-post-1.xml'), 'posts')
  assert.equal(groupOfSitemap('https://a.example/page-sitemap.xml'), 'pages')
  assert.equal(groupOfSitemap('https://a.example/wp-sitemap-posts-page-1.xml'), 'pages')
  assert.equal(groupOfSitemap('https://a.example/event-sitemap.xml'), 'events')
  assert.equal(groupOfSitemap('https://a.example/tribe_events-sitemap.xml'), 'events')
  assert.equal(groupOfSitemap('https://a.example/event-categories-sitemap.xml'), 'other')
  assert.equal(groupOfSitemap('https://a.example/event-tags-sitemap.xml'), 'other')
  assert.equal(groupOfSitemap('https://a.example/location-sitemap.xml'), 'other')
  assert.equal(groupOfSitemap('https://a.example/post_tag-sitemap.xml'), 'other')
  assert.equal(groupOfSitemap('https://a.example/wp-sitemap-taxonomies-category-1.xml'), 'other')
  assert.equal(groupOfSitemap('https://a.example/sitemap.xml'), null)
  assert.equal(groupOfPath('/events/sommerfest'), 'events')
  assert.equal(groupOfPath('/en/termine/x'), 'events')
  assert.equal(groupOfPath('/blog/neues-dach'), 'posts')
  assert.equal(groupOfPath('/2024/05/neues-dach'), 'posts')
  assert.equal(groupOfPath('/tag/foo'), 'other')
  assert.equal(groupOfPath('/ueber-uns'), 'pages')
})

test('every sitemap of an index is read, and each address is counted in one group', async () => {
  const children = ['post', 'page', 'event', 'location', 'category', 'post_tag', 'event-tags', 'event-categories']
  const fetchPage = web({
    '/robots.txt': 'User-agent: *\nSitemap: https://haus.example/sitemap_index.xml\n',
    '/sitemap_index.xml': `<sitemapindex>${children.map((name) => `<sitemap><loc>https://haus.example/${name}-sitemap.xml</loc></sitemap>`).join('')}</sitemapindex>`,
    '/post-sitemap.xml': urlset(['/neues-dach/', '/hoffest/', '/wp-content/uploads/a.jpg']),
    '/page-sitemap.xml': urlset(['/', '/ueber-uns/', '/hoffest/']),
    '/event-sitemap.xml': urlset(['/events/', '/events/a/']),
    '/location-sitemap.xml': urlset(['/locations/hof/']),
    '/category-sitemap.xml': urlset(['/category/news/']),
    '/post_tag-sitemap.xml': '<urlset><url><loc><![CDATA[https://haus.example/tag/dach/]]></loc></url></urlset>',
    '/event-categories-sitemap.xml': urlset(['/events/categories/fest/']),
  })
  const groups = await readSitemapGroups('https://haus.example', fetchPage)
  assert.equal(groups.sitemap, true)
  assert.deepEqual(groups.paths, {
    posts: ['/hoffest', '/neues-dach'],
    pages: ['/', '/ueber-uns'],
    events: ['/events', '/events/a'],
    other: ['/category/news', '/events/categories/fest', '/locations/hof', '/tag/dach'],
  })
  assert.equal(fetchPage.asked.length, 10, 'robots, the index and its eight sitemaps (one is missing)')

  const none = await readSitemapGroups('https://plain.example', web({}), ['/', '/kontakt', '/blog/a'])
  assert.equal(none.sitemap, false)
  assert.deepEqual(none.paths, { posts: ['/blog/a'], pages: ['/', '/kontakt'], events: [], other: [] })
})

test('coverage counts every address of the sitemap as imported or left out with its reason', () => {
  const groups: SitemapGroups = {
    origin: 'https://haus.example',
    sitemap: true,
    paths: {
      posts: ['/a', '/b', '/c', '/d', '/e'],
      pages: ['/', '/datenschutz', '/kontakt', '/home/kontakt', '/presse', '/en/kontakt', '/neu'],
      events: ['/events', '/events/fest', '/events/alt'],
      other: ['/tag/x'],
    },
    from: { posts: [], pages: [], events: [], other: [] },
  }
  const record: SourceRecord = {
    source: 'https://haus.example',
    pages: { '/a': 'a', '/b': 'b', '/en/kontakt': 'kontakt' },
    pictures: {},
    aliases: { '/home/kontakt': '/kontakt' },
    firstPass: ['/kontakt'],
    left: { '/c': 'no rule', '/datenschutz': 'excluded', '/events/alt': 'excluded' },
    failed: { '/d': { reason: 'timeout', tries: 2 }, '/presse': { reason: 'timeout', tries: 1 } },
    events: { '/events/fest': 'fest' },
    eventFeed: { url: 'https://haus.example/events.ics', past: false },
  }
  const rows = coverage(groups, record, ['de', 'en'])
  const posts = rows.find((row) => row.group === 'posts')
  assert.deepEqual(posts, { group: 'posts', atSource: 5, imported: 2, left: { 'no rule': ['/c'], failed: ['/d'], 'not yet': ['/e'] } })
  const pages = rows.find((row) => row.group === 'pages')
  assert.equal(pages?.imported, 3, 'the home page, the first pass and a translation')
  assert.deepEqual(pages?.left, { excluded: ['/datenschutz'], duplicate: ['/home/kontakt'], 'not yet': ['/presse', '/neu'] })
  const events = rows.find((row) => row.group === 'events')
  assert.deepEqual(events?.left, { list: ['/events'], 'past event': ['/events/alt'] }, 'past is the reason when the upcoming events were taken')

  const text = formatCoverage(groups, rows)
  assert.match(text, /^Coverage of https:\/\/haus\.example, counted by the tool from its sitemap\./)
  assert.match(text, /- posts: 5 at the source, 2 imported, 3 left out — matching no rule: 1 \(\/c\); failed to read: 1 \(\/d\); not imported yet: 1 \(\/e\)\./)
  assert.match(text, /- pages: 7 at the source, 3 imported, 4 left out — not imported yet: 2 \(\/presse, \/neu\)/)
  assert.match(text, /- events: 3 at the source, 1 imported \(as events or pages\), 2 left out/)
  assert.match(text, /3 addresses are not imported and no rule left them out/)
})

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])

test('import_pages notes why pages stay out, tries a failed page once more, and ends with the coverage when nothing is left', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-coverage-'))
  ensureGit(root)
  let presse = 0
  const groups: SitemapGroups = {
    origin: 'https://old.example',
    sitemap: true,
    paths: { posts: ['/news/a', '/news/b'], pages: ['/', '/datenschutz', '/presse', '/misc'], events: [], other: [] },
    from: { posts: [], pages: [], events: [], other: [] },
  }
  const deps: ImportDeps = {
    listPaths: async () => ({ origin: 'https://old.example', sitemap: true, paths: ['/', '/news/a', '/news/b', '/datenschutz', '/presse', '/misc'] }),
    readPage: async (url) => {
      const address = new URL(url).pathname
      if (address === '/presse') {
        presse += 1
        throw new Error('the page took too long')
      }
      return { title: address, markdown: `# ${address}\n\nText.`, date: '' }
    },
    fetchPicture: async (url) => ({ url, body: PNG }),
    coverage: async (record) => formatCoverage(groups, coverage(groups, record, ['de', 'en'])),
  }
  const input = { source: 'https://old.example', rules: [{ match: '/news/', layout: 'article' }, { match: '/presse', layout: 'article' }], exclude: ['/datenschutz'] }
  const first = await importPages(root, input, deps)
  assert.match(first, /1 pages could not be read in this call\. Call import_pages again with the same rules: they are tried once more\./)
  assert.doesNotMatch(first, /Coverage of/, 'no report while a page waits to be tried again')
  const second = await importPages(root, input, deps)
  assert.equal(presse, 2)
  assert.match(second, /Every page that matches your rules is imported, except the ones that could not be read \(below\)\./)
  assert.match(second, /- posts: 2 at the source, 2 imported, 0 left out\./)
  assert.match(second, /- pages: 4 at the source, 1 imported, 3 left out — excluded by a rule: 1 \(\/datenschutz\); failed to read: 1 \(\/presse\); matching no rule: 1 \(\/misc\)\./)
  const third = await importPages(root, input, deps)
  assert.equal(presse, 2, 'a page that failed twice is not read again')
  assert.match(third, /1 pages could not be read in 2 calls and are left out/)
  const record = readYaml<SourceRecord>(recordPath(root), {} as SourceRecord)
  assert.deepEqual(record.failed, { '/presse': { reason: 'the page took too long', tries: 2 } })
  assert.deepEqual(record.left, { '/datenschutz': 'excluded', '/misc': 'no rule' })
})
