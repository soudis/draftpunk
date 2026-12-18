import assert from 'node:assert/strict'
import test from 'node:test'
import {
  moveToLayouts,
  movableRules,
  specificity,
  doubledSelectors,
  dropBoxless,
  dropGuards,
  dropSelectors,
  dropUnusedKeyframes,
  mergeStylesheet,
  normalizeSelector,
  pageGuards,
  probeSelector,
  propertyFamilies,
  repeatedDefinitions,
  shorthandCovers,
  ruleProbes,
  undouble,
} from './css-merge'

const flat = (css: string) => css.replace(/\s+/g, ' ').trim()

test('a custom property defined again on the same selector keeps only the last value (schlor: --band-h nine times)', () => {
  const css = `.home-band { --band-h: 20rem; color: white; }
@media (min-width: 48rem) { .home-band { --band-h: 11rem; } }
.home-band { --band-h: 7.8rem; }
.home-band { --band-h: 12rem; }
@media (min-width: 48rem) { .home-band { --band-h: 12.75rem; } }
`
  const result = mergeStylesheet(css)
  assert.equal(flat(result.css), '.home-band { color: white; --band-h: 12rem; } @media (min-width: 48rem) { .home-band { --band-h: 12.75rem; } }')
  assert.deepEqual(repeatedDefinitions(result.css), [{ name: '--band-h', count: 2 }])
  assert.ok(result.findings.some((finding) => finding.kind === 'overridden' && finding.text.startsWith('--band-h') && finding.count === 3))
})

test('a declaration in a condition is overridden by a later one outside it, never the other way round', () => {
  const css = `@supports (animation-timeline: scroll()) { .x { animation: a linear both; color: red; } }
.x { animation: b linear both; }
@media (max-width: 40rem) { .x { color: blue; } }
`
  const result = mergeStylesheet(css)
  assert.equal(flat(result.css), '@supports (animation-timeline: scroll()) { .x { color: red; } } .x { animation: b linear both; } @media (max-width: 40rem) { .x { color: blue; } }')
})

test('two values of one property in one block are a fallback and both stay', () => {
  const css = 'body { min-height: 100vh; min-height: 100dvh; display: flex; display: flex; }'
  assert.equal(flat(mergeStylesheet(css).css), 'body { min-height: 100vh; min-height: 100dvh; display: flex; }')
})

test('an !important declaration wins over a later plain one, which goes instead', () => {
  const css = '.a { opacity: 1 !important; } .a { opacity: 0.5; margin: 0; }'
  assert.equal(flat(mergeStylesheet(css).css), '.a { opacity: 1 !important; margin: 0; }')
})

test('a declaration on a list of selectors goes only when every selector of the list is overridden', () => {
  const css = `.home-band, .inner { animation-range: 0px 7.8rem; }
.home-band, #logo { animation-range: 0px 12rem; }
.inner { animation-range: 0px 6rem; }
.only-band, .inner { animation-range: 1px; }
.inner { animation-range: 2px; }
`
  const result = mergeStylesheet(css)
  assert.ok(!result.css.includes('7.8rem'))
  assert.ok(result.css.includes('.only-band, .inner { animation-range: 1px; }'))
})

test('a second @keyframes of one name: only the last counts (schlor: logo-arrive twice)', () => {
  const css = `/* Die Wortmarke kommt. */
@keyframes logo-arrive { from { opacity: 0; } to { opacity: 1; } }
#logo { animation: logo-arrive linear both; }
@keyframes logo-arrive {
  from { opacity: 0; }
  to { opacity: 1; }
}
`
  const result = mergeStylesheet(css)
  assert.equal((result.css.match(/@keyframes logo-arrive/g) ?? []).length, 1)
  assert.ok(!result.css.includes('Die Wortmarke kommt'))
  assert.deepEqual(result.findings.find((finding) => finding.kind === 'keyframes')?.text, '@keyframes logo-arrive')
})

test('blocks of one selector are joined when nothing between them touches the same properties', () => {
  const css = `.site-bar { position: sticky; top: 0; }
.menu { color: red; }
/* Mehr Tiefe. */
.site-bar { box-shadow: none; }
`
  const result = mergeStylesheet(css)
  assert.equal(flat(result.css), '.menu { color: red; } /* Mehr Tiefe. */ .site-bar { position: sticky; top: 0; box-shadow: none; }')
  assert.ok(result.findings.some((finding) => finding.kind === 'merged'))
})

