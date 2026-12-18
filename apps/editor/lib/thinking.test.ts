import assert from 'node:assert/strict'
import test from 'node:test'
import { needsReasoningPassBack, shapeRequestBody, thinkingParams } from './thinking'
import { pruneHistory } from './history'
import { modelFor } from './provider'
import type { ModelMessage } from 'ai'

test('a helper call thinks as little as each provider allows, and a chat turn is left as the provider sets it', () => {
  assert.deepEqual(thinkingParams('https://api.deepseek.com', 'deepseek-flash', 'lowest'), { thinking: { type: 'disabled' } })
  assert.deepEqual(thinkingParams('https://api.z.ai/api/paas/v4/', 'glm-5.3-flashx', 'lowest'), { thinking: { type: 'disabled' } })
  assert.deepEqual(thinkingParams('https://api.openai.com/v1', 'gpt-5.4-mini', 'lowest'), { reasoning_effort: 'minimal' })
  assert.deepEqual(thinkingParams('https://api.openai.com/v1', 'gpt-4.1', 'lowest'), {})
  // Gemini 3 and 4 cannot switch thinking off: the lowest effort is asked for.
  assert.deepEqual(thinkingParams('https://generativelanguage.googleapis.com/v1beta/openai/', 'gemini-4-hydrogen', 'lowest'), { reasoning_effort: 'low' })
  assert.deepEqual(thinkingParams('https://api.moonshot.ai/v1', 'kimi-k3', 'lowest'), {})
  assert.deepEqual(thinkingParams('https://api.deepseek.com', 'deepseek-flash', 'on'), {})
  assert.deepEqual(thinkingParams('https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-4-hydrogen', 'on'), {})
})

test('DeepSeek in thinking mode gets an empty chain of thought for an assistant message that has none, and only then', () => {
  const body = {
    tools: [{ type: 'function' }],
    messages: [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'assistant', content: '', tool_calls: [], reasoning_content: 'because' },
    ],
  }
  const shaped = shapeRequestBody(body, { baseURL: 'https://api.deepseek.com', model: 'deepseek-flash', thinking: 'on' })
  assert.deepEqual(shaped.messages.map((message) => message.reasoning_content), [undefined, '', 'because'])
  assert.equal(needsReasoningPassBack('https://api.deepseek.com'), true)
  assert.equal(needsReasoningPassBack('https://api.openai.com/v1'), false)
  const off = shapeRequestBody(body, { baseURL: 'https://api.deepseek.com', model: 'deepseek-flash', thinking: 'lowest' })
  assert.deepEqual((off as { thinking?: unknown }).thinking, { type: 'disabled' })
  assert.equal(off.messages[1].reasoning_content, undefined)
  const other = shapeRequestBody(body, { baseURL: 'https://api.openai.com/v1', model: 'gpt-4.1', thinking: 'on' })
  assert.equal(other.messages[1].reasoning_content, undefined)
  const noTools = shapeRequestBody({ messages: body.messages }, { baseURL: 'https://api.deepseek.com', model: 'deepseek-flash', thinking: 'on' })
  assert.equal(noTools.messages[1].reasoning_content, undefined)
})

test('the chain of thought of earlier turns is dropped for every provider: DeepSeek needs back only that of the running turn', () => {
  const turn = (id: string): ModelMessage[] => [
    { role: 'user', content: `Request ${id}` },
    { role: 'assistant', content: [{ type: 'reasoning', text: `think ${id}` }, { type: 'text', text: `Done ${id}` }] },
  ]
  const pruned = JSON.stringify(pruneHistory([...turn('1'), ...turn('2'), { role: 'user', content: 'Request 3' }]))
  assert.ok(!pruned.includes('think 1') && !pruned.includes('think 2') && pruned.includes('Done 1'))
})

test('the request that goes to the provider carries the thinking asked for', async () => {
  const sent: Record<string, unknown>[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)))
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  try {
    const { generateText } = await import('ai')
    const settings = { baseURL: 'https://api.deepseek.com', apiKey: 'k' }
    await generateText({ model: modelFor(settings, { model: 'deepseek-flash', thinking: 'lowest' }), prompt: 'hi' })
    await generateText({ model: modelFor(settings, { model: 'deepseek-flash', thinking: 'on' }), prompt: 'hi' })
  } finally {
    globalThis.fetch = realFetch
  }
  assert.deepEqual(sent[0].thinking, { type: 'disabled' })
  assert.equal(sent[0].model, 'deepseek-flash')
  assert.equal('thinking' in sent[1], false)
})

test('with DeepSeek the chain of thought of a tool step goes back with the next step, through the real tool loop', async () => {
  const sent: { messages: { role: string; reasoning_content?: unknown; tool_calls?: unknown }[] }[] = []
  const replies = [
    { role: 'assistant', content: '', reasoning_content: 'I should read the page first.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_it', arguments: '{}' } }] },
    { role: 'assistant', content: 'Done.', reasoning_content: 'Now I can answer.' },
  ]
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)))
    const message = replies[sent.length - 1]
    return new Response(
      JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 5 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch
  try {
    const { generateText, stepCountIs, tool } = await import('ai')
    const { z } = await import('zod')
    await generateText({
      model: modelFor({ baseURL: 'https://api.deepseek.com', apiKey: 'k' }, { model: 'deepseek-flash', thinking: 'on' }),
      tools: { read_it: tool({ description: 'x', inputSchema: z.object({}), execute: async () => 'page text' }) },
      stopWhen: stepCountIs(4),
      messages: [
        { role: 'user', content: 'Earlier question' },
        { role: 'assistant', content: 'Earlier answer without any thinking' },
        { role: 'user', content: 'Read the page' },
      ],
    })
  } finally {
    globalThis.fetch = realFetch
  }
  assert.equal(sent.length, 2)
  const second = sent[1].messages
  const withTools = second.find((message) => message.role === 'assistant' && message.tool_calls)
  assert.equal(withTools?.reasoning_content, 'I should read the page first.')
  const earlier = second.find((message) => message.role === 'assistant' && !message.tool_calls)
  assert.equal(earlier?.reasoning_content, '')
})

test('low thinking keeps thinking on with the low effort, and DeepSeek still gets its chain of thought back', () => {
  assert.deepEqual(thinkingParams('https://api.deepseek.com', 'deepseek-flash', 'low'), { reasoning_effort: 'low' })
  assert.deepEqual(thinkingParams('https://api.z.ai/api/paas/v4/', 'glm-5.3-flashx', 'low'), {})
  assert.deepEqual(thinkingParams('https://api.deepseek.com', 'deepseek-flash', 'on'), {})
  const body = shapeRequestBody(
    { tools: [{}], messages: [{ role: 'assistant', content: 'x' }] },
    { baseURL: 'https://api.deepseek.com', model: 'deepseek-flash', thinking: 'low' },
  )
  assert.equal(body.reasoning_effort, 'low')
  assert.equal(body.messages?.[0].reasoning_content, '')
})
