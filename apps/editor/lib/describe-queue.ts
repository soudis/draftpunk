import { cleanupRunning } from './cleanup/state'
import { commitAll, worktreeClean } from './git'
import { pictureForVision, suggestPicture } from './picture-vision'
import { detectPicture, picturesWithoutWords, readPictureBytes, setPictureDescription, stemFromFilename } from './pictures'

/**
 * New pictures are described in the background after an import: a few at a time, by the model that looks at pictures. A
 * description is written only when the draft has no unsaved change, and saved as a change of its own, so it never mixes into a
 * reply (one Undo of the import takes back the import, not the descriptions) and never waits for the chat or makes it wait.
 * The generator uses a picture's description as its alt text where the page gives none (ADR 0021).
 */

export type Described = { description: string; tags: string[] }

export type DescribeDeps = {
  /** Look at one stored picture and say what it shows. */
  describe(root: string, file: string): Promise<Described>
  /** True when nothing in the draft is unsaved, so a change can be saved apart from any reply. */
  idle(root: string): boolean
  /** Save what was written as one change. */
  save(root: string, message: string): void
  /** Pictures looked at in one batch. Default 6. */
  batch?: number
  /** Looks at once. Default 2. */
  concurrency?: number
  /** How often to try again to write when the draft was busy. Default 3 seconds. */
  retryMs?: number
}

export type DescribeStatus = {
  /** True while pictures are being looked at or wait to be written. */
  running: boolean
  /** Pictures this run has described, and written. */
  described: number
  /** Pictures this run looks at in all. */
  total: number
  failed: number
  /** Described, waiting for the draft to be free to write them. */
  waiting: number
}

type State = {
  running: boolean
  again: boolean
  described: number
  failed: number
  total: number
  tried: Set<string>
  pending: Map<string, Described>
  /** The pictures this queue may look at: the ones imports saved. */
  only: Set<string>
  timer?: ReturnType<typeof setTimeout>
  done?: Promise<void>
}

// Kept on globalThis: the chat and the status request are separate route bundles of one server.
const KEY = Symbol.for('draftpunk.describe-queue')
const store = globalThis as unknown as { [KEY]?: Map<string, State> }
const states = (store[KEY] ??= new Map<string, State>())

export function defaultDescribeDeps(): DescribeDeps {
  return {
    describe: async (root, file) => {
      const stored = readPictureBytes(root, file)
      const kind = detectPicture(stored.bytes)
      if (!kind) throw new Error('not a picture')
      const looked = await pictureForVision(stored.bytes, kind)
      const suggested = await suggestPicture(looked.bytes, looked.kind, stemFromFilename(file))
      if (!suggested.description) throw new Error('no description')
      return { description: suggested.description, tags: suggested.tags }
    },
    // A cleanup writes its change only onto the draft it started from: the descriptions wait until it is done.
    idle: (root) => worktreeClean(root) && !cleanupRunning(),
    save: (root, message) => {
      commitAll(root, message, { name: 'Bildbeschreibung', email: 'editor@draftpunk.local' }, 'picture')
    },
  }
}

export function describeStatus(root: string): DescribeStatus {
  const state = states.get(root)
  if (!state) return { running: false, described: 0, total: 0, failed: 0, waiting: 0 }
  return { running: state.running || state.pending.size > 0, described: state.described, total: state.total, failed: state.failed, waiting: state.pending.size }
}

/** Write what was described, when the draft is free; otherwise try again a little later. */
function flush(root: string, state: State, deps: DescribeDeps): void {
  if (state.pending.size === 0) return
  if (!deps.idle(root)) {
    if (!state.timer) {
      state.timer = setTimeout(() => {
        state.timer = undefined
        flush(root, state, deps)
      }, deps.retryMs ?? 3000)
      state.timer.unref?.()
    }
    return
  }
  // Only pictures that still exist and still have no words: the person may have written one, or discarded it, meanwhile.
  const still = new Set(picturesWithoutWords(root).map((picture) => picture.file))
  let written = 0
  for (const [file, described] of state.pending) {
    if (!still.has(file)) continue
    try {
      setPictureDescription(root, file, described.description, described.tags)
      written += 1
    } catch {
      state.failed += 1
    }
  }
  state.described += written
  state.pending.clear()
  if (written > 0) deps.save(root, `Beschreibung für ${written} Bild${written === 1 ? '' : 'er'} aus dem Import`)
}

async function run(root: string, state: State, deps: DescribeDeps): Promise<void> {
  const size = deps.batch ?? 6
  const concurrency = deps.concurrency ?? 2
  do {
    state.again = false
    for (;;) {
      const todo = picturesWithoutWords(root).filter((picture) => state.only.has(picture.file) && !state.tried.has(picture.file) && !state.pending.has(picture.file))
      if (todo.length === 0) break
      state.total = state.described + state.failed + state.pending.size + todo.length
      const batch = todo.slice(0, size)
      for (const picture of batch) state.tried.add(picture.file)
      let next = 0
      const worker = async () => {
        while (next < batch.length) {
          const picture = batch[next++]
          try {
            state.pending.set(picture.file, await deps.describe(root, picture.file))
          } catch {
            state.failed += 1
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, batch.length) }, worker))
      flush(root, state, deps)
    }
  } while (state.again)
  state.running = false
  flush(root, state, deps)
}

/**
 * Describe, in the background, the pictures an import saved (`files`) that a page shows and that have no words yet. Older
 * pictures are left to describe_pictures, when the person asks. Calling it while it runs adds the new files to the run. It
 * returns at once; `finished` is for tests.
 */
export function describeInBackground(root: string, files: Iterable<string>, deps: DescribeDeps = defaultDescribeDeps()): { started: boolean; finished: Promise<void> } {
  const state: State = states.get(root) ?? { running: false, again: false, described: 0, failed: 0, total: 0, tried: new Set<string>(), pending: new Map(), only: new Set<string>() }
  states.set(root, state)
  for (const file of files) state.only.add(file)
  if (state.running) {
    state.again = true
    return { started: false, finished: state.done ?? Promise.resolve() }
  }
  if (picturesWithoutWords(root).filter((picture) => state.only.has(picture.file) && !state.tried.has(picture.file)).length === 0) return { started: false, finished: Promise.resolve() }
  // A new run counts from zero, so the person sees this import's pictures.
  state.running = true
  state.described = 0
  state.failed = 0
  state.total = 0
  state.done = run(root, state, deps).catch(() => {
    state.running = false
  })
  return { started: true, finished: state.done }
}

/** For tests: forget what a site's queue did. */
export function resetDescribeQueue(root: string): void {
  const state = states.get(root)
  if (state?.timer) clearTimeout(state.timer)
  states.delete(root)
}
