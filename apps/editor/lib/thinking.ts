import { normalizeModelBase } from './model-catalog'

/**
 * on: the model thinks as its provider sets it, for every chat turn (ADR 0026). low: the model thinks, with the
 * provider's low effort (for measuring whether a turn is as good with less thinking). lowest: as little as the
 * provider allows, for small helper calls such as naming a chat or describing a picture.
 */
export type Thinking = 'on' | 'low' | 'lowest'

const DEEPSEEK = 'https://api.deepseek.com'
const ZAI = 'https://api.z.ai/api/paas/v4'
const OPENAI = 'https://api.openai.com/v1'
const GOOGLE = 'https://generativelanguage.googleapis.com/v1beta/openai'

/**
 * What a provider needs in the request to answer with as little chain of thought as it allows. Gemini 3 and later
 * cannot switch thinking off, so they get the lowest effort. Unknown providers get nothing.
 */
export function thinkingParams(baseURL: string, model: string, thinking: Thinking): Record<string, unknown> {
  if (thinking === 'on') return {}
  const base = normalizeModelBase(baseURL)
  const name = model.trim().toLowerCase()
  if (thinking === 'low') {
    // DeepSeek thinks at high effort unless told otherwise, and offers low (thinking stays on).
    if (base === normalizeModelBase(DEEPSEEK)) return { reasoning_effort: 'low' }
    if (base === normalizeModelBase(OPENAI) && /^gpt-(5|6)/.test(name)) return { reasoning_effort: 'low' }
    if (base === normalizeModelBase(GOOGLE) && /^gemini-/.test(name)) return { reasoning_effort: 'low' }
    return {}
  }
  if (base === normalizeModelBase(DEEPSEEK) || base === normalizeModelBase(ZAI)) return { thinking: { type: 'disabled' } }
  if (base === normalizeModelBase(OPENAI) && /^gpt-(5|6)/.test(name)) return { reasoning_effort: 'minimal' }
  if (base === normalizeModelBase(GOOGLE) && /^gemini-/.test(name)) return { reasoning_effort: 'low' }
  return {}
}

/**
 * DeepSeek in thinking mode wants the chain of thought of the running turn's assistant messages back in a request that
 * carries tools, and answers 400 without it. Earlier turns may go without it (tried in December 2026: an empty or
 * missing one is accepted, and a sent one is counted as input), so the history never sends it; an assistant message
 * without one gets an empty one, which is accepted too.
 */
export function needsReasoningPassBack(baseURL: string): boolean {
  return normalizeModelBase(baseURL) === normalizeModelBase(DEEPSEEK)
}

type ChatBody = {
  tools?: unknown
  messages?: { role?: string; reasoning_content?: unknown; [key: string]: unknown }[]
  [key: string]: unknown
}

/** The request body as this provider and this kind of request need it. */
export function shapeRequestBody<T extends ChatBody>(body: T, context: { baseURL: string; model: string; thinking: Thinking }): T {
  const extra = thinkingParams(context.baseURL, context.model, context.thinking)
  const shaped: ChatBody = { ...body, ...extra }
  if (context.thinking !== 'lowest' && needsReasoningPassBack(context.baseURL) && Array.isArray(shaped.tools) && shaped.tools.length > 0 && shaped.messages) {
    shaped.messages = shaped.messages.map((message) =>
      message.role === 'assistant' && typeof message.reasoning_content !== 'string' ? { ...message, reasoning_content: '' } : message,
    )
  }
  return shaped as T
}

/**
 * How much one answer may be, for providers that cap it low by default and allow a lot. A proposal or a page
 * of layouts is long, and an answer that is cut off in the middle of its arguments cannot be used.
 */
export function outputLimit(baseURL: string): number | undefined {
  const base = normalizeModelBase(baseURL)
  return base === normalizeModelBase(DEEPSEEK) || base === normalizeModelBase(ZAI) ? 32_768 : undefined
}
