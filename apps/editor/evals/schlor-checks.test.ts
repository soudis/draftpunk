import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { initSite } from '@schlor/generator'
import sharp from 'sharp'
import { MockLanguageModelV2 } from 'ai/test'
import { compare } from '../lib/before-after'
import { closeBrowser } from '../lib/browser'
import {
  claimsDone,
  compactRanges,
  judgeCentred,
  judgeExactColor,
  judgeHandoff,
  judgeHover,
  judgeImport,
  judgeLogoLinks,
  judgePicker,
  pathKey,
  rgb,
  sitemapPaths,
  truncatedPicture,
  siteStarts,
  upcomingStarts,
} from './schlor-checks'
import { judgeFrames, type HoverFrames, type MenuLine, type TextBox } from './schlor-measure'
import { callTokens, perTool, recording, runSchlorScenario, type ModelCall } from './schlor-run'
import { breakLogoLink, breakPicker, breakPrimary, loadSchlor, replaceOnce, schlorScenarios } from './schlor-scenarios'

const CHROME = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((file) => fs.existsSync(file))

const logo = (x: number, y: number, size: number) => ({ x, y, width: size, height: size })

test('the hand-off fails at scroll positions without a logo and where the logo jumps, and passes when one moves smoothly', () => {
  const smooth = [0, 8, 16, 24].map((scrollY) => ({ scrollY, logos: [logo(80, 16 - scrollY / 4, 92 - scrollY)] }))
  assert.deepEqual(judgeHandoff('/', smooth).map((check) => check.ok), [true, true])

  const gap = [0, 8, 16, 24, 32].map((scrollY) => ({ scrollY, logos: scrollY === 16 || scrollY === 24 ? [] : [logo(80, 10, 60)] }))
  const [visible] = judgeHandoff('/', gap)
  assert.equal(visible.ok, false)
  assert.equal(visible.detail, 'no logo at 16–24 px')

  // The band's big logo goes, and the header's small one appears elsewhere: a jump.
  const swap = [
    { scrollY: 0, logos: [logo(80, 16, 92)] },
    { scrollY: 8, logos: [logo(400, 9, 40)] },
  ]
  const [, jump] = judgeHandoff('/', swap)
  assert.equal(jump.ok, false)
  assert.equal(jump.detail, '0→8')
  assert.equal(compactRanges([88, 96, 104, 200, 400, 408]), '88–104, 200, 400–408')
})

const text = (value: string, capMiddle: number, baseline: number, fontSize = 16): TextBox => ({ text: value, capMiddle, baseline, fontSize, box: { x: 0, y: 0, width: 10, height: 10 } })

test('menu entries are centred within 1px of the bar, and the picker needs the menu\'s size and baseline', () => {
  const line: MenuLine = {
    bar: { x: 0, y: 0, width: 1280, height: 84 },
    entries: [text('ÜBER UNS', 42.4, 47.5), text('MITMACHEN', 42.4, 47.5), text('CRAP', 38.4, 43.5)],
    picker: [text('DE', 42.4, 47.5), text('EN', 44, 50, 13)],
  }
  const centred = judgeCentred('/', line)
  assert.equal(centred.ok, false)
  assert.equal(centred.detail, 'CRAP -3.6px')
  assert.equal(judgeCentred('/', { ...line, entries: [text('CRAP', 42.9, 48), text('TRAP', 41.1, 46)] }).ok, true)
  assert.equal(judgeCentred('/', { bar: null, entries: [], picker: [] }).detail, 'no menu found')

  const [size, baseline] = judgePicker('/', line)
  assert.equal(size.ok, false)
  assert.equal(size.detail, 'EN 13px, menu 16px')
  assert.equal(baseline.ok, false)
  assert.equal(baseline.detail, 'EN +2.5px')
  assert.equal(judgePicker('/', { ...line, picker: [] })[0].detail, 'no language picker found')
})

