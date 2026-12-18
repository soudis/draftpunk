import assert from 'node:assert/strict'
import test from 'node:test'
import { cssOutline, OUTLINE_OVER, parseCss, queryCss, readDesignText, searchLines, selectorMatches } from './css-query'

const css = `/* The header */
.site-header {
  position: sticky;
  color: var(--color-ink);
}
.site-header a, .menu a:hover { color: var(--color-accent); }
.site-header-inner { display: flex; }

@media (min-width: 768px) {
  .site-header { padding: 2rem; }
  @supports (animation-timeline: scroll()) {
    .site-header .logo { animation: shrink linear; }
  }
}

@keyframes shrink {
  from { scale: 1; }
  to { scale: 0.6; }
}
.note::after { content: "}"; }
@import url("x.css");
footer { margin: 0 }
`

test('a stylesheet is read as rules with their line and the media blocks they are in', () => {
  const rules = parseCss(css)
  assert.deepEqual(
    rules.map((rule) => [rule.selector, rule.line, rule.context.join(' > ')]),
    [
      ['.site-header', 2, ''],
      ['.site-header a, .menu a:hover', 6, ''],
      ['.site-header-inner', 7, ''],
      ['.site-header', 10, '@media (min-width: 768px)'],
      ['.site-header .logo', 12, '@media (min-width: 768px) > @supports (animation-timeline: scroll())'],
      ['@keyframes shrink', 16, ''],
      ['.note::after', 20, ''],
      ['footer', 22, ''],
    ],
  )
  assert.equal(rules[0].text, '.site-header {\n  position: sticky;\n  color: var(--color-ink);\n}')
  assert.ok(rules[5].text.endsWith('to { scale: 0.6; }\n}'))
})

test('a selector finds every rule that names it, and not a longer name', () => {
  assert.equal(selectorMatches('.site-header a, .menu a:hover', '.site-header'), true)
  assert.equal(selectorMatches('.site-header:hover', '.site-header'), true)
  assert.equal(selectorMatches('.site-header-inner', '.site-header'), false)
  assert.equal(selectorMatches('@keyframes shrink', '@keyframes shrink'), true)
  const result = queryCss('styles.css', css, { selector: '.site-header' }, 24_000)
  assert.match(result, /^design\/styles\.css: 4 of 8 rules match selector \.site-header\./)
  assert.match(result, /\/\* line 10, inside @media \(min-width: 768px\) \*\/\n\.site-header \{ padding: 2rem; \}/)
  assert.equal(result.includes('.site-header-inner'), false)
})

test('a search finds the rules that hold a value or sit in a media block, and says when nothing matches', () => {
  const result = queryCss('styles.css', css, { search: '--color-accent' }, 24_000)
  assert.match(result, /1 of 8 rules match search "--color-accent"/)
  assert.match(queryCss('styles.css', css, { search: 'min-width: 768px' }, 24_000), /2 of 8 rules match/)
  assert.match(queryCss('styles.css', css, { selector: '.nothing' }, 24_000), /^No rule of design\/styles\.css matches selector \.nothing \(8 rules, \d+ lines\)/)
})

test('a match longer than the limit says how many rules are left', () => {
  const many = Array.from({ length: 200 }, (_value, index) => `.card-${index} .title { color: red; }`).join('\n')
  const result = queryCss('styles.css', many, { selector: '.title' }, 1000)
  assert.ok(result.length < 1400)
  assert.match(result, /\[\d+ more rules match\. Narrow the selector or the search\.\]$/)
})

test('a long stylesheet read with nothing else gives an outline; full, offset, a short file or another file give the text', () => {
  const long = `${css}\n${Array.from({ length: 600 }, (_value, index) => `.block-${index} { margin: ${index}px; }`).join('\n')}`
  assert.ok(long.length > OUTLINE_OVER)
  const whole = (offset: number) => `WHOLE ${offset}`
  const outline = readDesignText('styles.css', long, {}, 24_000, whole)
  assert.match(outline, /^design\/styles\.css is long \(\d+ characters, \d+ lines, 608 rules\)/)
  assert.match(outline, /@media \(min-width: 768px\): 10 \.site-header/)
  assert.match(outline, /full true gives the whole file/)
  assert.ok(outline.length < 24_500)
  assert.equal(readDesignText('styles.css', long, { full: true }, 24_000, whole), 'WHOLE 0')
  assert.equal(readDesignText('styles.css', long, { offset: 24_000 }, 24_000, whole), 'WHOLE 24000')
  assert.equal(readDesignText('styles.css', css, {}, 24_000, whole), 'WHOLE 0')
  assert.equal(readDesignText('shell.njk', long, {}, 24_000, whole), 'WHOLE 0')
  assert.match(readDesignText('styles.css', long, { selector: '.block-7' }, 24_000, whole), /1 of 608 rules match/)
  assert.match(readDesignText('shell.njk', '<header>\n{{ assets.logo }}\n</header>', { selector: 'header' }, 24_000, whole), /selector is for a stylesheet/)
  assert.ok(cssOutline('styles.css', long, 500).includes('rules from line'))
})

test('a search in a file that is not a stylesheet gives the lines with their numbers', () => {
  const shell = ['<html>', '<header>', '  <a href="/">{{ assets.logo }}</a>', '</header>', '<main>', '{% block main %}{% endblock %}', '</main>'].join('\n')
  const result = searchLines('shell.njk', shell, 'assets.logo', 24_000)
  assert.equal(result, 'design/shell.njk: 1 line holds "assets.logo".\n   2: <header>\n   3:   <a href="/">{{ assets.logo }}</a>\n   4: </header>')
  assert.match(searchLines('shell.njk', shell, 'nope', 24_000), /has no line with "nope"/)
})

test('a class the stylesheet does not hold is named as perhaps a Tailwind class', () => {
  const css = '.card { color: red; }\n'
  assert.match(queryCss('styles.css', css, { search: '.text-ink' }, 24_000), /text-ink may be a Tailwind class/)
  assert.match(queryCss('styles.css', css, { selector: 'bg-surface' }, 24_000), /bg-surface may be a Tailwind class/)
  assert.doesNotMatch(queryCss('styles.css', css, { selector: '.nothing' }, 24_000), /Tailwind/)
  assert.doesNotMatch(queryCss('styles.css', css, { search: 'border-radius: 4px' }, 24_000), /Tailwind/)
})
