import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { initSite } from '@schlor/generator'
import type { ModelMessage, TextStreamPart, ToolSet } from 'ai'
import { agentRun, STEP_LIMIT, STEP_WARNING } from './agent'
import { changeArea, type GateVerdict, summaryTransform, toolTarget, turnSummary } from './turn-summary'

test('a turn that hit the step cap gets a summary in plain words: what was changed, what did not work, and that nothing was checked after', () => {
  const log = [
    { tool: 'read_design', target: 'design/styles.css' },
    { tool: 'edit_design', target: 'design/styles.css' },
    { tool: 'edit_design', target: 'design/styles.css' },
    { tool: 'write_page', target: 'crap-noise', error: 'write_page crap-noise would take away gallery from the page. Nothing was written.' },
    { tool: 'preview_page', target: 'home' },
    { tool: 'edit_layout', target: 'article' },
    { tool: 'edit_design', target: 'design/tokens.yml' },
  ]
  const text = turnSummary(log, { steps: STEP_LIMIT, stepLimit: STEP_LIMIT, finishReason: 'stop', lastStepText: false }, 'de') ?? ''
  assert.match(text, /^Diese Antwort hat ihre Grenze von 40 Schritten erreicht/)
  assert.match(text, /Was in dieser Antwort geschehen ist:\n- 3 Änderungen am Aussehen sind gespeichert\.\n- Eine Änderung an den Seiten hat nicht geklappt\.\n- Eine Änderung an den Farben und Schriften ist gespeichert\./)
  assert.match(text, /Dazu habe ich 2-mal nachgelesen oder geprüft\./)
  assert.match(text, /Ob die letzte Änderung wirkt, wurde nicht mehr geprüft\./)
  // No tool names, file names or error texts: those are in the steps.
  for (const word of ['edit_design', 'write_page', 'styles.css', 'tokens.yml', 'crap-noise', 'gallery', 'Protokoll']) assert.equal(text.includes(word), false, word)
  const english = turnSummary([], { steps: 3, stepLimit: STEP_LIMIT, finishReason: 'length', lastStepText: true }, 'en') ?? ''
  assert.match(english, /^This reply was stopped before I could finish writing it\.\n\nWhat happened in this reply:\n- Nothing was changed\./)
  // A turn that ended with an answer gets nothing.
  assert.equal(turnSummary(log, { steps: 12, stepLimit: STEP_LIMIT, finishReason: 'stop', lastStepText: true }, 'de'), null)
  assert.equal(toolTarget({ slug: 'home', slots: {} }), 'home')
  assert.equal(toolTarget({ slugs: ['a', 'b', 'c', 'd'] }), 'a, b, c and 1 more')
})

test('a change is named by the part of the site it touched', () => {
  assert.equal(changeArea('edit_design', 'design/nav.yml'), 'menu')
  assert.equal(changeArea('copy_menu', ''), 'menu')
  assert.equal(changeArea('write_design', 'design/labels.yml'), 'labels')
  assert.equal(changeArea('edit_design', 'design/brief.md'), 'brief')
  assert.equal(changeArea('add_rule', ''), 'rules')
  assert.equal(changeArea('edit_section', 'cards'), 'look')
  assert.equal(changeArea('fork_layout', 'article'), 'look')
  assert.equal(changeArea('set_slot', 'home'), 'pages')
  assert.equal(changeArea('write_place', 'hof'), 'events')
  assert.equal(changeArea('svg_edit', 'logo.svg'), 'pictures')
  assert.equal(changeArea('set_asset', 'logo'), 'pictures')
  assert.equal(changeArea('save_reference', 'example.org'), 'other')
  const english = turnSummary([{ tool: 'write_event', target: 'fest', error: 'x' }, { tool: 'write_event', target: 'fest', error: 'y' }], { steps: 40, stepLimit: 40, finishReason: 'stop', lastStepText: false }, 'en') ?? ''
  assert.match(english, /- 2 changes to events and places did not work\./)
})

