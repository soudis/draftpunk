import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from 'ai'
import type { ReplyGate } from './before-after'

// A reply may say a design change is done only when the harness has seen it. When the latest comparison of the reply's
// change shows nothing changed visibly, or a done check fails (a change meant to look the same that changed visibly
// counts as one), and the model then ends the reply in words, those words are held back and the model is asked once
// more with what the harness saw. A step that calls a tool passes as it is.

export function holdNote(report: string): string {
  return `Before your reply ends, the harness looked at the change:\n${report}\nYour last words were not shown to the person. Do not say the change is done. Look again and fix it, or tell the person in plain words what they will see that is wrong. Leave out measurements, percentages, coordinates, selectors and file names.`
}

type Part = { type: string; [key: string]: unknown }
type Usage = { inputTokens?: number; outputTokens?: number; totalTokens?: number; reasoningTokens?: number; cachedInputTokens?: number }
type Prompt = { role: string; content: unknown }[]

const add = (a?: number, b?: number) => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0))

function sum(first: Usage, second: Usage): Usage {
  return {
    inputTokens: add(first.inputTokens, second.inputTokens),
    outputTokens: add(first.outputTokens, second.outputTokens),
    totalTokens: add(first.totalTokens, second.totalTokens),
    reasoningTokens: add(first.reasoningTokens, second.reasoningTokens),
    cachedInputTokens: add(first.cachedInputTokens, second.cachedInputTokens),
  }
}

function retryPrompt(prompt: Prompt, said: string, report: string): Prompt {
  return [
    ...prompt,
    ...(said.trim() ? [{ role: 'assistant', content: [{ type: 'text', text: said }] }] : []),
    { role: 'user', content: [{ type: 'text', text: holdNote(report) }] },
  ]
}

export function claimGateMiddleware(gate: ReplyGate): LanguageModelMiddleware {
  return {
    middlewareVersion: 'v2',
    wrapGenerate: async ({ doGenerate, params, model }) => {
      const first = await doGenerate()
      const hold = gate.pendingHold()
      const content = first.content as Part[]
      if (!hold || content.some((part) => part.type === 'tool-call')) return first
      gate.heldFor = hold.id
      const said = content.flatMap((part) => (part.type === 'text' ? [String(part.text)] : [])).join('')
      const again = await model.doGenerate({ ...params, prompt: retryPrompt(params.prompt as Prompt, said, hold.report) as typeof params.prompt })
      return { ...again, usage: sum(first.usage as Usage, again.usage as Usage) as typeof again.usage }
    },
    wrapStream: async ({ doStream, params, model }) => {
      const first = await doStream()
      if (!gate.pendingHold()) return first
      // Hold the whole step: only once it ends is it known whether it calls a tool or ends the reply.
      const held: Part[] = []
      const reader = (first.stream as unknown as ReadableStream<Part>).getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        held.push(value)
      }
      const hold = gate.pendingHold()
      const finish = held.find((part) => part.type === 'finish')
      const replay = (parts: Part[]) =>
        new ReadableStream<Part>({
          start(controller) {
            for (const part of parts) controller.enqueue(part)
            controller.close()
          },
        }) as unknown as typeof first.stream
      if (!hold || held.some((part) => part.type === 'tool-call') || !finish || finish.finishReason === 'error') return { ...first, stream: replay(held) }
      gate.heldFor = hold.id
      const said = held.flatMap((part) => (part.type === 'text-delta' ? [String(part.delta)] : [])).join('')
      const again = await model.doStream({ ...params, prompt: retryPrompt(params.prompt as Prompt, said, hold.report) as typeof params.prompt })
      const firstUsage = (finish.usage ?? {}) as Usage
      const stream = (again.stream as unknown as ReadableStream<Part>).pipeThrough(
        new TransformStream<Part, Part>({
          transform(part, controller) {
            if (part.type === 'finish') controller.enqueue({ ...part, usage: sum(firstUsage, (part.usage ?? {}) as Usage) })
            else controller.enqueue(part)
          },
        }),
      )
      return { ...again, stream: stream as unknown as typeof first.stream }
    },
  }
}

/** The model for a step: wrapped by the gate when the latest comparison says the change is not done. */
export function gatedModel(gate: ReplyGate, model: LanguageModel | undefined): { model: LanguageModel } | Record<string, never> {
  if (!gate.pendingHold() || !model || typeof model === 'string') return {}
  return { model: wrapLanguageModel({ model, middleware: claimGateMiddleware(gate) }) }
}
