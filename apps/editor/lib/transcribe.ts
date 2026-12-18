import { MAX_RECORDING_SECONDS, readWavHeader } from './wav'

// Dictation: a recording from the composer goes to DeepSeek's speech to text with the chat model's key, and the
// words come back for the person to read and send. Only DeepSeek's own address has it; with another chat model the
// microphone is not shown.

/** The most speech to text takes in one request. */
export const ASR_MAX_BYTES = 8 * 1024 * 1024

const DEEPSEEK_HOST = 'api.deepseek.com'

type Settings = { baseURL: string; apiKey: string }

/** Why a recording did not become text; the composer says each in the person's language. */
export type TranscribeProblem = 'unavailable' | 'too-large' | 'bad-audio' | 'empty' | 'busy' | 'failed'

/** The address of speech to text for the chat model's address, or null when that service has none. */
export function asrAddress(baseURL: string): string | null {
  try {
    const url = new URL(baseURL.trim())
    return url.protocol === 'https:' && url.hostname === DEEPSEEK_HOST ? `${url.origin}/v1/tools/asr` : null
  } catch {
    return null
  }
}

/** Whether dictation can work: the chat model is DeepSeek and has a key. */
export function transcriptionAvailable(settings: Settings): boolean {
  return Boolean(settings.apiKey.trim()) && asrAddress(settings.baseURL) !== null
}

/** Sends a WAV to speech to text and returns its words. */
export async function transcribeAudio(
  wav: Uint8Array,
  settings: Settings,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; text: string; durationMs?: number } | { ok: false; problem: TranscribeProblem }> {
  const address = asrAddress(settings.baseURL)
  if (!address || !settings.apiKey.trim()) return { ok: false, problem: 'unavailable' }
  const form = new FormData()
  form.append('file', new Blob([wav as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }), 'dictation.wav')
  let response: Response
  try {
    response = await fetchImpl(address, {
      method: 'POST',
      headers: { authorization: `Bearer ${settings.apiKey.trim()}` },
      body: form,
      signal: AbortSignal.timeout(90_000),
    })
  } catch {
    return { ok: false, problem: 'failed' }
  }
  if (!response.ok) {
    if (response.status === 400) return { ok: false, problem: 'bad-audio' }
    if (response.status === 413) return { ok: false, problem: 'too-large' }
    if (response.status === 429 || response.status === 503) return { ok: false, problem: 'busy' }
    return { ok: false, problem: 'failed' }
  }
  const data = (await response.json().catch(() => null)) as { text?: unknown; duration_ms?: unknown } | null
  const text = typeof data?.text === 'string' ? data.text.trim() : ''
  if (!text) return { ok: false, problem: 'empty' }
  return { ok: true, text, durationMs: typeof data?.duration_ms === 'number' ? data.duration_ms : undefined }
}

const STATUS: Record<TranscribeProblem, number> = {
  unavailable: 404,
  'too-large': 413,
  'bad-audio': 400,
  empty: 422,
  busy: 503,
  failed: 502,
}

function problem(name: TranscribeProblem): Response {
  return Response.json({ error: name }, { status: STATUS[name] })
}

/** The body of a request, read up to a limit; null when it is longer. */
async function readCapped(request: Request, limit: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) return null
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    parts.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

/** GET /api/transcribe: whether the composer shows the microphone. */
export function transcribeStatus(settings: Settings): Response {
  return Response.json({ available: transcriptionAvailable(settings), maxSeconds: MAX_RECORDING_SECONDS })
}

/** POST /api/transcribe: the body is a WAV recording; the answer is its words, or the problem as a word. */
export async function handleTranscribe(request: Request, settings: Settings, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (!transcriptionAvailable(settings)) return problem('unavailable')
  // A recording the browser stopped sending (the person left) is answered as failed, not as an error of the server.
  const wav = await readCapped(request, ASR_MAX_BYTES).catch(() => 'broken' as const)
  if (wav === 'broken') return problem('failed')
  if (!wav) return problem('too-large')
  const header = readWavHeader(wav)
  if (!header) return problem('bad-audio')
  // A little slack: the browser stops at two minutes, give or take a frame.
  if (header.seconds > MAX_RECORDING_SECONDS + 1) return problem('too-large')
  const result = await transcribeAudio(wav, settings, fetchImpl)
  if (!result.ok) return problem(result.problem)
  return Response.json({ text: result.text })
}