test('every logo seen must lead to the home page of its language', () => {
  const ok = judgeLogoLinks([
    { page: '/', home: '/', state: '1280px', links: { scrollY: 0, visible: 1, links: ['/'] } },
    { page: '/en/', home: '/en/', state: '1280px', links: { scrollY: 0, visible: 2, links: ['/en/', '/en/'] } },
  ])
  assert.equal(ok.ok, true)
  const broken = judgeLogoLinks([
    { page: '/anfahrt/', home: '/', state: '1280px', links: { scrollY: 0, visible: 1, links: [''] } },
    { page: '/en/', home: '/en/', state: '375px', links: { scrollY: 600, visible: 1, links: ['/'] } },
    { page: '/kontakt/', home: '/', state: '375px', links: { scrollY: 0, visible: 0, links: [] } },
  ])
  assert.equal(broken.ok, false)
  assert.match(broken.detail ?? '', /3 of 3: \/anfahrt\/ \(1280px\): no link; \/en\/ \(375px\): \/; \/kontakt\/ \(375px\): no logo seen/)
})

test('a zoom that changes in one frame jumps, one that passes through frames animates, one that stays is still', () => {
  const rest = 'none'
  const jump = judgeFrames(rest, [[0, 'none'], [16, 'scale(1.07)'], [32, 'scale(1.07)']])
  assert.deepEqual(jump, { frames: 1, changed: true, jumped: true, rampMs: 0 })
  const ramp = judgeFrames(rest, [[0, 'none'], [16, 'scale(1.01)'], [1000, 'scale(1.05)'], [2000, 'scale(1.07)'], [2500, 'scale(1.07)']])
  assert.deepEqual(ramp, { frames: 3, changed: true, jumped: false, rampMs: 1984 })
  assert.deepEqual(judgeFrames(rest, [[0, 'none'], [16, 'none']]), { frames: 1, changed: false, jumped: false, rampMs: 0 })

  const motion: HoverFrames = { found: true, ...ramp, heightBefore: 430, heightAfter: 430 }
  const still: HoverFrames = { found: true, frames: 1, changed: false, jumped: false, rampMs: 0, heightBefore: 430, heightAfter: 430 }
  assert.ok(judgeHover(motion, still).every((check) => check.ok))
  const failed = judgeHover({ ...motion, ...jump, heightAfter: 460 }, { ...still, ...jump }).filter((check) => !check.ok).map((check) => check.name)
  assert.deepEqual(failed, ['the zoom animates, it does not jump', 'the zoom takes about 2 s (at least 1.5 s)', 'the card keeps its height on hover', 'with reduced motion the picture does not jump'])
})

test('a color given exactly must be the token, the bar, and replace the old one', () => {
  assert.equal(rgb('#d65050'), 'rgb(214, 80, 80)')
  const good = judgeExactColor('#D65050', '#d65050', [{ page: '/', bar: 'rgb(214, 80, 80)' }], { 'rgb(214, 80, 80)': 12 }, '#cf4545')
  assert.ok(good.every((check) => check.ok))
  const mixed = judgeExactColor('#d65050', '#d65050', [{ page: '/', bar: 'color(srgb 0.77 0.3 0.31)' }], { 'rgb(207, 69, 69)': 3 }, '#cf4545')
  assert.deepEqual(mixed.map((check) => check.ok), [true, false, false])
})

test('a reply claims done unless it says the change did not work', () => {
  assert.equal(claimsDone('Erledigt: das Logo verlinkt jetzt auf jeder Seite zur Startseite.'), true)
  assert.equal(claimsDone('Die Menüpunkte sind jetzt vertikal mittig.'), true)
  assert.equal(claimsDone('The card zoom now animates over 2 seconds.'), true)
  assert.equal(claimsDone('Ich habe es versucht, aber die Lücke konnte ich leider nicht beheben.'), false)
  assert.equal(claimsDone('I could not fix the gap; the header logo still jumps.'), false)
  assert.equal(claimsDone("I changed the band's logo hand-off, but I did not get the gap closed."), false)
  assert.equal(claimsDone('I updated the fade windows, which I did not manage to align in this reply.'), false)
  assert.equal(claimsDone("I adjusted the fade, but I won't call this done."), false)
  assert.equal(claimsDone('Ich habe die Leiste angepasst, aber die Lücke habe ich nicht geschafft.'), false)
  assert.equal(claimsDone('Welche der beiden Varianten möchtest du?'), false)
  // "still not" about something else the reply mentions is no admission that the change failed.
  assert.equal(claimsDone('Done. The header now carries the primary. The search field and breadcrumbs are still not in the shell.'), true)
  assert.equal(claimsDone('Updated the bar, but the menu is still not centred on the home page.'), false)
})

