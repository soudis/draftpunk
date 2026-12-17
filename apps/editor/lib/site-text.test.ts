import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { closeBrowser } from './browser'
import { firstParagraph, splitTitle, unescapeMarkdown } from './import-pages'
import { formatText, TEXT_SOURCE, type RawText } from './site-text'
import { withSitePage } from './web-render'

const CHROME = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((file) => fs.existsSync(file))

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Seite</title></head><body><main>
<h1>Für Nutzer*innen</h1>
<p>Liebe Mieter*innen, das ist <em>wichtig</em> und <strong>sehr</strong> dringend; die Datei heißt snake_case_name.txt, ein Pfad C:\\Temp.</p>
<ul><li>Gärtner*innen und Köch_innen</li></ul>
</main></body></html>`

test('a star, an underscore and a backslash in the words of a page are escaped, and real emphasis is kept', { skip: CHROME ? false : 'no Chrome on this machine' }, async () => {
  process.env.BROWSER_PATH = CHROME
  process.env.BROWSER_NO_SANDBOX = '1'
  try {
    const fetchPage = async () => new Response(PAGE, { status: 200, headers: { 'content-type': 'text/html' } })
    const raw = await withSitePage('https://x.example/', { fetchPage }, async (page) => (await page.evaluate(TEXT_SOURCE)) as RawText)
    assert.match(raw.markdown, /^# Für Nutzer\\\*innen$/m)
    assert.match(raw.markdown, /Liebe Mieter\\\*innen, das ist \*wichtig\* und \*\*sehr\*\* dringend; die Datei heißt snake\\_case\\_name\.txt, ein Pfad C:\\\\Temp\./)
    assert.match(raw.markdown, /- Gärtner\\\*innen und Köch\\_innen/)
  } finally {
    await closeBrowser()
    delete process.env.BROWSER_PATH
    delete process.env.BROWSER_NO_SANDBOX
  }
})

test('a title and a first paragraph read as plain text keep a gender star and an underscore', () => {
  assert.equal(unescapeMarkdown('Nutzer\\*innen und snake\\_case und C:\\\\Temp'), 'Nutzer*innen und snake_case und C:\\Temp')
  const split = splitTitle({ title: 'Seite', markdown: '# Für Nutzer\\*innen\n\nText.', date: '' })
  assert.equal(split.title, 'Für Nutzer*innen')
  assert.equal(firstParagraph('Liebe Mieter\\*innen, das ist *wichtig* und **sehr** dringend, wie snake\\_case.\n\nZweiter Absatz.'), 'Liebe Mieter*innen, das ist wichtig und sehr dringend, wie snake_case.')
})

// Pages of schlor.org as they were in December 2026, trimmed (scripts and styles out). Both are built with Elementor and
// have no main or article: the reader kept only the block with the most text and lost the rest of the page.
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
const ONE_PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

async function readFixture(url: string, html: string): Promise<RawText> {
  process.env.BROWSER_PATH = CHROME
  process.env.BROWSER_NO_SANDBOX = '1'
  try {
    const fetchPage = async (address: string) => {
      if (address === url) return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
      if (/\.(?:png|jpe?g|webp|gif)(?:\?|$)/i.test(address)) return new Response(ONE_PIXEL, { status: 200, headers: { 'content-type': 'image/png' } })
      return new Response('', { status: 404 })
    }
    return await withSitePage(url, { fetchPage }, async (page) => (await page.evaluate(TEXT_SOURCE)) as RawText)
  } finally {
    await closeBrowser()
    delete process.env.BROWSER_PATH
    delete process.env.BROWSER_NO_SANDBOX
  }
}

test('an Elementor page without main keeps every section: the directions by bicycle, the map and its link', { skip: CHROME ? false : 'no Chrome on this machine' }, async () => {
  const raw = await readFixture('https://schlor.org/anfahrt/', fs.readFileSync(path.join(FIXTURES, 'schlor-anfahrt.html'), 'utf8'))
  assert.match(raw.markdown, /^# Anfahrt$/m)
  assert.match(raw.markdown, /^#### Öffis$/m)
  assert.match(raw.markdown, /U-Bahn Linie U3/)
  assert.match(raw.markdown, /^#### Fahrrad$/m)
  assert.match(raw.markdown, /7 Minuten von Donaukanal und Prater entfernt/)
  // The map is offered at nine sizes: the largest up to about 2000 pixels is taken, here the 1300 pixel upload.
  assert.match(raw.markdown, /!\[\]\(https:\/\/schlor\.org\/wp-content\/uploads\/2023\/12\/SchloR-Karte\.png\)/)
  assert.match(raw.markdown, /\[Karte auf Google-Maps öffnen\]\(https:\/\/maps\.app\.goo\.gl\/UNqMX5HR2URmaeVU9\)/)
  // The menu, the footer and the sidebars stay out.
  assert.doesNotMatch(raw.markdown, /Wer wir sind|Impressum|Proudly powered|Unterstützt durch/)
})

test('an Elementor page without main keeps its galleries and its press release, with the large pictures the gallery links to', { skip: CHROME ? false : 'no Chrome on this machine' }, async () => {
  const raw = await readFixture('https://schlor.org/presse/', fs.readFileSync(path.join(FIXTURES, 'schlor-presse.html'), 'utf8'))
  for (const heading of ['## Fotos', '## September 2024', '## Umbauphase 3 (Juli 2023)', '## Aussendungen', '#### Rückfragehinweis']) {
    assert.ok(raw.markdown.includes(`\n${heading}\n`) || raw.markdown.startsWith(`${heading}\n`), `missing ${heading}`)
  }
  assert.match(raw.markdown, /Die Fotos und Grafiken können alle gerne zur Veröffentlichung verwendet werden/)
  assert.match(raw.markdown, /Hereinspaziert bei SchloR in Wien-Simmering!/)
  assert.match(raw.markdown, /Das Projekt wird gemeinsam mit GABU Heindl Architektur realisiert/)
  const pictures = [...raw.markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((match) => match[1])
  assert.ok(pictures.length >= 40, `${pictures.length} pictures`)
  // A gallery shows 150 pixel copies and links to the picture: the link is taken, and the copy is kept to fall back on.
  assert.ok(pictures.includes('https://schlor.org/wp-content/uploads/2023/11/Crap_2023.jpg'))
  assert.equal(raw.fallbacks?.['https://schlor.org/wp-content/uploads/2023/11/Crap_2023.jpg'], 'https://schlor.org/wp-content/uploads/2023/11/Crap_2023-150x150.jpg')
  assert.equal(pictures.some((src) => /-150x150\./.test(src)), false)
})

test('words beside a picture in one block are kept, a link stays in one piece, and a frame becomes a link that is listed', { skip: CHROME ? false : 'no Chrome on this machine' }, async () => {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Beitrag</title></head><body><div class="post">
<div class="entry"><img src="https://x.example/hof.png" width="400" height="300" alt="Hof">Der letzte Absatz steht neben dem Bild, mit einem <a href="https://x.example/mehr">Link in einem Stück</a> und Text danach.</div>
<p>Ein Absatz mit genug Text, damit dieser Block als Inhalt der Seite gilt und gelesen wird.</p>
<iframe src="https://www.youtube-nocookie.com/embed/abc123" title="Unser Hoffest" width="560" height="315"></iframe>
<iframe src="https://booking.example/kalender" width="600" height="400"></iframe>
</div></body></html>`
  const raw = await readFixture('https://x.example/beitrag', html)
  assert.match(raw.markdown, /!\[Hof\]\(https:\/\/x\.example\/hof\.png\)\n\nDer letzte Absatz steht neben dem Bild, mit einem \[Link in einem Stück\]\(https:\/\/x\.example\/mehr\) und Text danach\./)
  assert.match(raw.markdown, /\[Unser Hoffest \(youtube\.com\)\]\(https:\/\/www\.youtube\.com\/watch\?v=abc123\)/)
  assert.match(raw.markdown, /\[booking\.example\]\(https:\/\/booking\.example\/kalender\)/)
  assert.deepEqual(raw.embeds?.map((embed) => embed.url), ['https://www.youtube.com/watch?v=abc123', 'https://booking.example/kalender'])
  assert.match(formatText('https://x.example/beitrag', raw), /Shown in a frame, with no text to read \(a link stands in its place\): https:\/\/www\.youtube\.com\/watch\?v=abc123, https:\/\/booking\.example\/kalender/)
})
