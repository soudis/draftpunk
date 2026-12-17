import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { initSite, parseFonts, parseTokens } from '@schlor/generator'
import { parse } from 'yaml'
import {
  removeFonts,
  removeLayouts,
  removeSlots,
  removeTokens,
  unreadSlots,
  unusedFonts,
  unusedLabels,
  unusedLayouts,
  unusedPictures,
  unusedTokens,
} from './unused'

function site(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-unused-'))
  initSite(root)
  return root
}

const write = (root: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), text)
}
const read = (root: string, file: string) => fs.readFileSync(path.join(root, file), 'utf8')

test('a token the built stylesheet never names goes; one a template names in a style stays; primary always stays', () => {
  const root = site()
  write(
    root,
    'design/tokens.yml',
    '# Colors of the site\ncolors:\n  page: "#ffffff"\n  ink: "#1c1917"\n  primary: "#3f6f64"\n  surface: "#e7e1d5"\n  pink: "#ff9191"\n  on-pink: "#233452"\n  inline: "#123456"\nfonts:\n  archivo: \'"Archivo", sans-serif\'\n',
  )
  write(root, 'design/layouts/article/template.njk', `${read(root, 'design/layouts/article/template.njk')}<p style="color: var(--color-inline)"></p>`)
  const built = '.a { color: var(--color-ink); background: var(--color-page); } :root { --color-surface: #e7e1d5 } .b { color: var(--color-surface) }'
  const unused = unusedTokens(root, built).map((token) => `${token.group}.${token.name}`)
  assert.ok(unused.includes('colors.pink'))
  assert.ok(unused.includes('colors.on-pink'))
  assert.ok(!unused.includes('colors.inline'))
  assert.ok(!unused.includes('colors.primary'))
  assert.ok(!unused.includes('colors.surface'))
  removeTokens(root, [{ group: 'colors', name: 'pink' }])
  const tokens = parseTokens(read(root, 'design/tokens.yml'))
  assert.equal(tokens.colors.pink, undefined)
  assert.equal(tokens.colors['on-pink'], '#233452')
  assert.ok(unused.includes('fonts.archivo'))
  assert.ok(read(root, 'design/tokens.yml').startsWith('# Colors of the site'))
})

test('a font family no token, rule or template names goes with its files; one another face shares stays', () => {
  const root = site()
  const faces = read(root, 'design/fonts.yml')
  write(
    root,
    'design/fonts.yml',
    `${faces}- family: Archivo\n  weight: 400\n  style: normal\n  file: /media/fonts/archivo-400.woff2\n- family: Archivo\n  weight: 700\n  style: normal\n  file: /media/fonts/archivo-700.woff2\n`,
  )
  write(root, 'media/fonts/archivo-400.woff2', 'x')
  write(root, 'media/fonts/archivo-700.woff2', 'x')
  const unused = unusedFonts(root)
  assert.deepEqual(unused.families, ['Archivo'])
  assert.deepEqual(unused.files.sort(), ['/media/fonts/archivo-400.woff2', '/media/fonts/archivo-700.woff2'])
  const removed = removeFonts(root, unused)
  assert.equal(removed[0].detail, '2 faces')
  assert.ok(!parseFonts(read(root, 'design/fonts.yml')).some((face) => face.family === 'Archivo'))
  assert.ok(!fs.existsSync(path.join(root, 'media/fonts/archivo-400.woff2')))
  assert.ok(parseFonts(read(root, 'design/fonts.yml')).length > 0)
})

test('a label no template reads goes, unless the starter has it (the generator would put it back)', () => {
  const root = site()
  write(root, 'design/labels.yml', `${read(root, 'design/labels.yml')}claim:\n  de: Wohnen ohne Rendite\n  en: Housing without profit\nread_me:\n  de: Lies
  en: Read\n`)
  write(root, 'design/shell.njk', `${read(root, 'design/shell.njk')}{{ labels.read_me }}`)
  assert.deepEqual(unusedLabels(root), ['claim'])
})

