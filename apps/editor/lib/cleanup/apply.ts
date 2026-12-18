import fs from 'node:fs'
import path from 'node:path'
import { commitAll, git, worktreeClean, type GitAuthor } from '../git'
import { discardPicture } from '../pictures'
import { uiText, type EditorLanguage, type TextKey } from '../ui-text'
import type { CleanupProposal } from './run'
import { unusedPictures } from './unused'

/** A change written, or why not: a text the route gives in the person's language, and a detail for the curious. */
export type CleanupWriteResult = { ok: true; revision: string; discarded?: string[] } | { ok: false; error: TextKey; detail?: string }

function kilobytes(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`
}

/** The change's message: one sentence of what it did, in the language of the person who writes it. */
export function cleanupMessage(proposal: CleanupProposal, language: EditorLanguage = 'de'): string {
  const t = (key: TextKey, values?: Record<string, string | number>) => uiText(language, key, values)
  const pieces: string[] = []
  if (proposal.stylesheet.after !== proposal.stylesheet.before) pieces.push(t('cleanup.commit.stylesheet', { before: kilobytes(proposal.stylesheet.before), after: kilobytes(proposal.stylesheet.after) }))
  const count = (kind: string) => proposal.removed.filter((item) => item.kind === kind).length
  if (count('token')) pieces.push(t('cleanup.commit.tokens', { count: count('token') }))
  if (count('font')) pieces.push(t('cleanup.commit.fonts', { count: count('font') }))
  if (count('layout')) pieces.push(t('cleanup.commit.layouts', { count: count('layout') }))
  if (count('slot')) pieces.push(t('cleanup.commit.slots'))
  if (count('label')) pieces.push(t('cleanup.commit.labels', { count: count('label') }))
  if (proposal.parts.some((part) => part.lines.some((line) => line.key === 'cleanup.line.behaviors'))) pieces.push(t('cleanup.commit.lightbox'))
  if (proposal.brief.after) pieces.push(t('cleanup.commit.brief'))
  return pieces.length > 0 ? t('cleanup.commit.some', { pieces: pieces.join(', ') }) : t('cleanup.commit.plain')
}

/**
 * Write the proposal as one change of the draft: only onto the change it started from, and only while no reply is
 * writing. It becomes a change like any other, so it can be undone or restored from the history.
 */
export function applyCleanup(root: string, proposal: CleanupProposal, author: GitAuthor, language: EditorLanguage = 'de'): CleanupWriteResult {
  if (!worktreeClean(root)) return { ok: false, error: 'cleanup.error.busy' }
  const head = git(root, ['rev-parse', 'HEAD']).trim()
  if (head !== proposal.base) return { ok: false, error: 'cleanup.error.changed' }
  if (proposal.files.length === 0) return { ok: false, error: 'cleanup.error.nothing' }
  const after = path.join(proposal.workDir, 'after')
  // Everything is checked before anything is written, so a refusal leaves the draft as it was.
  for (const { file, status } of proposal.files) {
    if (file.startsWith('/') || file.split('/').includes('..')) return { ok: false, error: 'cleanup.error.outside' }
    if (status !== 'D' && !fs.existsSync(path.join(after, file))) return { ok: false, error: 'cleanup.error.gone' }
  }
  try {
    for (const { file, status } of proposal.files) {
      const target = path.join(root, file)
      if (status === 'D') fs.rmSync(target, { force: true })
      else {
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.copyFileSync(path.join(after, file), target)
      }
    }
    // A layout folder the cleanup emptied goes too.
    for (const { file, status } of proposal.files) {
      if (status !== 'D') continue
      const folder = path.dirname(path.join(root, file))
      if (fs.existsSync(folder) && fs.readdirSync(folder).length === 0) fs.rmSync(folder, { recursive: true })
    }
  } catch (error) {
    // Half a cleanup is never left in the draft, where the next reply would save it as its own.
    git(root, ['read-tree', '-u', '--reset', 'HEAD'])
    for (const { file, status } of proposal.files) if (status === 'A') fs.rmSync(path.join(root, file), { force: true })
    return { ok: false, error: 'cleanup.error.write', detail: error instanceof Error ? error.message.split('\n')[0] : undefined }
  }
  const made = commitAll(root, cleanupMessage(proposal, language), author, 'cleanup')
  if (!made) return { ok: false, error: 'cleanup.error.same' }
  return { ok: true, revision: made }
}

/**
 * Discard pictures the cleanup listed, after the person confirmed it: only those that nothing uses now, since the
 * draft may have changed in between. Discarding removes the file; the history still has it.
 */
export function discardUnusedPictures(root: string, files: string[], author: GitAuthor, language: EditorLanguage = 'de'): CleanupWriteResult {
  if (!worktreeClean(root)) return { ok: false, error: 'cleanup.error.busy' }
  const unused = new Set(unusedPictures(root).map((picture) => picture.file))
  const chosen = files.filter((file) => unused.has(file))
  if (chosen.length === 0) return { ok: false, error: 'cleanup.error.picturesUsed' }
  for (const file of chosen) discardPicture(root, file)
  const message = chosen.length === 1 ? uiText(language, 'cleanup.commit.pictureOne', { file: chosen[0] }) : uiText(language, 'cleanup.commit.pictures', { count: chosen.length })
  const made = commitAll(root, message, author, 'picture')
  if (!made) return { ok: false, error: 'cleanup.error.nothingDiscarded' }
  return { ok: true, revision: made, discarded: chosen }
}
