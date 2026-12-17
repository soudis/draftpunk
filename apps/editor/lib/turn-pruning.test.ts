import assert from 'node:assert/strict'
import test from 'node:test'
import type { ModelMessage } from 'ai'
import Database from 'better-sqlite3'
import { type PreparedStep, prepareMessages } from './agent'
import { ScreenshotStore } from './screenshots'
import { pruneTurn, TURN_INPUT_WARNING, TURN_KEEP_STEPS, turnInputWarning, turnShare } from './turn-pruning'
import { migrateUsage, recordStep, turnInputTokens, usageReport } from './usage-log'

const sheet = 'a { color: red }\n'.repeat(400)

type Call = { tool: string; input: Record<string, unknown>; result: string }

/** A running turn: the person's message, then one assistant message and its results a step. */
function turn(steps: Call[][], thinking = 'I think about this step. '.repeat(20)): ModelMessage[] {
  const out: ModelMessage[] = [{ role: 'user', content: 'Make the header calmer' }]
  steps.forEach((calls, step) => {
    out.push({
      role: 'assistant',
      content: [
        { type: 'reasoning', text: `${thinking}${step + 1}` },
        ...calls.map((call, index) => ({ type: 'tool-call' as const, toolCallId: `c${step + 1}-${index}`, toolName: call.tool, input: call.input })),
      ],
    })
    out.push({
      role: 'tool',
      content: calls.map((call, index) => ({ type: 'tool-result' as const, toolCallId: `c${step + 1}-${index}`, toolName: call.tool, output: { type: 'text' as const, value: call.result } })),
    })
  })
  return out
}

const read = (input: Record<string, unknown>, result = sheet): Call => ({ tool: 'read_design', input: { path: 'styles.css', ...input }, result })
const edit = (find = 'a { color: red }'): Call => ({ tool: 'edit_design', input: { path: 'styles.css', find, replace: 'a { color: blue }' }, result: 'Replaced one match.' })

function resultOf(messages: ModelMessage[], id: string): string {
  for (const message of messages) {
    if (message.role !== 'tool') continue
    for (const part of message.content as { toolCallId: string; output: { value: string } }[]) if (part.toolCallId === id) return part.output.value
  }
  throw new Error(`no result ${id}`)
}

test('a read of a file stays whole until the same file is read again, then the earlier one says which read replaces it', () => {
  const messages = turn([[read({})], [edit()], [read({})]])
  const pruned = pruneTurn(messages)
  assert.match(resultOf(pruned, 'c1-0'), /^\[read_design \(path styles\.css\), from step 1 of this turn: \d+ characters, dropped\. The read in step 3 replaces it\.\]$/)
  assert.equal(resultOf(pruned, 'c3-0'), sheet)
})

test('a read of one part is replaced by a later read of the same part or of the whole file, not of another part', () => {
  const messages = turn([[read({ selector: '.header' }), read({ selector: '.footer' })], [read({ selector: '.header' })], [edit()]])
  const pruned = pruneTurn(messages)
  assert.match(resultOf(pruned, 'c1-0'), /The read in step 2 replaces it/)
  assert.equal(resultOf(pruned, 'c1-1'), sheet)
  const whole = pruneTurn(turn([[read({ offset: 24000 })], [read({ full: true })]]))
  assert.match(resultOf(whole, 'c1-0'), /The read in step 2 replaces it/)
  const otherFile = pruneTurn(turn([[read({})], [{ tool: 'read_design', input: { path: 'shell.njk' }, result: sheet }]]))
  assert.equal(resultOf(otherFile, 'c1-0'), sheet)
})

test('a long result, a long argument and the chain of thought go once they are four steps old, four steps at a time; short ones stay', () => {
  const long = { tool: 'check_page', input: { page: 'home' }, result: 'x'.repeat(3000) }
  const write = { tool: 'write_design', input: { path: 'brief.md', content: 'b'.repeat(4000) }, result: 'Written.' }
  const steps: Call[][] = [[long, write, edit()]]
  for (let step = 1; step < TURN_KEEP_STEPS; step += 1) steps.push([edit(`find ${step}`)])
  // Four steps done: the first is still recent enough.
  const recent = pruneTurn(turn(steps))
  assert.equal(resultOf(recent, 'c1-0'), 'x'.repeat(3000))
  assert.ok(JSON.stringify(recent).includes('step. 1'))
  // Eight steps done: steps 1 to 4 go together, and the four after them stay.
  for (let step = 0; step < TURN_KEEP_STEPS; step += 1) steps.push([{ ...long, input: { page: `page-${step}` } }])
  const pruned = pruneTurn(turn(steps))
  assert.match(resultOf(pruned, 'c1-0'), /^\[check_page \(page home\), from step 1 of this turn: \d+ characters, dropped as old\. Call it again if you need it\.\]$/)
  assert.equal(resultOf(pruned, 'c5-0'), 'x'.repeat(3000))
  steps.push([edit('find later')])
  assert.equal(resultOf(pruneTurn(turn(steps)), 'c5-0'), 'x'.repeat(3000), 'step 5 waits for the next batch')
  assert.equal(resultOf(pruned, 'c1-2'), 'Replaced one match.')
  const first = JSON.stringify(pruned[1])
  assert.match(first, /\[4000 characters, sent in an earlier step of this turn\.\]/)
  assert.ok(first.includes('a { color: red }'), 'a short argument stays')
  assert.equal(first.includes('"reasoning"'), false)
  assert.ok(JSON.stringify(pruned[9]).includes('"reasoning"'), 'the chain of thought of a recent step stays')
})

