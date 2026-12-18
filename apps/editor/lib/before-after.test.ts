import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { generateText, streamText, tool, jsonSchema } from 'ai'
import { MockLanguageModelV2, simulateReadableStream } from 'ai/test'
import { initSite, writeLayout, writePage } from '@schlor/generator'
import { agentRun } from './agent'
import { ReplyGate, SAME_LOOK, compare } from './before-after'
import { closeBrowser } from './browser'
import { claimGateMiddleware, gatedModel, holdNote } from './claim-gate'
import { designTools } from './tools'
import { createVerifier } from './verify'

const CHROME = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((file) => fs.existsSync(file))
const call = { toolCallId: 'gate', messages: [] as never[] }
const usage = { inputTokens: 10, outputTokens: 5, totalTokens: 15 }

const picture = (width: number, height: number, paint?: (x: number, y: number) => number) => {
  const data = Buffer.alloc(width * height * 3, 255)
  if (paint) for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) data.fill(paint(x, y), (y * width + x) * 3, (y * width + x) * 3 + 3)
  return { width, height, data }
}

test('two pictures are compared by the share of pixels that differ, where, and their size', () => {
  const blank = picture(10, 10)
  assert.deepEqual(compare(blank, picture(10, 10)), { share: 0, box: null, sizeChange: undefined })
  const dot = compare(blank, picture(10, 10, (x, y) => (x >= 2 && x <= 3 && y === 5 ? 0 : 255)))
  assert.deepEqual(dot, { share: 0.02, box: { x0: 2, y0: 5, x1: 3, y1: 5 }, sizeChange: undefined })
  assert.equal(compare(blank, picture(10, 12)).sizeChange, 'the page went from 10px to 12px tall')
})

test('a small uniform recolouring counts as a visible change, and scattered or faint noise does not', () => {
  const page = (width: number, height: number, paint: (x: number, y: number) => [number, number, number]) => {
    const data = Buffer.alloc(width * height * 3)
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) data.set(paint(x, y), (y * width + x) * 3)
    return { width, height, data }
  }
  const white: [number, number, number] = [255, 255, 255]
  // A bar 40×16 in the schlor red on a white page, recoloured from #cf4545 to #d65050: the channels move by 7, 11 and 11.
  const bar = (color: [number, number, number]) => page(64, 48, (x, y) => (x >= 8 && x < 48 && y >= 16 && y < 32 ? color : white))
  const recoloured = compare(bar([0xcf, 0x45, 0x45]), bar([0xd6, 0x50, 0x50]))
  assert.equal(recoloured.share, (40 * 16) / (64 * 48))
  assert.deepEqual(recoloured.box, { x0: 8, y0: 16, x1: 47, y1: 31 })
  // Antialiasing along the bar's edge: every other pixel of its rim off by up to 20. A rounding of 2 everywhere.
  const rim = page(64, 48, (x, y) => (x >= 8 && x < 48 && y >= 16 && y < 32 ? [0xcf, 0x45, 0x45] : (y === 15 || y === 32) && x % 2 === 0 ? [235, 235, 235] : white))
  assert.deepEqual(compare(bar([0xcf, 0x45, 0x45]), rim), { share: 0, box: null, sizeChange: undefined })
  assert.equal(compare(bar([0xcf, 0x45, 0x45]), page(64, 48, (x, y) => (x >= 8 && x < 48 && y >= 16 && y < 32 ? [0xd1, 0x47, 0x43] : [253, 253, 253]))).share, 0)
  // A faint change the second look shows changing by itself is left out.
  assert.equal(compare(bar([0xcf, 0x45, 0x45]), bar([0xd6, 0x50, 0x50]), bar([0xcf, 0x45, 0x45])).share, 0)
})

/** A gate whose latest comparison says the change is not done. */
function heldGate(): ReplyGate {
  const gate = new ReplyGate()
  gate.latest = { id: 1, blocking: true, report: 'Before and after: nothing changed visibly on / at desktop, at rest.', unchanged: true, failing: [] }
  return gate
}

const stream = (parts: object[]) => ({ stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, ...parts] as never[] }) })
const words = (id: string, text: string) => [{ type: 'text-start', id }, { type: 'text-delta', id, delta: text }, { type: 'text-end', id }]

