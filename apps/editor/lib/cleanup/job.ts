import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { EditorLanguage } from '../ui-text'
import { CleanupStopped } from './proof'
import { CLEANUP_STEPS, runCleanup, type CleanupProgress, type CleanupProposal, type Writer } from './run'
import { cleanupRunning, cleanupState, type CleanupJob } from './state'

export type { CleanupJob } from './state'
export { cleanupRunning } from './state'

function workRoot(): string {
  return path.resolve(process.env.CLEANUP_DIR ?? path.join(os.tmpdir(), 'draftpunk-cleanup'))
}

/** A work folder no job of this editor owns: left by a cleanup that ran or waited when the editor stopped. */
function leftBehind(): string | null {
  const root = workRoot()
  if (!fs.existsSync(root)) return null
  return fs.readdirSync(root).find((name) => fs.statSync(path.join(root, name)).isDirectory()) ?? null
}

export function cleanupJob(): CleanupJob | null {
  const current = cleanupState().job
  if (current) return current
  const left = leftBehind()
  if (!left) return null
  const at = new Date(fs.statSync(path.join(workRoot(), left)).mtimeMs).toISOString()
  return { id: left, status: 'lost', step: 'prepare', startedBy: '', startedAt: at, stepStartedAt: at }
}

/** Keep a job's step and count as the run reports them, and when its step began. */
export function follow(job: CleanupJob, progress: CleanupProgress, at = new Date().toISOString()): void {
  if (progress.step !== job.step || Boolean(progress.again) !== Boolean(job.again)) {
    // The pace of the photographs is what the later steps are reckoned from.
    if (job.step === 'photograph' && job.total) job.secondsPerPage = (Date.parse(at) - Date.parse(job.stepStartedAt)) / 1000 / job.total
    job.stepStartedAt = at
  } else if (progress.done === 0) job.stepStartedAt = at
  job.step = progress.step
  job.done = progress.done
  job.total = progress.total
  job.unit = progress.unit
  job.again = progress.again
}

/** Start a cleanup, or give the one that is running. */
export function startCleanup(root: string, startedBy: string, write?: Writer, language: EditorLanguage = 'de'): CleanupJob {
  const state = cleanupState()
  if (cleanupRunning() && state.job) return state.job
  forgetCleanup()
  const id = `${Date.now().toString(36)}`
  const workDir = path.join(workRoot(), id)
  const now = new Date().toISOString()
  const job: CleanupJob = { id, status: 'running', step: 'prepare', startedBy, startedAt: now, stepStartedAt: now, writes: Boolean(write) }
  state.job = job
  const abort = new AbortController()
  state.controller = abort
  // The run starts after this answer has gone out: copying and building the site hold the editor for a moment.
  void new Promise((started) => setTimeout(started, 0))
    .then(() => runCleanup(root, { workDir, write, language, signal: abort.signal, onProgress: (progress) => follow(job, progress) }))
    .then((proposal) => {
      job.proposal = proposal
      job.status = 'ready'
    })
    .catch((error: unknown) => {
      if (error instanceof CleanupStopped || abort.signal.aborted) {
        job.status = 'cancelled'
        fs.rmSync(workDir, { recursive: true, force: true })
      } else {
        job.status = 'failed'
        job.error = error instanceof Error ? error.message.split('\n')[0] : String(error)
      }
    })
    .finally(() => {
      job.endedAt = new Date().toISOString()
      if (state.controller === abort) state.controller = null
    })
  return job
}

/** Stop the cleanup that runs: it ends at the next page, throws its work away and writes nothing. */
export function cancelCleanup(): CleanupJob | null {
  const state = cleanupState()
  if (state.job?.status === 'running') {
    state.job.status = 'cancelling'
    state.controller?.abort()
  }
  return state.job
}

/** Throw the cleanup away, with its copy of the site. One that is running is stopped instead. */
export function forgetCleanup(): void {
  if (cleanupRunning()) {
    cancelCleanup()
    return
  }
  cleanupState().job = null
  fs.rmSync(workRoot(), { recursive: true, force: true })
}

/**
 * About how many seconds are left, reckoned from the pace so far: the pages of the step it is in, the proofs still to
 * come at the pace of the photographs, and a minute for the brief. Undefined where that cannot be told: before the
 * first pages are done, while pages are taken again or parts tried one by one, and while the brief is written.
 */
export function timeLeft(job: CleanupJob, now = Date.now()): number | undefined {
  if (job.status !== 'running' || job.again || job.unit !== 'pages' || !job.total) return undefined
  const done = job.done ?? 0
  if (done < 3) return undefined
  const perPage = (now - Date.parse(job.stepStartedAt)) / 1000 / done
  const pace = job.secondsPerPage ?? perPage
  const brief = job.writes ? 60 : 0
  const rest = (job.total - done) * perPage
  if (job.step === 'photograph') return Math.round(rest + 2 * job.total * pace + brief)
  if (job.step === 'compare') return Math.round(rest + job.total * pace + brief)
  if (job.step === 'final') return Math.round(rest + brief)
  return undefined
}

/** The time a cleanup of a site with this many pages takes, in minutes: schlor's 121 pages took 16 to 33. */
export function estimateMinutes(pages: number): { low: number; high: number } {
  const low = (pages * 8) / 60
  const high = (pages * 16) / 60
  if (high <= 10) return { low: Math.max(1, Math.round(low)), high: Math.max(2, Math.ceil(high)) }
  return { low: Math.max(5, Math.round(low / 5) * 5), high: Math.max(10, Math.round(high / 5) * 5) }
}

export type PublicJob = Omit<CleanupJob, 'proposal' | 'error'> & {
  /** Which of the steps it is in, from 1, and how many there are. */
  stepNumber: number
  steps: number
  /** About how many seconds are left, when that can be told. */
  left?: number
  /** Seconds since it started, or how long it took. */
  seconds: number
  /** Why it failed, for the details the person may open. */
  detail?: string
  proposal?: Omit<CleanupProposal, 'workDir'>
}

/** What the browser is sent: no folder names, the step as a number, and the times. Without the proposal for a look at the status. */
export function publicJob(job: CleanupJob | null, options: { withProposal?: boolean; now?: number } = {}): PublicJob | null {
  if (!job) return null
  const now = options.now ?? Date.now()
  const { proposal, error, ...rest } = job
  const end = job.endedAt ? Date.parse(job.endedAt) : now
  const shown: PublicJob = {
    ...rest,
    stepNumber: CLEANUP_STEPS.indexOf(job.step) + 1,
    steps: CLEANUP_STEPS.length,
    left: timeLeft(job, now),
    seconds: job.status === 'lost' ? 0 : Math.max(0, Math.round((end - Date.parse(job.startedAt)) / 1000)),
    detail: error,
  }
  if (proposal && options.withProposal !== false) {
    const { workDir: _workDir, ...visible } = proposal
    shown.proposal = visible
  }
  return shown
}

/** For tests: put a job in place, or none, without touching folders. */
export function resetCleanupForTests(job: CleanupJob | null = null): void {
  cleanupState().job = job
  cleanupState().controller = null
  cleanupState().replies.clear()
  cleanupState().stops.clear()
}
