import assert from 'node:assert/strict'
import test from 'node:test'
import type { ModelMessage } from 'ai'
import { pruneHistory, repairHistory, withoutEmptyReplies } from './history'

const big = 'x'.repeat(5000)

function turn(id: string, content: string): ModelMessage[] {
  return [
    { role: 'user', content: `Request ${id}` },
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'thinking '.repeat(100) },
        { type: 'tool-call', toolCallId: `r${id}`, toolName: 'read_design', input: { path: 'styles.css' } },
        { type: 'tool-call', toolCallId: `w${id}`, toolName: 'write_design', input: { path: 'styles.css', content } },
      ],
    },
    {
      role: 'tool',
      content: [
        { type: 'tool-result', toolCallId: `r${id}`, toolName: 'read_design', output: { type: 'text', value: big } },
        { type: 'tool-result', toolCallId: `w${id}`, toolName: 'write_design', output: { type: 'text', value: 'Updated design/styles.css.' } },
      ],
    },
    { role: 'assistant', content: [{ type: 'text', text: `Done ${id}` }] },
  ]
}

test('reads and written file contents from earlier turns shrink, and the current turn stays whole', () => {
  const messages = [...turn('1', big), ...turn('2', big)]
  const pruned = pruneHistory(messages)
  const first = JSON.stringify(pruned.slice(0, 4))
  const second = JSON.stringify(pruned.slice(4))
  assert.ok(first.length < 1500, `first turn is ${first.length} characters`)
  assert.match(first, /Earlier read_design result of \d+ characters dropped/)
  assert.match(first, /5000 characters were written/)
  assert.equal(first.includes('thinking'), false)
  assert.match(first, /Done 1/)
  assert.match(first, /Updated design\/styles\.css\./)
  assert.ok(second.includes(big))
})

test('an image result is dropped once a later step has run', () => {
  const image = { type: 'content' as const, value: [{ type: 'text' as const, text: 'screenshot' }, { type: 'media' as const, data: 'AAAA', mediaType: 'image/png' }] }
  const messages: ModelMessage[] = [
    { role: 'user', content: 'Look at the page' },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'a', toolName: 'preview_page', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'preview_page', output: image }] },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'b', toolName: 'preview_page', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'b', toolName: 'preview_page', output: image }] },
  ]
  const pruned = pruneHistory(messages)
  assert.equal(JSON.stringify(pruned[2]).includes('AAAA'), false)
  assert.equal(JSON.stringify(pruned[4]).includes('AAAA'), true)
})

test('when the history is still too long, the oldest turns keep only what was said', () => {
  const messages = [...turn('1', big), ...turn('2', big), ...turn('3', big)]
  const pruned = pruneHistory(messages, 400)
  const current = pruned.map((message) => message.role === 'user' && message.content === 'Request 3').lastIndexOf(true)
  const older = pruned.slice(0, current)
  assert.equal(older.some((message) => message.role === 'tool'), false)
  assert.match(JSON.stringify(older), /Done 1/)
  assert.match(JSON.stringify(older), /Done 2/)
  assert.ok(JSON.stringify(pruned).includes(big))
})

test('the fallback cut looks at the finished turns only, so it does not move while the running turn grows', () => {
  const finished = [...turn('1', big), ...turn('2', big)]
  const running = steps('3', 6)
  const starts = new Set<string>()
  for (let upTo = 1; upTo < running.length; upTo += 1) {
    const pruned = pruneHistory([...finished, ...running.slice(0, upTo)], 1200)
    assert.deepEqual(problems(pruned), [])
    starts.add(JSON.stringify(pruned.slice(0, pruned.map((message) => message.role).lastIndexOf('user'))))
  }
  assert.equal(starts.size, 1)
})

test('what was said before the cut is at most a quarter of the budget, the earliest turns dropped first', () => {
  const chat = Array.from({ length: 30 }, (_value, index) => [
    { role: 'user' as const, content: `Request ${index + 1}` },
    { role: 'assistant' as const, content: [{ type: 'text' as const, text: `Reply ${index + 1} ${'r'.repeat(900)}` }] },
  ]).flat()
  const turns = [...chat, ...steps('31', 3), ...steps('32', 3), { role: 'user' as const, content: 'Request 33' }]
  const pruned = pruneHistory(turns, 20_000)
  const text = JSON.stringify(pruned)
  assert.match(String(pruned[0].content), /earliest turns of this chat are not shown/)
  assert.equal(text.includes('Reply 1 '), false)
  assert.ok(text.includes('Reply 30 ') && text.includes('Request 33'))
  assert.ok(text.length < 20_000, `${text.length} characters`)
  assert.deepEqual(problems(pruned), [])
})

