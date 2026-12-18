import path from 'node:path'
import { imageSettingsPath, readStoredImageSettings, resolveImageSettings } from '@/lib/image-settings'
import { convertToModelMessages, streamText, type UIMessage } from 'ai'
import { commitAll } from '@/lib/git'
import { chatErrorText } from '@/lib/api-error'
import { clearStop, cleanupRefusal, replyRefusal, replyStarted, stopAsked } from '@/lib/cleanup/state'
import { modelFor } from '@/lib/provider'
import { modelSupportsVision } from '@/lib/model-catalog'
import { pointedMessages } from '@/lib/pointing'
import { outputLimit } from '@/lib/thinking'
import { sessionFromRequest } from '@/lib/session'
import { chatDatabasePath, siteRoot } from '@/lib/site'
import { setupAccepted } from '@schlor/generator'
import { agentRun, STEP_LIMIT } from '@/lib/agent'
import { summaryTransform } from '@/lib/turn-summary'
import { createVerifier } from '@/lib/verify'
import { finalReplyText, replySubject, requestBody } from '@/lib/commit-message'
import { parseEditorLanguage } from '@/lib/ui-text'
import { withoutEmptyReplies } from '@/lib/history'
import { parseMode } from '@/lib/mode'
import { nameFromFirstInput } from '@/lib/chat-name'
import { currentModelSettings } from '@/lib/model-settings'
import { chatFor, chatsFor, editorDatabase, rememberReply, storeChat } from '@/lib/sessions'
import { recordBadCall, recordLimitation, recordStep, stepTools, turnInputTokens } from '@/lib/usage-log'

export const runtime = 'nodejs'

function lastUserText(messages: UIMessage[]): string {
  const user = [...messages].reverse().find((message) => message.role === 'user')
  return (user?.parts ?? []).flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
}

export async function GET(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  return Response.json(chatsFor(session.sub).current)
}

