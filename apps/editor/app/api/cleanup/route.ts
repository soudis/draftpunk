import fs from 'node:fs'
import { generate } from '@schlor/generator'
import { applyCleanup, discardUnusedPictures } from '@/lib/cleanup/apply'
import { cancelCleanup, cleanupJob, estimateMinutes, forgetCleanup, publicJob, startCleanup } from '@/lib/cleanup/job'
import { sitePages } from '@/lib/cleanup/proof'
import { replyRunning } from '@/lib/cleanup/state'
import { cleanupWriter } from '@/lib/cleanup/writer'
import { worktreeClean } from '@/lib/git'
import { currentModelSettings } from '@/lib/model-settings'
import { sessionFromRequest } from '@/lib/session'
import { previewDir, siteRoot } from '@/lib/site'
import { parseEditorLanguage, uiText, type EditorLanguage, type TextKey } from '@/lib/ui-text'

export const runtime = 'nodejs'

/** How many pages the draft has as it is built now, for the time a cleanup takes. */
function draftPages(): number {
  const dist = previewDir(siteRoot())
  return fs.existsSync(dist) ? sitePages(dist).length : 0
}

function refusal(language: EditorLanguage, key: TextKey, status = 400, detail?: string) {
  return Response.json({ error: uiText(language, key), detail }, { status })
}

/**
 * The cleanup that is running or waiting to be reviewed, or null, and how long one would take. `?status` leaves the
 * proposal out: the top bar asks often while one runs.
 */
export async function GET(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  const url = new URL(request.url)
  const current = cleanupJob()
  const job = publicJob(current, { withProposal: !url.searchParams.has('status') })
  // A stopped, failed or lost run leaves the start open again, so the estimate is sent with it.
  const startable = !current || ['cancelled', 'failed', 'lost'].includes(current.status)
  if (url.searchParams.has('status') || !startable) return Response.json({ job })
  const pages = draftPages()
  return Response.json({ job, estimate: pages > 0 ? { pages, ...estimateMinutes(pages) } : null })
}

/** Start the cleanup, stop it, write what it proposes as one change, throw it away, or discard pictures it listed. */
export async function POST(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  let body: { action?: unknown; files?: unknown; language?: unknown }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return refusal('de', 'cleanup.error.unknown')
  }
  const language = parseEditorLanguage(typeof body.language === 'string' ? body.language : null)
  const root = siteRoot()
  const author = { name: session.name, email: session.email }
  try {
    // A reply that is still writing would leave the cleanup a half-written draft, and its commit would void the run.
    if (body.action === 'start' && !cleanupJob()) {
      if (replyRunning()) return refusal(language, 'cleanup.error.busy', 409)
      if (!worktreeClean(root)) return refusal(language, 'cleanup.error.unsaved', 409)
    }
    if (body.action === 'start') return Response.json({ job: publicJob(startCleanup(root, session.name, cleanupWriter(currentModelSettings()), language)) })
    if (body.action === 'cancel') return Response.json({ job: publicJob(cancelCleanup()) })
    if (body.action === 'forget') {
      forgetCleanup()
      return Response.json({ job: publicJob(cleanupJob()) })
    }
    if (body.action === 'apply') {
      const job = cleanupJob()
      if (!job?.proposal) return refusal(language, 'cleanup.error.noProposal')
      const result = applyCleanup(root, job.proposal, author, language)
      if (!result.ok) return refusal(language, result.error, 400, result.detail)
      // The change is saved: from here on the cleanup is done, even when the build of the draft fails.
      forgetCleanup()
      try {
        generate(root)
      } catch (error) {
        return Response.json({ ok: true, revision: result.revision, warning: uiText(language, 'cleanup.warning.build'), detail: error instanceof Error ? error.message.split('\n')[0] : undefined })
      }
      return Response.json({ ok: true, revision: result.revision })
    }
    if (body.action === 'discard') {
      const files = Array.isArray(body.files) ? body.files.filter((file): file is string => typeof file === 'string') : []
      const result = discardUnusedPictures(root, files, author, language)
      if (!result.ok) return refusal(language, result.error, 400, result.detail)
      generate(root)
      const job = cleanupJob()
      if (job?.proposal) job.proposal.pictures = job.proposal.pictures.filter((picture) => !result.discarded?.includes(picture.file))
      return Response.json({ ok: true, revision: result.revision, discarded: result.discarded })
    }
    return refusal(language, 'cleanup.error.unknown')
  } catch (error) {
    return refusal(language, 'cleanup.error.failed', 400, error instanceof Error ? error.message.split('\n')[0] : undefined)
  }
}
