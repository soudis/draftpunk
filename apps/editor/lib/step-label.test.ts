import assert from 'node:assert/strict'
import test from 'node:test'
import { stepLabel } from './step-label'
import { chatPieces } from './chat-pieces'

test('a step says what the agent does and on what, in the person’s language, never a tool name', () => {
  assert.equal(stepLabel('preview_page', { page: 'home', viewport: 'mobile' }, 'de'), 'Schaut sich die Startseite an (Handy)')
  assert.equal(stepLabel('preview_page', { page: '/wohnen/', viewport: 'both' }, 'de'), 'Schaut sich die Seite »wohnen« an (Handy und Desktop)')
  assert.equal(stepLabel('check_page', { page: 'wohnen' }, 'en'), 'Checks the page “wohnen” (phone and desktop)')
  assert.equal(stepLabel('edit_design', { path: 'styles.css' }, 'de'), 'Ändert die Gestaltung')
  assert.equal(stepLabel('edit_design', { path: 'tokens.yml' }, 'de'), 'Ändert die Farben und Schriften')
  assert.equal(stepLabel('read_design', { path: 'layouts/home/style.css' }, 'de'), 'Liest die Vorlage »home«')
  assert.equal(stepLabel('edit_layout', { name: 'home' }, 'de'), 'Ändert die Vorlage »home«')
  assert.equal(stepLabel('set_slot', { slug: 'wohnen' }, 'de'), 'Ändert die Seite »wohnen«')
  assert.equal(stepLabel('read_website', { url: 'https://schlor.org/wohnen/' }, 'de'), 'Liest eine Website schlor.org')
  assert.equal(stepLabel('search_content', { query: 'Wohnen' }, 'en'), 'Searches the content for »Wohnen«')
  assert.equal(stepLabel('measure', { page: 'home' }, 'de'), 'Misst die Startseite nach')
  assert.equal(stepLabel('a_new_tool', {}, 'de'), 'A new tool')
})

test('the steps of a reply are labelled in the editor’s language', () => {
  const pieces = chatPieces([{ type: 'tool-preview_page', state: 'input-available', input: { page: 'home', viewport: 'both' } }], 'de')
  assert.deepEqual(pieces, [{ kind: 'tools', entries: [{ label: 'Schaut sich die Startseite an (Handy und Desktop)', done: false }] }])
})
