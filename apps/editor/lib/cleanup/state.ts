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

/** replies: the chat turns writing the draft now, by when they started. stops: the chats whose person asked their turn to stop. */
type State = { job: CleanupJob | null; controller: AbortController | null; replies: Map<symbol, number>; stops: Set<string> }

// Kept on globalThis: the cleanup's route, the chat and the other routes that write the draft are separate route
// bundles of one server. This module stays small, so that those routes can ask without loading the cleanup.
const KEY = Symbol.for('draftpunk.cleanup')
const store = globalThis as unknown as { [KEY]?: State }

export function cleanupState(): State {
  store[KEY] ??= { job: null, controller: null, replies: new Map(), stops: new Set() }
  store[KEY].replies ??= new Map()
  store[KEY].stops ??= new Set()
  return store[KEY]
}

// A turn ends well within this; one that never said so (a crash mid-stream) stops counting after it.
const REPLY_HOLD_MS = 20 * 60_000

/** Mark a chat turn that may write the draft; the function it gives ends the mark, and calling it twice is harmless. */
export function replyStarted(): () => void {
  const mark = Symbol('reply')
  cleanupState().replies.set(mark, Date.now())
  return () => {
    cleanupState().replies.delete(mark)
  }
}

/** Whether a chat turn is writing the draft now: a cleanup started then would copy a half-written draft. */
export function replyRunning(): boolean {
  const replies = cleanupState().replies
  for (const [mark, since] of replies) if (Date.now() - since > REPLY_HOLD_MS) replies.delete(mark)
  return replies.size > 0
}

/** The person asks the running turn of a chat to stop: it ends after the step it is on, and what it saved stays. */
export function askToStop(chat: string): void {
  cleanupState().stops.add(chat)
}

/** Whether the person asked the turn of this chat to stop. */
export function stopAsked(chat: string): boolean {
  return cleanupState().stops.has(chat)
}

/** A turn of this chat starts or ends: an earlier ask to stop no longer counts. */
export function clearStop(chat: string): void {
  cleanupState().stops.delete(chat)
}

/**
 * The answer of a route that must not run while a chat turn writes the draft (publishing, a second turn, going back
 * in the history), or null when it may go on.
 */
export function replyRefusal(language: EditorLanguage = 'de'): Response | null {
  if (!replyRunning()) return null
  return Response.json({ error: uiText(language, 'reply.waits') }, { status: 409 })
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
