import { uiText, type EditorLanguage } from '../ui-text'
import type { CleanupProgress, CleanupProposal, CleanupStep } from './run'

/**
 * The cleanup that is running or waiting to be reviewed. There is one per editor: it is started by a person, never on
 * a schedule, and it lives until it is written, thrown away, or the editor restarts. A restart loses it; the work
 * folder it leaves behind says so, until the person starts again.
 */
export type CleanupJob = {
  id: string
  /** cancelling: asked to stop, still ending what it was doing. lost: the editor restarted while it ran or waited. */
  status: 'running' | 'cancelling' | 'cancelled' | 'ready' | 'failed' | 'lost'
  step: CleanupStep
  done?: number
  total?: number
  unit?: CleanupProgress['unit']
  again?: boolean
  startedBy: string
  startedAt: string
  /** When the step it is in began, for the time left. */
  stepStartedAt: string
  /** When it ended, ready, failed or stopped. */
  endedAt?: string
  /** Seconds a page took to photograph in both widths: what the time left is reckoned from. */
  secondsPerPage?: number
  /** Whether a model writes the brief at the end. */
  writes?: boolean
  proposal?: CleanupProposal
  error?: string
}

type State = { job: CleanupJob | null; controller: AbortController | null }

// Kept on globalThis: the cleanup's route, the chat and the other routes that write the draft are separate route
// bundles of one server. This module stays small, so that those routes can ask without loading the cleanup.
const KEY = Symbol.for('draftpunk.cleanup')
const store = globalThis as unknown as { [KEY]?: State }

export function cleanupState(): State {
  store[KEY] ??= { job: null, controller: null }
  return store[KEY]
}

/** While a cleanup runs, nothing else may change the draft: its change is written only onto the draft it started from. */
export function cleanupRunning(): boolean {
  const status = cleanupState().job?.status
  return status === 'running' || status === 'cancelling'
}

/** The language a request is answered in when it does not say: the browser's first, German unless it is English. */
export function requestLanguage(request: Request): EditorLanguage {
  return /^\s*en\b/i.test(request.headers.get('accept-language') ?? '') ? 'en' : 'de'
}

/** The answer of a route that would change the draft while a cleanup runs, or null when it may go on. */
export function cleanupRefusal(language: EditorLanguage = 'de'): Response | null {
  if (!cleanupRunning()) return null
  return Response.json({ error: uiText(language, 'cleanup.editWaits') }, { status: 409 })
}
