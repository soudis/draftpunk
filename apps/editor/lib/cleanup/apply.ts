import fs from 'node:fs'
import path from 'node:path'
import { commitAll, git, worktreeClean, type GitAuthor } from '../git'
import type { HistoryResult } from '../history-log'
import { discardPicture } from '../pictures'
import type { CleanupProposal } from './run'
import { unusedPictures } from './unused'

function kilobytes(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`
}

/** The change's message: one sentence of what it did. */
export function cleanupMessage(proposal: CleanupProposal): string {
  const pieces: string[] = []
  if (proposal.stylesheet.after !== proposal.stylesheet.before) pieces.push(`the stylesheet from ${kilobytes(proposal.stylesheet.before)} to ${kilobytes(proposal.stylesheet.after)}`)
  const count = (kind: string) => proposal.removed.filter((item) => item.kind === kind).length
  const unused = (kind: string, noun: string) => {
    const n = count(kind)
    if (n) pieces.push(`${n} unused ${noun}${n === 1 ? '' : 's'}`)
  }
  unused('token', 'token')
  unused('font', 'font')
  unused('layout', 'layout')
  if (count('slot')) pieces.push('slots no template reads')
  unused('label', 'label')
  const shared = proposal.parts.find((part) => part.title === 'Shared parts')?.lines.some((line) => line.includes('now use'))
  if (shared) pieces.push('the lightbox behavior instead of script copies')
  if (proposal.brief.after) pieces.push('a new brief')
  return pieces.length > 0 ? `Cleaned up the design: ${pieces.join(', ')}` : 'Cleaned up the design'
}

/**
 * Write the proposal as one change of the draft: only onto the change it started from, and only while no reply is
 * writing. It becomes a change like any other, so it can be undone or restored from the history.
 */
export function applyCleanup(root: string, proposal: CleanupProposal, author: GitAuthor): HistoryResult {
  if (!worktreeClean(root)) return { ok: false, error: 'A reply is changing files right now. Try again when it is done.' }
  const head = git(root, ['rev-parse', 'HEAD']).trim()
  if (head !== proposal.base) return { ok: false, error: 'The draft changed since the cleanup started. Start it again.' }
  if (proposal.files.length === 0) return { ok: false, error: 'The cleanup found nothing to change.' }
  const after = path.join(proposal.workDir, 'after')
  // Everything is checked before anything is written, so a refusal leaves the draft as it was.
  for (const { file, status } of proposal.files) {
    if (file.startsWith('/') || file.split('/').includes('..')) return { ok: false, error: 'The cleanup holds a file outside the site.' }
    if (status !== 'D' && !fs.existsSync(path.join(after, file))) return { ok: false, error: 'The copy the cleanup worked on is gone. Start it again.' }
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
    return { ok: false, error: `The cleanup could not be written, and the draft is as it was: ${error instanceof Error ? error.message.split('\n')[0] : 'unknown error'}` }
  }
  const made = commitAll(root, cleanupMessage(proposal), author, 'cleanup')
  if (!made) return { ok: false, error: 'The draft is already like that.' }
  return { ok: true, revision: made }
}

/**
 * Discard pictures the cleanup listed, after the person confirmed it: only those that nothing uses now, since the
 * draft may have changed in between. Discarding removes the file; the history still has it.
 */
export function discardUnusedPictures(root: string, files: string[], author: GitAuthor): HistoryResult & { discarded?: string[] } {
  if (!worktreeClean(root)) return { ok: false, error: 'A reply is changing files right now. Try again when it is done.' }
  const unused = new Set(unusedPictures(root).map((picture) => picture.file))
  const chosen = files.filter((file) => unused.has(file))
  if (chosen.length === 0) return { ok: false, error: 'None of these pictures is unused any more.' }
  for (const file of chosen) discardPicture(root, file)
  const made = commitAll(root, chosen.length === 1 ? `Discard picture ${chosen[0]}` : `Discard ${chosen.length} pictures nothing uses`, author, 'picture')
  if (!made) return { ok: false, error: 'Nothing was discarded.' }
  return { ok: true, revision: made, discarded: chosen }
}
