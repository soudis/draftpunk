import fs from 'node:fs'
import path from 'node:path'
import type { ToolSet } from 'ai'
import { z } from 'zod'
import { git, KIND_TRAILER } from './git'
import { parentOf } from './changes'
import { kindOf, knownRevision, listHistory, type HistoryEntry } from './history-log'
import { defineTool, fail } from './tool-kit'

// A read-only view of the draft's history for the agent: what the last changes were (a reply, the cleanup, an edit in
// the content browser, a restore), and the lines one of them changed. Nothing here writes to the site.

const DEFAULT_COUNT = 10
const MAX_COUNT = 30
const FILES_LISTED = 8
const DIFF_LIMIT = 8_000

type FileStat = { file: string; added: number | null; removed: number | null }

/** The files each of the last changes touched, with the lines added and removed (null for a picture). */
function fileStats(root: string, count: number): Map<string, FileStat[]> {
  const raw = git(root, ['log', 'draft', `--max-count=${count}`, '--numstat', '--no-renames', '--format=%x1e%H'])
  const out = new Map<string, FileStat[]>()
  for (const record of raw.split('\x1e')) {
    const [head, ...rest] = record.split('\n')
    const revision = head.trim()
    if (!revision) continue
    out.set(
      revision,
      rest.flatMap((line) => {
        const [added, removed, file] = line.split('\t')
        if (!file) return []
        return [{ file, added: added === '-' ? null : Number(added), removed: removed === '-' ? null : Number(removed) }]
      }),
    )
  }
  return out
}

const when = (iso: string) => iso.replace('T', ' ').slice(0, 16)

function statLine(stat: FileStat): string {
  return stat.added === null ? stat.file : `${stat.file} (+${stat.added} −${stat.removed})`
}

function changeLine(entry: HistoryEntry, stats: FileStat[]): string {
  const shown = stats.slice(0, FILES_LISTED).map(statLine).join(', ')
  const more = stats.length > FILES_LISTED ? `, and ${stats.length - FILES_LISTED} more files` : ''
  const published = entry.isPublic ? ' (the public site is here)' : ''
  return `- ${entry.short} ${when(entry.date)} ${entry.kind} by ${entry.author}${published}: ${entry.subject}\n  ${shown || 'no files'}${more}`
}

/** The last changes of the draft, newest first. */
export function listChanges(root: string, count = DEFAULT_COUNT): string {
  const limit = Math.min(MAX_COUNT, Math.max(1, Math.trunc(count)))
  const { entries, total } = listHistory(root, 0, limit)
  const stats = fileStats(root, limit)
  const lines = entries.map((entry) => changeLine(entry, stats.get(entry.revision) ?? []))
  const older = total > entries.length ? `\n${total - entries.length} older changes are not listed.` : ''
  return `The last ${entries.length} changes of the draft, newest first (hash, time, kind, who, its history line, files with lines added and removed):\n${lines.join('\n')}${older}\nshow_change with a hash shows its lines.`
}

/** One change's line: hash, time, kind, who and its history line; and the request a reply was made for, without the kind trailer. */
function headOf(root: string, revision: string): { head: string; body: string } {
  const [date, author, subject, trailer, body] = git(root, ['show', '-s', `--format=%aI%x1f%an%x1f%s%x1f%(trailers:key=${KIND_TRAILER},valueonly)%x1f%b`, revision]).split('\x1f')
  const asked = (body ?? '')
    .split('\n')
    .filter((line) => !line.startsWith(`${KIND_TRAILER}:`))
    .join('\n')
    .trim()
  return { head: `${revision.slice(0, 7)} ${when(date)} ${kindOf(subject, trailer ?? '')} by ${author}: ${subject}`, body: asked }
}

function safeFile(file: string): string {
  const normalized = file.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (!normalized || normalized.startsWith('/') || normalized.startsWith('-') || normalized.split('/').includes('..')) fail('Name a file of the site, such as design/styles.css.')
  return normalized
}

/** Cut a diff at a line end, and say how much was left out. */
function cut(text: string, limit = DIFF_LIMIT): string {
  if (text.length <= limit) return text
  const end = text.lastIndexOf('\n', limit)
  const shown = text.slice(0, end > 0 ? end : limit)
  return `${shown}\n[Cut: ${text.length - shown.length} more characters. Name one file in file to see only its lines.]`
}

/**
 * The lines one change made: to one file, or to the design files, or (when it changed no design file) to the content.
 * Pictures are named, not shown.
 */
export function showChange(root: string, change: string, file?: string): string {
  let revision: string
  try {
    revision = knownRevision(root, change.trim())
  } catch (error) {
    fail(`${error instanceof Error ? error.message : 'Unknown change.'} Use a hash from list_changes.`)
  }
  const parent = parentOf(root, revision)
  const files = git(root, ['diff', '--name-only', '--no-renames', parent, revision]).split('\n').filter(Boolean)
  const design = files.filter((name) => name.startsWith('design/'))
  const picked = file ? [safeFile(file)] : design.length > 0 ? ['design/'] : files.filter((name) => !name.startsWith('media/') || name.endsWith('.yml'))
  const diff = picked.length > 0 ? git(root, ['diff', '--no-renames', '--unified=2', parent, revision, '--', ...picked]) : ''
  const { head, body } = headOf(root, revision)
  const asked = body ? `\nAsked for: ${body.slice(0, 600)}` : ''
  const which = file ? `Lines of ${picked[0]}:` : design.length > 0 ? `Lines of the design files${design.length < files.length ? ` (it also changed ${files.length - design.length} other files)` : ''}:` : 'It changed no design file. Lines of the other files:'
  return `${head}${asked}\nFiles: ${files.join(', ') || 'none'}\n${which}\n${diff.trim() ? cut(diff.trim()) : '(no lines changed there)'}`
}

/** The agent's read-only tools for the draft's history. */
export function changeTools(root: string): ToolSet {
  const guarded = <T>(read: () => T): T => {
    // Without its own repository, git would read the history of a folder around the site.
    if (!fs.existsSync(path.join(root, '.git'))) fail('The draft has no history to read here.')
    try {
      return read()
    } catch (error) {
      if (error instanceof Error && error.name === 'ToolError') throw error
      fail('The draft has no history to read here.')
    }
  }
  return {
    list_changes: defineTool('list_changes', {
      description:
        'List the last changes of the draft, newest first: when, what kind (reply, cleanup, edit in the content browser, restore, undo, publish, picture), who, the line it has in the history, and the files it changed with lines added and removed. Read only. Use it when the person refers to an earlier change or to the cleanup, such as "since the cleanup X is gone" or "what did you change yesterday", then show_change for the lines.',
      input: z.object({ count: z.number().int().min(1).max(MAX_COUNT).optional().describe(`Optional. How many changes, default ${DEFAULT_COUNT}, at most ${MAX_COUNT}.`) }),
      execute: ({ count }) => guarded(() => listChanges(root, count)),
    }),
    show_change: defineTool('show_change', {
      description:
        'Show the lines one change of the draft made, as a diff: by default to the design files (or to the content when it changed no design file), or to one file. Read only; to put something back, change the file now with the design or content tools. A long diff is cut; name a file to see all of it.',
      input: z.object({
        change: z.string().describe('Required. The hash from list_changes.'),
        file: z.string().optional().describe('Optional. One file, such as design/styles.css or design/layouts/home/style.css.'),
      }),
      execute: ({ change, file }) => guarded(() => showChange(root, change, file)),
    }),
  }
}
