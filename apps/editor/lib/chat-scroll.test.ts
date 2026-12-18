import assert from 'node:assert/strict'
import test from 'node:test'
import { atBottom, chatLineCount, followToEnd } from './chat-scroll'

const user = { parts: [{ type: 'text', text: 'Mach das Menü breiter' }] }

test('a line is a text of a message or a reply\'s steps line, and growing does not add one', () => {
  const empty = { parts: [] }
  const reading = { parts: [{ type: 'tool-read_design', state: 'input-available' }] }
  const moreSteps = { parts: [{ type: 'tool-read_design', state: 'output-available' }, { type: 'tool-edit_design', state: 'output-error', errorText: 'x' }, { type: 'tool-measure', state: 'input-available' }] }
  const writing = { parts: [...moreSteps.parts, { type: 'text', text: 'Das' }] }
  const written = { parts: [...moreSteps.parts, { type: 'text', text: 'Das Untermenü ist jetzt so breit wie sein längster Eintrag.' }] }
  assert.equal(chatLineCount([user]), 1)
  assert.equal(chatLineCount([user, empty]), 1, 'a reply that shows nothing yet adds no line')
  assert.equal(chatLineCount([user, reading]), 2, 'the steps line appearing is a new line')
  assert.equal(chatLineCount([user, moreSteps]), 2, 'more steps are the same line')
  assert.equal(chatLineCount([user, writing]), 3, 'the reply text after the steps is a new line')
  assert.equal(chatLineCount([user, written]), 3, 'a text that grows is the same line')
  assert.equal(chatLineCount([user, { parts: [{ type: 'text', text: 'Gern.' }] }]), 2)
  assert.equal(chatLineCount([user], 1), 2, 'an error under the conversation is a line too')
})

test('the chat follows to the end when a line is added, or when the person is at the end already', () => {
  assert.equal(followToEnd({ linesBefore: 2, linesAfter: 3, wasAtBottom: false }), true, 'a new line brings them down')
  assert.equal(followToEnd({ linesBefore: 3, linesAfter: 3, wasAtBottom: false }), false, 'a step update leaves a person who scrolled up where they are')
  assert.equal(followToEnd({ linesBefore: 3, linesAfter: 3, wasAtBottom: true }), true, 'at the end, the view stays at the end')
  assert.equal(atBottom({ scrollTop: 900, scrollHeight: 1500, clientHeight: 600 }), true)
  assert.equal(atBottom({ scrollTop: 860, scrollHeight: 1500, clientHeight: 600 }), true, 'close enough counts')
  assert.equal(atBottom({ scrollTop: 400, scrollHeight: 1500, clientHeight: 600 }), false)
})