test('blocks are not joined when a rule between them sets one of their properties, since the order decides', () => {
  const css = `.a { margin: 1rem; }
.b { margin-top: 2rem; }
.a { color: green; }
`
  const result = mergeStylesheet(css)
  // .a's margin cannot move below .b, but .a's color can move up to the first .a.
  assert.equal(flat(result.css), '.a { margin: 1rem; color: green; } .b { margin-top: 2rem; }')
  const stuck = mergeStylesheet('.a { margin: 1rem; } .b { margin-top: 2rem; } .a { margin-left: 0; }')
  assert.equal(flat(stuck.css), '.a { margin: 1rem; } .b { margin-top: 2rem; } .a { margin-left: 0; }')
})

test('properties that a shorthand or a logical name share are one family', () => {
  assert.deepEqual(propertyFamilies('animation-range'), ['animation'])
  assert.deepEqual(propertyFamilies('-webkit-mask-size'), ['mask'])
  assert.deepEqual(propertyFamilies('inline-size'), ['size'])
  assert.deepEqual(propertyFamilies('left'), ['inset'])
  assert.deepEqual(propertyFamilies('--band-h'), ['--band-h'])
})

test('selectors are compared as written once', () => {
  assert.equal(normalizeSelector('.site-bar>div'), '.site-bar > div')
  assert.equal(normalizeSelector('main  ul >li.border   h2'), 'main ul > li.border h2')
  assert.equal(normalizeSelector('li:nth-child(2n+1) a[href~="x"]'), 'li:nth-child(2n+1) a[href~="x"]')
})

test('keyframes that no animation names go, with their comment; the ones a template names stay', () => {
  const css = `/* Alte Übergabe. */
@keyframes logo-handover { to { opacity: 0; } }
@keyframes band-fold { to { max-height: 0; } }
@keyframes from-script { to { opacity: 0; } }
.home-band { animation: band-fold linear both; }
`
  const result = dropUnusedKeyframes(css, ['<script>el.style.animationName = "from-script"</script>'])
  assert.ok(!result.css.includes('logo-handover'))
  assert.ok(!result.css.includes('Alte Übergabe'))
  assert.ok(result.css.includes('@keyframes band-fold'))
  assert.ok(result.css.includes('@keyframes from-script'))
})

test('a keyframes name in a comment of a template does not keep it', () => {
  const result = dropUnusedKeyframes('@keyframes gone { to { opacity: 0; } }', ['{# uses gone #}<div></div>'])
  assert.equal(result.css.trim(), '')
})

test('a guard that holds on every page is taken off, and the rules it hid merge with the plain ones (schlor: body:has(.home-band))', () => {
  const css = `body:has(.home-band) .home-band-inner { animation: logo-handover linear both; }
.home-band-inner { font-size: 3rem; }
body:has(.home-band) .home-band-inner { animation: band-into-logo linear both; }
body:has(.home-band) { --logo-start-y: -6.5rem; }
`
  assert.deepEqual(pageGuards(css), ['body:has(.home-band)'])
  const result = dropGuards(css, ['body:has(.home-band)'])
  assert.equal(flat(result.css), '.home-band-inner { font-size: 3rem; animation: band-into-logo linear both; } body { --logo-start-y: -6.5rem; }')
})

test('a guard on an element, or one that waits for a state, is not a page guard', () => {
  assert.deepEqual(pageGuards('.card:has(a):hover .card-title { color: red; } body:has(a:hover) .x { color: red; }'), [])
})

test('a doubled class is written once, and then merges', () => {
  const css = '.home-band { --band-h: 7.8rem; } .home-band.home-band { --band-h: 9rem; z-index: 60; } .bg-primary.bg-primary { color: red; }'
  assert.deepEqual(doubledSelectors(css), ['.home-band.home-band', '.bg-primary.bg-primary'])
  const result = undouble(css, new Set(['.home-band.home-band']))
  assert.equal(flat(result.css), '.home-band { --band-h: 9rem; z-index: 60; } .bg-primary.bg-primary { color: red; }')
})

test('selectors the pages never match are taken out of their list, and an empty rule goes', () => {
  const css = '.rounded-card, .bg-pink, .card { border-radius: 1rem; } .bg-pink { color: red; } .card { color: blue; }'
  const result = dropSelectors(css, new Set(['.bg-pink']))
  assert.equal(flat(result.css), '.rounded-card, .card { border-radius: 1rem; } .card { color: blue; }')
})

test('box properties on an element with display: contents go; inherited ones and display stay (schlor: .site-header)', () => {
  const css = `.site-header { display: contents; }
.site-header { view-transition-name: site-header; position: relative; z-index: 50; background-color: red; color: white; box-shadow: none; --x: 1; }
.site-header a { color: white; }
`
  const result = dropBoxless(css, new Set(['.site-header']))
  assert.equal(flat(result.css), '.site-header { display: contents; } .site-header { color: white; --x: 1; } .site-header a { color: white; }')
})

