'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { PublicJob } from '@/lib/cleanup/job'
import type { CleanupLine, ProofNote } from '@/lib/cleanup/run'
import { uiText, type EditorLanguage, type TextKey } from '@/lib/ui-text'

/** What the browser gets of a job: its step and times, and once it is ready, the proposal. */
export type Job = PublicJob

type Estimate = { pages: number; low: number; high: number } | null

function size(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`
}

/** A span of time as the person reads it: whole minutes, or under one. */
export function duration(language: EditorLanguage, seconds: number): string {
  const minutes = Math.round(seconds / 60)
  return minutes < 1 ? uiText(language, 'cleanup.underMinute') : uiText(language, 'cleanup.minutes', { count: minutes })
}

/** Where a proof saw a change, as a sentence: the page, the width and state, and what differs. */
export function noteText(language: EditorLanguage, note: ProofNote): string {
  const t = (key: TextKey, values?: Record<string, string | number>) => uiText(language, key, values)
  const state = !note.state || note.state === 'page' ? '' : note.state === 'top' ? t('cleanup.state.top') : note.state.startsWith('scroll-') ? t('cleanup.state.scroll') : t('cleanup.state.hover')
  const where = [note.width ? t(note.width === 'phone' ? 'cleanup.width.phone' : 'cleanup.width.desktop') : '', state].filter(Boolean).join(' ')
  const text = note.failed
    ? t('cleanup.note.failed', { page: note.page, where })
    : note.heights
      ? t('cleanup.note.height', { page: note.page, where, before: note.heights[0], after: note.heights[1] })
      : t('cleanup.note.pixels', { page: note.page, where, pixels: note.pixels ?? 0 })
  const plain = text.replace(/ {2,}/g, ' ').replace(/ :/, ':')
  return note.more ? t('cleanup.note.more', { text: plain, count: note.more }) : plain
}

/** A sentence of the proposal; an item of a part that was left out follows its name. */
export function lineText(language: EditorLanguage, line: CleanupLine): string {
  const text = uiText(language, line.key, line.values)
  const item = line.values?.item
  return item === undefined ? text : `${text}: ${item}`
}

/**
 * Whether a cleanup runs, for the top bar and the chat: asked when the editor opens, on focus, every five seconds while
 * one runs and every half minute otherwise, so a cleanup started in another window is seen too. A run that was going
 * and is gone without an end was lost with a restart of the editor.
 */
export function useCleanupStatus() {
  const [job, setJob] = useState<Job | null | undefined>(undefined)
  const [lost, setLost] = useState(false)
  const running = useRef(false)
  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/cleanup?status', { cache: 'no-store' })
      if (!response.ok) return
      const data = (await response.json()) as { job?: Job | null }
      const next = data.job ?? null
      if (running.current && (!next || next.status === 'lost')) setLost(true)
      if (next?.status === 'running' || next?.status === 'cancelling') setLost(false)
      running.current = next?.status === 'running' || next?.status === 'cancelling'
      setJob(next)
    } catch {
      // A failed look waits for the next one.
    }
  }, [])
  const active = job?.status === 'running' || job?.status === 'cancelling'
  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), active ? 5000 : 30000)
    const again = () => void refresh()
    window.addEventListener('focus', again)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', again)
    }
  }, [active, refresh])
  return { job, running: active, lost: lost || job?.status === 'lost', refresh, setJob }
}

export type CleanupStatus = ReturnType<typeof useCleanupStatus>

/**
 * Aufräumen: the person starts the cleanup, watches it, reads what it proposes in sentences, and writes it as one
 * change or throws it away. The window can be closed while it runs: the run goes on and the top bar shows it. Unused
 * pictures are listed apart, and discarding them needs a confirmation of its own.
 */
export function CleanupDialog({ language, status, onClose, onChanged }: { language: EditorLanguage; status: CleanupStatus; onClose: () => void; onChanged: (notice: string) => void }) {
  const t = (key: TextKey, values?: Record<string, string | number>) => uiText(language, key, values)
  const [job, setJob] = useState<Job | null | undefined>(undefined)
  const [estimate, setEstimate] = useState<Estimate>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const { refresh: refreshStatus } = status

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/cleanup', { cache: 'no-store' })
      const data = (await response.json()) as { job?: Job | null; estimate?: Estimate; error?: string }
      if (data.error) setError(data.error)
      else {
        setJob(data.job ?? null)
        setEstimate(data.estimate ?? null)
      }
    } catch {
      setError(uiText(language, 'cleanup.fallback'))
    }
  }, [language])

  useEffect(() => {
    void load()
  }, [load])

  const running = job?.status === 'running' || job?.status === 'cancelling'
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => void load(), 2000)
    return () => window.clearInterval(timer)
  }, [running, load])

  // The bar learns of every change the window sees, so both say the same.
  useEffect(() => {
    if (job !== undefined) void refreshStatus()
  }, [job?.status, refreshStatus])

  useEffect(() => {
    if (job?.status === 'ready') setChosen(new Set(job.proposal?.pictures.map((picture) => picture.file) ?? []))
  }, [job?.status, job?.proposal])

  async function act(body: Record<string, unknown>): Promise<{ ok?: boolean; job?: Job | null; error?: string; warning?: string; discarded?: string[] } | null> {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/cleanup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, language }) })
      const data = (await response.json().catch(() => ({}))) as { ok?: boolean; job?: Job | null; error?: string; warning?: string; discarded?: string[] }
      if (!response.ok || data.error) {
        setError(data.error ?? t('cleanup.fallback'))
        return null
      }
      return data
    } catch {
      setError(t('cleanup.fallback'))
      return null
    } finally {
      setBusy(false)
    }
  }

  async function start() {
    const data = await act({ action: 'start' })
    if (data) setJob(data.job ?? null)
  }

  async function cancel() {
    if (!window.confirm(t('cleanup.cancelConfirm'))) return
    const data = await act({ action: 'cancel' })
    if (data) setJob(data.job ?? null)
  }

  async function apply() {
    const data = await act({ action: 'apply' })
    if (!data) return
    onChanged(data.warning ?? t('cleanup.applied'))
    await refreshStatus()
    onClose()
  }

  async function forget() {
    const data = await act({ action: 'forget' })
    if (!data) return
    setJob(null)
    await refreshStatus()
    onClose()
  }

  async function discard() {
    const files = [...chosen]
    if (files.length === 0 || !window.confirm(files.length === 1 ? t('cleanup.discardConfirmOne') : t('cleanup.discardConfirm', { count: files.length }))) return
    const data = await act({ action: 'discard', files })
    if (!data) return
    const count = data.discarded?.length ?? files.length
    onChanged(count === 1 ? t('cleanup.discardedOne') : t('cleanup.discarded', { count }))
    await load()
  }

  const proposal = job?.status === 'ready' ? job.proposal : undefined
  const pictureBytes = proposal?.pictures.reduce((sum, picture) => sum + picture.bytes, 0) ?? 0
  const lost = job?.status === 'lost' || (status.lost && !job)
  const canStart = job === null || job?.status === 'cancelled' || job?.status === 'lost'

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal cleanup" role="dialog" aria-modal="true" aria-label={t('cleanup.title')} onClick={(event) => event.stopPropagation()}>
        <h2>{t('cleanup.title')}</h2>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {canStart && (
          <>
            {job?.status === 'cancelled' && <p className="notice">{t('cleanup.cancelled')}</p>}
            {lost && <p className="notice">{t('cleanup.lost')}</p>}
            <p>{t('cleanup.intro')}</p>
            <p>
              <strong>{estimate ? t('cleanup.duration', { pages: estimate.pages, low: estimate.low, high: estimate.high }) : t('cleanup.durationUnknown')}</strong> {t('cleanup.closeHint')}
            </p>
            <div className="modal-actions">
              <button type="button" onClick={onClose}>
                {t('modal.cancel')}
              </button>
              <button className="primary" type="button" disabled={busy} onClick={() => void start()}>
                {t('cleanup.start')}
              </button>
            </div>
          </>
        )}
        {running && job && (
          <>
            <div className="cleanup-progress" aria-live="polite">
              <p>
                <strong>{t('cleanup.step', { number: job.stepNumber, steps: job.steps, name: t(`cleanup.step.${job.step}` as TextKey) })}</strong>
              </p>
              {job.status === 'cancelling' ? (
                <p>{t('cleanup.cancelling')}</p>
              ) : (
                job.total !== undefined && (
                  <p>
                    {job.again
                      ? t('cleanup.count.again', { done: job.done ?? 0, total: job.total })
                      : t(job.unit === 'parts' ? 'cleanup.count.parts' : 'cleanup.count.pages', { done: job.unit === 'parts' ? (job.done ?? 0) + 1 : (job.done ?? 0), total: job.total })}
                  </p>
                )
              )}
              {job.total !== undefined && job.unit === 'pages' && !job.again && <progress max={job.total} value={job.done ?? 0} />}
              <p className="cleanup-time">
                {t('cleanup.elapsed', { time: duration(language, job.seconds) })}
                {job.left !== undefined ? ` · ${t('cleanup.left', { time: duration(language, job.left) })}` : ''}
              </p>
            </div>
            <p className="cleanup-hint">{t('cleanup.closeHint')}</p>
            <div className="modal-actions">
              <button type="button" className="danger" disabled={busy || job.status === 'cancelling'} onClick={() => void cancel()}>
                {t('cleanup.cancel')}
              </button>
              <button className="primary" type="button" onClick={onClose}>
                {t('cleanup.hide')}
              </button>
            </div>
          </>
        )}
        {job?.status === 'failed' && (
          <>
            <p className="error">{t('cleanup.failed')}</p>
            {job.detail && (
              <details>
                <summary>{t('cleanup.details')}</summary>
                <p className="cleanup-detail">{job.detail}</p>
              </details>
            )}
            <div className="modal-actions">
              <button type="button" onClick={() => void forget()}>
                {t('cleanup.forget')}
              </button>
              <button className="primary" type="button" disabled={busy} onClick={() => void start()}>
                {t('cleanup.again')}
              </button>
            </div>
          </>
        )}
        {proposal && job && (
          <div className="cleanup-proposal">
            <p className="cleanup-time">{t('cleanup.took', { time: duration(language, job.seconds) })}</p>
            {proposal.stylesheet.after !== proposal.stylesheet.before && (
              <p>
                <strong>{t('cleanup.size', { before: size(proposal.stylesheet.before), after: size(proposal.stylesheet.after) })}</strong>
              </p>
            )}
            <p>{t('cleanup.proof', { same: proposal.proof.same, pages: proposal.proof.pages })}</p>
            {proposal.proof.noisy.length > 0 && <p>{t('cleanup.noise', { count: proposal.proof.noisy.length, pages: proposal.proof.noisy.map((item) => item.page).join(', ') })}</p>}
            {(proposal.proof.faint?.length ?? 0) > 0 && <p>{t('cleanup.faint', { count: proposal.proof.faint.length, pages: proposal.proof.faint.map((item) => item.page).join(', ') })}</p>}
            {(proposal.proof.unknown.length > 0 || proposal.proof.differs.length > 0) && (
              <section>
                <h3>{t('cleanup.changes')}</h3>
                <ul className="publish-list">
                  {[...proposal.proof.differs, ...proposal.proof.unknown].map((note, index) => (
                    <li key={`${note.page}-${index}`}>{noteText(language, note)}</li>
                  ))}
                </ul>
              </section>
            )}
            {proposal.parts.length === 0 && !proposal.brief.after && <p>{t('cleanup.nothing')}</p>}
            {proposal.parts.map((part) => (
              <section key={part.title}>
                <h3>{t(part.title)}</h3>
                <ul className="publish-list">
                  {part.lines.map((line, index) => (
                    <li key={`${line.key}-${index}`}>{lineText(language, line)}</li>
                  ))}
                </ul>
              </section>
            ))}
            {proposal.leftOut.length > 0 && (
              <section>
                <h3>{t('cleanup.leftOut')}</h3>
                <ul className="publish-list">
                  {proposal.leftOut.map((item, index) => (
                    <li key={`${item.what.key}-${index}`}>
                      {lineText(language, item.what)} – {noteText(language, item.why)}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <details>
              <summary>
                {t('cleanup.brief')} ({size(new TextEncoder().encode(proposal.brief.before).length)}
                {proposal.brief.after ? ` → ${size(new TextEncoder().encode(proposal.brief.after).length)}` : ''})
              </summary>
              {proposal.brief.note && <p>{t(proposal.brief.note)}</p>}
              {proposal.brief.after && <pre className="cleanup-brief">{proposal.brief.after}</pre>}
            </details>
            {proposal.rules.length > 0 && (
              <section>
                <h3>{t('cleanup.rules')}</h3>
                <ul className="publish-list">
                  {proposal.rules.map((item, index) => (
                    <li key={`${item.rule}-${index}`}>
                      „{item.rule}“: {item.why ?? (item.lines ?? []).map((line) => lineText(language, line)).join(' ')}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {proposal.pictures.length > 0 && (
              <section className="cleanup-pictures">
                <h3>{t('cleanup.pictures', { count: proposal.pictures.length, size: size(pictureBytes) })}</h3>
                <p>{t('cleanup.picturesNote')}</p>
                <ul>
                  {proposal.pictures.map((picture) => (
                    <li key={picture.file}>
                      <label>
                        <input
                          type="checkbox"
                          checked={chosen.has(picture.file)}
                          onChange={(event) => {
                            const next = new Set(chosen)
                            if (event.target.checked) next.add(picture.file)
                            else next.delete(picture.file)
                            setChosen(next)
                          }}
                        />
                        <img src={`/api/pictures/raw?file=${encodeURIComponent(picture.file)}&w=480`} alt="" loading="lazy" />
                        <span>
                          {picture.file} · {size(picture.bytes)}
                          {picture.description && <small>{picture.description}</small>}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
                <div className="modal-actions">
                  <button className="danger" type="button" disabled={busy || chosen.size === 0} onClick={() => void discard()}>
                    {t('cleanup.discard')}
                  </button>
                </div>
              </section>
            )}
            <div className="modal-actions">
              <button type="button" disabled={busy} onClick={() => void forget()}>
                {t('cleanup.forget')}
              </button>
              {proposal.files.length > 0 && (
                <button className="primary" type="button" disabled={busy} onClick={() => void apply()}>
                  {t('cleanup.apply')}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