test('a layout no page uses goes; a generated one stays', () => {
  const root = site()
  const unused = unusedLayouts(root)
  assert.ok(unused.includes('allies'))
  assert.ok(unused.includes('gallery'))
  assert.ok(!unused.includes('calendar'))
  assert.ok(!unused.includes('article'))
  removeLayouts(root, ['allies'])
  assert.ok(!fs.existsSync(path.join(root, 'design/layouts/allies')))
})

test('a slot every layout declares but no template reads leaves the layouts and the pages (schlor: footer_logo)', () => {
  const root = site()
  const layout = read(root, 'design/layouts/article/layout.yml')
  write(root, 'design/layouts/article/layout.yml', `${layout}  footer_logo: image\n`)
  for (const page of ['kontakt', 'impressum']) {
    const file = `content/pages/${page}.yml`
    write(root, file, read(root, file).replace('slots:\n', 'slots:\n  footer_logo: /media/umverteilen-logo.png\n'))
  }
  // A line longer than the writer folds stays one line: only the slot's line leaves the page.
  const long = `  de: ${'Anfahrt mit der U3 bis Simmering, dann entlang der Krausegasse – ca. 3 min Fußweg '.repeat(2).trim()}`
  write(root, 'content/pages/kontakt.yml', read(root, 'content/pages/kontakt.yml').replace(/^ {2}de: .*$/m, long))
  const kontakt = read(root, 'content/pages/kontakt.yml')
  assert.ok(kontakt.includes(long))
  const unread = unreadSlots(root)
  assert.deepEqual(unread, [{ layout: 'article', slot: 'footer_logo', pages: ['impressum', 'kontakt'] }])
  const removed = removeSlots(root, unread)
  assert.equal(removed[0].detail, 'set on 2 pages')
  assert.ok(!read(root, 'content/pages/kontakt.yml').includes('footer_logo'))
  assert.ok(read(root, 'content/pages/kontakt.yml').includes('kontakt@example.org'))
  assert.equal(read(root, 'content/pages/kontakt.yml'), kontakt.replace('  footer_logo: /media/umverteilen-logo.png\n', ''))
  assert.ok(!('footer_logo' in (parse(read(root, 'design/layouts/article/layout.yml')).slots as object)))
})

test('a slot the shell reads stays in every layout', () => {
  const root = site()
  write(root, 'design/layouts/article/layout.yml', `${read(root, 'design/layouts/article/layout.yml')}  footer_logo: image\n`)
  write(root, 'design/shell.njk', `${read(root, 'design/shell.njk')}{% if slots.footer_logo %}<img src="{{ slots.footer_logo }}">{% endif %}`)
  assert.deepEqual(unreadSlots(root), [])
})

test('unused pictures: not named by any page, template, stylesheet or asset; the original of a used copy stays', () => {
  const root = site()
  for (const file of ['used.jpg', 'asset.png', 'styled.webp', 'original.jpg', 'copy.webp', 'old-logo.png', 'only-in-brief.png']) write(root, `media/${file}`, 'x'.repeat(10))
  write(root, 'media/pictures.yml', '- file: copy.webp\n  description: a copy\n  source: original.jpg\n- file: old-logo.png\n  description: Ein altes Logo\n')
  write(root, 'content/pages/kontakt.yml', `${read(root, 'content/pages/kontakt.yml')}# /media/used.jpg\n`)
  write(root, 'design/site.yml', `${read(root, 'design/site.yml')}assets:\n  logo: /media/asset.png\n`)
  write(root, 'design/styles.css', `${read(root, 'design/styles.css')}\n.x { background: url(/media/styled.webp) }`)
  write(root, 'design/layouts/article/template.njk', `${read(root, 'design/layouts/article/template.njk')}<img src="/media/copy.webp">`)
  write(root, 'design/brief.md', '# Brief\nThe logo is /media/only-in-brief.png')
  const unused = unusedPictures(root).map((picture) => picture.file)
  assert.ok(unused.includes('old-logo.png'))
  assert.ok(unused.includes('only-in-brief.png'))
  for (const used of ['used.jpg', 'asset.png', 'styled.webp', 'original.jpg', 'copy.webp']) assert.ok(!unused.includes(used), used)
  assert.equal(unusedPictures(root).find((picture) => picture.file === 'old-logo.png')?.description, 'Ein altes Logo')
})
