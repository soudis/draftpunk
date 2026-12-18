import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ASR_MAX_BYTES, asrAddress, handleTranscribe, transcribeAudio, transcribeStatus, transcriptionAvailable } from './transcribe'
import { encodeWav } from './wav'

const deepseek = { baseURL: 'https://api.deepseek.com', apiKey: 'sk-test' }
const speech = encodeWav(new Float32Array(16_000).fill(0.2))

type Call = { url: string; init: RequestInit }

function fakeFetch(answer: () => Response, calls: Call[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return answer()
  }) as typeof fetch
}

function post(body: BodyInit, headers: Record<string, string> = {}) {
  return new Request('http://localhost/api/transcribe', { method: 'POST', body, headers: { 'content-type': 'audio/wav', ...headers } })
}

test('dictation is there only for DeepSeek with a key', () => {
  assert.equal(asrAddress('https://api.deepseek.com'), 'https://api.deepseek.com/v1/tools/asr')
  assert.equal(asrAddress('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1/tools/asr')
  assert.equal(asrAddress('https://api.openai.com/v1'), null)
  assert.equal(asrAddress('https://api.deepseek.com.example.org'), null)
  assert.equal(asrAddress('http://api.deepseek.com'), null)
  assert.equal(asrAddress('not a url'), null)
  assert.equal(transcriptionAvailable(deepseek), true)
  assert.equal(transcriptionAvailable({ ...deepseek, apiKey: ' ' }), false)
  assert.equal(transcriptionAvailable({ baseURL: 'https://openrouter.ai/api/v1', apiKey: 'sk' }), false)
})

test('the adapter sends the WAV as the file field with the chat key, and reads the words', async () => {
  const calls: Call[] = []
  const result = await transcribeAudio(speech, deepseek, fakeFetch(() => Response.json({ request_id: 'r', text: ' Mach das Menü breiter. ', duration_ms: 1000 }), calls))
  assert.deepEqual(result, { ok: true, text: 'Mach das Menü breiter.', durationMs: 1000 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.deepseek.com/v1/tools/asr')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal((calls[0].init.headers as Record<string, string>).authorization, 'Bearer sk-test')
  const form = calls[0].init.body as FormData
  assert.deepEqual([...form.keys()], ['file'], 'no model and no language: DeepSeek detects it')
  const file = form.get('file') as File
  assert.equal(file.type, 'audio/wav')
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), speech)
})

test('the adapter names each failure of speech to text', async () => {
  const status = async (code: number) => transcribeAudio(speech, deepseek, fakeFetch(() => new Response('{"error":"x"}', { status: code })))
  assert.deepEqual(await status(400), { ok: false, problem: 'bad-audio' })
  assert.deepEqual(await status(413), { ok: false, problem: 'too-large' })
  assert.deepEqual(await status(429), { ok: false, problem: 'busy' })
  assert.deepEqual(await status(503), { ok: false, problem: 'busy' })
  assert.deepEqual(await status(401), { ok: false, problem: 'failed' })
  assert.deepEqual(await status(504), { ok: false, problem: 'failed' })
  assert.deepEqual(await transcribeAudio(speech, deepseek, fakeFetch(() => Response.json({ text: '' }))), { ok: false, problem: 'empty' })
  const offline = (async () => {
    throw new TypeError('fetch failed')
  }) as typeof fetch
  assert.deepEqual(await transcribeAudio(speech, deepseek, offline), { ok: false, problem: 'failed' })
  assert.deepEqual(await transcribeAudio(speech, { baseURL: 'https://api.openai.com/v1', apiKey: 'sk' }, offline), { ok: false, problem: 'unavailable' })
})

test('the route answers with the words, or the problem and a status, and never calls out for what it refuses', async () => {
  const calls: Call[] = []
  const ok = fakeFetch(() => Response.json({ text: 'Hallo', duration_ms: 1000 }), calls)
  const done = await handleTranscribe(post(speech as Uint8Array<ArrayBuffer>), deepseek, ok)
  assert.equal(done.status, 200)
  assert.deepEqual(await done.json(), { text: 'Hallo' })
  assert.equal(calls.length, 1)

  const failed = await handleTranscribe(post(speech as Uint8Array<ArrayBuffer>), deepseek, fakeFetch(() => new Response('', { status: 500 })))
  assert.equal(failed.status, 502)
  assert.deepEqual(await failed.json(), { error: 'failed' })

  // The browser stopped sending halfway: answered as failed, not thrown.
  const broken = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new Error('aborted')) } })
  const aborted = await handleTranscribe(new Request('http://editor.test/api/transcribe', { method: 'POST', body: broken, duplex: 'half' } as RequestInit), deepseek, ok)
  assert.deepEqual(await aborted.json(), { error: 'failed' })
  const other = await handleTranscribe(post(speech as Uint8Array<ArrayBuffer>), { baseURL: 'https://api.openai.com/v1', apiKey: 'sk' }, ok)
  assert.equal(other.status, 404)
  assert.deepEqual(await other.json(), { error: 'unavailable' })

  const big = new Uint8Array(ASR_MAX_BYTES + 1)
  const tooLarge = await handleTranscribe(post(big), deepseek, ok)
  assert.equal(tooLarge.status, 413)
  assert.deepEqual(await tooLarge.json(), { error: 'too-large' })
  // A body without a length is counted as it is read.
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let index = 0; index < 9; index += 1) controller.enqueue(new Uint8Array(1024 * 1024))
      controller.close()
    },
  })
  const streamed = await handleTranscribe(new Request('http://localhost/api/transcribe', { method: 'POST', body: stream, duplex: 'half' } as RequestInit), deepseek, ok)
  assert.equal(streamed.status, 413)

  const tooLong = await handleTranscribe(post(encodeWav(new Float32Array(16_000 * 125)) as Uint8Array<ArrayBuffer>), deepseek, ok)
  assert.equal(tooLong.status, 413)
  const notWav = await handleTranscribe(post(new TextEncoder().encode('OggS but not really, long enough to pass a header check')), deepseek, ok)
  assert.equal(notWav.status, 400)
  assert.deepEqual(await notWav.json(), { error: 'bad-audio' })
  assert.equal(calls.length, 1, 'only the good recording went out')

  assert.deepEqual(await transcribeStatus(deepseek).json(), { available: true, maxSeconds: 120 })
  assert.deepEqual(await transcribeStatus({ baseURL: 'https://api.openai.com/v1', apiKey: 'sk' }).json(), { available: false, maxSeconds: 120 })
})

