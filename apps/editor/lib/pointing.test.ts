import assert from 'node:assert/strict'
import test from 'node:test'
import type { UIMessage } from 'ai'
import { describeSlot, parseAt, pointedMessages, pointScope, pointText, toolScope, type PointData } from './pointing'

const card: PointData = {
  id: 'p1',
  page: '/angebote/',
  lang: 'de',
  width: 375,
  height: 700,
  scrollY: 240,
  tag: 'li',
  classes: ['card', 'border'],
  text: 'Wohnen Ein Zimmer',
  selector: 'main > ul > li:nth-of-type(2)',
  at: 'layout:cards:4:1',
  slot: 'content/pages/angebote.yml|cards.1',
  item: '2/3',
  copies: 3,
  layout: 'cards',
}

test('a mark names its template part and line', () => {
  assert.deepEqual(parseAt('layout:home:17:2'), { kind: 'layout', name: 'home', file: 'design/layouts/home/template.njk', line: 17 })
  assert.deepEqual(parseAt('shell:22:1'), { kind: 'shell', name: 'shell', file: 'design/shell.njk', line: 22 })
  assert.deepEqual(parseAt('section:cta-band:3:1'), { kind: 'section', name: 'cta-band', file: 'design/sections/cta-band/template.njk', line: 3 })
  assert.equal(parseAt(undefined), null)
})

test('a slot address reads as words', () => {
  assert.equal(describeSlot('content/pages/home.yml|cards.1.title'), 'slot cards › item 2 › title (content/pages/home.yml)')
  assert.equal(describeSlot('content/pages/home.yml|slots.body.de|2'), 'slot body, paragraph 3 (content/pages/home.yml)')
  assert.equal(describeSlot('content/pages/home.yml|title.de'), 'the title (content/pages/home.yml)')
})

test('"only this one" is the page, "all like it" follows the address', () => {
  assert.deepEqual(pointScope(card, 'one'), { kind: 'page', page: '/angebote/' })
  assert.deepEqual(pointScope(card, 'all'), { kind: 'layout', name: 'cards', page: '/angebote/' })
  assert.deepEqual(pointScope({ ...card, at: 'section:card:2:1' }, 'all'), { kind: 'section', name: 'card', page: '/angebote/' })
  assert.deepEqual(pointScope({ ...card, at: 'shell:30:1' }, 'all'), { kind: 'site', page: '/angebote/' })
  // Text from a page's markdown has no template mark of its own: all like it is the page's layout.
  assert.deepEqual(pointScope({ ...card, at: undefined }, 'all'), { kind: 'layout', name: 'cards', page: '/angebote/' })
})

test('the agent reads the address, the width, the scroll and the scope', () => {
  const text = pointText({ ...card, choice: 'one' })
  assert.match(text, /Page: \/angebote\/ \(language de\), seen 375 px wide, scrolled 240 px down\./)
  assert.match(text, /Element: <li class="card border"> “Wohnen Ein Zimmer”/)
  assert.match(text, /Written by: layout cards, design\/layouts\/cards\/template\.njk line 4, copy 2 of 3 on this page\./)
  assert.match(text, /Shows: slot cards › item 2 \(content\/pages\/angebote\.yml\)\./)
  assert.match(text, /Selector: main > ul > li:nth-of-type\(2\)/)
  assert.match(text, /Scope: page \/angebote\/, only this element\. The same template tag writes 3 elements on this page; leave the others/)
  assert.match(text, /Pass scope \{"kind":"page","name":"\/angebote\/"\} to your design edits for it\./)
  assert.match(pointText({ ...card, choice: 'all' }), /Scope: layout cards: every element like this one.* Pass scope \{"kind":"layout","name":"cards"\}/)
  assert.match(pointText({ ...card, at: 'section:card:1:1', choice: 'all' }), /Pass scope \{"kind":"section","name":"card"\}/)
  assert.match(pointText({ ...card, at: 'shell:30:1', choice: 'all' }), /Pass scope \{"kind":"site"\}/)
  assert.doesNotMatch(pointText(card), /Pass scope/)
  assert.match(pointText({ ...card, at: 'shell:30:1', choice: 'all' }), /Scope: the whole site/)
  assert.match(pointText(card), /Scope: not chosen\./)
})

test('a pointed element becomes text for the model, with its picture on the latest message for a model that reads pictures', () => {
  const picture = 'data:image/jpeg;base64,AAAA'
  const messages: UIMessage[] = [
    { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'größer' }, { type: 'data-point', data: { ...card, choice: 'one', picture } }] },
    { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Erledigt.' }] },
    { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'und das hier mittig' }, { type: 'data-point', data: { ...card, id: 'p2', choice: 'all', picture } }] },
  ]
  const seeing = pointedMessages(messages, { vision: true })
  assert.deepEqual(seeing[0].parts.map((part) => part.type), ['text', 'text'])
  assert.deepEqual(seeing[2].parts.map((part) => part.type), ['text', 'text', 'file'])
  assert.deepEqual(seeing[2].parts[2], { type: 'file', mediaType: 'image/jpeg', url: picture })
  assert.match((seeing[2].parts[1] as { text: string }).text, /Scope: layout cards/)
  const blind = pointedMessages(messages, { vision: false })
  assert.deepEqual(blind[2].parts.map((part) => part.type), ['text', 'text'])
  assert.equal(JSON.stringify(blind).includes('base64'), false)
  // Messages without pointed elements are left as they are.
  assert.equal(seeing[1], messages[1])
})

test('a picture request is checked and cut to what the view shows', async () => {
  const { cropBox, parseShotRequest } = await import('./point-shot')
  const request = parseShotRequest({ page: '/angebote/?v=3', width: 375, height: 700, scrollY: 240, rect: { x: 10, y: -20, width: 400, height: 100 } })
  assert.deepEqual(request, { page: '/angebote/', width: 375, height: 700, scrollY: 240, rect: { x: 10, y: -20, width: 400, height: 100 } })
  assert.deepEqual(cropBox(request!), { left: 2, top: 0, width: 373, height: 88 })
  assert.equal(cropBox({ ...request!, rect: { x: 10, y: 900, width: 50, height: 50 } }), null)
  assert.equal(parseShotRequest({ ...request, page: '//evil.example/' }), null)
  assert.equal(parseShotRequest({ ...request, page: '/../../etc/passwd' }), null)
  assert.equal(parseShotRequest({ ...request, width: 'wide' }), null)
})

test('the chosen scope is a scope the design tools take', async () => {
  const { scopeField } = await import('./scope')
  for (const choice of ['one', 'all'] as const) {
    for (const at of ['layout:cards:4:1', 'section:card:1:1', 'shell:30:1']) {
      const scope = toolScope(pointScope({ ...card, at }, choice))
      assert.equal(scopeField.safeParse(scope).success, true, JSON.stringify(scope))
    }
  }
})
