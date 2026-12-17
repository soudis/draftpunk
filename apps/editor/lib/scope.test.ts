import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { generate, initSite, writeLayout, writePage } from '@schlor/generator'
import { defaultScope, describeReach, scopeReach } from './scope'
import { ToolError } from './tool-kit'

function site() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-'))
  initSite(root)
  writeLayout(path.join(root, 'design'), {
    name: 'room',
    purpose: 'A room.',
    slots: { body: 'markdown' },
    template: '{% extends "shell.njk" %}{% block body %}<section class="tile text-accent-ink"><h1>{{ title }}</h1>{{ slots.body }}</section>{% endblock %}',
    style: '.tile { border-radius: var(--radius-soft); }\n',
  })
  for (const slug of ['werkstatt', 'atelier', 'keller', 'dach']) writePage(root, { slug, layout: 'room', title: { de: slug }, slots: { body: { de: 'Text.' } } })
  return root
}

test('a write names its scope by its file when it gives none, and the brief changes no page', () => {
  assert.deepEqual(defaultScope('layouts/room/style.css'), { kind: 'layout', name: 'room' })
  assert.deepEqual(defaultScope('styles.css'), { kind: 'site' })
  assert.deepEqual(defaultScope('labels.yml'), { kind: 'site' })
  assert.equal(defaultScope('brief.md'), null)
})

test('each kind of scope lists the pages it reaches and checks a few of them', () => {
  const root = site()
  const layout = scopeReach(root, { kind: 'layout', name: 'room' })
  assert.equal(layout.pages.length, 4)
  assert.deepEqual(layout.checked, ['/atelier/', '/dach/'])
  assert.equal(describeReach(layout), 'Scope layout room: reaches 4 pages (/atelier/, /dach/, /keller/, /werkstatt/). Checked: /atelier/, /dach/.')
  assert.deepEqual(scopeReach(root, { kind: 'page', name: 'keller' }).checked, ['/keller/'])
  assert.deepEqual(scopeReach(root, { kind: 'page', name: '/kalender/' }).pages, ['/kalender/'])
  const whole = scopeReach(root, { kind: 'site' })
  assert.ok(whole.pages.includes('/') && whole.pages.length > 4)
  assert.ok(whole.checked.includes('/'))
  // A section of the design reaches the pages of the layouts that show it: the starter's home layout shows card.
  assert.equal(describeReach(scopeReach(root, { kind: 'section', name: 'card' })), 'Scope section card (in layouts home): reaches 1 page (/). Checked: /.')
  assert.deepEqual(defaultScope('sections/card/style.css'), { kind: 'section', name: 'card' })
  // Any other name is a part of the page found by its class, as a token is.
  const section = scopeReach(root, { kind: 'section', name: 'tile' })
  assert.match(section.label, /section tile \(in layouts room\)/)
  assert.deepEqual(section.pages, ['/atelier/', '/dach/', '/keller/', '/werkstatt/'])
  const token = scopeReach(root, { kind: 'token', name: 'soft' })
  assert.match(token.label, /token soft \(in layouts room\)/)
  assert.match(scopeReach(root, { kind: 'token', name: 'colors.accent-ink' }).label, /in layouts room/)
  const unused = scopeReach(root, { kind: 'section', name: 'gallery' })
  assert.match(unused.note ?? '', /No design file uses section gallery yet/)
})

test('a scope that names nothing that exists is refused before anything is written, and a wider file is named', () => {
  const root = site()
  assert.throws(() => scopeReach(root, { kind: 'page', name: 'nirgends' }), (error) => error instanceof ToolError && /no page nirgends/.test(error.message))
  assert.throws(() => scopeReach(root, { kind: 'layout', name: 'nope' }), /no layout nope/)
  assert.throws(() => scopeReach(root, { kind: 'layout' }), /needs a name/)
  const narrow = scopeReach(root, { kind: 'page', name: 'keller' }, 'styles.css')
  assert.match(narrow.note ?? '', /design\/styles\.css reaches every page, more than page keller/)
})

test('a page given by its address must be a page of the draft once it is built', () => {
  const root = site()
  generate(root)
  assert.deepEqual(scopeReach(root, { kind: 'page', name: '/keller' }).pages, ['/keller/'])
  assert.deepEqual(scopeReach(root, { kind: 'page', name: '/kalender/' }).pages, ['/kalender/'])
  assert.throws(() => scopeReach(root, { kind: 'page', name: '/nirgends/' }), (error) => error instanceof ToolError && /no page \/nirgends\//.test(error.message))
  assert.throws(() => scopeReach(root, { kind: 'page', name: '/../../etc/' }), ToolError)
})

test('a token or class a section uses reaches the pages of the layouts that show the section', () => {
  const root = site()
  const sectionDir = path.join(root, 'design', 'sections', 'band')
  fs.mkdirSync(sectionDir, { recursive: true })
  fs.writeFileSync(path.join(sectionDir, 'section.yml'), 'purpose: A band.\nslots:\n  title: text\n')
  fs.writeFileSync(path.join(sectionDir, 'template.njk'), '<div class="band">{{ slots.title }}</div>\n')
  fs.writeFileSync(path.join(sectionDir, 'style.css'), '.band { color: var(--color-glow); }\n')
  const room = path.join(root, 'design', 'layouts', 'room', 'template.njk')
  fs.writeFileSync(room, fs.readFileSync(room, 'utf8').replace('{{ slots.body }}', "{{ slots.body }}{{ section('band', {}) }}"))
  assert.match(scopeReach(root, { kind: 'token', name: 'glow' }).label, /in layouts room/)
  assert.match(scopeReach(root, { kind: 'section', name: 'band' }).label, /section band \(in layouts room\)/)
})