export async function POST(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  // A running cleanup writes its change only onto the draft it started from: a new turn waits, from any window.
  const waits = cleanupRefusal(parseEditorLanguage(((await request.clone().json().catch(() => null)) as { language?: string } | null)?.language))
  if (waits) return waits
  const modelSettings = currentModelSettings()
  if (!modelSettings.apiKey) {
    return new Response('LLM_API_KEY is not set', { status: 400 })
  }
  const posted = (await request.json()) as { messages: UIMessage[]; mode?: string; sessionId?: string; language?: string }
  // A request that failed leaves an empty reply in the chat; it is neither sent again nor stored.
  const body = { ...posted, messages: withoutEmptyReplies(posted.messages) }
  const mode = parseMode(body.mode)
  if (!body.sessionId || !chatFor(session.sub, body.sessionId)) {
    return Response.json({ error: 'Chat not found' }, { status: 404 })
  }
  const sessionId = body.sessionId
  const chat = chatFor(session.sub, sessionId)
  const firstUser = body.messages.find((message) => message.role === 'user')
  const firstText = firstUser?.parts.find((part) => part.type === 'text' && 'text' in part && part.text?.trim())
  const userCount = body.messages.filter((message) => message.role === 'user').length
  const naming =
    chat?.title === 'New chat' && userCount === 1 && firstText && 'text' in firstText
      ? nameFromFirstInput(firstText.text)
      : undefined
  const root = siteRoot()
  // Every chat turn goes to the one configured model with thinking on (ADR 0026). The step log keeps a task for
  // reports: the editor's mode.
  const model = modelSettings.model
  let step = 0
  const prepared = new Map<number, { turnChars: number; totalChars: number }>()
  let unfinished = false
  // One verifier for the turn: the agent's design tools fill its reply gate, and the turn summary reads it.
  const verifier = createVerifier()
  const vision = modelSupportsVision(modelSettings.baseURL, model, process.env.LLM_VISION)
  // One turn writes the draft at a time, from any window or person: two would mix their changes, their checks and
  // their Undo. Asked and marked with no wait between, so two that come at once cannot both go on.
  const busy = replyRefusal(parseEditorLanguage(body.language))
  if (busy) return busy
  // While the turn writes the draft, a cleanup does not start: it would copy the draft half written.
  const replyMarked = replyStarted()
  clearStop(sessionId)
  const replyEnded = () => {
    replyMarked()
    clearStop(sessionId)
  }
  request.signal.addEventListener('abort', replyEnded, { once: true })
  const result = streamText({
    model: modelFor(modelSettings, { model, thinking: 'on' }),
    ...agentRun(mode, root, {
      vision,
      cacheDir: path.join(path.dirname(chatDatabasePath()), 'web-cache'),
      maxOutputTokens: outputLimit(modelSettings.baseURL),
      request: lastUserText(body.messages),
      person: session.email,
      verifier,
      // The person can stop the turn: it ends after the step it is on, and what it saved stays, to keep or undo.
      stopped: () => stopAsked(sessionId),
      image: resolveImageSettings(readStoredImageSettings(imageSettingsPath()), undefined, { baseURL: modelSettings.baseURL, apiKey: modelSettings.apiKey }),
      onPrepared: ({ stepNumber, ...sent }) => prepared.set(stepNumber + 1, sent),
      onLimitation: (report) => {
        try {
          recordLimitation(editorDatabase(), { sessionId, turn: userCount, model, ...report })
        } catch (error) {
          console.error('Could not record the limitation report', error)
        }
      },
      onBadCall: (call) => {
        try {
          recordBadCall(editorDatabase(), { sessionId, turn: userCount, ...call })
        } catch (error) {
          console.error('Could not record the broken call', error)
        }
      },
    }),
    messages: await convertToModelMessages(pointedMessages(body.messages, { vision })),
    abortSignal: request.signal,
    // A turn that hits the step cap or stops early ends with a summary from the tool log, never an empty reply.
    experimental_transform: summaryTransform({ stepLimit: STEP_LIMIT, language: parseEditorLanguage(body.language), onSummary: () => (unfinished = true), stopped: () => stopAsked(sessionId), gate: () => verifier.gate.latest }),
    onStepFinish: (finished) => {
      try {
        recordStep(editorDatabase(), {
          sessionId,
          turn: userCount,
          step: (step += 1),
          model,
          task: mode,
          inputTokens: finished.usage.inputTokens ?? 0,
          cachedInputTokens: finished.usage.cachedInputTokens ?? 0,
          outputTokens: finished.usage.outputTokens ?? 0,
          turnInputTokens: turnInputTokens(finished.usage.inputTokens ?? 0, prepared.get(step)),
          finishReason: finished.finishReason,
          tools: stepTools(finished.content),
        })
      } catch (error) {
        console.error('Could not record the step', error)
      }
    },
  })
  return result.toUIMessageStreamResponse({
    originalMessages: body.messages,
    // Without an id of its own the reply gets one in the browser and none here, so Undo could not find its commit.
    generateMessageId: () => crypto.randomUUID(),
    // nginx-proxy drops the response after 60s without a byte. A model step can stay quiet longer than that.
    keepAliveMs: 15_000,
    onError: (error) => {
      console.error(error)
      replyEnded()
      return chatErrorText(error)
    },
    onFinish: async ({ messages }) => {
      try {
        // The change is named by a sentence the agent wrote about it; the person's request goes into the body.
        const request = lastUserText(body.messages)
        const assistant = [...messages].reverse().find((message) => message.role === 'assistant')
        const reply = finalReplyText(assistant?.parts ?? [])
        const revision = commitAll(root, replySubject(reply, request, unfinished), { name: session.name, email: session.email }, 'reply', requestBody(request))
        if (revision && assistant?.id) rememberReply(sessionId, assistant.id, revision)
        // A chat leaves setup when the setup is accepted, by the agent or by the person.
        const savedMode = mode === 'setup' && setupAccepted(root) ? 'edit' : mode
        storeChat(session.sub, sessionId, messages, savedMode, naming ? await naming : undefined)
      } finally {
        replyEnded()
      }
    },
  })
}
