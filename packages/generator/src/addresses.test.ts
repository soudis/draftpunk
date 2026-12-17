import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { addressPage, contentAddress, markTemplateSource, templatePart } from './addresses'
import { generate, initSite, writeLayout, writePage } from './index'

test('a template part is named by its place in the design', () => {
  assert.equal(templatePart('shell.njk'), 'shell')
  assert.equal(templatePart('layouts/home/template.njk'), 'layout:home')
  assert.equal(templatePart('sections/cta-band/template.njk'), 'section:cta-band')
  assert.equal(templatePart('partials/footer.njk'), 'partials/footer')
})

test('every opening tag of a template is marked with its part and line, and nothing else changes', () => {
  const source = [
    '{% extends "shell.njk" %}{% block body %}',
    '<section class="hero {{ \'<b>\' if x > 1 }}">',
    '  {# <div> in a comment #}<!-- <p> in markup comment -->',
    '  <h1>{{ title }}</h1><br/><img src="{{ slots.image }}">',
    '  <script>const tag = "<div>"; if (a < b) {}</script>',
    '  <style>.a > .b { color: red }</style>',
    '  {% raw %}<em>raw</em>{% endraw %}<h{{ level }}>x</h{{ level }}>',
    '</section>{% endblock %}',
  ].join('\n')
  const marked = markTemplateSource(source, 'layout:home')
  assert.match(marked, /<section data-dp="layout:home:2:1" class="hero \{\{ '<b>' if x > 1 \}\}">/)
  assert.match(marked, /<h1 data-dp="layout:home:4:1">/)
  assert.match(marked, /<br data-dp="layout:home:4:2"\/>/)
  assert.match(marked, /<img data-dp="layout:home:4:3" src="\{\{ slots\.image \}\}">/)
  assert.ok(marked.includes('{# <div> in a comment #}<!-- <p> in markup comment -->'))
  assert.ok(marked.includes('<script>const tag = "<div>"; if (a < b) {}</script>'))
  assert.ok(marked.includes('<style>.a > .b { color: red }</style>'))
  assert.ok(marked.includes('{% raw %}<em>raw</em>{% endraw %}<h{{ level }}>'))
  assert.equal(marked.replace(/ data-dp="[^"]*"/g, ''), source)
})

test('the head of the shell is left unmarked', () => {
  const marked = markTemplateSource('<!doctype html>\n<html lang="de"><head><meta charset="utf-8"><title>x</title></head><body class="a">', 'shell')
  assert.equal(marked, '<!doctype html>\n<html lang="de"><head><meta charset="utf-8"><title>x</title></head><body data-dp="shell:2:5" class="a">')
})

test('a content hint names its slot without the language', () => {
  assert.deepEqual(contentAddress('content/pages/home.yml|slots.cards.1.title.de|0'), { file: 'content/pages/home.yml', path: ['cards', '1', 'title'] })
  assert.deepEqual(contentAddress('content/pages/home.yml|title.de'), { file: 'content/pages/home.yml', path: ['title'] })
  assert.deepEqual(contentAddress('content/places/hof.yml|address'), { file: 'content/places/hof.yml', path: ['address'] })
})

test('a rendered element gets the slot it shows and its place among copies of the same tag', () => {
  const html = [
    '<ul data-dp="layout:home:3:1">',
    '<li data-dp="layout:home:5:1"><h3 data-dp="layout:home:6:1"><span data-content="content/pages/home.yml|slots.cards.0.title.de">A</span></h3><p data-dp="layout:home:6:2" data-content="content/pages/home.yml|slots.cards.0.text.de">a</p></li>',
    '<li data-dp="layout:home:5:1"><h3 data-dp="layout:home:6:1"><span data-content="content/pages/home.yml|slots.cards.1.title.de">B</span></h3><img data-dp="layout:home:8:1" src="x.jpg"></li>',
    '</ul>',
    '<div data-dp="layout:home:9:1"><span data-content="content/pages/home.yml|title.de">T</span><span data-content="content/pages/post.yml|title.de">P</span></div>',
  ].join('')
  const out = addressPage(html)
  const tags = openingTags(out)
  assert.deepEqual(tags.find((tag) => tag.attrs['data-dp'] === 'layout:home:3:1')?.attrs['data-dp-slot'], 'content/pages/home.yml|cards')
  const items = tags.filter((tag) => tag.attrs['data-dp'] === 'layout:home:5:1')
  assert.deepEqual(items.map((tag) => [tag.attrs['data-dp-item'], tag.attrs['data-dp-slot']]), [
    ['1/2', 'content/pages/home.yml|cards.0'],
    ['2/2', 'content/pages/home.yml|cards.1'],
  ])
  // An h3 and a p on one line are not copies of each other; each h3 is alone in its card.
  const headings = tags.filter((tag) => tag.name === 'h3')
  assert.deepEqual(headings.map((tag) => [tag.attrs['data-dp-item'], tag.attrs['data-dp-slot']]), [
    [undefined, 'content/pages/home.yml|cards.0.title'],
    [undefined, 'content/pages/home.yml|cards.1.title'],
  ])
  assert.equal(tags.find((tag) => tag.name === 'p')?.attrs['data-dp-slot'], 'content/pages/home.yml|cards.0.text')
  // Content from two files has no one slot.
  assert.equal(tags.find((tag) => tag.attrs['data-dp'] === 'layout:home:9:1')?.attrs['data-dp-slot'], undefined)
  assert.equal(out.replace(/ data-dp-(?:slot|item)="[^"]*"/g, ''), html)
})

test('the draft carries addresses and the public site does not', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'housing-addresses-'))
  initSite(root)
  writeLayout(path.join(root, 'design'), {
    name: 'cards',
    purpose: 'A page of cards.',
    slots: { cards: { type: 'list', of: { title: 'text', text: 'text' } } },
    template: '{% extends "shell.njk" %}{% block body %}\n<ul class="cards">\n{% for card in slots.cards %}\n<li class="card"><h3>{{ card.title }}</h3><p>{{ card.text }}</p></li>\n{% endfor %}\n</ul>\n{% endblock %}\n',
  })
  writePage(root, {
    slug: 'angebote',
    layout: 'cards',
    title: { de: 'Angebote' },
    slots: { cards: [{ title: { de: 'Wohnen' }, text: { de: 'Ein Zimmer' } }, { title: { de: 'Werken' }, text: { de: 'Eine Werkstatt' } }] },
  })
  const draft = generate(root)
  const page = fs.readFileSync(path.join(draft.outDir, 'angebote', 'index.html'), 'utf8')
  const tags = openingTags(page)
  assert.equal(tags.find((tag) => tag.attrs.class === 'cards')?.attrs['data-dp'], 'layout:cards:2:1')
  assert.deepEqual(tags.filter((tag) => tag.attrs.class === 'card').map((tag) => [tag.attrs['data-dp'], tag.attrs['data-dp-item'], tag.attrs['data-dp-slot']]), [
    ['layout:cards:4:1', '1/2', 'content/pages/angebote.yml|cards.0'],
    ['layout:cards:4:1', '2/2', 'content/pages/angebote.yml|cards.1'],
  ])
  assert.match(tags.find((tag) => tag.name === 'header')?.attrs['data-dp'] ?? '', /^shell:\d+:\d+$/)
  assert.match(tags.find((tag) => tag.name === 'footer')?.attrs['data-dp'] ?? '', /^shell:\d+:\d+$/)
  // The editor's preview is the draft; Publish builds elsewhere without hints.
  const published = generate(root, path.join(root, 'published'))
  for (const file of listHtml(published.outDir)) {
    const html = fs.readFileSync(file, 'utf8')
    assert.equal(/data-dp/.test(html), false, `${path.relative(published.outDir, file)} has an address`)
  }
  const publicPage = fs.readFileSync(path.join(published.outDir, 'angebote', 'index.html'), 'utf8')
  assert.match(publicPage, /<ul class="cards">/)
})