test('a reply that says done after a change the harness did not see change is held back once, and the model asked again', async () => {
  const prompts: unknown[] = []
  const model = new MockLanguageModelV2({
    doStream: async (options) => {
      prompts.push(options.prompt)
      return (prompts.length === 1
        ? stream([...words('a', 'Fertig, das Menü ist jetzt mittig.'), { type: 'finish', finishReason: 'stop', usage }])
        : stream([...words('b', 'Es hat sich nichts sichtbar geändert.'), { type: 'finish', finishReason: 'stop', usage }])) as never
    },
  })
  const gate = heldGate()
  const wrapped = gatedModel(gate, model).model
  assert.ok(wrapped)
  const result = streamText({ model: wrapped, prompt: 'Mach das Menü mittig' })
  assert.equal(await result.text, 'Es hat sich nichts sichtbar geändert.')
  assert.equal((await result.usage).totalTokens, 30)
  assert.equal(prompts.length, 2)
  const sent = prompts[1] as { role: string; content: { text?: string }[] }[]
  assert.equal(sent.at(-2)?.role, 'assistant')
  assert.equal(sent.at(-1)?.content[0].text, holdNote(gate.latest!.report))
  assert.equal(gate.heldFor, 1)
  assert.deepEqual(gatedModel(gate, model), {}, 'once held, the same comparison does not hold the reply again')
})

test('a step that calls a tool passes as it is, and nothing is held when the change was seen', async () => {
  let count = 0
  const model = new MockLanguageModelV2({
    doStream: async () => {
      count += 1
      return stream([{ type: 'tool-call', toolCallId: 't', toolName: 'measure', input: '{}' }, { type: 'finish', finishReason: 'tool-calls', usage }]) as never
    },
  })
  const gate = heldGate()
  const result = streamText({ model: gatedModel(gate, model).model!, prompt: 'x', tools: { measure: tool({ inputSchema: jsonSchema({ type: 'object' }), execute: async () => 'ok' }) } })
  await result.consumeStream()
  assert.equal(count, 1)
  assert.equal(gate.heldFor, 0)
  const seen = new ReplyGate()
  seen.latest = { id: 1, blocking: false, report: 'changed', unchanged: false, failing: [] }
  assert.deepEqual(gatedModel(seen, model), {})
})

test('generateText is held back the same way', async () => {
  let count = 0
  const model = new MockLanguageModelV2({
    doGenerate: async () => {
      count += 1
      return { content: [{ type: 'text', text: count === 1 ? 'Erledigt.' : 'Das hat nicht geklappt.' }], finishReason: 'stop', usage, warnings: [] } as never
    },
  })
  const gate = heldGate()
  const { wrapLanguageModel } = await import('ai')
  const result = await generateText({ model: wrapLanguageModel({ model, middleware: claimGateMiddleware(gate) }), prompt: 'x' })
  assert.equal(result.text, 'Das hat nicht geklappt.')
  assert.equal(count, 2)
})

function site() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'))
  initSite(root)
  writeLayout(path.join(root, 'design'), {
    name: 'band',
    purpose: 'A page with a header band.',
    slots: {},
    template: '{% extends "shell.njk" %}{% block body %}<div class="t-head"><nav class="t-nav">{{ title }}</nav></div><h1>{{ title }}</h1>{% endblock %}',
    style: '.t-head { position: relative; height: 80px; background: #eee; }\n.t-nav { position: absolute; top: 22px; left: 40px; height: 40px; }\n.t-unused { color: red; }\n',
  })
  writePage(root, { slug: 'band', layout: 'band', title: { de: 'Band' }, slots: {} })
  return root
}