test('a short result from an earlier turn is kept', () => {
  const messages: ModelMessage[] = [
    { role: 'user', content: 'One' },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'a', toolName: 'list_pages', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'list_pages', output: { type: 'json', value: ['home — Start'] } }] },
    { role: 'user', content: 'Two' },
  ]
  assert.deepEqual(pruneHistory(messages), messages)
})

type Loose = { role: string; content: unknown }

// What a provider checks: a tool result follows the assistant message that called it, every call has its result.
function problems(messages: ModelMessage[]): string[] {
  const found: string[] = []
  messages.forEach((message, index) => {
    const content = (Array.isArray(message.content) ? message.content : []) as { type: string; toolCallId?: string }[]
    if (message.role === 'assistant') {
      const calls = content.filter((part) => part.type === 'tool-call').map((part) => part.toolCallId)
      const next = messages[index + 1] as Loose | undefined
      const results = next?.role === 'tool' ? (next.content as { toolCallId?: string }[]).map((part) => part.toolCallId) : []
      for (const id of calls) if (!results.includes(id)) found.push(`call ${id} at ${index} has no result`)
      if (typeof message.content === 'string' ? message.content === '' : content.length === 0) found.push(`empty assistant at ${index}`)
    }
    if (message.role === 'tool') {
      const before = messages[index - 1] as Loose | undefined
      const calls = before?.role === 'assistant' && Array.isArray(before.content) ? (before.content as { type: string; toolCallId?: string }[]).filter((part) => part.type === 'tool-call').map((part) => part.toolCallId) : []
      for (const part of content) if (!calls.includes(part.toolCallId)) found.push(`result ${part.toolCallId} at ${index} has no call`)
    }
  })
  return found
}

function steps(id: string, count: number): ModelMessage[] {
  const out: ModelMessage[] = [{ role: 'user', content: `Request ${id}` }]
  for (let step = 0; step < count; step += 1) {
    const call = `${id}-${step}`
    out.push({
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'thinking '.repeat(200) },
        { type: 'tool-call', toolCallId: `${call}a`, toolName: 'read_page', input: { slug: 'home' } },
        { type: 'tool-call', toolCallId: `${call}b`, toolName: 'read_page', input: { slug: 'kontakt' } },
      ],
    })
    out.push({
      role: 'tool',
      content: [
        { type: 'tool-result', toolCallId: `${call}a`, toolName: 'read_page', output: { type: 'text', value: 'a'.repeat(300) } },
        { type: 'tool-result', toolCallId: `${call}b`, toolName: 'read_page', output: { type: 'text', value: 'b'.repeat(300) } },
      ],
    })
  }
  out.push({ role: 'assistant', content: [{ type: 'reasoning', text: 'done' }, { type: 'text', text: `Done ${id}` }] })
  return out
}

test('fitting the budget never leaves a tool result without its call, whatever the budget', () => {
  const history = [...steps('1', 5), ...steps('2', 4), ...steps('3', 6), ...steps('4', 3)]
  for (let budget = 0; budget <= 60_000; budget += 700) {
    const pruned = pruneHistory(history, budget)
    assert.deepEqual(problems(pruned), [], `budget ${budget}`)
    assert.equal((pruned[pruned.length - 1].content as { type: string; text?: string }[]).find((part) => part.type === 'text')?.text, 'Done 4')
  }
})

test('the chain of thought of earlier turns is never sent, at any budget, and the running turn keeps its own', () => {
  const running = steps('3', 2).slice(0, -1)
  for (const budget of [10_000_000, 20_000, 3_000]) {
    const pruned = pruneHistory([...steps('1', 3), ...steps('2', 2), ...running], budget)
    const start = pruned.map((message) => message.role).lastIndexOf('user')
    assert.equal(JSON.stringify(pruned.slice(0, start)).includes('thinking'), false, `budget ${budget}`)
    assert.equal(JSON.stringify(pruned.slice(start)).split('thinking').length - 1, 400, `budget ${budget}`)
  }
})

test('repair removes a result without its call, a call without its result, and an empty reply', () => {
  const messages: ModelMessage[] = [
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'lost', toolName: 'read_page', output: { type: 'text', value: 'x' } }] },
    { role: 'user', content: 'Go on' },
    { role: 'assistant', content: [] },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Reading' },
        { type: 'tool-call', toolCallId: 'a', toolName: 'read_page', input: {} },
        { type: 'tool-call', toolCallId: 'b', toolName: 'read_page', input: {} },
      ],
    },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'read_page', output: { type: 'text', value: 'ok' } }] },
    { role: 'assistant', content: [{ type: 'reasoning', text: 'only thoughts' }] },
  ]
  const repaired = repairHistory(messages)
  assert.deepEqual(problems(repaired), [])
  assert.equal(repaired.length, 3)
  assert.equal(JSON.stringify(repaired).includes('"b"'), false)
})

