import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { initSite } from '@schlor/generator'
import { changeTools } from './change-tools'
import { toolsFor } from './tools'
import { commitAll, ensureGit, git, pointPublishedAtDraft } from './git'
import { commitDetail, fileDiff, kindOf, knownRevision, listHistory, pictureAt, restoreDraft, restoreFile, restorePreview, undoChange } from './history-log'

const author = { name: 'Alex', email: 'alex@example.org' }
const call = { toolCallId: 'changes', messages: [] as never[] }

function history(): { root: string; first: string; second: string; third: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-history-'))
  ensureGit(root)
  const kontakt = path.join(root, 'content', 'pages', 'kontakt.yml')
  fs.appendFileSync(kontakt, '# one\n')
  const first = commitAll(root, 'Make the contact page warmer', author, 'reply') as string
  fs.appendFileSync(path.join(root, 'content', 'pages', 'impressum.yml'), '# two\n')
  const second = commitAll(root, 'Updated the page Impressum', author, 'edit') as string
  fs.appendFileSync(kontakt, '# three\n')
  const third = commitAll(root, 'Updated the page Kontakt', author, 'edit') as string
  return { root, first, second, third }
}

test('the history is the draft newest first, with the public site and the newest change marked', () => {
  const { root, third } = history()
  const { entries, total } = listHistory(root)
  assert.equal(total, 4)
  assert.equal(entries[0].revision, third)
  assert.equal(entries[0].isHead, true)
  assert.equal(entries[3].subject, 'Initial site')
  assert.equal(entries[3].isPublic, true)
  assert.deepEqual(entries.map((entry) => entry.kind), ['edit', 'edit', 'reply', 'initial'])
  assert.equal(entries[2].author, 'Alex')
  assert.equal(entries[2].authorEmail, 'alex@example.org')
  assert.equal(listHistory(root, 1, 2).entries.length, 2)
})

test('commits from before the trailers are told apart by their message', () => {
  assert.equal(kindOf('Initial site', ''), 'initial')
  assert.equal(kindOf('Revert "Make it blue"', ''), 'undo')
  assert.equal(kindOf('Save picture hof.webp', ''), 'picture')
  assert.equal(kindOf('Corrected text in content/pages/a.yml', ''), 'edit')
  assert.equal(kindOf('Make it blue', ''), 'change')
  assert.equal(kindOf('Publish the draft', 'publish'), 'publish')
})