test('earlier turns are left alone, and what a step sends starts the same as what the step before it sent', () => {
  const earlier: ModelMessage[] = [
    { role: 'user', content: 'Earlier' },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'old', toolName: 'read_design', input: { path: 'styles.css' } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'old', toolName: 'read_design', output: { type: 'text', value: sheet } }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
  ]
  const steps: Call[][] = [[read({})], [edit()], [read({ selector: 'a' }, 'a { color: red }')], [edit()], [edit('x')], [edit('y')], [read({})], [edit('z')]]
  let previous: ModelMessage[] = []
  let changes = 0
  for (let done = 1; done <= steps.length; done += 1) {
    const sent = pruneTurn([...earlier, ...turn(steps.slice(0, done))])
    assert.deepEqual(sent.slice(0, earlier.length), earlier)
    // Everything the step before sent is sent again unchanged, except on the steps where a batch of steps turns old.
    const differing = previous.filter((message, index) => JSON.stringify(message) !== JSON.stringify(sent[index])).length
    if (differing > 0) changes += 1
    previous = sent
  }
  // Step 7 reads the file again (the read of step 1 goes) and steps 1 to 4 turn old at step 9.
  assert.ok(changes > 0 && changes <= 2, `${changes} changes in ${steps.length} steps`)
})

test('a turn with no step yet is sent as it is', () => {
  const messages: ModelMessage[] = [{ role: 'user', content: 'Hello' }]
  assert.equal(pruneTurn(messages), messages)
})

test('the warning comes once the turn has read about 1.5M input tokens, at the end of what a step sends', () => {
  assert.equal(turnInputWarning(TURN_INPUT_WARNING - 1), null)
  assert.match(turnInputWarning(1_620_000) ?? '', /already sent 1\.6M input tokens/)
  const messages = turn([[read({})]])
  const prepared: PreparedStep[] = []
  const quiet = prepareMessages(messages, 1, [{ usage: { inputTokens: 900_000 } }], { system: 'S'.repeat(1000), screenshots: new ScreenshotStore(), onPrepared: (step) => prepared.push(step) })
  assert.equal(quiet.length, messages.length)
  const warned = prepareMessages(messages, 2, [{ usage: { inputTokens: 900_000 } }, { usage: { inputTokens: 700_000 } }], { system: 'S', screenshots: new ScreenshotStore() })
  const last = warned[warned.length - 1]
  assert.equal(last.role, 'user')
  assert.match(String(last.content), /Note from the editor: this turn has already sent 1\.6M/)
  assert.equal(prepared[0].stepNumber, 1)
  assert.ok(prepared[0].turnChars > 6000 && prepared[0].totalChars === prepared[0].turnChars + 1000)
})

test('the step log keeps how much of each step was the running turn, and the report counts turns over 2M', () => {
  const share = turnShare([{ role: 'user', content: 'a'.repeat(300) }, { role: 'assistant', content: [{ type: 'text', text: 'b'.repeat(80) }] }, { role: 'user', content: 'c'.repeat(100) }])
  assert.equal(share.turnChars, 100)
  assert.ok(share.totalChars > 480)
  assert.equal(turnInputTokens(10_000, { turnChars: 250, totalChars: 1000 }), 2500)
  assert.equal(turnInputTokens(10_000, undefined), 0)
  const database = new Database(':memory:')
  migrateUsage(database)
  migrateUsage(database)
  const step = { sessionId: 's', model: 'm', finishReason: 'tool-calls', cachedInputTokens: 0, outputTokens: 1, tools: [] }
  for (let index = 1; index <= 3; index += 1) recordStep(database, { ...step, turn: 1, step: index, inputTokens: 800_000, turnInputTokens: 200_000 })
  recordStep(database, { ...step, turn: 2, step: 1, inputTokens: 100_000 })
  const report = usageReport(database)
  assert.equal(report.turnsOver2M, 1)
  assert.equal(report.turnShare, 0.25)
  assert.equal((database.prepare('SELECT turn_input_tokens FROM step_log WHERE turn = 1 LIMIT 1').get() as { turn_input_tokens: number }).turn_input_tokens, 200_000)
})
