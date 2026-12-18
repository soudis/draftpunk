import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import sharp from 'sharp'
import { generate, initSite, writeLayout, writePage } from '@schlor/generator'
import { closeBrowser } from './browser'
import { checkStates, doneCheckProblem, judge, runDoneChecks, type DoneCheck } from './done-checks'
import { describeMeasurement, gapBetween, measurePage, relationLine, type Measured } from './measure'
import { lookTools } from './look-tools'
import { applyState, frameStrip, missingPage, openPreview, scrollPositions, stateLabel, statesOf } from './page-states'
import { ScreenshotStore } from './screenshots'
import { changeBetween, describeFrames, describeStateChange, watchPositions, watchScroll, watchState, type WatchItem } from './state-watch'

const CHROME = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((file) => fs.existsSync(file))

test('a state is read from a tool input, and a scroll range becomes evenly spaced frames', () => {
  assert.deepEqual(scrollPositions(0, 600), [0, 200, 400, 600])
  assert.deepEqual(scrollPositions(600, 0, 3), [0, 300, 600])
  assert.deepEqual(scrollPositions(0, 900, 10).length, 6)
  assert.deepEqual(statesOf({ scroll: 0, scroll_to: 300, frames: 2, hover: '.card' }), [
    { hover: '.card', scroll: 0 },
    { hover: '.card', scroll: 300 },
  ])
  assert.deepEqual(statesOf({ scroll: 120, reduced_motion: true }), [{ reducedMotion: true, scroll: 120 }])
  assert.equal(stateLabel({}), 'at rest')
  assert.equal(stateLabel({ scroll: 300, hover: '.card', reducedMotion: true }), 'scrolled 300px, hover .card, reduced motion')
  assert.deepEqual(statesOf({ open: ' menu ', hover: 'nav a' }), [{ open: 'menu', hover: 'nav a' }])
  assert.equal(stateLabel({ open: 'menu', hover: 'nav a' }), 'menu open, hover nav a')
  assert.equal(stateLabel({ open: 'summary' }), 'opened with summary')
  assert.deepEqual(checkStates({ what: 'menu shown', selector: 'nav', open: 'menu', visible: true }), [{ open: 'menu' }])
  assert.deepEqual(watchPositions(0, 100), [0, 20, 40, 60, 80, 100])
  assert.equal(watchPositions(0, 900, 13).length, 13)
})

const item = (over: Partial<WatchItem> = {}): WatchItem => ({ x: 0, y: 0, w: 100, h: 40, o: 1, v: true, inView: true, f: true, ...over })

test('frames of a scroll are described: a gap between two logos, a part that comes back, a fixed part that fades, a new overlap', () => {
  const watched = { labels: ['svg.big', 'img.small', 'div.bar', 'a "Home"', 'a "Menu"'], kinds: ['logo', 'logo', 'fixed', 'fixed-part', 'fixed-part'] }
  const frames = [0, 100, 200, 300].map((y, index) => ({
    y,
    items: [
      item({ v: index === 0, f: false }),
      item({ v: index === 3, x: 600 }),
      item({ v: index !== 1 && index !== 3, o: index === 3 ? 0 : 1 }),
      item({ x: 0 }),
      item({ x: index >= 2 ? 50 : 200 }),
    ],
  }))
  const found = describeFrames(watched, frames, () => false, 1280 * 800)
  assert.deepEqual(found, [
    'No logo is visible at scroll 100px, 200px (one is at 0px and 300px).',
    'div.bar disappears at scroll 100px and is back at 200px.',
    'a "Home" overlaps a "Menu" at scroll 200px.',
  ])
  const fading = describeFrames({ labels: ['header'], kinds: ['fixed'] }, [0, 100].map((y, index) => ({ y, items: [item({ v: index === 0, o: index === 0 ? 1 : 0 })] })), () => false, 1e6)
  assert.deepEqual(fading, ['header stays on screen but is not visible from scroll 100px on (opacity 0).'])
})

test('moving with the page or staying put is no change; moving against the scroll or resizing is', () => {
  assert.equal(changeBetween(item({ y: 100 }), item({ y: 0 }), 100), 0)
  assert.equal(changeBetween(item({ y: 10 }), item({ y: 10 }), 100), 0)
  assert.equal(changeBetween(item({ y: 10 }), item({ y: 30 }), 100), 20)
  assert.equal(changeBetween(item({ h: 40 }), item({ h: 80 }), 4), 40)
})

