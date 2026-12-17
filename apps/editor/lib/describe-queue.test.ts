import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { writePage } from '@schlor/generator'
import { describeInBackground, describeStatus, resetDescribeQueue, type DescribeDeps, type Described } from './describe-queue'
import { commitAll, ensureGit, git, worktreeClean } from './git'
import { readPicture, setPictureDescription, storePicture } from './pictures'

const PNG = (seed: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed, 2, 3, 4])
const author = { name: 'Test', email: 'test@example.org' }

/** A site whose page shows `count` pictures without words, all saved. */
function site(count: number): { root: string; files: string[] } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-describe-'))
  ensureGit(root)
  const files = Array.from({ length: count }, (_, i) => storePicture(root, { bytes: PNG(i), filename: `bild-${i + 1}.png` }).file)
  writePage(root, { slug: 'galerie', layout: 'article', title: { de: 'Galerie' }, slots: { body: { de: files.map((file) => `![](/media/${file})`).join('\n\n') } } })
  commitAll(root, 'Import', author, 'reply')
  return { root, files }
}

/** A look at a picture that answers when told to, so a test can hold it. */
function looks() {
  const waiting: { file: string; answer: (value: Described | Error) => void }[] = []
  const describe: DescribeDeps['describe'] = (_root, file) =>
    new Promise<Described>((resolve, reject) => {
      waiting.push({ file, answer: (value) => (value instanceof Error ? reject(value) : resolve(value)) })
    })
  const answerAll = async (make: (file: string) => Described | Error) => {
    while (waiting.length > 0) {
      for (const item of waiting.splice(0)) item.answer(make(item.file))
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  return { describe, waiting, answerAll }
}

function commits(root: string): string[] {
  return git(root, ['log', '--format=%s']).trim().split('\n')
}

test('new pictures are described in batches in the background, each batch saved as a change of its own', async () => {
  const { root, files } = site(8)
  const look = looks()
  const saved: string[] = []
  const deps: DescribeDeps = {
    describe: look.describe,
    idle: worktreeClean,
    save: (where, message) => {
      saved.push(message)
      commitAll(where, message, author, 'picture')
    },
    batch: 3,
    concurrency: 2,
  }
  const run = describeInBackground(root, files, deps)
  // It returns at once: the chat does not wait for a single look.
  assert.equal(run.started, true)
  assert.equal(look.waiting.length, 2, 'two looks at once')
  assert.deepEqual(describeStatus(root), { running: true, described: 0, total: 8, failed: 0, waiting: 0 })
  assert.equal(describeInBackground(root, [], deps).started, false, 'a second start joins the run')
  await look.answerAll((file) => (file === files[4] ? new Error('the model said nothing') : { description: `Beschreibung von ${file}`, tags: ['hof'] }))
  await run.finished
  assert.deepEqual(describeStatus(root), { running: false, described: 7, total: 8, failed: 1, waiting: 0 })
  assert.equal(saved.length, 3, 'one change per batch of three')
  assert.equal(readPicture(root, files[0]).description, `Beschreibung von ${files[0]}`)
  assert.equal(readPicture(root, files[4]).description, '', 'a picture that could not be described stays without words')
  assert.equal(commits(root)[0], saved[2])
  assert.ok(worktreeClean(root), 'nothing is left unsaved')
  // The generator takes the description as the alt text (ADR 0021).
  resetDescribeQueue(root)
})

test('while a reply is writing, descriptions wait, and never overwrite words the person wrote meanwhile', async () => {
  const { root, files } = site(2)
  const look = looks()
  const saved: string[] = []
  let busy = true
  const deps: DescribeDeps = {
    describe: look.describe,
    idle: (where) => !busy && worktreeClean(where),
    save: (where, message) => {
      saved.push(message)
      commitAll(where, message, author, 'picture')
    },
    retryMs: 10,
  }
  const run = describeInBackground(root, files, deps)
  // The reply writes a page meanwhile and is not finished.
  writePage(root, { slug: 'neu', layout: 'article', title: { de: 'Neu' }, slots: { body: { de: 'Text' } } })
  setPictureDescription(root, files[1], 'Von Hand beschrieben')
  await look.answerAll((file) => ({ description: `Gesehen: ${file}`, tags: [] }))
  await run.finished
  assert.equal(describeStatus(root).waiting, 2)
  assert.equal(describeStatus(root).running, true, 'it still shows while descriptions wait to be written')
  assert.equal(saved.length, 0)
  // The reply ends and saves its change; then the descriptions follow as their own.
  commitAll(root, 'Reply', author, 'reply')
  busy = false
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.deepEqual(saved, ['Beschreibung für 1 Bild aus dem Import'])
  assert.deepEqual(commits(root).slice(0, 2), ['Beschreibung für 1 Bild aus dem Import', 'Reply'])
  assert.equal(readPicture(root, files[0]).description, `Gesehen: ${files[0]}`)
  assert.equal(readPicture(root, files[1]).description, 'Von Hand beschrieben')
  assert.deepEqual(describeStatus(root), { running: false, described: 1, total: 2, failed: 0, waiting: 0 })
  resetDescribeQueue(root)
})

test('nothing starts when every new picture has words, and older pictures are not looked at', () => {
  const { root, files } = site(2)
  setPictureDescription(root, files[0], 'Ein Hof')
  const run = describeInBackground(root, [files[0]], { describe: async () => assert.fail('no look'), idle: () => true, save: () => assert.fail('no save') })
  assert.equal(run.started, false)
  assert.equal(describeStatus(root).running, false)
  resetDescribeQueue(root)
})
