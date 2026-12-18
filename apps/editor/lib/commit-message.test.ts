import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { finalReplyText, replySubject, requestBody } from './commit-message'
import { commitAll, ensureGit, git } from './git'
import { listHistory } from './history-log'

test('a change is named by the first sentence of the reply that says something, and the request is the fallback', () => {
  assert.equal(replySubject('Erledigt!\n\nDas Band unter dem Header ist jetzt **#d65050**. Ich habe es auf der Startseite geprüft.', 'nimm #d65050'), 'Das Band unter dem Header ist jetzt #d65050.')
  assert.equal(replySubject('## Fertig\n\n- Die Seite [Anfahrt](/anfahrt/) hat jetzt die Wegbeschreibung mit dem Rad.', 'ja'), 'Die Seite Anfahrt hat jetzt die Wegbeschreibung mit dem Rad.')
  assert.equal(replySubject('', 'Mach den Header rot. Und größer.'), 'Mach den Header rot.')
  assert.equal(replySubject('Diese Antwort hat ihre Grenze erreicht.', 'Wende die Komponenten auf alle Seiten an', true), 'Unfinished reply to: Wende die Komponenten auf alle Seiten an')
  assert.equal(replySubject('', ''), 'Editor change')
  const long = replySubject(`Das ${'sehr '.repeat(60)}lange Band ist rot.`, 'x')
  assert.ok(long.length <= 161 && long.endsWith('…'))
  assert.equal(requestBody('  ja  '), 'Request:\nja')
  assert.equal(requestBody(''), '')
})

test('the request goes into the body of the change, and the history shows the sentence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-commit-'))
  const author = { name: 'Ada', email: 'ada@schlor.org' }
  ensureGit(root, author)
  fs.appendFileSync(path.join(root, 'design', 'styles.css'), '\n.band { background: #d65050; }\n')
  commitAll(root, replySubject('Das Band ist jetzt #d65050.', 'ja, genau so'), author, 'reply', requestBody('ja, genau so'))
  assert.equal(git(root, ['log', '-1', '--format=%B']).trim(), 'Das Band ist jetzt #d65050.\n\nRequest:\nja, genau so\n\nDraftpunk-Kind: reply')
  const [latest] = listHistory(root).entries
  assert.equal(latest.subject, 'Das Band ist jetzt #d65050.')
  assert.equal(latest.kind, 'reply')
})

test('the change is named by the words after the work, not by the sentence that announced it', () => {
  const parts = [
    { type: 'text', text: 'Ich setze einen Teaser unter die Einleitung.' },
    { type: 'tool-edit_layout' },
    { type: 'text', text: 'Auf der Startseite steht jetzt ein Teaser zur Seite Wohnen.' },
  ]
  assert.equal(finalReplyText(parts), 'Auf der Startseite steht jetzt ein Teaser zur Seite Wohnen.')
  assert.equal(finalReplyText([{ type: 'text', text: 'Nur eine Antwort.' }]), 'Nur eine Antwort.')
  assert.equal(finalReplyText([{ type: 'text', text: 'Ich schaue nach.' }, { type: 'tool-read_page' }]), 'Ich schaue nach.')
})
