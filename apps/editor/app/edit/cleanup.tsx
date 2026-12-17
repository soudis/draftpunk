'use client'

import { useCallback, useEffect, useState } from 'react'
import type { CleanupJob } from '@/lib/cleanup/job'
import { uiText, type EditorLanguage, type TextKey } from '@/lib/ui-text'

// What the browser gets of a job: the proposal without the folder it lives in.
type Job = Omit<CleanupJob, 'proposal'> & { proposal?: Omit<NonNullable<CleanupJob['proposal']>, 'workDir'> }

function size(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`
}

/**
 * Aufräumen: the person starts the cleanup, watches it, reads what it proposes in sentences, and writes it as one
 * change or throws it away. Unused pictures are listed apart, and discarding them needs a confirmation of its own.
 */
export function CleanupDialog({ language, onClose, onChanged }: { language: EditorLanguage; onClose: () => void; onChanged: (notice: string) => void }) {
  const t = (key: TextKey, values?: Record<string, string | number>) => uiText(language, key, values)
  const [job, setJob] = useState<Job | null | undefined>(undefined)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [chosen, setChosen] = useState<Set<string>>(new Set())

  const load = useCallback(async () => {
    const response = await fetch('/api/cleanup')
    const data = (await response.json()) as { job?: Job | null; error?: string }
    if (data.error) setError(data.error)
    else setJob(data.job ?? null)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (job?.status !== 'running') return
    const timer = window.setInterval(() => void load(), 2000)
    return () => window.clearInterval(timer)
  }, [job?.status, load])

  useEffect(() => {
    if (job?.status === 'ready') setChosen(new Set(job.proposal?.pictures.map((picture) => picture.file) ?? []))
  }, [job?.status, job?.proposal])

  async function act(body: Record<string, unknown>): Promise<{ ok?: boolean; job?: Job | null; error?: string; warning?: string; discarded?: string[] } | null> {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/cleanup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const data = (await response.json()) as { ok?: boolean; job?: Job | null; error?: string; discarded?: string[] }
      if (!response.ok || data.error) {
        setError(data.error ?? 'The cleanup failed.')
        return null
      }
      return data
    } finally {
      setBusy(false)
    }
  }

  async function start() {
    const data = await act({ action: 'start' })
    if (data) setJob(data.job ?? null)
  }

  async function apply() {
    const data = await act({ action: 'apply' })
    if (!data) return
    onChanged(data.warning ?? t('cleanup.applied'))
    onClose()
  }

  async function forget() {
    const data = await act({ action: 'forget' })
    if (!data) return
    setJob(null)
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

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal cleanup" role="dialog" aria-modal="true" aria-label={t('cleanup.title')} onClick={(event) => event.stopPropagation()}>
        <h2>{t('cleanup.title')}</h2>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {job === null && (
          <>
            <p>{t('cleanup.intro')}</p>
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
        {job?.status === 'running' && (
          <p className="cleanup-progress" aria-live="polite">
            {t('cleanup.running')} {t(`cleanup.phase.${job.phase}` as TextKey)}
            {job.total ? ` ${job.done ?? 0}/${job.total}` : ''}
          </p>
        )}
        {job?.status === 'failed' && (
          <>
            <p className="error">{job.error}</p>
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
        {proposal && (
          <div className="cleanup-proposal">
            <p>
              <strong>{t('cleanup.size', { before: size(proposal.stylesheet.before), after: size(proposal.stylesheet.after) })}</strong>
            </p>
            <p>{t('cleanup.proof', { same: proposal.proof.same + proposal.proof.noisy.length, pages: proposal.proof.pages })}</p>
            {proposal.parts.length === 0 && !proposal.brief.after && <p>{t('cleanup.nothing')}</p>}
            {proposal.parts.map((part) => (
              <section key={part.title}>
                <h3>{part.title}</h3>
                <ul className="publish-list">
                  {part.lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </section>
            ))}
            {proposal.leftOut.length > 0 && (
              <section>
                <h3>{t('cleanup.leftOut')}</h3>
                <ul className="publish-list">
                  {proposal.leftOut.map((item) => (
                    <li key={`${item.what}-${item.why}`}>
                      {item.what}: {item.why}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {(proposal.proof.noisy.length > 0 || proposal.proof.unknown.length > 0 || proposal.proof.differs.length > 0) && (
              <ul className="publish-list">
                {proposal.proof.noisy.map((item) => (
                  <li key={`noise-${item.page}`}>
                    {item.page}: {item.pixels} pixels inside photos differ, as two pictures of the page before the change differ by {item.noise}.
                  </li>
                ))}
                {proposal.proof.unknown.map((item) => (
                  <li key={`unknown-${item.page}`}>
                    {item.page} {item.reason}
                  </li>
                ))}
                {proposal.proof.differs.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            <details>
              <summary>
                {t('cleanup.brief')} ({size(new TextEncoder().encode(proposal.brief.before).length)}
                {proposal.brief.after ? ` → ${size(new TextEncoder().encode(proposal.brief.after).length)}` : ''})
              </summary>
              {proposal.brief.note && <p>{proposal.brief.note}</p>}
              {proposal.brief.after && <pre className="cleanup-brief">{proposal.brief.after}</pre>}
            </details>
            {proposal.rules.length > 0 && (
              <section>
                <h3>{t('cleanup.rules')}</h3>
                <ul className="publish-list">
                  {proposal.rules.map((item) => (
                    <li key={`${item.rule}-${item.why}`}>
                      „{item.rule}“: {item.why}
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