test('a turn cut off while the reply gate holds its last design change says that change is not done, without the check\'s words', () => {
  const log = [
    { tool: 'edit_design', target: 'design/styles.css' },
    { tool: 'measure', target: '.menu' },
  ]
  const end = { steps: STEP_LIMIT, stepLimit: STEP_LIMIT, finishReason: 'stop', lastStepText: false }
  const held = turnSummary(log, end, 'en', { blocking: true, unchanged: true, failing: ['menu centred in the bar'] }) ?? ''
  assert.match(held, /The last change to the look is not done yet: the page does not look any different\./)
  assert.equal(held.includes('was not checked'), false)
  const german = turnSummary(log, end, 'de', { blocking: true, unchanged: false, failing: ['.menu left 12px'] }) ?? ''
  assert.match(german, /Die letzte Änderung am Aussehen ist noch nicht fertig: die Seite sieht noch nicht so aus, wie sie soll\./)
  assert.equal(german.includes('12px'), false)
  assert.match(turnSummary(log, end, 'en', { blocking: true, unchanged: false, failing: [] }) ?? '', /The last change to the look is not done yet\./)
  // measure counts as a check, and a gate that does not hold adds nothing.
  const passed = turnSummary(log, end, 'en', { blocking: false, unchanged: false, failing: [] }) ?? ''
  assert.equal(/not done|was not checked/.test(passed), false)
})

async function run(parts: TextStreamPart<ToolSet>[], gate?: () => GateVerdict): Promise<TextStreamPart<ToolSet>[]> {
  const out: TextStreamPart<ToolSet>[] = []
  const stream = new ReadableStream<TextStreamPart<ToolSet>>({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    },
  }).pipeThrough(summaryTransform({ stepLimit: 2, language: 'en', gate })())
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
  assert.match(text, /- A change to the pages did not work\./)
  assert.equal(text.includes('a page name does not start'), false)
})

test('the stream summary reads the reply gate when the turn ends', async () => {
  const parts = await run(
    [
      { type: 'start' },
      ...step('tool-calls', [{ type: 'tool-call', toolCallId: 'c1', toolName: 'edit_design', input: { path: 'design/styles.css' } } as never]),
      ...step('tool-calls'),
      { type: 'finish', finishReason: 'tool-calls', totalUsage: {} as never },
    ],
    () => ({ blocking: true, unchanged: true, failing: [] }),
  )
  const text = (parts.find((part) => part.type === 'text-delta') as { text: string }).text
  assert.match(text, /- One change to the look is saved\./)
  assert.match(text, /The last change to the look is not done yet: the page does not look any different\./)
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

test('a turn the person stops ends after the step it is on, keeps what it did, and says it was stopped', async () => {
  const { streamText, tool, jsonSchema } = await import('ai')
  const { MockLanguageModelV2, simulateReadableStream } = await import('ai/test')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-stop-'))
  try {
    initSite(root)
    let stopped = false
    let calls = 0
    const usage = { inputTokens: 10, outputTokens: 5, totalTokens: 15 }
    const model = new MockLanguageModelV2({
      doStream: async () => {
        calls += 1
        return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'tool-call', toolCallId: `c${calls}`, toolName: 'edit_design', input: '{"path":"styles.css"}' }, { type: 'finish', finishReason: 'tool-calls', usage }] as never[] }) } as never
      },
    })
    const run = agentRun('edit', root, { stopped: () => stopped })
    const result = streamText({
      model,
      prompt: 'Mach den Header rot',
      tools: <ToolSet>{
        edit_design: tool({
          inputSchema: jsonSchema({ type: 'object' }),
          execute: async () => {
            // The person presses stop during the second step.
            if (calls === 2) stopped = true
            return 'Updated design/styles.css.'
          },
        }),
      },
      stopWhen: run.stopWhen,
      experimental_transform: summaryTransform({ stepLimit: STEP_LIMIT, language: 'de', stopped: () => stopped }),
    })
    let text = ''
    for await (const piece of result.textStream) text += piece
    assert.equal(calls, 2, 'no step starts after the stop')
    assert.match(text, /^Angehalten, wie gewünscht\.\n\nWas in dieser Antwort geschehen ist:\n- 2 Änderungen am Aussehen sind gespeichert\./)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
