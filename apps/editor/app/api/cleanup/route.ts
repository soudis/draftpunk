import { generate } from '@schlor/generator'
import { applyCleanup, discardUnusedPictures } from '@/lib/cleanup/apply'
import { cleanupJob, forgetCleanup, publicJob, startCleanup } from '@/lib/cleanup/job'
import { cleanupWriter } from '@/lib/cleanup/writer'
import { currentModelSettings } from '@/lib/model-settings'
import { sessionFromRequest } from '@/lib/session'
import { siteRoot } from '@/lib/site'

export const runtime = 'nodejs'

/** The cleanup that is running or waiting to be reviewed, or null. */
export async function GET(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  return Response.json({ job: publicJob(cleanupJob()) })
}

/** Start the cleanup, write what it proposes as one change, throw it away, or discard pictures it listed. */
export async function POST(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  let body: { action?: unknown; files?: unknown }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return Response.json({ error: 'Unknown cleanup action' }, { status: 400 })
  }
  const root = siteRoot()
  const author = { name: session.name, email: session.email }
  try {
    if (body.action === 'start') return Response.json({ job: publicJob(startCleanup(root, session.name, cleanupWriter(currentModelSettings()))) })
    if (body.action === 'forget') {
      forgetCleanup()
      return Response.json({ job: publicJob(cleanupJob()) })
    }
    if (body.action === 'apply') {
      const job = cleanupJob()
      if (!job?.proposal) return Response.json({ error: 'There is no cleanup to write.' }, { status: 400 })
      const result = applyCleanup(root, job.proposal, author)
      if (!result.ok) return Response.json({ error: result.error }, { status: 400 })
      // The change is saved: from here on the cleanup is done, even when the build of the draft fails.
      forgetCleanup()
      try {
        generate(root)
      } catch (error) {
        return Response.json({ ok: true, revision: result.revision, warning: `The cleanup is saved, but the draft could not be built: ${error instanceof Error ? error.message.split('\n')[0] : 'unknown error'}` })
      }
      return Response.json({ ok: true, revision: result.revision })
    }
    if (body.action === 'discard') {
      const files = Array.isArray(body.files) ? body.files.filter((file): file is string => typeof file === 'string') : []
      const result = discardUnusedPictures(root, files, author)
      if (!result.ok) return Response.json({ error: result.error }, { status: 400 })
      generate(root)
      const job = cleanupJob()
      if (job?.proposal) job.proposal.pictures = job.proposal.pictures.filter((picture) => !result.discarded?.includes(picture.file))
      return Response.json({ ok: true, revision: result.revision, discarded: result.discarded })
    }
    return Response.json({ error: 'Unknown cleanup action' }, { status: 400 })
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'The cleanup failed' }, { status: 400 })
  }
}
