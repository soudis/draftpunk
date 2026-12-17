import { parseShotRequest, shootPoint } from '@/lib/point-shot'
import { sessionFromRequest } from '@/lib/session'
import { siteRoot } from '@/lib/site'

export const runtime = 'nodejs'

/** The picture of an element the person pointed at in the preview. Without a browser the answer has no picture. */
export async function POST(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  const shot = parseShotRequest(await request.json().catch(() => null))
  if (!shot) return Response.json({ error: 'That is not an element of the preview.' }, { status: 400 })
  try {
    return Response.json({ picture: await shootPoint(siteRoot(), shot) })
  } catch (error) {
    console.error('Could not take the picture of a pointed element', error)
    return Response.json({ picture: null })
  }
}