test('a change an element shares with the element around it is told once, for the outer one', () => {
  const watched = { labels: ['ul.sub', 'li', 'svg', 'path'], kinds: ['target', 'target', 'target', 'target'] }
  const rest = { y: 0, items: [item({ v: false }), item({ v: false }), item({ o: 0.75, x: 500 }), item({ o: 0.75, x: 500 })] }
  const after = { y: 0, items: [item({ y: 64 }), item({ y: 70 }), item({ x: 500 }), item({ x: 500 })] }
  const contains = (outer: number, inner: number) => (outer === 0 && inner === 1) || (outer === 2 && inner === 3)
  assert.deepEqual(describeStateChange(watched, rest, after, { width: 1280, height: 800 }, contains), ['ul.sub appears at x 0, y 64, 100×40.', 'svg changes opacity from 0.75 to 1.'])
})

test('a hover state says what appears, grows, moves and reaches past the edge', () => {
  const watched = { labels: ['div.card', 'img.pic', 'ul.sub', 'a "x"'], kinds: ['target', 'target', 'target', 'logo'] }
  const rest = { y: 0, items: [item(), item({ w: 200, h: 100 }), item({ v: false, inView: false }), item()] }
  const after = { y: 0, items: [item(), item({ w: 220, h: 110 }), item({ x: 1200, w: 200, h: 150 }), undefined as unknown as WatchItem] }
  assert.deepEqual(describeStateChange(watched, rest, after, { width: 1280, height: 800 }, () => false), [
    'img.pic changes size from 200×100 to 220×110.',
    'ul.sub appears at x 1200, y 0, 200×150, and reaches past the right edge (to 1400px of 1280px).',
  ])
})

const box = (x: number, y: number, w: number, h: number, baseline: number | null = null): Measured => ({ selector: '', count: 1, label: 'x', box: { x, y, w, h }, baseline, visible: true })

test('measurements are told as relations: centred in, as wide as, the gap and how lines align', () => {
  const nav = { ...box(500, 22, 200, 40), selector: 'nav' }
  const header = { ...box(0, 0, 1280, 80), selector: 'header' }
  assert.equal(relationLine(nav, header), 'nav in header: 2px below the vertical centre, 40px left of the horizontal centre; insets top 22px, bottom 18px, left 500px, right 580px.')
  const centred = { ...box(540, 20, 200, 40), selector: 'nav' }
  assert.match(relationLine(centred, header) ?? '', /^nav in header: centred vertically within 0\.5px, centred horizontally within 0\.5px;/)
  const left = { ...box(0, 10, 100, 30, 32), selector: '.a' }
  const right = { ...box(116, 12, 100, 26, 32), selector: '.b' }
  assert.equal(relationLine(left, right), '.a is as wide as .b, 4px taller; side by side with a gap of 16px; centres level within 0.5px; tops differ by 2px; baselines by 0px.')
  assert.deepEqual(gapBetween(left.box!, { x: 0, y: 60, w: 10, h: 10 }), { axis: 'vertical', gap: 20 })
  const lines = describeMeasurement({ width: 1280, height: 800, scroll: 0, normalized: {}, items: [{ ...nav, label: 'nav.main', styles: { 'font-size': '16px' } }, { selector: '.nope', count: 0 }, header] })
  assert.equal(lines[0], 'nav = nav.main: x 500px, y 22px, 200px × 40px; font-size 16px.')
  assert.equal(lines[1], '.nope: nothing matches.')
})