test('what a browser looks for: states and pseudo-elements taken off, view transitions not at all', () => {
  assert.equal(probeSelector('.menu-group:hover > .submenu::before'), '.menu-group > .submenu')
  assert.equal(probeSelector('.card:has(a):hover .card-media > img'), '.card:has(a) .card-media > img')
  assert.equal(probeSelector('::view-transition-old(site-bar)'), null)
  assert.equal(probeSelector('a:hover'), 'a')
  assert.equal(probeSelector(':hover'), null)
  assert.deepEqual(ruleProbes('.a .b, #logo { color: red; } @keyframes k { to { opacity: 0; } }').map((probe) => probe.names), [['a', 'b'], ['logo']])
})

test('the schlor pattern: five generations of one animation collapse to the one that wins', () => {
  const css = `@supports (animation-timeline: scroll()) {
  body:has(.home-band) #logo { animation: logo-arrive linear both; animation-timeline: scroll(root block); animation-range: 128px 140px; }
}
@keyframes logo-arrive { from { opacity: 0; } to { opacity: 1; } }
body:has(.home-band) #logo { animation-range: 18.75rem 20rem; }
body:has(.home-band) #logo { transform-origin: left top; animation: logo-travel linear both; animation-timeline: scroll(root block); animation-range: 0px 7.25rem; }
@keyframes logo-travel { from { scale: 2; } to { scale: 1; } }
body:has(.home-band) #logo { animation: logo-arrive linear both; animation-timeline: scroll(root block); animation-range: 5.44rem 6.44rem; }
@keyframes logo-arrive { from { opacity: 0; } to { opacity: 1; } }
body:has(.home-band) #logo { animation-range: 8rem 9rem; }
`
  const merged = mergeStylesheet(css)
  const swept = dropUnusedKeyframes(merged.css, [])
  assert.equal(
    flat(swept.css),
    '@keyframes logo-arrive { from { opacity: 0; } to { opacity: 1; } } body:has(.home-band) #logo { transform-origin: left top; animation: logo-arrive linear both; animation-timeline: scroll(root block); animation-range: 8rem 9rem; }',
  )
})

test('specificity is counted as browsers count it', () => {
  assert.deepEqual(specificity('body:has(.home-band) #logo'), [1, 1, 1])
  assert.deepEqual(specificity('#logo'), [1, 0, 0])
  assert.deepEqual(specificity('.home-band.home-band'), [0, 2, 0])
  assert.deepEqual(specificity(':where(.a, #b) p::before'), [0, 0, 2])
  assert.deepEqual(specificity('a:not(.x, #y):hover [data-open]'), [1, 2, 1])
})

test('a guard stays where taking it off would let another rule win (schlor: the logo vanished at 1280 px)', () => {
  const css = `body:has(.home-band) #logo { opacity: 1; }
.site-header #logo { opacity: 0; }
body:has(.home-band) .home-band-copy { color: red; }
`
  const result = dropGuards(css, ['body:has(.home-band)'])
  assert.equal(flat(result.css), 'body:has(.home-band) #logo { opacity: 1; } .site-header #logo { opacity: 0; } .home-band-copy { color: red; }')
  // A doubled class written for the same reason stays doubled.
  const doubled = undouble('.site-header .band { z-index: 10; } .band.band { z-index: 60; }')
  assert.equal(flat(doubled.css), '.site-header .band { z-index: 10; } .band.band { z-index: 60; }')
  assert.deepEqual(doubled.findings, [])
})

test('a rule that reaches one layout moves into its style.css, unless the move would let it win where it lost', () => {
  const css = `/* Die Karten der Raum-Seite */
.room-card { padding: 1rem; }
@media (min-width: 64rem) {
  .room-card { padding: 2rem; }
}
.room-title { color: red; }
.room-hero .room-title { color: blue; }
.card-note { color: green; }
`
  const targets = new Map(movableRules(css).filter((rule) => rule.selectors[0].startsWith('.room') || rule.selectors[0] === '.card-note').map((rule) => [rule.key, 'room']))
  assert.equal(targets.size, 5)
  const result = moveToLayouts(css, targets, { room: '.card-note { color: purple; }\n' })
  // .room-title lost to .room-hero .room-title; moved alone it would win. Both move together, so both go.
  // .card-note lost to the layout's own .card-note; moved after it, it would win, so it stays.
  assert.equal(flat(result.css), '.card-note { color: green; }')
  assert.equal(
    flat(result.moved.room),
    '/* Die Karten der Raum-Seite */ .room-card { padding: 1rem; } @media (min-width: 64rem) { .room-card { padding: 2rem; } } .room-title { color: red; } .room-hero .room-title { color: blue; }',
  )
  // The page as a whole, and !important, never move.
  assert.deepEqual(movableRules('body .x { color: red; } .y { color: red !important; } .z { color: red; }').map((rule) => rule.selectors), [['.z']])
  // Moved alone, a rule that a later shared rule overrode would win: it stays.
  const alone = moveToLayouts(css, new Map([...targets].filter(([key]) => key.endsWith('|.room-title'))), {})
  assert.deepEqual(alone.moved, {})
})

