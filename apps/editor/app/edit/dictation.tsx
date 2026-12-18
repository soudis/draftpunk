'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import { uiText, type EditorLanguage, type TextKey } from '@/lib/ui-text'
import { MAX_RECORDING_SECONDS, prepareRecording } from '@/lib/wav'
import { browserCanRecord, type Recorder, startRecorder } from './recorder'

// Dictation into the composer: the browser records plain samples (MediaRecorder gives webm or mp4, which speech to
// text does not take), makes a 16 kHz WAV, and /api/transcribe turns it into words. The words go into the field at
// the cursor; the person reads them and sends. Nothing is ever sent by itself.

const PROBLEM_TEXT: Record<string, TextKey> = {
  'too-large': 'dictation.tooLarge',
  empty: 'dictation.empty',
  busy: 'dictation.busy',
}

/** Puts words into the field at the cursor, with a space on either side when needed, and lets the field grow. */
function insertWords(field: HTMLTextAreaElement, words: string) {
  const start = field.selectionStart ?? field.value.length
  const end = field.selectionEnd ?? field.value.length
  const before = field.value.slice(0, start)
  const after = field.value.slice(end)
  const lead = before.length > 0 && !/\s$/.test(before) ? ' ' : ''
  const trail = after.length > 0 && !/^\s/.test(after) ? ' ' : ''
  field.value = `${before}${lead}${words}${trail}${after}`
  const cursor = before.length + lead.length + words.length
  field.focus()
  field.setSelectionRange(cursor, cursor)
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

function clock(seconds: number): string {
  const whole = Math.floor(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

export function Dictation({ language, draftRef, recheck }: { language: EditorLanguage; draftRef: RefObject<HTMLTextAreaElement | null>; recheck?: unknown }) {
  const [available, setAvailable] = useState(false)
  const [state, setState] = useState<'idle' | 'starting' | 'recording' | 'sending'>('idle')
  const [seconds, setSeconds] = useState(0)
  const [note, setNote] = useState<{ key: TextKey; bad: boolean } | null>(null)
  const recorderRef = useRef<Recorder | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const t = (key: TextKey) => uiText(language, key)

  useEffect(() => {
    if (!browserCanRecord()) return
    let live = true
    void fetch('/api/transcribe')
      .then((response) => (response.ok ? response.json() : { available: false }))
      .then((data: { available?: boolean }) => {
        if (live) setAvailable(data.available === true)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [recheck])

  // Leaving the chat stops the microphone, also one that opens after the chat is gone.
  const mountedRef = useRef(true)
  useEffect(
    () => () => {
      mountedRef.current = false
      finishRecording()
    },
    [],
  )

  function finishRecording() {
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = null
    const recorder = recorderRef.current
    recorderRef.current = null
    return recorder?.stop() ?? null
  }

  async function start() {
    setNote(null)
    setState('starting')
    try {
      const recorder = await startRecorder()
      if (!mountedRef.current) {
        recorder.stop()
        return
      }
      recorderRef.current = recorder
    } catch (error) {
      const name = error instanceof DOMException ? error.name : ''
      setNote({ key: name === 'NotAllowedError' || name === 'SecurityError' ? 'dictation.denied' : name === 'NotFoundError' ? 'dictation.noMic' : 'dictation.failed', bad: true })
      setState('idle')
      return
    }
    const began = performance.now()
    setSeconds(0)
    setState('recording')
    timerRef.current = setInterval(() => {
      const elapsed = (performance.now() - began) / 1000
      setSeconds(elapsed)
      if (elapsed >= MAX_RECORDING_SECONDS) void stop(true)
    }, 250)
  }

  function cancel() {
    finishRecording()
    setState('idle')
    setNote(null)
  }

  async function stop(atLimit = false) {
    const recorded = finishRecording()
    if (!recorded) return
    const prepared = prepareRecording(recorded.chunks, recorded.rate)
    if ('problem' in prepared) {
      setState('idle')
      setNote({ key: 'dictation.empty', bad: true })
      return
    }
    setState('sending')
    setNote(atLimit ? { key: 'dictation.limit', bad: false } : null)
    try {
      const response = await fetch('/api/transcribe', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: new Blob([prepared.wav as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }) })
      const data = (await response.json().catch(() => ({}))) as { text?: string; error?: string }
      if (!response.ok || !data.text) {
        // The chat model changed to one without speech to text since the button was shown.
        if (data.error === 'unavailable') setAvailable(false)
        setNote({ key: PROBLEM_TEXT[data.error ?? ''] ?? 'dictation.failed', bad: true })
        return
      }
      const field = draftRef.current
      if (field) insertWords(field, data.text)
    } catch {
      setNote({ key: 'dictation.failed', bad: true })
    } finally {
      setState('idle')
    }
  }

  if (!available) return null
  // The microphone sits among the buttons; while it records, and for its notes, a bar of its own sits above them.
  return (
    <>
      <button
        type="button"
        className="dictation-mic"
        aria-label={t('dictation.start')}
        title={t('dictation.help')}
        disabled={state !== 'idle'}
        aria-pressed={state === 'recording'}
        onClick={() => void start()}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
        </svg>
      </button>
      {(state === 'recording' || state === 'sending' || note) && (
        <div className="dictation-bar">
          {state === 'recording' && (
            <>
              <span className="dictation-time" role="timer" aria-label={t('dictation.recording')}>
                <span className="dictation-dot" aria-hidden="true" />
                {clock(seconds)} / {clock(MAX_RECORDING_SECONDS)}
              </span>
              <button type="button" className="dictation-stop" onClick={() => void stop()}>
                {t('dictation.stop')}
              </button>
              <button type="button" className="dictation-cancel" onClick={cancel}>
                {t('dictation.cancel')}
              </button>
            </>
          )}
          {state === 'sending' && (
            <span className="dictation-sending" role="status">
              {t('dictation.sending')}
            </span>
          )}
          {note && (
            <span className={note.bad ? 'dictation-note bad' : 'dictation-note'} role={note.bad ? 'alert' : 'status'}>
              {t(note.key)}
            </span>
          )}
        </div>
      )}
    </>
  )
}
