import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { parse as parseYaml } from 'yaml'
import {
  formatBehaviors,
  formatCatalog,
  formatSectionCatalog,
  generate,
  initSite,
  layoutCatalog,
  pagesByLayout,
  parseSlotSchema,
  readLayout,
  readSection,
  sectionCatalog,
  serializeSlotSchema,
  slotSignature,
  upgradesDone,
  validateSlots,
  writeLayout,
  writePage,
  writeSection,
} from './index'
import { addBehaviorScripts, behaviorCss, behaviorsUsed, designBehaviors } from './behaviors'
import { markSection, scopeSectionCss } from './sections'
import { upgradeDesign } from './upgrade'

const LANGUAGES = [
  { id: 'de', label: 'Deutsch', optional: false },
  { id: 'en', label: 'English', optional: true },
]

function newSite(prefix = 'housing-sections-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  initSite(root)
  return root
}

const read = (file: string) => fs.readFileSync(file, 'utf8')

test('a section slot is written section<name>, reads as a group of the section’s slots, and keeps its short form', () => {
  const root = newSite()
  const design = path.join(root, 'design')
  const schema = parseSlotSchema({ cta: 'section<cta-band>', cards: { type: 'list', of: 'section<card>' }, hero: { type: 'section', section: 'card', required: true } })
  assert.deepEqual(serializeSlotSchema(schema), { cta: 'section<cta-band>', cards: { type: 'list', of: 'section<card>' }, hero: { type: 'section<card>', required: true } })
  assert.equal(slotSignature(schema), 'cta:section<cta-band>, cards:list<section<card>>, hero:section<card>*')
  const home = readLayout(design, 'home')
  assert.deepEqual(Object.keys(home.slots.band.fields ?? {}), ['title', 'text', 'label', 'href'])
  assert.equal(home.slots.cards.of?.section, 'card')
  assert.deepEqual(Object.keys(home.slots.cards.of?.fields ?? {}), ['title', 'text', 'href', 'image'])
  // A page fills a section slot like any other: text per language, a link once.
  const checked = validateSlots(home.slots, { band: { title: { de: 'Mitmachen' }, href: '/kontakt/' }, cards: [{ title: { de: 'Haus' }, bogus: 'x' }] }, LANGUAGES)
  assert.deepEqual(checked.errors, ['slots.cards.0.bogus is not a field. Use title, text, href, image'])
  assert.throws(() => parseSlotSchema({ cta: { type: 'section' } }), /names its section/)
})

