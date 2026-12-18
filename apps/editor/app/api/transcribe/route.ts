import { currentModelSettings } from '@/lib/model-settings'
import { sessionFromRequest } from '@/lib/session'
import { handleTranscribe, transcribeStatus } from '@/lib/transcribe'

export const runtime = 'nodejs'

export async function GET(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  return transcribeStatus(currentModelSettings())
}

export async function POST(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  return handleTranscribe(request, currentModelSettings())
}