test('the route asks for a login and reads the chat model settings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-transcribe-'))
  const saved = { ...process.env }
  process.env.EDITOR_SESSION_SECRET = 'test-secret'
  process.env.CHAT_DB = path.join(dir, 'chat.sqlite')
  process.env.LLM_BASE_URL = 'https://api.openai.com/v1'
  process.env.LLM_API_KEY = 'sk-env'
  try {
    const { GET, POST } = await import('../app/api/transcribe/route')
    const { sealSession } = await import('./session')
    assert.equal((await GET(new Request('http://localhost/api/transcribe'))).status, 401)
    assert.equal((await POST(post(speech as Uint8Array<ArrayBuffer>))).status, 401)
    const cookie = `schlor_editor=${encodeURIComponent(await sealSession({ sub: 'a', name: 'Ada', email: 'ada@schlor.org', exp: Date.now() + 600_000 }))}`
    const signedIn = (init: RequestInit = {}) => new Request('http://localhost/api/transcribe', { ...init, headers: { cookie, ...(init.headers as Record<string, string>) } })
    assert.deepEqual(await (await GET(signedIn())).json(), { available: false, maxSeconds: 120 })
    assert.equal((await POST(signedIn({ method: 'POST', body: speech as Uint8Array<ArrayBuffer> }))).status, 404, 'not DeepSeek: no call goes out')
    fs.writeFileSync(path.join(dir, 'model.json'), JSON.stringify({ baseURL: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: '' }))
    assert.deepEqual(await (await GET(signedIn())).json(), { available: true, maxSeconds: 120 }, 'the stored address with the key from the environment')
  } finally {
    process.env = saved
  }
})
