import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runCleanup, type CleanupPhase, type CleanupProposal, type Writer } from './run'

/**
 * The cleanup that is running or waiting to be reviewed. There is one per editor: it is started by a person, never on
 * a schedule, and it lives until it is written, thrown away, or the editor restarts.
 */
export type CleanupJob = {
  id: string
  status: 'running' | 'ready' | 'failed'
  phase: CleanupPhase
  done?: number
  total?: number
  startedBy: string
  startedAt: string
  proposal?: CleanupProposal
  error?: string
}

let current: CleanupJob | null = null

function workRoot(): string {
  return path.resolve(process.env.CLEANUP_DIR ?? path.join(os.tmpdir(), 'draftpunk-cleanup'))
}

export function cleanupJob(): CleanupJob | null {
  return current
}

/** Start a cleanup, or give the one that is running. */
export function startCleanup(root: string, startedBy: string, write?: Writer): CleanupJob {
  if (current?.status === 'running') return current
  forgetCleanup()
  const id = `${Date.now().toString(36)}`
  const workDir = path.join(workRoot(), id)
  const job: CleanupJob = { id, status: 'running', phase: 'copying', startedBy, startedAt: new Date().toISOString() }
  current = job
  void runCleanup(root, {
    workDir,
    write,
    onProgress: (phase, done, total) => {
      job.phase = phase
      job.done = done
      job.total = total
    },
  })
    .then((proposal) => {
      job.proposal = proposal
      job.status = 'ready'
    })
    .catch((error: unknown) => {
      job.status = 'failed'
      job.error = error instanceof Error ? error.message.split('\n')[0] : 'The cleanup stopped.'
    })
  return job
}

/** Throw the cleanup away, with its copy of the site. One that is running cannot be stopped. */
export function forgetCleanup(): void {
  if (current?.status === 'running') return
  current = null
  fs.rmSync(workRoot(), { recursive: true, force: true })
}

/** What the browser is sent: no folder names. */
export function publicJob(job: CleanupJob | null): Omit<CleanupJob, 'proposal'> & { proposal?: Omit<CleanupProposal, 'workDir'> } | null {
  if (!job) return null
  if (!job.proposal) return job
  const { workDir: _workDir, ...proposal } = job.proposal
  return { ...job, proposal }
}