test('a change lists its files as sentences, and a file shows its lines', () => {
  const { root, second } = history()
  const detail = commitDetail(root, second)
  assert.deepEqual(detail.changes.map((change) => [change.file, change.sentence]), [['content/pages/impressum.yml', 'Updated the page Impressum']])
  assert.match(fileDiff(root, second, 'content/pages/impressum.yml').text, /\+# two/)
  assert.throws(() => fileDiff(root, second, '../secret'))
})

test('only hashes of the draft are accepted', () => {
  const { root, first } = history()
  assert.equal(knownRevision(root, first), first)
  assert.equal(knownRevision(root, first.slice(0, 8)), first)
  assert.throws(() => knownRevision(root, 'main'))
  assert.throws(() => knownRevision(root, '--help'))
  assert.throws(() => knownRevision(root, 'deadbeef'))
})

test('a restore says what it would change, and writes a new change instead of dropping any', () => {
  const { root, first, third } = history()
  assert.deepEqual(restorePreview(root, first), ['Updated the page Impressum', 'Updated the page Kontakt'])
  const result = restoreDraft(root, first, author)
  assert.ok(result.ok)
  assert.equal(fs.readFileSync(path.join(root, 'content', 'pages', 'impressum.yml'), 'utf8').includes('# two'), false)
  assert.equal(fs.readFileSync(path.join(root, 'content', 'pages', 'kontakt.yml'), 'utf8').includes('# three'), false)
  assert.ok(fs.readFileSync(path.join(root, 'content', 'pages', 'kontakt.yml'), 'utf8').includes('# one'))
  const { entries, total } = listHistory(root)
  assert.equal(total, 5)
  assert.equal(entries[0].kind, 'restore')
  // The state before the restore is still in the history and can be restored again.
  assert.ok(restoreDraft(root, third, author).ok)
  assert.ok(fs.readFileSync(path.join(root, 'content', 'pages', 'impressum.yml'), 'utf8').includes('# two'))
})

test('a restore to the state the draft already has says so', () => {
  const { root, third } = history()
  const result = restoreDraft(root, third, author)
  assert.equal(result.ok, false)
})

test('a restore waits while a reply is writing files', () => {
  const { root, first } = history()
  fs.appendFileSync(path.join(root, 'content', 'pages', 'home.yml'), '# half done\n')
  const result = restoreDraft(root, first, author)
  assert.equal(result.ok, false)
  assert.match(result.ok ? '' : result.error, /reply/)
  assert.ok(fs.readFileSync(path.join(root, 'content', 'pages', 'home.yml'), 'utf8').includes('# half done'))
})

test('one file can be put back and the rest stays', () => {
  const { root, first } = history()
  const result = restoreFile(root, first, 'content/pages/kontakt.yml', author)
  assert.ok(result.ok)
  assert.equal(fs.readFileSync(path.join(root, 'content', 'pages', 'kontakt.yml'), 'utf8').includes('# three'), false)
  assert.ok(fs.readFileSync(path.join(root, 'content', 'pages', 'impressum.yml'), 'utf8').includes('# two'))
  assert.equal(restoreFile(root, first, 'content/pages/kontakt.yml', author).ok, false)
})

test('a file the older change did not have is taken out again', () => {
  const { root, first } = history()
  fs.writeFileSync(path.join(root, 'content', 'pages', 'neu.yml'), 'layout: article\ntitle:\n  de: Neu\nslots: {}\n')
  commitAll(root, 'Added the page Neu', author, 'edit')
  assert.ok(restoreFile(root, first, 'content/pages/neu.yml', author).ok)
  assert.equal(fs.existsSync(path.join(root, 'content', 'pages', 'neu.yml')), false)
})

test('one change can be undone when no later change edited its files', () => {
  const { root, second, first } = history()
  assert.ok(undoChange(root, second, author).ok)
  assert.equal(fs.readFileSync(path.join(root, 'content', 'pages', 'impressum.yml'), 'utf8').includes('# two'), false)
  const blocked = undoChange(root, first, author)
  assert.equal(blocked.ok, false)
  assert.match(blocked.ok ? '' : blocked.error, /later change edited/)
  assert.equal(listHistory(root).entries[0].kind, 'undo')
})

test('the history can show the public site pointing at an older change', () => {
  const { root, third } = history()
  pointPublishedAtDraft(root)
  const { entries } = listHistory(root)
  assert.equal(entries.filter((entry) => entry.isPublic).length, 1)
  assert.equal(entries.find((entry) => entry.isPublic)?.revision, third)
  fs.appendFileSync(path.join(root, 'content', 'pages', 'home.yml'), '# later\n')
  commitAll(root, 'Later', author)
  assert.equal(listHistory(root).entries.find((entry) => entry.isPublic)?.revision, third)
  assert.equal(git(root, ['rev-parse', 'main']).trim(), third)
})

test('a picture can be shown as a change left it, and only a picture', () => {
  const { root } = history()
  fs.mkdirSync(path.join(root, 'media'), { recursive: true })
  fs.writeFileSync(path.join(root, 'media', 'hof.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  const added = commitAll(root, 'Save picture hof.svg', author, 'picture') as string
  assert.equal(pictureAt(root, added, 'media/hof.svg', 'after')?.mediaType, 'image/svg+xml')
  assert.equal(pictureAt(root, added, 'media/hof.svg', 'before'), null)
  assert.throws(() => pictureAt(root, added, 'content/pages/home.yml', 'after'))
})

// The agent's read-only view of the history.
function siteWithHistory() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-changes-'))
  ensureGit(root)
  const styles = path.join(root, 'design', 'styles.css')
  fs.appendFileSync(styles, '\n.lightbox { position: fixed; }\n.dead-card { color: red; }\n')
  const reply = commitAll(root, 'Die Bilder öffnen sich jetzt groß.', author, 'reply', 'Mach die Bilder groß, wenn man draufklickt') as string
  fs.writeFileSync(styles, fs.readFileSync(styles, 'utf8').replace('.dead-card { color: red; }\n', '').replace('.lightbox { position: fixed; }\n', ''))
  const cleanup = commitAll(root, 'Aufgeräumt: 2 Regeln entfernt', author, 'cleanup') as string
  fs.appendFileSync(path.join(root, 'content', 'pages', 'kontakt.yml'), '# note\n')
  const edit = commitAll(root, 'Updated the page Kontakt', author, 'edit') as string
  return { root, reply, cleanup, edit }
}

test('list_changes lists the last changes with their kind, history line and files', async () => {
  const { root, reply, cleanup } = siteWithHistory()
  const tools = changeTools(root)
  const listed = String(await tools.list_changes.execute!({}, call))
  assert.match(listed, /The last 4 changes of the draft, newest first/)
  const lines = listed.split('\n')
  const cleanupAt = lines.findIndex((line) => line.startsWith(`- ${cleanup.slice(0, 7)} `))
  const replyAt = lines.findIndex((line) => line.startsWith(`- ${reply.slice(0, 7)} `))
  assert.ok(cleanupAt > 0 && replyAt > cleanupAt)
  assert.match(lines[cleanupAt], / cleanup by Alex: Aufgeräumt: 2 Regeln entfernt$/)
  assert.match(lines[cleanupAt + 1], /design\/styles\.css \(\+0 −2\)/)
  assert.match(lines[replyAt], / reply by Alex: Die Bilder öffnen sich jetzt groß\.$/)
  assert.match(lines[replyAt + 1], /design\/styles\.css \(\+3 −0\)/)
  assert.match(listed, / edit by Alex: Updated the page Kontakt/)
  assert.match(listed, / initial by /)
  assert.match(String(await tools.list_changes.execute!({ count: 1 }, call)), /The last 1 changes[\s\S]*3 older changes are not listed\./)
})

test('show_change shows the lines a change made to the design files, or to one file', async () => {
  const { root, reply, cleanup, edit } = siteWithHistory()
  const tools = changeTools(root)
  const shown = String(await tools.show_change.execute!({ change: cleanup.slice(0, 7) }, call))
  assert.match(shown, /^[0-9a-f]{7} .* cleanup by Alex: Aufgeräumt: 2 Regeln entfernt\n/)
  assert.match(shown, /Files: design\/styles\.css\nLines of the design files:/)
  assert.match(shown, /^-\.lightbox \{ position: fixed; \}$/m)
  assert.match(shown, /^-\.dead-card \{ color: red; \}$/m)
  assert.equal(shown.includes('Draftpunk-Kind'), false)
  const asked = String(await tools.show_change.execute!({ change: reply }, call))
  assert.match(asked, /Asked for: Mach die Bilder groß, wenn man draufklickt/)
  assert.match(asked, /^\+\.lightbox \{ position: fixed; \}$/m)
  const content = String(await tools.show_change.execute!({ change: edit }, call))
  assert.match(content, /It changed no design file\. Lines of the other files:[\s\S]*\+# note/)
  const one = String(await tools.show_change.execute!({ change: reply, file: 'content/pages/kontakt.yml' }, call))
  assert.match(one, /Lines of content\/pages\/kontakt\.yml:\n\(no lines changed there\)/)
  await assert.rejects(() => Promise.resolve(tools.show_change.execute!({ change: 'deadbeef' }, call)), /not a change of the draft.*list_changes/)
  await assert.rejects(() => Promise.resolve(tools.show_change.execute!({ change: reply, file: '../secret' }, call)), /Name a file of the site/)
})

test('the history tools are in edit mode, read only, and say so on a site without history', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-changes-'))
  initSite(root)
  const tools = toolsFor('edit', root)
  assert.ok(tools.list_changes && tools.show_change)
  await assert.rejects(() => Promise.resolve(tools.list_changes.execute!({}, call)), /no history/)
})
