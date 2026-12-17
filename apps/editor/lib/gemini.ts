type ToolCall = {
  id?: string
  index?: number
  extra_content?: { google?: { thought_signature?: string } }
  function?: { name?: string; arguments?: string }
}

type ChatBody = {
  messages?: {
    role?: string
    tool_calls?: ToolCall[]
    [key: string]: unknown
  }[]
  [key: string]: unknown
}

/**
 * Remembers the thought signature of every tool call in an answer, streamed (the editor's chat) or whole (a
 * request that does not stream, such as the evals'), so the next step can send it back.
 */
export function tapThoughtSignatures(response: Response, store: Map<string, string>): Response {
  if (!response.body) return response
  const decoder = new TextDecoder()
  const pending = new Map<number, { id?: string; signature?: string }>()
  let buffer = ''
  // An answer that is not streamed is one JSON document, kept whole until it is read at the end.
  let whole = ''
  let streamed = false
  const stream = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const text = decoder.decode(chunk, { stream: true })
        if (!streamed) whole += text
        buffer += text
        buffer = takeLines(buffer, (line) => {
          if (line.trim().startsWith('data:')) streamed = true
          rememberLine(line, pending, store)
        })
        controller.enqueue(chunk)
      },
      flush() {
        takeLines(`${buffer}\n`, (line) => rememberLine(line, pending, store))
        if (streamed || !whole.trim().startsWith('{')) return
        try {
          rememberPayload(JSON.parse(whole) as Payload, new Map(), store)
        } catch {
          // not JSON: nothing to remember
        }
      },
    }),
  )
  const headers = new Headers(response.headers)
  headers.delete('content-encoding')
  headers.delete('content-length')
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

export function attachThoughtSignatures<T extends ChatBody>(body: T, store: Map<string, string>): T {
  if (!body.messages) return body
  return {
    ...body,
    messages: body.messages.map((message) => {
      if (!message.tool_calls) return message
      return {
        ...message,
        tool_calls: message.tool_calls.map((call) => {
          const signature = call.id ? store.get(call.id) : undefined
          if (!signature || call.extra_content?.google?.thought_signature) return call
          return { ...call, extra_content: { google: { thought_signature: signature } } }
        }),
      }
    }),
  }
}

function takeLines(buffer: string, onLine: (line: string) => void): string {
  const lines = buffer.split('\n')
  const rest = lines.pop() ?? ''
  for (const line of lines) onLine(line.replace(/\r$/, ''))
  return rest
}

function rememberLine(
  line: string,
  pending: Map<number, { id?: string; signature?: string }>,
  store: Map<string, string>,
) {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return
  const data = trimmed.slice(5).trim()
  if (!data || data === '[DONE]') return
  let payload: Payload
  try {
    payload = JSON.parse(data) as Payload
  } catch {
    return
  }
  rememberPayload(payload, pending, store)
}

type Payload = { choices?: { delta?: { tool_calls?: ToolCall[] }; message?: { tool_calls?: ToolCall[] } }[] }

function rememberPayload(payload: Payload, pending: Map<number, { id?: string; signature?: string }>, store: Map<string, string>) {
  for (const choice of payload.choices ?? []) {
    const calls = choice.delta?.tool_calls ?? choice.message?.tool_calls ?? []
    for (const [position, call] of calls.entries()) {
      const index = call.index ?? (choice.message ? position : 0)
      const current = pending.get(index) ?? {}
      if (call.id) current.id = call.id
      const signature = call.extra_content?.google?.thought_signature
      if (signature) current.signature = signature
      pending.set(index, current)
      if (current.id && current.signature) store.set(current.id, current.signature)
    }
  }
}
