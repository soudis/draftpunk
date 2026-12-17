import assert from 'node:assert/strict'
import test from 'node:test'
import { cssOf, cssSupportFindings, declarations, newCssSupportFindings } from './css-support'

test('a scroll timeline and a view transition name without @supports are reported, with the rules that use them', () => {
  const css = `
.band .logo { animation: shrink linear both; animation-timeline: scroll(); animation-range: 0 200px; }
header { view-transition-name: header; }
@keyframes shrink { to { scale: 0.5; } }`
  const found = cssSupportFindings(css)
  assert.equal(found.length, 3)
  assert.match(found[0], /^animation-timeline in \.band \.logo has no @supports fallback: not every browser runs scroll-driven animations/)
  assert.match(found[1], /^animation-range in \.band \.logo/)
  assert.match(found[2], /^view-transition-name in header has no @supports fallback: .*stacking context/)
})

test('the same features inside a matching @supports, in a media query inside it, are fine', () => {
  const css = `
.logo { opacity: 1; }
@supports (animation-timeline: scroll()) {
  @media (prefers-reduced-motion: no-preference) {
    .logo { animation: fade linear both; animation-timeline: scroll(); }
  }
}
@supports (view-transition-name: none) { header { view-transition-name: header; } }`
  assert.deepEqual(cssSupportFindings(css), [])
  assert.deepEqual(cssSupportFindings('/* animation-timeline: scroll(); */ a { color: red; }'), [])
})

test('@starting-style is named, and :has() only where it shows, hides or places something', () => {
  assert.equal(cssSupportFindings('@starting-style { .panel { opacity: 0; } }').length, 1)
  assert.deepEqual(cssSupportFindings('.card:has(img) { gap: 1rem; }'), [])
  const has = cssSupportFindings('body:has(#menu:checked) .submenu { display: block; }\n.nav:has(a) { color: red; }')
  assert.equal(has.length, 1)
  assert.match(has[0], /^:has\(\) in body:has\(#menu:checked\) \.submenu shows, hides or places something: a browser without :has\(\) drops the whole rule/)
  assert.deepEqual(cssSupportFindings('@supports selector(:has(a)) { body:has(#m:checked) .s { display: block; } }'), [])
})

test('declarations know their selector and the @supports around them', () => {
  assert.deepEqual(declarations('@supports (x: y) { a, b { color: red; top: 0 } }'), [
    { selector: 'a, b', property: 'color', supports: ['@supports (x: y)'] },
    { selector: 'a, b', property: 'top', supports: ['@supports (x: y)'] },
  ])
})

test('only what a change adds is reported, and a template’s style element is read', () => {
  const before = '.a { animation-timeline: scroll(); }'
  assert.deepEqual(newCssSupportFindings('styles.css', before, `${before}\n.b { color: red; }`), [])
  const added = newCssSupportFindings('styles.css', before, `${before}\n.b { animation-timeline: view(); }`)
  assert.equal(added.length, 1)
  assert.match(added[0], /^animation-timeline in \.b has/)
  assert.equal(cssOf('shell.njk', '<style>header { view-transition-name: h; }</style><p>x</p>'), 'header { view-transition-name: h; }')
  assert.equal(newCssSupportFindings('shell.njk', '', '<style>header { view-transition-name: h; }</style>').length, 1)
  assert.deepEqual(newCssSupportFindings('labels.yml', '', 'animation-timeline: x'), [])
})