function listHtml(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return listHtml(full)
    return entry.name.endsWith('.html') ? [full] : []
  })
}

function openingTags(html: string): { name: string; attrs: Record<string, string> }[] {
  return [...html.matchAll(/<([a-z][\w-]*)((?:[^>"']|"[^"]*")*)>/g)].map((match) => ({
    name: match[1],
    attrs: Object.fromEntries([...match[2].matchAll(/([\w-]+)="([^"]*)"/g)].map((attr) => [attr[1], attr[2]])),
  }))
}

test('a section carries its own addresses in the draft, and none in the published build', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'housing-section-addresses-'))
  initSite(root)
  writePage(root, {
    slug: 'home',
    layout: 'home',
    title: { de: 'Haus', en: 'House' },
    slots: {
      cards: [
        { title: { de: 'Wohnen', en: 'Living' }, href: '/wohnen/' },
        { title: { de: 'Mitmachen', en: 'Join' }, text: { de: 'Komm vorbei' }, href: '/kontakt/' },
      ],
      band: { title: { de: 'Schreib uns', en: 'Write to us' }, label: { de: 'Kontakt' }, href: '/kontakt/' },
    },
  })
  const tags = openingTags(fs.readFileSync(path.join(generate(root).outDir, 'index.html'), 'utf8'))
  // Each card is the section's outer element: marked by the section's template, counted among its copies, and
  // naming the list item of the page's slot it shows.
  const cards = tags.filter((tag) => tag.attrs['data-section'] === 'card')
  assert.deepEqual(cards.map((tag) => [tag.attrs['data-dp'], tag.attrs['data-dp-item'], tag.attrs['data-dp-slot']]), [
    ['section:card:1:1', '1/2', 'content/pages/home.yml|cards.0'],
    ['section:card:1:1', '2/2', 'content/pages/home.yml|cards.1'],
  ])
  assert.deepEqual(tags.filter((tag) => tag.name === 'h3').map((tag) => [tag.attrs['data-dp'], tag.attrs['data-dp-slot']]), [
    ['section:card:4:1', 'content/pages/home.yml|cards.0.title'],
    ['section:card:4:1', 'content/pages/home.yml|cards.1.title'],
  ])
  const band = tags.find((tag) => tag.attrs['data-section'] === 'cta-band')
  assert.equal(band?.attrs['data-dp'], 'section:cta-band:2:1')
  assert.equal(band?.attrs['data-dp-slot'], 'content/pages/home.yml|band')
  assert.equal(tags.find((tag) => tag.name === 'h2' && tag.attrs['data-dp']?.startsWith('section:cta-band'))?.attrs['data-dp-slot'], 'content/pages/home.yml|band.title')
  const published = generate(root, path.join(root, 'published'))
  for (const file of listHtml(published.outDir)) assert.equal(/data-dp/.test(fs.readFileSync(file, 'utf8')), false, file)
  assert.match(fs.readFileSync(path.join(published.outDir, 'index.html'), 'utf8'), /<li class="border border-border" data-section="card">/)
})
