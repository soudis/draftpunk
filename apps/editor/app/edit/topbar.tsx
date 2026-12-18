'use client'

import { useEffect, useRef, useState } from 'react'
import { uiText, type EditorLanguage } from '@/lib/ui-text'
import { duration, type Job } from './cleanup'
import { PunkBrand } from './punk-mark'

/** Closes on a click outside and on Escape. */
function usePopover() {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return { open, setOpen, rootRef }
}

export function TopBar({
  language,
  siteName,
  changes,
  publishBusy,
  onPublish,
  onRevert,
  onSettings,
  onTips,
  onCleanup,
  cleanup,
  accountName,
  accountPicture,
}: {
  language: EditorLanguage
  siteName: string
  /** How many unpublished changes the draft has, or null while that is not known. */
  changes: number | null
  publishBusy: boolean
  onPublish: () => void
  onRevert: () => void
  onSettings: () => void
  onTips: () => void
  onCleanup?: () => void
  /** The cleanup, while it runs or waits to be looked at: shown in the bar, a click opens it. */
  cleanup?: Job | null
  accountName: string
  accountPicture?: string
}) {
  const t = (key: Parameters<typeof uiText>[1], values?: Record<string, string | number>) => uiText(language, key, values)
  const more = usePopover()
  const countText = changes === null ? '' : changes === 0 ? t('bar.noChanges') : changes === 1 ? t('bar.changesOne') : t('bar.changesMany', { count: changes })
  return (
    <header className="topbar">
      <PunkBrand />
      <span className="brand-sep" aria-hidden="true">/</span>
      <h1 className="site-name">{siteName}</h1>
      <div className="topbar-end">
        {cleanup && onCleanup && <CleanupNote language={language} job={cleanup} onOpen={onCleanup} />}
        <DescribingNote language={language} />
        <span className="change-count" aria-live="polite">{countText}</span>
        <button className="publish" type="button" disabled={publishBusy} onClick={onPublish}>
          {t('bar.publish')}
          {changes !== null && changes > 0 && <span className="badge">{changes}</span>}
        </button>
        <div className="menu" ref={more.rootRef}>
          <button type="button" className="icon-button" aria-haspopup="menu" aria-expanded={more.open} aria-label={t('bar.more')} title={t('bar.more')} onClick={() => more.setOpen((value) => !value)}>
            ⋯
          </button>
          {more.open && (
            <div className="menu-list" role="menu">
              <button type="button" role="menuitem" onClick={() => { more.setOpen(false); onTips() }}>{t('tips.button')}</button>
              <button type="button" role="menuitem" onClick={() => { more.setOpen(false); onSettings() }}>{t('bar.settings')}</button>
              {onCleanup && <button type="button" role="menuitem" onClick={() => { more.setOpen(false); onCleanup() }}>{t('cleanup.button')}</button>}
              <button type="button" role="menuitem" className="danger" onClick={() => { more.setOpen(false); onRevert() }}>{t('bar.revert')}</button>
            </div>
          )}
        </div>
        <AccountMenu language={language} name={accountName} picture={accountPicture} />
      </div>
    </header>
  )
}

/** The cleanup in the bar: that it runs and for how long, or that it is done and waits to be looked at. */
function CleanupNote({ language, job, onOpen }: { language: EditorLanguage; job: Job; onOpen: () => void }) {
  const running = job.status === 'running' || job.status === 'cancelling'
  const text = running
    ? uiText(language, 'cleanup.bar.running', { time: duration(language, job.seconds) })
    : job.status === 'ready'
      ? uiText(language, 'cleanup.bar.ready')
      : job.status === 'failed'
        ? uiText(language, 'cleanup.bar.failed')
        : null
  if (!text) return null
  return (
    <button type="button" className="cleanup-note" data-state={running ? 'running' : job.status} role="status" title={uiText(language, 'cleanup.bar.hint')} onClick={onOpen}>
      {text}
    </button>
  )
}

type Describing = { running: boolean; described: number; total: number }

/** Shown while new pictures are described in the background, so the person knows it runs; it never holds up the chat. */
function DescribingNote({ language }: { language: EditorLanguage }) {
  const [status, setStatus] = useState<Describing | null>(null)
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = async () => {
      let running = false
      try {
        const response = await fetch('/api/pictures/describing', { cache: 'no-store' })
        if (response.ok) {
          const next = (await response.json()) as Describing
          running = next.running
          if (!stopped) setStatus(next)
        }
      } catch {
        // The note is a courtesy: a failed look waits for the next one.
      }
      // Often while it runs, rarely while nothing does.
      if (!stopped) timer = setTimeout(look, running ? 4000 : 20000)
    }
    void look()
    const again = () => {
      if (timer) clearTimeout(timer)
      void look()
    }
    window.addEventListener('focus', again)
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
      window.removeEventListener('focus', again)
    }
  }, [])
  if (!status?.running || status.total === 0) return null
  return (
    <span className="describing-note" role="status" title={uiText(language, 'bar.describingHint')}>
      {uiText(language, 'bar.describing', { done: status.described, total: status.total })}
    </span>
  )
}

function AccountMenu({ language, name, picture }: { language: EditorLanguage; name: string; picture?: string }) {
  const account = usePopover()
  const [broken, setBroken] = useState(false)
  const initial = name.trim().charAt(0).toUpperCase() || 'E'
  return (
    <div className="menu account" ref={account.rootRef}>
      <button type="button" className="avatar" aria-expanded={account.open} aria-haspopup="menu" aria-label={uiText(language, 'bar.account')} onClick={() => account.setOpen((value) => !value)}>
        {picture && !broken ? <img src={picture} alt="" onError={() => setBroken(true)} /> : <span>{initial}</span>}
      </button>
      {account.open && (
        <div className="menu-list" role="menu">
          <p className="menu-name">{name}</p>
          <a role="menuitem" href="/auth/logout">{uiText(language, 'bar.logout')}</a>
        </div>
      )}
    </div>
  )
}