test('a failed request leaves no empty reply behind', () => {
  const kept = withoutEmptyReplies([
    { role: 'user', parts: [{ type: 'text', text: 'weiter' }] },
    { role: 'assistant', parts: [] },
    { role: 'assistant', parts: [{ type: 'step-start' }] },
    { role: 'assistant', parts: [{ type: 'text', text: 'Hallo' }] },
    { role: 'assistant', parts: [{ type: 'tool-read_page' }] },
  ])
  assert.deepEqual(kept.map((message) => message.parts[0]?.type), ['text', 'text', 'tool-read_page'])
})

test('a mechanical step is one that only answers content writes', async () => {
  const { isMechanicalStep } = await import('./thinking')
  const answer = (...names: string[]): ModelMessage => ({
    role: 'tool',
    content: names.map((toolName) => ({ type: 'tool-result' as const, toolCallId: toolName, toolName, output: { type: 'text' as const, value: 'ok' } })),
  })
  assert.equal(isMechanicalStep([{ role: 'user', content: 'Go' }]), false)
  assert.equal(isMechanicalStep([]), false)
  assert.equal(isMechanicalStep([answer('write_page', 'set_slot', 'import_pages')]), true)
  assert.equal(isMechanicalStep([answer('write_page', 'read_page')]), false)
  assert.equal(isMechanicalStep([answer('write_layout')]), false)
  assert.equal(isMechanicalStep([answer('preview_page')]), false)
})

test('shortening a long history says so, and a history that fits is not touched', () => {
  const history = [...steps('1', 6), ...steps('2', 3)]
  assert.equal(pruneHistory(history, 10_000_000)[0].role, 'user')
  assert.equal(JSON.stringify(pruneHistory(history, 10_000_000)).includes('tool work of the earlier turns'), false)
  const short = pruneHistory(history, 6_000)
  assert.match(String(short[0].content), /tool work of the earlier turns of this chat was dropped/)
  assert.deepEqual(problems(short), [])
  // Nothing was dropped from a history that is only text.
  const talk: ModelMessage[] = [
    { role: 'user', content: 'a'.repeat(400) },
    { role: 'assistant', content: [{ type: 'text', text: 'b'.repeat(400) }] },
    { role: 'user', content: 'c' },
  ]
  assert.equal(JSON.stringify(pruneHistory(talk, 100)).includes('tool work'), false)
})

test('the cut of a long history moves rarely, so between two moves every request starts the same way', () => {
  const budget = 60_000
  const turns = Array.from({ length: 16 }, (_value, index) => steps(String(index + 1), 3))
  let before: string | null = null
  let wasTrimmed = false
  let moves = 0
  let requests = 0
  let largest = 0
  for (let turn = 0; turn < turns.length; turn += 1) {
    const finished = turns.slice(0, turn).flat()
    // The running turn grows by an assistant message and its tool results at a time.
    for (let upTo = 1; upTo <= turns[turn].length; upTo += upTo === 1 ? 1 : 2) {
      const pruned = pruneHistory([...finished, ...turns[turn].slice(0, upTo)], budget)
      assert.deepEqual(problems(pruned), [])
      largest = Math.max(largest, JSON.stringify(pruned).length)
      const start = JSON.stringify(pruned.slice(0, 4))
      const trimmed = String(pruned[0].content).includes('tool work of the earlier turns')
      if (before !== null && start !== before) {
        moves += 1
        // The first trim can come in the middle of a turn that grows over the budget; every later move comes between turns.
        if (wasTrimmed) assert.equal(upTo, 1, 'the cut moved in the middle of a turn')
      }
      before = start
      wasTrimmed = trimmed
      requests += 1
    }
  }
  assert.ok(requests > 40)
  assert.ok(moves >= 1 && moves <= 6, `the start of the history changed ${moves} times in ${requests} requests`)
  assert.ok(largest <= budget + 20_000, `largest request ${largest} characters`)
})

test('what was said in the turns before the cut stays, in the same order', () => {
  const turns = Array.from({ length: 10 }, (_value, index) => steps(String(index + 1), 3))
  const pruned = pruneHistory(turns.flat(), 12_000)
  const text = JSON.stringify(pruned)
  assert.match(String(pruned[0].content), /tool work of the earlier turns of this chat was dropped/)
  for (const id of ['1', '2', '3']) assert.ok(text.includes(`Request ${id}"`) && text.includes(`Done ${id}`), `turn ${id} is gone`)
  assert.ok(text.indexOf('Request 1"') < text.indexOf('Request 2"') && text.indexOf('Request 2"') < text.indexOf('Request 3"'))
  assert.deepEqual(problems(pruned), [])
})