test('a done check must say one thing to test, and is judged from what was measured', () => {
  const base = { what: 'menu centred', selector: 'nav' }
  assert.match(doneCheckProblem(base) ?? '', /says nothing to test/)
  assert.match(doneCheckProblem({ ...base, centred_in: 'header', visible: true }) ?? '', /more than one check/)
  assert.match(doneCheckProblem({ ...base, same: 'width' }) ?? '', /same without as/)
  assert.match(doneCheckProblem({ ...base, gap_to: '.lang' }) ?? '', /gap_to without a number/)
  assert.equal(doneCheckProblem({ ...base, centred_in: 'header', axis: 'vertical', within: 0.5 }), null)
  const nav = box(500, 22, 200, 40)
  const header = box(0, 0, 1280, 80)
  assert.deepEqual(judge({ ...base, centred_in: 'header', axis: 'vertical', within: 0.5 }, [nav, header]), { ok: false, detail: '2px below the vertical centre' })
  assert.deepEqual(judge({ ...base, centred_in: 'header', axis: 'vertical', within: 3 }, [nav, header]), { ok: true, detail: 'vertically 2px off' })
  assert.equal(judge({ ...base, same: 'width', as: 'x' }, [box(0, 0, 100, 10), box(0, 0, 100.4, 10)]).ok, true)
  assert.equal(judge({ ...base, same: 'baseline', as: 'x' }, [box(0, 0, 1, 1, 30), box(0, 0, 1, 1, 32)]).ok, false)
  assert.equal(judge({ ...base, visible: false }, [{ selector: 'nav', count: 0 }]).ok, true)
  assert.equal(judge({ ...base, visible: true }, [{ ...nav, visible: false }]).ok, false)
  assert.deepEqual(judge({ ...base, visible: true }, [{ selector: 'nav', count: 0, error: 'not a valid CSS selector' }]), { ok: null, detail: 'nav is not a valid CSS selector' })
  const red = { ...nav, styles: { color: 'rgb(207, 69, 69)', transform: 'none', 'font-size': '16px' } }
  assert.equal(judge({ ...base, style: 'color', is: '#cf4545' }, [red], { '#cf4545': 'rgb(207, 69, 69)' }).ok, true)
  assert.equal(judge({ ...base, style: 'transform', not: 'none' }, [red]).ok, false)
  assert.equal(judge({ ...base, style: 'font-size', is: 16 }, [red]).ok, true)
  // A plain number is compared as one, never as px, and with a tolerance of its own.
  const shown = (opacity: string) => [{ ...nav, styles: { opacity, 'z-index': '20' } }]
  assert.equal(judge({ ...base, style: 'opacity', is: '1' }, shown('1')).ok, true)
  assert.equal(judge({ ...base, style: 'opacity', is: 1 }, shown('1')).ok, true)
  assert.equal(judge({ ...base, style: 'opacity', is: '0.5' }, shown('0.5')).ok, true)
  assert.equal(judge({ ...base, style: 'opacity', is: '1' }, shown('0')).ok, false)
  assert.equal(judge({ ...base, style: 'opacity', is: '1' }, shown('0.98')).ok, false)
  assert.equal(judge({ ...base, style: 'opacity', not: '0' }, shown('0')).ok, false)
  assert.equal(judge({ ...base, style: 'opacity', is: '1px' }, shown('1')).ok, false)
  assert.equal(judge({ ...base, style: 'z-index', is: 20 }, shown('1')).ok, true)
  assert.equal(judge({ ...base, style: 'font-size', is: '16' }, [red]).ok, true)
  assert.equal(judge({ ...base, gap_to: 'x', is: 16 }, [box(0, 0, 100, 10), box(116, 0, 10, 10)]).ok, true)
  assert.equal(judge({ ...base, inside: 'header' }, [box(10, 70, 10, 20), header]).ok, false)
  assert.equal(judge({ ...base, centred_in: 'header' }, [{ selector: 'nav', count: 0 }, header]).detail, 'nothing matches nav')
  assert.equal(checkStates({ ...base, visible: true, scroll: 0, scroll_to: 600 }).length, 13)
})

// A page with what the schlor chats got wrong: a logo that hands over to a smaller one with a gap between, a bar that
// grows at once at a scroll position, a card whose picture zooms on hover, a submenu that opens past the edge, and a
// menu 2px below the centre of its header.
const STAGE_STYLE = `
.t-band { height: 400px; background: #ddd; }
.t-big { width: 300px; height: 120px; display: block; animation: t-out linear both; animation-timeline: scroll(); animation-range: 0 150px; }
.t-bar { position: fixed; top: 0; left: 0; right: 0; height: 60px; background: #fff; }
.t-small { width: 80px; height: 40px; display: block; animation: t-in linear both; animation-timeline: scroll(); animation-range: 300px 450px; }
@keyframes t-out { to { opacity: 0; } }
@keyframes t-in { from { opacity: 0; } to { opacity: 1; } }
.t-jump { position: fixed; bottom: 0; left: 0; width: 120px; height: 40px; background: #333; }
.t-jump.big { height: 120px; }
.t-head { position: relative; height: 80px; background: #eee; margin-top: 900px; }
.t-nav { position: absolute; left: 100px; top: 22px; height: 40px; width: 300px; background: #ccc; }
.t-a { font-size: 16px; } .t-b { font-size: 32px; }
.t-card { width: 200px; height: 100px; overflow: hidden; margin: 40px; }
.t-pic { width: 200px; height: 100px; background: #c33; transition: transform .1s; }
.t-card:hover .t-pic { transform: scale(1.1); }
.t-menu { position: relative; margin-left: 1100px; width: 100px; }
.t-sub { display: none; position: absolute; left: 0; top: 30px; width: 300px; height: 80px; background: #999; }
.t-menu:hover .t-sub { display: block; }
.t-tall { height: 1600px; }
`