test('in a browser: an edit that changes nothing visible, or whose done check fails, may not be called done', { skip: CHROME ? false : 'no Chrome on this machine', timeout: 120_000 }, async () => {
  process.env.BROWSER_PATH = CHROME
  process.env.BROWSER_NO_SANDBOX = '1'
  try {
    const root = site()
    const verifier = createVerifier()
    const tools = designTools(root, { verifier })
    await tools.edit_layout.execute!({ name: 'band', part: 'style', find: '.t-unused { color: red; }', replace: '.t-unused { color: blue; }' }, call)
    const check = { what: 'menu centred vertically in the band', selector: '.t-nav', width: 'desktop', centred_in: '.t-head', axis: 'vertical', within: 0.5 }
    const unseen = String(
      await tools.edit_layout.execute!(
        { name: 'band', part: 'style', find: '.t-unused { color: blue; }', replace: '.t-unused { color: green; }', scope: { kind: 'page', name: 'band' }, done_checks: [check] },
        call,
      ),
    )
    assert.match(unseen, /Scope page band: reaches 1 page \(\/band\/\)\. Checked: \/band\/\./)
    assert.match(unseen, /Before and after: nothing changed visibly on \/band\/ at phone, at rest; \/band\/ at desktop, at rest\./)
    assert.match(unseen, /FAILS: menu centred vertically in the band \(\/band\/, desktop: 2px below the vertical centre\)/)
    assert.match(unseen, /So the change is not done: do not say it is\./)
    assert.equal(verifier.gate.pendingHold()?.blocking, true)
    assert.deepEqual([verifier.gate.latest?.unchanged, verifier.gate.latest?.failing], [true, ['menu centred vertically in the band']])

    const fixed = String(await tools.edit_layout.execute!({ name: 'band', part: 'style', find: 'top: 22px;', replace: 'top: 20px;', scope: { kind: 'layout', name: 'band' } }, call))
    assert.match(fixed, /Before and after, since this reply's first design change: changed on \/band\/ at phone, at rest \(.*\); \/band\/ at desktop, at rest/)
    assert.match(fixed, /holds: menu centred vertically in the band \(\/band\/, desktop: vertically 0px off\)/)
    assert.equal(fixed.includes('not done'), false)
    assert.equal(verifier.gate.pendingHold(), null)

    await assert.rejects(
      () => Promise.resolve(tools.edit_layout.execute!({ name: 'band', part: 'style', find: 'top: 20px;', replace: 'top: 21px;', done_checks: [{ what: 'x', selector: '.t-nav' }] }, call)),
      /says nothing to test.*Nothing was written/,
    )
    assert.match(fs.readFileSync(path.join(root, 'design', 'layouts', 'band', 'style.css'), 'utf8'), /top: 20px;/)
  } finally {
    await closeBrowser()
    delete process.env.BROWSER_PATH
    delete process.env.BROWSER_NO_SANDBOX
  }
})

test('in a browser: a section edit lists the pages of the layouts that show it and is compared before and after', { skip: CHROME ? false : 'no Chrome on this machine', timeout: 120_000 }, async () => {
  process.env.BROWSER_PATH = CHROME
  process.env.BROWSER_NO_SANDBOX = '1'
  try {
    const root = site()
    const verifier = createVerifier()
    const tools = designTools(root, { verifier })
    const result = String(
      await tools.edit_section.execute!({ name: 'card', part: 'style', find: '/* Scoped to the card: :scope is the card itself. */', replace: '/* The card. */' }, call),
    )
    assert.match(result, /Scope section card \(in layouts home\): reaches 1 page \(\/\)\. Checked: \/\./)
    assert.match(result, /Before and after: nothing changed visibly on \/ at phone, at rest; \/ at desktop, at rest\./)
    assert.equal(verifier.gate.latest?.unchanged, true)
  } finally {
    await closeBrowser()
    delete process.env.BROWSER_PATH
    delete process.env.BROWSER_NO_SANDBOX
  }
})

test('in a browser: through the agent loop, a claim after an unseen change is held and the model is told what the harness saw', { skip: CHROME ? false : 'no Chrome on this machine', timeout: 120_000 }, async () => {
  process.env.BROWSER_PATH = CHROME
  process.env.BROWSER_NO_SANDBOX = '1'
  try {
    const root = site()
    const prompts: { role: string; content: unknown }[][] = []
    const model = new MockLanguageModelV2({
      doGenerate: async (options) => {
        prompts.push(options.prompt as never)
        const steps = [
          { type: 'tool-call', toolCallId: 'e1', toolName: 'edit_layout', input: JSON.stringify({ name: 'band', part: 'style', find: 'color: red;', replace: 'color: green;' }) },
          { type: 'text', text: 'Fertig: das Menü ist jetzt mittig.' },
          { type: 'text', text: 'Das hat nichts sichtbar geändert; das Menü sitzt weiter 2px tiefer.' },
        ]
        const part = steps[Math.min(prompts.length - 1, 2)]
        return { content: [part], finishReason: part.type === 'tool-call' ? 'tool-calls' : 'stop', usage, warnings: [] } as never
      },
    })
    const result = await generateText({ model, ...agentRun('edit', root), messages: [{ role: 'user', content: 'Mach das Menü mittig' }] })
    assert.equal(result.text, 'Das hat nichts sichtbar geändert; das Menü sitzt weiter 2px tiefer.')
    assert.equal(prompts.length, 3)
    assert.match(JSON.stringify(prompts[2].at(-1)), /nothing changed visibly on \/band\//)
  } finally {
    await closeBrowser()
    delete process.env.BROWSER_PATH
    delete process.env.BROWSER_NO_SANDBOX
  }
})

test('in a browser: a change meant to look the same passes when nothing changed visibly, and is held back when something did', { skip: CHROME ? false : 'no Chrome on this machine', timeout: 180_000 }, async () => {
  process.env.BROWSER_PATH = CHROME
  process.env.BROWSER_NO_SANDBOX = '1'
  try {
    const root = site()
    const verifier = createVerifier()
    const tools = designTools(root, { verifier })
    const scope = { kind: 'page', name: 'band' }
    // A tidy-up of two rules in one call: looked at once, and nothing changed visibly is success.
    const tidy = String(
      await tools.edit_layout.execute!(
        { name: 'band', part: 'style', look: 'same', scope, edits: [{ find: '.t-unused { color: red; }', replace: '.t-unused { color: green; }' }, { find: 'left: 40px;', replace: 'left: 40px; /* the menu */' }] },
        call,
      ),
    )
    assert.match(tidy, /^Replaced 2 matches in layouts\/band\/style\.css\./)
    assert.match(tidy, /Before and after: nothing changed visibly on \/band\/ at phone, at rest; \/band\/ at desktop, at rest, as this change meant\./)
    assert.equal(tidy.includes('not done'), false)
    assert.equal(verifier.gate.latest?.id, 1)
    assert.equal(verifier.gate.pendingHold(), null)

    // A change meant to be seen, then a tidy-up after it: the tidy-up is compared with the page just before it.
    const moved = String(await tools.edit_layout.execute!({ name: 'band', part: 'style', find: 'top: 22px;', replace: 'top: 30px;', scope }, call))
    assert.match(moved, /Before and after, since this reply's first design change: changed on \/band\//)
    const after = String(await tools.edit_layout.execute!({ name: 'band', part: 'style', find: 'color: green;', replace: 'color: blue;', look: 'same', scope }, call))
    assert.match(after, /nothing changed visibly on \/band\/ at phone, at rest; \/band\/ at desktop, at rest, as this change meant\./)
    assert.equal(verifier.gate.pendingHold(), null)

    // A tidy-up that moves something is a failure that holds the reply back, like a failing done check.
    const broken = String(await tools.edit_layout.execute!({ name: 'band', part: 'style', find: 'top: 30px;', replace: 'top: 10px;', look: 'same', scope }, call))
    assert.match(broken, /This change was meant to look the same, but it changed visibly on \/band\/ at phone, at rest \(/)
    assert.match(broken, /So the change is not done: do not say it is\..*undo or fix what changed, or tell the person in plain words what they will see that is wrong, without measurements/)
    assert.deepEqual([verifier.gate.latest?.blocking, verifier.gate.latest?.unchanged, verifier.gate.latest?.failing], [true, false, [SAME_LOOK]])

    const prompts: unknown[] = []
    const model = new MockLanguageModelV2({
      doStream: async (options) => {
        prompts.push(options.prompt)
        return (prompts.length === 1
          ? stream([...words('a', 'Aufgeräumt, alles sieht aus wie vorher.'), { type: 'finish', finishReason: 'stop', usage }])
          : stream([...words('b', 'Beim Aufräumen ist das Menü nach oben gerutscht.'), { type: 'finish', finishReason: 'stop', usage }])) as never
      },
    })
    const wrapped = gatedModel(verifier.gate, model).model
    assert.ok(wrapped)
    const result = streamText({ model: wrapped, prompt: 'Räum das auf' })
    assert.equal(await result.text, 'Beim Aufräumen ist das Menü nach oben gerutscht.')
    assert.match(JSON.stringify(prompts[1]), /meant to look the same, but it changed visibly/)
    assert.match(JSON.stringify(prompts[1]), /tell the person in plain words what they will see that is wrong/)
  } finally {
    await closeBrowser()
    delete process.env.BROWSER_PATH
    delete process.env.BROWSER_NO_SANDBOX
  }
})
