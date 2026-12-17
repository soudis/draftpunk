import path from 'node:path'
import { imageSettingsPath, readStoredImageSettings, resolveImageSettings } from '@/lib/image-settings'
import { convertToModelMessages, streamText, type UIMessage } from 'ai'
import { commitAll } from '@/lib/git'
import { chatErrorText } from '@/lib/api-error'
import { modelFor, quietModelFor } from '@/lib/provider'
import { classifyRequest, planRequest } from '@/lib/routing'
import { modelSupportsVision } from '@/lib/model-catalog'
import { outputLimit } from '@/lib/thinking'
import { sessionFromRequest } from '@/lib/session'
import { chatDatabasePath, siteRoot } from '@/lib/site'
import { setupAccepted } from '@schlor/generator'
import { agentRun } from '@/lib/agent'
import { withoutEmptyReplies } from '@/lib/history'
import { parseMode } from '@/lib/mode'
import { nameFromFirstInput } from '@/lib/chat-name'
import { currentModelSettings } from '@/lib/model-settings'
import { chatFor, chatsFor, editorDatabase, rememberReply, storeChat } from '@/lib/sessions'
import { recordBadCall, recordStep, stepTools, turnInputTokens } from '@/lib/usage-log'

export const runtime = 'nodejs'

export async function GET(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  return Response.json(chatsFor(session.sub).current)
}

export async function POST(request: Request) {
  const session = await sessionFromRequest(request)
  if (!session) return Response.json({ error: 'Login required' }, { status: 401 })
  const modelSettings = currentModelSettings()
  if (!modelSettings.apiKey) {
    return new Response('LLM_API_KEY is not set', { status: 400 })
  }
  const posted = (await request.json()) as { messages: UIMessage[]; mode?: string; sessionId?: string }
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
  const plan = planRequest(modelSettings, classifyRequest(body.messages, mode))
  let step = 0
  const prepared = new Map<number, { turnChars: number; totalChars: number }>()
  const result = streamText({
    model: modelFor(modelSettings, plan),
    ...agentRun(mode, root, {
      vision: modelSupportsVision(modelSettings.baseURL, plan.model, process.env.LLM_VISION),
      cacheDir: path.join(path.dirname(chatDatabasePath()), 'web-cache'),
      maxOutputTokens: outputLimit(modelSettings.baseURL),
      quietModel: quietModelFor(modelSettings, plan),
      image: resolveImageSettings(readStoredImageSettings(imageSettingsPath()), undefined, { baseURL: modelSettings.baseURL, apiKey: modelSettings.apiKey }),
      onPrepared: ({ stepNumber, ...sent }) => prepared.set(stepNumber + 1, sent),
      onBadCall: (call) => {
        try {
          recordBadCall(editorDatabase(), { sessionId, turn: userCount, ...call })
        } catch (error) {
          console.error('Could not record the broken call', error)
        }
      },
    }),
    messages: await convertToModelMessages(body.messages),
    abortSignal: request.signal,
    onStepFinish: (finished) => {
      try {
        recordStep(editorDatabase(), {
          sessionId,
          turn: userCount,
          step: (step += 1),
          model: plan.model,
          task: plan.task,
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
      return chatErrorText(error)
    },
    onFinish: async ({ messages }) => {
      const latestUser = [...body.messages].reverse().find((message) => message.role === 'user')
      const text = latestUser?.parts.find((part) => part.type === 'text')
      const revision = commitAll(root, text && 'text' in text ? text.text : 'Editor change', {
        name: session.name,
        email: session.email,
      }, 'reply')
      const assistant = [...messages].reverse().find((message) => message.role === 'assistant')
      if (revision && assistant?.id) rememberReply(sessionId, assistant.id, revision)
      // A chat leaves setup when the setup is accepted, by the agent or by the person.
      const savedMode = mode === 'setup' && setupAccepted(root) ? 'edit' : mode
      storeChat(session.sub, sessionId, messages, savedMode, naming ? await naming : undefined)
    },
  })
}