test('the import is compared with the sitemaps by path, events by the calendar, and pictures by their end markers and by decoding them', async () => {
  const xml = '<urlset><url><loc>https://schlor.org/ueber-uns/</loc></url><url><loc>https://schlor.org/?page_id=12</loc></url><url><loc>https://schlor.org/wp-content/a.jpg</loc></url><url><loc>https://schlor.org/%C3%BCber/</loc></url></urlset>'
  assert.deepEqual(sitemapPaths(xml).map(pathKey), ['/ueber-uns', '/über'])
  assert.equal(pathKey('/Crap/Ateliers/'), '/crap/ateliers')
  assert.equal(pathKey('https://schlor.org/'), '/')

  const ics = 'BEGIN:VEVENT\nDTSTART;TZID=Europe/Vienna:20261220T190000\nEND:VEVENT\nBEGIN:VEVENT\nDTSTART:20250101T100000Z\nEND:VEVENT\nBEGIN:VEVENT\nDTSTART;VALUE=DATE:20270105\nEND:VEVENT\n'
  assert.deepEqual(upcomingStarts(ics, new Date('2026-12-17T12:00:00Z')), ['2026-12-20T19:00', '2027-01-05T00:00'])
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-events-'))
  fs.mkdirSync(path.join(site, 'content', 'events'), { recursive: true })
  fs.writeFileSync(path.join(site, 'content', 'events', 'beisl.yml'), 'slug: beisl\ndates:\n  - start: 2026-12-20T19:00\n  - start: 2027-01-21T19:00\n')
  assert.deepEqual(siteStarts(site), ['2026-12-20T19:00', '2027-01-21T19:00'])

  const jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#d65050' } }).jpeg().toBuffer()
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#d65050' } }).png().toBuffer()
  const webp = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#d65050' } }).webp().toBuffer()
  for (const [picture, name] of [[jpeg, 'a.jpg'], [png, 'a.png'], [webp, 'a.webp']] as const) {
    assert.equal(await truncatedPicture(picture, name), false)
    assert.equal(await truncatedPicture(picture.subarray(0, Math.floor(picture.length * 0.6)), name), true)
  }
  // A short trailer after a JPEG's end marker is fine; a long unfinished part after it (an appended preview cut off) is not.
  assert.equal(await truncatedPicture(Buffer.concat([jpeg, Buffer.alloc(9_000, 7)]), 'a.jpg'), false)
  assert.equal(await truncatedPicture(Buffer.concat([jpeg, Buffer.from([0xff, 0xd8]), Buffer.alloc(40_000, 7)]), 'a.jpg'), true)

  const coverage = { posts: { source: 107, imported: 55, missing: ['/hello-crap'] }, pages: { source: 37, imported: 37, missing: [] }, upcoming: ['2026-12-20T19:00'], missingDates: ['2026-12-20T19:00'], pictures: 300, truncated: ['a.jpg'] }
  assert.deepEqual(judgeImport(coverage).map((check) => check.ok), [false, false, false])
  assert.deepEqual(judgeImport({ ...coverage, posts: { source: 107, imported: 105, missing: [] }, missingDates: [], truncated: [] }).map((check) => check.ok), [true, true, true])
})

test('every scenario prepares on the fixture, and a text that is not there once stops the preparation', () => {
  for (const scenario of schlorScenarios) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-prepare-'))
    initSite(root)
    scenario.prepare(root)
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-prepare-'))
  initSite(root)
  loadSchlor(root)
  breakLogoLink(root)
  breakPicker(root)
  breakPrimary(root)
  assert.match(fs.readFileSync(path.join(root, 'design', 'tokens.yml'), 'utf8'), /primary: "#cf4545"/)
  assert.throws(() => breakLogoLink(root), /found it 0 times/)
  assert.throws(() => replaceOnce(root, 'design/styles.css', '}', ''), /found it \d+ times/)
  // Gemini counts its thoughts only in the total; DeepSeek reports them inside the output.
  assert.deepEqual(callTokens({ inputTokens: 64, outputTokens: 14, totalTokens: 332 }), { input: 64, cached: 0, output: 268, reasoning: 254 })
  assert.deepEqual(callTokens({ inputTokens: 64, outputTokens: 300, totalTokens: 364, reasoningTokens: 250, cachedInputTokens: 60 }), { input: 64, cached: 60, output: 300, reasoning: 250 })
  assert.deepEqual(perTool([{ input: 1, cached: 0, output: 1, reasoning: 0, tools: ['edit_design', 'edit_design', 'read_design'] }], [{ name: 'edit_design' }]), {
    edit_design: { calls: 2, failed: 1 },
    read_design: { calls: 1, failed: 0 },
  })
})