test('a longhand that a later shorthand of the same selector sets goes (schlor: padding-top and padding-bottom, then padding-block)', () => {
  const css = `.site-bar nav > a, .site-bar nav > .menu-group > a {
  gap: 0.5rem;
  padding-top: calc(0.5rem + 4px);
  padding-bottom: calc(0.5rem - 4px);
}
.lang { color: red; }
.site-bar nav > a, .site-bar nav > .menu-group > a, .site-bar nav > .lang-picker {
  display: inline-flex;
  padding-block: 0.5rem;
}
`
  const result = mergeStylesheet(css)
  assert.ok(!result.css.includes('padding-top'))
  assert.ok(!result.css.includes('padding-bottom'))
  assert.ok(result.css.includes('gap: 0.5rem'))
  assert.ok(result.findings.some((finding) => finding.kind === 'overridden' && finding.text.startsWith('padding-top')))
})

test('longhands stay where a shorthand may not cover them: a vertical writing mode, one block, a narrower condition, another selector', () => {
  assert.ok(shorthandCovers('padding-block', 'padding-top'))
  assert.ok(shorthandCovers('margin', 'margin-inline-start'))
  assert.ok(shorthandCovers('background', 'background-image'))
  assert.ok(shorthandCovers('border', 'border-left-color'))
  assert.ok(!shorthandCovers('padding-inline', 'padding-top'))
  assert.ok(!shorthandCovers('padding-block', 'padding-top', false))
  assert.ok(!shorthandCovers('padding-top', 'padding'))
  assert.ok(!shorthandCovers('font', 'font-feature-settings'))
  const vertical = '.a { padding-top: 1rem; } .b { writing-mode: vertical-rl; } .a { padding-block: 2rem; }'
  assert.ok(mergeStylesheet(vertical).css.includes('padding-top'))
  const fallback = '.a { top: 0; left: 0; inset: 0; }'
  assert.ok(mergeStylesheet(fallback).css.includes('top: 0'))
  const narrower = '.a { padding-top: 1rem; } @media (min-width: 40rem) { .a { padding-block: 2rem; } }'
  assert.ok(mergeStylesheet(narrower).css.includes('padding-top'))
  const other = '.a, .b { padding-top: 1rem; } .a { padding-block: 2rem; }'
  assert.ok(mergeStylesheet(other).css.includes('padding-top'))
  const important = '.a { padding-top: 1rem !important; } .a { padding-block: 2rem; }'
  assert.ok(mergeStylesheet(important).css.includes('padding-top'))
})

test('joined blocks keep their comments with their declarations, as lines of the block (schlor: .site-bar > div)', () => {
  const css = `/* Die Leistenzeile, auf jeder Seite dieselbe:
   knapp über dem Logo. */
.site-bar > div {
  padding-top: 0.25rem;
}

/* Kein Raster mehr. */
.site-bar > div {
  display: flex;
}
`
  const result = mergeStylesheet(css).css
  assert.equal(
    result,
    `/* Kein Raster mehr. */
.site-bar > div {
  /* Die Leistenzeile, auf jeder Seite dieselbe:
     knapp über dem Logo. */
  padding-top: 0.25rem;
  display: flex;
}
`,
  )
  // When the later block joins the earlier one, its comment goes along instead of staying behind alone.
  const later = mergeStylesheet(`.a { margin: 0; }
.b { margin-top: 1rem; }
/* Der Inhalt darf überstehen. */
.a { overflow: visible; }
`).css
  assert.equal(flat(later), '.a { margin: 0; /* Der Inhalt darf überstehen. */ overflow: visible; } .b { margin-top: 1rem; }')
})

test('the comment right above an overridden declaration goes with it; one above a group stays', () => {
  const css = `.site-bar {
  position: sticky;
  /* Kein Scroll-Anchoring. */
  overflow-anchor: none;

  z-index: 50;
}
.site-bar {
  /* Beides zusammen. */
  color: red;
  background: blue;
}
.site-bar { overflow-anchor: auto; color: green; }
`
  const result = mergeStylesheet(css).css
  assert.ok(!result.includes('Kein Scroll-Anchoring'))
  assert.ok(result.includes('Beides zusammen'))
})
