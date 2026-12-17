import { describeStatus } from '@/lib/describe-queue'
import { sessionFromRequest } from '@/lib/session'
import { siteRoot } from '@/lib/site'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** How far the background description of new pictures is, for the note in the top bar. */
export async function GET(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  return Response.json(describeStatus(siteRoot()))
}