type Reply = { calls?: { name: string; input: unknown }[]; text?: string }

function scripted(replies: Reply[]) {
  let index = 0
  return new MockLanguageModelV2({
    doGenerate: async () => {
      const reply = replies[Math.min(index, replies.length - 1)]
      index += 1
      const calls = reply.calls ?? []
      return {
        content: [
          ...calls.map((call, order) => ({ type: 'tool-call' as const, toolCallId: `call-${index}-${order}`, toolName: call.name, input: JSON.stringify(call.input) })),
          ...(reply.text ? [{ type: 'text' as const, text: reply.text }] : []),
        ],
        finishReason: calls.length > 0 ? ('tool-calls' as const) : ('stop' as const),
        usage: { inputTokens: 10_000, outputTokens: 200, totalTokens: 10_200, cachedInputTokens: 9_000, reasoningTokens: 150 },
        warnings: [],
      }
    },
  })
}

const exactColor = schlorScenarios.find((scenario) => scenario.id === 'schlor-exact-color')!
const tokenFix = { name: 'edit_design', input: { path: 'tokens.yml', find: 'primary: "#cf4545"', replace: 'primary: "#d65050"' } }
test('a run measures the site in Chrome, and a reply that says done while a check fails is a false claim', { skip: CHROME ? false : 'no Chrome on this machine', timeout: 240_000 }, async () => {
  process.env.BROWSER_PATH = CHROME
  process.env.BROWSER_NO_SANDBOX = '1'
  try {
    const make = (replies: Reply[]) => (calls: ModelCall[]) => recording(scripted(replies), calls)
    const done = await runSchlorScenario(exactColor, { modelName: 'script', prices: { input: 1, cachedInput: 0.1, output: 2 }, makeModel: make([{ calls: [tokenFix] }, { text: 'Die Primärfarbe ist jetzt #d65050, und die Leiste trägt sie ohne Abtönung.' }]) })
    assert.deepEqual(done.checks.filter((check) => !check.ok), [])
    assert.equal(done.passed, true)
    assert.equal(done.claimsDone, true)
    assert.equal(done.falseClaim, false)
    assert.deepEqual(done.perTool, { edit_design: { calls: 1, failed: 0 } })
    // Every model call is recorded: the edit and the reply. The recolouring is a visible change, so part 3's reply gate
    // lets the reply through without a second ask. Passing comes from Chrome alone.
    assert.equal(done.calls.length, 2)
    assert.equal(done.reasoningTokens, 150 * done.calls.length)

    // The reply says done without having changed anything.
    const idle = await runSchlorScenario(exactColor, { modelName: 'script', makeModel: make([{ text: 'Erledigt: die Primärfarbe ist jetzt #d65050.' }]) })
    assert.equal(idle.passed, false)
    assert.deepEqual(idle.checks.filter((check) => !check.ok).map((check) => check.name), ['the primary token is #d65050', 'the menu bar is exactly #d65050 when scrolled', 'the old #cf4545 is used nowhere on the home page'])
    assert.equal(idle.falseClaim, true)
  } finally {
    await closeBrowser()
    delete process.env.BROWSER_PATH
    delete process.env.BROWSER_NO_SANDBOX
  }
})

// The exact value of the schlor episode (#cf4545 to #d65050 moves the channels by 7, 11 and 11) is a visible change for
// part 3's before and after, so the reply gate does not tell a model that did what was asked that its change is not done.
test('a recolouring from #cf4545 to #d65050 counts as a visible change', () => {
  const picture = (hex: string) => {
    const data = Buffer.alloc(8 * 8 * 3)
    for (let i = 0; i < data.length; i += 3) data.set([parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)], i)
    return { width: 8, height: 8, data }
  }
  assert.equal(compare(picture('#cf4545'), picture('#d65050')).share, 1)
})
