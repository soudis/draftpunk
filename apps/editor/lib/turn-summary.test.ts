import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { initSite } from '@schlor/generator'
import type { ModelMessage, TextStreamPart, ToolSet } from 'ai'
import { agentRun, STEP_LIMIT, STEP_WARNING } from './agent'
import { summaryTransform, toolTarget, turnSummary } from './turn-summary'

test('a turn that hit the step cap gets a summary from its tool log: the changes, the failures, and that nothing was checked after', () => {
  const log = [
    { tool: 'read_design', target: 'design/styles.css' },
    { tool: 'edit_design', target: 'design/styles.css' },
    { tool: 'edit_design', target: 'design/styles.css' },
    { tool: 'write_page', target: 'crap-noise', error: 'write_page crap-noise would take away gallery from the page. Nothing was written.' },
    { tool: 'preview_page', target: 'home' },
    { tool: 'edit_layout', target: 'article' },
  ]
  const text = turnSummary(log, { steps: STEP_LIMIT, stepLimit: STEP_LIMIT, finishReason: 'stop', lastStepText: false }, 'de') ?? ''
  assert.match(text, /^Diese Antwort hat ihre Grenze von 40 Schritten erreicht/)
  assert.match(text, /- edit_design design\/styles\.css \(2×\)/)
  assert.match(text, /- write_page crap-noise — fehlgeschlagen: write_page crap-noise would take away gallery/)
  assert.match(text, /- edit_layout article/)
  assert.match(text, /Dazu 2 Lese- und Prüfschritte\./)
  assert.match(text, /Nach der letzten Änderung wurde nichts angesehen oder geprüft/)
  const english = turnSummary([], { steps: 3, stepLimit: STEP_LIMIT, finishReason: 'length', lastStepText: true }, 'en') ?? ''
  assert.match(english, /^This reply was stopped before I could finish writing it\.\n\nWhat happened in this reply, from its log:\n- Nothing was changed\./)
  // A turn that ended with an answer gets nothing.
  assert.equal(turnSummary(log, { steps: 12, stepLimit: STEP_LIMIT, finishReason: 'stop', lastStepText: true }, 'de'), null)
  assert.equal(toolTarget({ slug: 'home', slots: {} }), 'home')
  assert.equal(toolTarget({ slugs: ['a', 'b', 'c', 'd'] }), 'a, b, c and 1 more')
})

async function run(parts: TextStreamPart<ToolSet>[]): Promise<TextStreamPart<ToolSet>[]> {
  const out: TextStreamPart<ToolSet>[] = []
  const stream = new ReadableStream<TextStreamPart<ToolSet>>({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    },
  }).pipeThrough(summaryTransform({ stepLimit: 2, language: 'en' })())
  for await (const part of stream as unknown as AsyncIterable<TextStreamPart<ToolSet>>) out.push(part)
  return out
}

const step = (finishReason: string, extra: TextStreamPart<ToolSet>[] = []): TextStreamPart<ToolSet>[] => [
  { type: 'start-step', request: {}, warnings: [] } as never,
  ...extra,
  { type: 'finish-step', response: {} as never, usage: {} as never, finishReason, providerMetadata: undefined } as never,
]

test('the stream of a turn that ends with no words gets the summary written in before it finishes', async () => {
  const parts = await run([
    { type: 'start' },
    ...step('tool-calls', [
      { type: 'tool-call', toolCallId: 'c1', toolName: 'write_page', input: { slug: 'crap-ateliers' } } as never,
      { type: 'tool-error', toolCallId: 'c1', toolName: 'write_page', input: { slug: 'crap-ateliers' }, error: new Error('a page name does not start with a language') } as never,
    ]),
    ...step('stop'),
    { type: 'finish', finishReason: 'stop', totalUsage: {} as never },
  ])
  const types = parts.map((part) => part.type)
  assert.deepEqual(types.slice(-4), ['text-start', 'text-delta', 'text-end', 'finish'])
  const text = (parts.find((part) => part.type === 'text-delta') as { text: string }).text
  assert.match(text, /reached its limit of 2 steps/)
  assert.match(text, /- write_page crap-ateliers — failed: a page name does not start with a language/)
})

test('the stream of a turn that ends with an answer is passed on as it is', async () => {
  const parts = await run([
    { type: 'start' },
    ...step('stop', [
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', text: 'Done: the menu is centred.' },
      { type: 'text-end', id: 't' },
    ]),
    { type: 'finish', finishReason: 'stop', totalUsage: {} as never },
  ])
  assert.equal(parts.filter((part) => part.type === 'text-delta').length, 1)
})

test('from step 30 the model is told how many steps are left, at the end of the prompt', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-steps-'))
  initSite(root)
  const run = agentRun('edit', root)
  const messages: ModelMessage[] = [{ role: 'user', content: 'Mach den Header rot' }]
  const early = run.prepareStep({ stepNumber: STEP_WARNING - 1, messages }).messages
  assert.equal(early.length, 1)
  const late = run.prepareStep({ stepNumber: STEP_WARNING, messages }).messages
  assert.equal(late.length, 2)
  assert.deepEqual(late[0], messages[0])
  assert.match(String(late[1].content), /this is step 31 of at most 40 in this reply; 10 are left\. Start nothing new\./)
  const last = run.prepareStep({ stepNumber: STEP_LIMIT - 1, messages })
  assert.equal(last.toolChoice, 'none')
  assert.match(String(last.messages.at(-1)?.content), /1 is left/)
})
