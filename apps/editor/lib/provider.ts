import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { wrapLanguageModel } from 'ai'
import { leakedCallMiddleware } from './leaked-calls'
import { attachThoughtSignatures, tapThoughtSignatures } from './gemini'
import { shapeRequestBody, type Thinking } from './thinking'

/** Which model a request goes to, and how much it thinks: on for every chat turn, the lowest for a helper call. */
export type ModelChoice = { model: string; thinking: Thinking }

/** The model of a request, with what its provider needs in the request: the thinking asked for, and what Gemini and DeepSeek want sent back. */
export function modelFor(settings: { baseURL: string; apiKey: string }, choice: ModelChoice) {
  const thoughtSignatures = new Map<string, string>()
  const provider = createOpenAICompatible({
    name: 'editor',
    baseURL: settings.baseURL,
    apiKey: settings.apiKey,
    fetch: async (input, init) => tapThoughtSignatures(await fetch(input, init), thoughtSignatures),
    transformRequestBody: (body) =>
      attachThoughtSignatures(shapeRequestBody(body as never, { baseURL: settings.baseURL, model: choice.model, thinking: choice.thinking }), thoughtSignatures),
  })
  return wrapLanguageModel({ model: provider.chatModel(choice.model), middleware: leakedCallMiddleware() })
}