const STAGE_TEMPLATE = `{% extends "shell.njk" %}{% block body %}
<div class="t-band"><svg class="t-big" aria-label="logo big"><rect width="300" height="120" fill="#222"/></svg></div>
<div class="t-bar"><svg class="t-small" aria-label="logo small"><rect width="80" height="40" fill="#222"/></svg></div>
<div class="t-jump"></div>
<h1>{{ title }}</h1>
<div class="t-head"><div class="t-nav"><span class="t-a">Projekt</span> <span class="t-b">Raum</span></div></div>
<div class="t-card"><div class="t-pic"></div></div>
<div class="t-menu"><a href="#">Menü</a><ul class="t-sub"><li><a href="#">Unter</a></li></ul></div>
<div class="t-tall"></div>
<script>addEventListener('scroll', () => document.querySelector('.t-jump').classList.toggle('big', scrollY > 500))</script>
{% endblock %}`

function stageSite(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'look-'))
  initSite(root)
  writeLayout(path.join(root, 'design'), { name: 'stage', purpose: 'A page to look at.', slots: {}, template: STAGE_TEMPLATE, style: STAGE_STYLE })
  writePage(root, { slug: 'buehne', layout: 'stage', title: { de: 'Bühne' }, slots: {} })
  generate(root)
  return root
}

test('in a browser: scrolling, hovering, measuring and done checks see what a picture at rest does not', { skip: CHROME ? false : 'no Chrome on this machine', timeout: 120_000 }, async () => {
  process.env.BROWSER_PATH = CHROME
  process.env.BROWSER_NO_SANDBOX = '1'
  const root = stageSite()
  try {
    const preview = await openPreview(root, '/buehne/', 'desktop')
    try {
      const watched = await watchScroll(preview.page, watchPositions(0, 700, 15))
      const text = watched.findings.join('\n')
      assert.match(text, /No logo is visible at scroll 150px, 200px, 250px, 300px \(one is at 0px and 700px\)\./)
      assert.match(text, /div\.t-jump grows from 120×40 to 120×120 at once between scroll (49\d|50\d)px and 50\dpx, not gradually\./)

      const hover = await watchState(preview.page, { hover: '.t-card' })
      assert.deepEqual(hover, { findings: ['div.t-pic changes size from 200×100 to 220×110.'], problem: null })
      const menu = await watchState(preview.page, { hover: '.t-menu' })
      assert.match(menu.findings.join('\n'), /ul\.t-sub appears at x 1\d\d\d, y \d+, 300×80, and reaches past the right edge \(to 1\d\d\dpx of 1280px\)\./)
      assert.match((await watchState(preview.page, { hover: '.nope' })).problem ?? '', /Nothing on the page matches \.nope/)

      assert.equal(await applyState(preview.page, { scroll: 1000 }), null)
      const measured = await measurePage(preview.page, ['.t-nav', '.t-head', '.t-a', '.t-b'], ['height'])
      const lines = describeMeasurement(measured).join('\n')
      assert.match(lines, /\.t-nav in \.t-head: 2px below the vertical centre/)
      assert.match(lines, /insets top 22px, bottom 18px/)
      // Two words of different sizes on one line share a baseline, which a probe of zero size marks.
      assert.match(lines, /\.t-a is [\d.]+px narrower than \.t-b, [\d.]+px shorter; side by side with a gap of [\d.]+px; .*baselines by 0px\./)
      const probe = Number(await preview.page.evaluate(`(() => { const s = document.createElement('span'); s.style.display = 'inline-block'; document.querySelector('.t-b').append(s); const y = s.getBoundingClientRect().bottom; s.remove(); return y })()`))
      const b = measured.items[3].baseline as number
      assert.ok(Math.abs(b - probe) <= 1, `baseline ${b} against probe ${probe}`)
    } finally {
      await preview.close()
    }

    const strip = await frameStrip(
      await Promise.all([0, 1].map(() => sharp({ create: { width: 1280, height: 800, channels: 3, background: '#fff' } }).png().toBuffer())),
      'desktop',
    )
    assert.deepEqual(await sharp(strip).metadata().then((meta) => [meta.width, meta.height]), [1288, 400])

    const checks: DoneCheck[] = [
      { what: 'menu centred vertically in the header', selector: '.t-nav', width: 'desktop', scroll: 1000, centred_in: '.t-head', axis: 'vertical', within: 0.5 },
      { what: 'a logo is visible while scrolling', selector: '[aria-label^="logo"]', width: 'desktop', scroll: 0, scroll_to: 500, visible: true },
      { what: 'the picture zooms on hover', selector: '.t-pic', hover: '.t-card', width: 'phone', style: 'transform', not: 'none' },
      { what: 'the bar is white', selector: '.t-bar', width: 'desktop', style: 'background-color', is: '#ffffff' },
    ]
    const results = await runDoneChecks(root, checks, (page) => page ?? '/buehne/')
    assert.deepEqual(
      results.map((result) => result.ok),
      [false, false, true, true],
    )
    assert.equal(results[0].detail, '/buehne/, desktop: 2px below the vertical centre')
    assert.match(results[1].detail, /desktop: not visible at scroll 1[4-9]\dpx/)
  } finally {
    await closeBrowser()
    delete process.env.BROWSER_PATH
    delete process.env.BROWSER_NO_SANDBOX
  }
})

