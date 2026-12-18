import { askToStop } from '@/lib/cleanup/state'
import { sessionFromRequest } from '@/lib/session'
import { chatFor } from '@/lib/sessions'

export const runtime = 'nodejs'

/** The person stops the running turn of one of their chats: it ends after the step it is on, and what it saved stays. */
export async function POST(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  const body = (await request.json().catch(() => null)) as { sessionId?: unknown } | null
  const chat = typeof body?.sessionId === 'string' ? body.sessionId : ''
  if (!chat || !chatFor(session.sub, chat)) return Response.json({ error: 'Chat not found' }, { status: 404 })
  askToStop(chat)
  return Response.json({ ok: true })
}