test('a layout shows a section, the section’s outer element is marked, and its styles reach only the section', () => {
  const root = newSite()
  writePage(root, {
    slug: 'home',
    layout: 'home',
    title: { de: 'Haus', en: 'House' },
    slots: {
      cards: [
        { title: { de: 'Wohnen', en: 'Living' }, href: '/wohnen/', image: '/media/hof.jpg' },
        { title: { de: 'Mitmachen', en: 'Join' }, text: { de: 'Komm vorbei' }, href: '/kontakt/' },
      ],
      band: { title: { de: 'Schreib uns', en: 'Write to us' }, label: { de: 'Kontakt' }, href: '/kontakt/' },
    },
  })
  const out = generate(root, path.join(root, 'out')).outDir
  const html = read(path.join(out, 'index.html'))
  assert.equal((html.match(/<li class="border border-border" data-section="card">/g) ?? []).length, 2)
  assert.match(html, /<section class="mx-auto max-w-content px-6 py-12" data-section="cta-band">[\s\S]*Schreib uns[\s\S]*href="\/kontakt\/">Kontakt<\/a>/)
  assert.match(html, /Komm vorbei/)
  // A section without a title shows nothing: the English page has the band's title but no label, so it shows the address.
  const en = read(path.join(out, 'en', 'index.html'))
  assert.match(en, />\/kontakt\/<\/a>/)
  const css = read(path.join(out, 'assets', 'styles.css'))
  assert.match(css, /@scope \(\[data-section="card"\]\) \{[\s\S]*\.card-picture \{/)
})

test('section styles are scoped with @scope, and keyframes stay global', () => {
  const css = scopeSectionCss('card', ':scope { padding: 1rem }\n.title { color: red }\n@keyframes pop { from { opacity: 0 } }\n@media (min-width: 40rem) { .title { font-size: 2rem } }')
  assert.equal(css, '@keyframes pop { from { opacity: 0 } }\n@scope ([data-section="card"]) {\n:scope { padding: 1rem }\n.title { color: red }\n@media (min-width: 40rem) { .title { font-size: 2rem } }\n}')
  assert.equal(scopeSectionCss('card', ''), '')
  assert.equal(markSection('\n  <!-- x --><li class="a">x</li><li>y</li>', 'card'), '\n  <!-- x --><li class="a" data-section="card">x</li><li>y</li>')
  assert.equal(markSection('<img src="a.jpg" />', 'pic'), '<img src="a.jpg" data-section="pic" />')
  assert.equal(markSection('<div data-section="own">', 'pic'), '<div data-section="own">')
  assert.equal(markSection('', 'pic'), '')
})

test('a section is written and checked like a layout, and a layout can only show sections the design has', () => {
  const root = newSite()
  const design = path.join(root, 'design')
  assert.throws(() => writeSection(design, { name: 'quote', purpose: '', slots: {}, template: '<p></p>' }), /needs a purpose/)
  assert.throws(() => writeSection(design, { name: 'quote', purpose: 'A quote.', slots: { text: 'text' }, template: '<p>{{ slots.who }}</p>' }), /reads slots who that section\.yml does not declare/)
  assert.throws(() => writeSection(design, { name: 'quote', purpose: 'A quote.', slots: { more: 'section<quote>' }, template: '<p></p>' }), /quote → quote include each other|Unknown section quote/)
  assert.throws(() => writeSection(design, { name: 'quote', purpose: 'A quote.', slots: {}, template: "<p>{{ section('nope', {}) }}</p>" }), /shows sections nope that the design does not have/)
  // Section slots may use names a page keeps for itself, since they live under the section's own slots.
  const written = writeSection(design, { name: 'quote', purpose: 'A quote with who said it.', slots: { title: 'text', who: 'text' }, template: '<blockquote>{{ slots.title }}<cite>{{ slots.who }}</cite></blockquote>' })
  assert.deepEqual(written.warnings, [])
  assert.equal(readSection(design, 'quote').purpose, 'A quote with who said it.')
  assert.throws(
    () => writeLayout(design, { name: 'talk', purpose: 'A talk.', slots: { quote: 'section<missing>' }, template: '{% extends "shell.njk" %}{% block body %}{{ slots.quote }}{% endblock %}' }),
    /Unknown section missing\. The design has: card, cta-band, quote/,
  )
  assert.throws(
    () => writeLayout(design, { name: 'talk', purpose: 'A talk.', slots: {}, template: "{% extends \"shell.njk\" %}{% block body %}{{ section('missing', {}) }}{% endblock %}" }),
    /shows sections missing that the design does not have/,
  )
  writeLayout(design, {
    name: 'talk',
    purpose: 'A talk with a quote.',
    slots: { body: 'markdown', quote: 'section<quote>' },
    template: "{% extends \"shell.njk\" %}{% block body %}{{ slots.body }}{{ section('quote', slots.quote) }}{% endblock %}",
  })
  writePage(root, { slug: 'vortrag', layout: 'talk', title: { de: 'Vortrag' }, slots: { body: { de: 'Text' }, quote: { title: { de: 'Wohnen ist Recht' }, who: { de: 'Anna' } } } })
  const html = read(path.join(generate(root, path.join(root, 'out')).outDir, 'vortrag', 'index.html'))
  assert.match(html, /<blockquote data-section="quote">Wohnen ist Recht<cite>Anna<\/cite><\/blockquote>/)
})

test('the catalog lists sections with their purpose, slots and users, and layouts show section slots by name', () => {
  const root = newSite()
  const design = path.join(root, 'design')
  const entries = sectionCatalog(design)
  assert.deepEqual(
    entries.map((entry) => [entry.name, entry.usedBy]),
    [
      ['card', ['layout home']],
      ['cta-band', ['layout home']],
    ],
  )
  const text = formatSectionCatalog(entries)
  assert.match(text, /- card — A card that leads to another page[\s\S]*slots: title:text, text:text, href:link, image:image\n {2}used by: layout home/)
  assert.match(formatCatalog(layoutCatalog(design, pagesByLayout(root))), /- home — [\s\S]*slots: lede:text, hero_image:image, body:markdown, cards:list<section<card>>, band:section<cta-band>/)
  assert.equal(formatSectionCatalog([]), '(no sections yet)')
})

test('a behavior is switched on in the markup, and only a page that uses it loads its script, from the site', () => {
  assert.deepEqual(behaviorsUsed('<ul data-behavior="lightbox reveal"><li data-behavior="nope"></ul><header data-behavior=\'shrink-header\'>'), ['lightbox', 'reveal', 'shrink-header'])
  const page = addBehaviorScripts('<html><body><ul data-behavior="slideshow"></ul></body></html>')
  assert.deepEqual(page.used, ['slideshow'])
  assert.equal(page.html, '<html><body><ul data-behavior="slideshow"></ul><script src="/assets/behaviors/slideshow.js" defer></script></body></html>')
  assert.deepEqual(addBehaviorScripts('<p>none</p>'), { html: '<p>none</p>', used: [] })

  const root = newSite()
  writePage(root, {
    slug: 'bilder',
    layout: 'gallery',
    title: { de: 'Bilder' },
    slots: { groups: [{ title: { de: 'Hof' }, items: [{ src: '/media/hof.jpg' }, { src: '/media/haus.jpg' }] }] },
  })
  const out = generate(root, path.join(root, 'out')).outDir
  const gallery = read(path.join(out, 'bilder', 'index.html'))
  assert.match(gallery, /data-behavior="lightbox" data-lightbox-close-label="Schließen" data-lightbox-previous-label="Zurück" data-lightbox-next-label="Weiter"/)
  assert.match(gallery, /<script src="\/assets\/behaviors\/lightbox\.js" defer><\/script><\/body>/)
  assert.doesNotMatch(read(path.join(out, 'index.html')), /assets\/behaviors/)
  assert.match(read(path.join(out, 'assets', 'behaviors', 'lightbox.js')), /data-behavior~="\$\{NAME\}"|NAME = 'lightbox'/)
  assert.equal(fs.existsSync(path.join(out, 'assets', 'behaviors', 'slideshow.js')), false)
  // The starter's design uses the lightbox (gallery and room), so its styles are in the stylesheet, in a layer the site's own rules beat.
  assert.deepEqual(designBehaviors(path.join(root, 'design')), ['lightbox'])
  assert.match(read(path.join(out, 'assets', 'styles.css')), /@layer components \{[\s\S]*\.behavior-lightbox/)
})

test('each behavior script stands alone, loads nothing from elsewhere, and honours reduced motion', () => {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'behaviors')
  for (const name of ['lightbox', 'slideshow', 'reveal', 'shrink-header']) {
    const script = read(path.join(dir, `${name}.js`))
    assert.match(script, /^\/\* draftpunk behavior/, name)
    assert.match(script, /\(\(\) => \{\n {2}'use strict'/, `${name} keeps to itself`)
    assert.doesNotMatch(script, /https?:\/\/|import\(|fetch\(|XMLHttpRequest|eval\(|new Function/, `${name} loads nothing`)
    const css = fs.existsSync(path.join(dir, `${name}.css`)) ? read(path.join(dir, `${name}.css`)) : ''
    assert.doesNotMatch(css, /url\(|@import/, `${name} styles load nothing`)
    if (/animation|transition/.test(css)) assert.match(css, /@media \(prefers-reduced-motion: no-preference\)/, `${name} moves only when motion is welcome`)
  }
  assert.match(read(path.join(dir, 'slideshow.js')), /reduced\.matches/)
  assert.match(read(path.join(dir, 'reveal.js')), /if \(reduced\.matches/)
  const listed = formatBehaviors()
  for (const name of ['lightbox', 'slideshow', 'reveal', 'shrink-header']) assert.match(listed, new RegExp(`- ${name}: [\\s\\S]*data-behavior="${name}"`))
  assert.match(listed, /data-slideshow-interval/)
})

test('a design without sections or behaviors gets no new styles', () => {
  const root = newSite()
  const design = path.join(root, 'design')
  fs.rmSync(path.join(design, 'sections'), { recursive: true })
  for (const layout of ['gallery', 'room']) {
    const file = path.join(design, 'layouts', layout, 'template.njk')
    fs.writeFileSync(file, read(file).replace(/ data-behavior="lightbox"[^>]*>/, '>'))
  }
  fs.writeFileSync(path.join(design, 'layouts', 'home', 'layout.yml'), 'purpose: Home.\nslots:\n  body: markdown\n')
  fs.writeFileSync(path.join(design, 'layouts', 'home', 'template.njk'), '{% extends "shell.njk" %}{% block body %}{{ slots.body }}{% endblock %}')
  assert.equal(behaviorCss(design), '')
  const css = read(path.join(generate(root, path.join(root, 'out')).outDir, 'assets', 'styles.css'))
  assert.doesNotMatch(css, /@scope|behavior-/)
})

test('the upgrade runs once: an older design that used data-behavior for its own script keeps its look, and later uses are left alone', () => {
  const root = newSite()
  const design = path.join(root, 'design')
  // An older site: no record of upgrades, and a layout with its own data-behavior and script, styled by that attribute.
  fs.rmSync(path.join(design, 'upgrades.yml'))
  fs.rmSync(path.join(design, 'sections'), { recursive: true })
  fs.writeFileSync(path.join(design, 'layouts', 'home', 'layout.yml'), 'purpose: Home.\nslots:\n  body: markdown\n')
  fs.writeFileSync(path.join(design, 'layouts', 'home', 'template.njk'), '{% extends "shell.njk" %}{% block body %}{{ slots.body }}{% endblock %}')
  for (const layout of ['gallery', 'room']) {
    const file = path.join(design, 'layouts', layout, 'template.njk')
    fs.writeFileSync(file, read(file).replace(/ data-behavior="lightbox"[^>]*>/, '>'))
  }
  const template = path.join(design, 'layouts', 'article', 'template.njk')
  const own = `${read(template).replace('{% block body %}', '{% block body %}<div data-behavior="lightbox" data-section="card" class="own">')}`.replace('{% endblock %}', "</div><script>document.querySelectorAll('[data-behavior]').forEach(function (el) { el.dataset.behavior = 'on' })</script>{% endblock %}")
  fs.writeFileSync(template, own)
  fs.writeFileSync(path.join(design, 'layouts', 'article', 'style.css'), '[data-behavior="lightbox"] { color: var(--color-accent) }\n')
  assert.deepEqual(upgradesDone(root), [])

  const changed = upgradeDesign(root).upgrades
  assert.deepEqual(changed, [
    'sections-and-behaviors: renamed data-behavior and data-section to data-site-behavior and data-site-section in design/layouts/article/template.njk',
    'sections-and-behaviors: renamed data-behavior and data-section to data-site-behavior and data-site-section in design/layouts/article/style.css',
  ])
  const after = read(template)
  assert.match(after, /<div data-site-behavior="lightbox" data-site-section="card" class="own">/)
  assert.match(after, /querySelectorAll\('\[data-site-behavior\]'\)[\s\S]*el\.dataset\.siteBehavior = 'on'/)
  assert.equal(read(path.join(design, 'layouts', 'article', 'style.css')), '[data-site-behavior="lightbox"] { color: var(--color-accent) }\n')
  assert.deepEqual(parseYaml(read(path.join(design, 'upgrades.yml'))), ['sections-and-behaviors'])
  // A behavior switched on after the upgrade stays on.
  fs.writeFileSync(template, after.replace('class="own"', 'class="own" data-behavior="reveal"'))
  assert.deepEqual(upgradeDesign(root).upgrades, [])
  assert.match(read(template), /class="own" data-behavior="reveal"/)
})

test('a new site has had every upgrade', () => {
  const root = newSite()
  assert.deepEqual(upgradesDone(root), ['sections-and-behaviors'])
  assert.deepEqual(upgradeDesign(root).upgrades, [])
  assert.match(read(path.join(root, 'design', 'layouts', 'gallery', 'template.njk')), /data-behavior="lightbox"/)
})