test('in a browser: the menu behind the phone button is opened as a visitor opens it, and closed again for the next state', { skip: CHROME ? false : 'no Chrome on this machine', timeout: 120_000 }, async () => {
  process.env.BROWSER_PATH = CHROME
  process.env.BROWSER_NO_SANDBOX = '1'
  // The seed's own shell: on a phone the menu is behind a label of a checkbox. (The stage page's fixed bar covers it.)
  const root = stageSite()
  const navShown = async (page: import('playwright-core').Page) =>
    (await measurePage(page, ['header nav'], ['display'])).items[0].styles?.display !== 'none'
  try {
    const phone = await openPreview(root, '/', 'mobile')
    try {
      assert.equal(await navShown(phone.page), false)
      assert.equal(await applyState(phone.page, { open: 'menu' }), null)
      assert.equal(await navShown(phone.page), true)
      // The same menu again stays open; another state loads the page again, so the menu is closed.
      assert.equal(await applyState(phone.page, { open: 'menu', scroll: 40 }), null)
      assert.equal(await navShown(phone.page), true)
      assert.equal(await applyState(phone.page, {}), null)
      assert.equal(await navShown(phone.page), false)
      assert.equal(await applyState(phone.page, { open: 'label[for=menu-toggle]' }), null)
      assert.equal(await navShown(phone.page), true)
      assert.match((await applyState(phone.page, { open: '.nope' })) ?? '', /Nothing on the page matches \.nope/)
      // The checkbox itself sits in a 1px box a click cannot reach; it is ticked as its label would tick it.
      assert.equal(await applyState(phone.page, { open: '#menu-toggle' }), null)
      assert.equal(await navShown(phone.page), true)
      // Hovering an entry of the open menu: the menu is opened first.
      const hover = await watchState(phone.page, { open: 'menu', hover: 'header nav a' })
      assert.equal(hover.problem, null)
    } finally {
      await phone.close()
    }
    const desktop = await openPreview(root, '/', 'desktop')
    try {
      // On a wide screen the menu is shown without a button.
      assert.match((await applyState(desktop.page, { open: 'menu' })) ?? '', /No menu button was found at this width/)
      // A click that follows a link is undone: the page looked at stays the one asked for.
      assert.match((await applyState(desktop.page, { open: 'header nav a[href="/kontakt/"]' })) ?? '', /went to another page \(\/kontakt\/\)/)
      assert.equal(new URL(desktop.page.url()).pathname, '/')
    } finally {
      await desktop.close()
    }
    const results = await runDoneChecks(
      root,
      [
        { what: 'the open menu is shown on a phone', selector: 'header nav', width: 'phone', open: 'menu', visible: true },
        { what: 'the closed menu is hidden on a phone', selector: 'header nav', width: 'phone', visible: false },
      ],
      (page) => page ?? '/',
    )
    assert.deepEqual(
      results.map((result) => result.ok),
      [true, true],
    )
    // An address with no page in the draft is refused, not looked at as "Not found".
    assert.equal(missingPage(root, '/kontakt/'), null)
    assert.match(missingPage(root, '/nirgends/') ?? '', /There is no page at \/nirgends\/ in the draft/)
    const tools = lookTools(root, { screenshots: new ScreenshotStore() }) as Record<string, { execute: (input: unknown, options: unknown) => Promise<string> }>
    await assert.rejects(tools.measure.execute({ page: '/nirgends/', selectors: ['nav'] }, { toolCallId: 'x', messages: [] }), /There is no page at \/nirgends\//)
    const [nowhere] = await runDoneChecks(root, [{ what: 'menu shown', selector: 'nav', page: '/nirgends/', visible: true }], (page) => page ?? '/')
    assert.equal(nowhere.ok, null)
  } finally {
    await closeBrowser()
    delete process.env.BROWSER_PATH
    delete process.env.BROWSER_NO_SANDBOX
  }
})

test('in a browser: a part is shown by its selector, both widths come in one call, and a problem is told once a turn', { skip: CHROME ? false : 'no Chrome on this machine', timeout: 120_000 }, async () => {
  process.env.BROWSER_PATH = CHROME
  process.env.BROWSER_NO_SANDBOX = '1'
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'look-show-'))
  initSite(root)
  writeLayout(path.join(root, 'design'), {
    name: 'long',
    purpose: 'A long page.',
    slots: {},
    template: '{% extends "shell.njk" %}{% block body %}<div style="height:2000px"></div><section class="far" style="height:300px">Weit unten</section><div style="height:600px"></div><section class="tall" style="height:1800px"><p class="faint">Kaum zu lesen</p></section>{% endblock %}',
    style: '.faint { color: #cccccc; }',
  })
  writePage(root, { slug: 'lang', layout: 'long', title: { de: 'Lang' }, slots: {} })
  generate(root)
  const seen = new Set<string>()
  const tools = lookTools(root, { screenshots: new ScreenshotStore(), vision: true, seen }) as Record<string, { execute: (input: unknown, options: unknown) => Promise<string> }>
  const call = (name: string, input: unknown) => tools[name].execute(input, { toolCallId: 'x', messages: [] })
  try {
    const far = await call('preview_page', { page: 'lang', show: '.far' })
    const at = Number(/^Picture of \.far on \/lang\/ at desktop \(1280px\), scrolled to (\d+)px\. \[screenshot:s\d+\]/.exec(far)?.[1])
    // The part fits the window, so it is centred in it.
    assert.ok(at > 1600 && at < 2100, far)
    assert.match(await call('preview_page', { page: 'lang', show: '.tall' }), /^Strip of [3-6] frames of \.tall on \/lang\/ at desktop/)
    await assert.rejects(call('preview_page', { page: 'lang', show: '.nope' }), /Nothing on the page matches \.nope/)
    await assert.rejects(call('preview_page', { page: 'lang', show: '.far', scroll: 100 }), /not together/)
    const both = await call('preview_page', { page: 'lang', viewport: 'both' })
    assert.equal([...both.matchAll(/\[screenshot:s\d+\]/g)].length, 2)
    assert.match(both, /phone \(375px\)[\s\S]*desktop \(1280px\)/)
    // The faint text was told with the first picture, and is not told with every picture after it.
    assert.match(both, /Found: .*contrast/)
    assert.doesNotMatch(await call('preview_page', { page: 'lang', viewport: 'both' }), /Found:/)
    // check_page still says it is there, shortly, so a fix can be seen to work.
    assert.match(await call('check_page', { page: 'lang', viewport: 'desktop' }), /Still there, told before: .*desktop: Text #cccccc/)
  } finally {
    await closeBrowser()
    fs.rmSync(root, { recursive: true, force: true })
    delete process.env.BROWSER_PATH
    delete process.env.BROWSER_NO_SANDBOX
  }
})
