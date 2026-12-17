import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { initSite, parseTokens, writePage } from '@schlor/generator'
import { BRIEF_LIMIT, briefRefusal, briefValues } from './brief-check'
import { type CssRule, cssStructureRefusal, cssStructureSummary, doubledPart, parseCss } from './css-structure'
import { reachFindings, readPageHtml } from './design-reach'
import { systemPrompt } from './prompt'
import { ruleContradictions } from './rule-check'
import { designTools } from './tools'

const call = { toolCallId: 'order', messages: [] as never[] }

// A stylesheet that already has what is now refused, as schlor's does.
const MESSY = `.band { --band-h: 20rem; }
.band { --band-h: 11rem; }
.band.band { --band-h: 9rem; }
.bar { opacity: 1 !important; }
@keyframes arrive { from { opacity: 0 } }
@keyframes arrive { to { opacity: 1 } }
@media (min-width: 48rem) {
  .band { --band-h: 12rem; }
}
@media (prefers-reduced-motion: reduce) {
  * { animation-duration: 0.01ms !important; }
}
`

test('the parser knows rules, their media context, nesting, keyframes, and the line each starts on', () => {
  const entries = parseCss(`/* a { b } */
.a, .b { color: red; }
@media (min-width:48rem) {
  .card {
    padding: 1rem;
    &:hover { color: blue !important; }
    .title { margin: 0 }
  }
}
@keyframes spin { to { rotate: 1turn } }
.x { background: url("data:image/svg+xml;utf8,<svg></svg>"); }`)
  const rules = entries.filter((entry): entry is CssRule => entry.kind === 'rule')
  assert.deepEqual(
    rules.map((rule) => [rule.resolved.join(' | '), rule.context.join(' '), rule.line]),
    [
      ['.a | .b', '', 2],
      ['.card', '@media (min-width: 48rem)', 4],
      ['.card:hover', '@media (min-width: 48rem)', 6],
      ['.card .title', '@media (min-width: 48rem)', 7],
      ['.x', '', 11],
    ],
  )
  assert.equal(rules[2].declarations[0].important, true)
  assert.deepEqual(
    entries.filter((entry) => entry.kind === 'keyframes').map((entry) => (entry as { name: string }).name),
    ['spin'],
  )
  assert.equal(doubledPart('.home-band.home-band .x'), '.home-band')
  assert.equal(doubledPart('.a.b:hover'), null)
})

test('a stylesheet that already has repeats, doubled selectors and !important can still be edited', () => {
  assert.equal(cssStructureRefusal('styles.css', MESSY, MESSY), null)
  assert.equal(cssStructureRefusal('styles.css', MESSY, MESSY.replace('--band-h: 11rem', '--band-h: 10rem')), null)
  assert.equal(cssStructureRefusal('styles.css', MESSY, MESSY.replace('.bar { opacity: 1 !important; }', '.bar { opacity: 0.9 !important; }')), null)
  assert.equal(cssStructureRefusal('styles.css', MESSY, MESSY.replace('.band { --band-h: 20rem; }\n', '')), null, 'removing a copy is fine')
  assert.equal(cssStructureRefusal('styles.css', MESSY, `${MESSY}\n.new { color: var(--color-primary); }\n`), null)
  assert.equal(cssStructureRefusal('shell.njk', '', '<p class="a a"></p>'), null, 'only stylesheets are judged')
})

test('a new !important is refused with the declaration, except for reduced motion', () => {
  const refused = cssStructureRefusal('styles.css', MESSY, `${MESSY}\n.menu { gap: 2rem !important; }\n`)
  assert.match(refused ?? '', /adds !important \(gap in \.menu \(line \d+\)\)/)
  assert.match(refused ?? '', /change that rule instead/)
  assert.match(refused ?? '', /Nothing was written\.$/)
  assert.equal(cssStructureRefusal('styles.css', MESSY, MESSY.replace('* { animation-duration: 0.01ms !important; }', '* { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }')), null)
})

test('a selector doubled to win specificity is refused and the rule it fights is named', () => {
  const before = '.home-band {\n  height: 9rem;\n}\n'
  const refused = cssStructureRefusal('layouts/home/style.css', before, `${before}.home-band.home-band { height: 6rem; }\n`)
  assert.match(refused ?? '', /\.home-band\.home-band repeats \.home-band to win specificity\. Change the rule it has to beat \(\.home-band, line 1\)/)
  assert.match(refused ?? '', /^design\/layouts\/home\/style\.css was not written\./)
})

test('a selector, custom property or keyframes defined again in the same media context is refused; another media context is fine', () => {
  const before = '.site-bar {\n  height: 4rem;\n}\n:root { --gap: 1rem; }\n@keyframes arrive { to { opacity: 1 } }\n'
  const again = cssStructureRefusal('styles.css', before, `${before}.site-bar { height: 5rem; }\n`)
  assert.match(again ?? '', /\.site-bar is already defined at the top level of design\/styles\.css \(line 1\)\. Change that rule with edit_design instead of adding another/)
  assert.equal(cssStructureRefusal('styles.css', before, `${before}@media (min-width: 48rem) { .site-bar { height: 5rem; } }\n`), null)
  const inLayout = cssStructureRefusal('layouts/home/style.css', before, `${before}.site-bar { height: 5rem; }\n`)
  assert.match(inLayout ?? '', /with edit_layout/)
  const custom = cssStructureRefusal('styles.css', before, `${before}:root, .x { --gap: 2rem; }\n`)
  assert.match(custom ?? '', /--gap is already set on :root at the top level \(line 4\)\. Change that value/)
  const keyframes = cssStructureRefusal('styles.css', before, `${before}@keyframes arrive { from { opacity: 0 } }\n`)
  assert.match(keyframes ?? '', /@keyframes arrive is already defined \(line 5\)/)
  const messy = cssStructureRefusal('styles.css', MESSY, `${MESSY}.band { --band-h: 7rem; }\n`)
  assert.match(messy ?? '', /\.band is already defined at the top level of design\/styles\.css \(lines 1, 2, 3\)/)
})

test('check_design summarises what a stylesheet already has', () => {
  assert.equal(
    cssStructureSummary('styles.css', MESSY),
    'design/styles.css: 1 selector is defined more than once in the same media context (.band 3 times); keyframes defined twice: arrive; doubled selectors: .band.band; 1 !important outside reduced motion. New ones are refused. When you change one of these, merge the copies into the rule that wins.',
  )
  assert.equal(cssStructureSummary('styles.css', '.a { color: red; }'), null)
})

function page(file: string, layout: string, body: string) {
  const parsed = readPageHtml(file, `<html><body class="x" data-layout="${layout}">${body}</body></html>`)
  assert.ok(parsed)
  return parsed
}

test('rules that reach nothing, or only the pages of one layout, are advice', () => {
  const pages = [
    page(
      'index.html',
      'home',
      '<header class="site-bar"><nav class="menu"></nav></header><div class="slides"><img class="slide"></div><div class="prose"></div><dialog class="lightbox"></dialog><script>menu.classList.add("is-open")</script>',
    ),
    page('a/index.html', 'article', '<header class="site-bar"><nav class="menu"></nav></header><div class="prose"><table></table></div><script>menu.classList.add("is-open")</script>'),
    page('b/index.html', 'article', '<header class="site-bar"></header><div class="prose"><p>x</p></div><dialog class="lightbox"></dialog>'),
  ]
  const css = `.site-bar { color: red }
.slides .slide { width: 100% }
.cta-claim { color: red }
.prose :where(hr) { border: 0 }
.menu.is-open { display: block }
.lightbox[open] { display: grid }
body[data-layout="home"] .x { color: red }
.submenu { display: none }`
  const templates = [
    {
      rel: 'shell.njk',
      text: '{% if item.children %}<ul class="submenu"></ul>{% endif %}',
    },
  ]
  assert.deepEqual(reachFindings('styles.css', css, pages, templates), [
    '.cta-claim matches nothing on any generated page. Remove the rule, or check the class name against the template.',
    '.slides .slide only reaches pages of the layout home. It belongs in layouts/home/style.css: move it there with edit_layout and remove it here.',
    'body[data-layout="home"] .x only reaches pages of the layout home. It belongs in layouts/home/style.css: move it there with edit_layout and remove it here.',
  ])
  assert.match(reachFindings('styles.css', '.submenu { display: none }', pages).join(''), /\.submenu matches nothing/, 'without the templates')
  assert.deepEqual(reachFindings('layouts/article/style.css', '.slides { gap: 0 } .prose { margin: 0 }', pages), [
    '.slides matches nothing on any page of the layout article. Remove the rule, or check the class name against the template.',
  ])
  assert.deepEqual(reachFindings('layouts/unused/style.css', '.nothing { gap: 0 }', pages), [], 'a layout without pages is a different finding')
})

test('a section stylesheet is checked like a layout one, and judged against the pages that show the section', () => {
  const doubled = cssStructureRefusal('sections/quote/style.css', 'figcaption { color: red; }', 'figcaption { color: red; }\nfigcaption.who.who { color: blue; }')
  assert.match(doubled ?? '', /\.who\.who repeats \.who to win specificity/)
  const again = cssStructureRefusal('sections/quote/style.css', 'figcaption { color: red; }', 'figcaption { color: red; }\nfigcaption { color: blue; }')
  assert.match(again ?? '', /already defined at the top level of design\/sections\/quote\/style\.css .* Change that rule with edit_section/)

  const shows = readPageHtml('talk/index.html', '<body data-layout="talk"><figure class="quote" data-section="quote"><figcaption class="who">A</figcaption></figure></body>')
  const other = readPageHtml('plain/index.html', '<body data-layout="plain"><p class="ghost">B</p></body>')
  const pages = [shows, other].filter((page) => page !== null)
  const templates = [{ rel: 'sections/quote/template.njk', text: '<figure class="quote">{% if slots.source %}<cite class="source"></cite>{% endif %}</figure>' }]
  assert.deepEqual(reachFindings('sections/quote/style.css', '.who { color: red } .source { color: red } .ghost { color: red }', pages, templates), [
    '.ghost matches nothing on any page that shows the section quote. Remove the rule, or check the class name against the template.',
  ])
  assert.deepEqual(reachFindings('sections/unshown/style.css', '.nothing { gap: 0 }', pages), [], 'a section no page shows is not judged')
})

test('the brief takes words: a new size, color or selector is refused, and a long brief may only shrink', () => {
  const brief = '# Design brief\n\nCalm and warm. Red carries the actions, the type is friendly and open, corners are square.\n'
  assert.equal(briefRefusal(brief, `${brief}The footer feels like a warm evening, quiet and generous.\n`), null)
  const values = briefRefusal(brief, `${brief}The band is 9.75rem high on a phone, 6.44 rem wide, red #d65050, and .home-band.home-band wins.\n`)
  assert.match(values ?? '', /^design\/brief\.md was not written\. It would add 9\.75rem, 6\.44 rem, #d65050, \.home-band\.home-band\./)
  assert.match(values ?? '', /Say it in words/)
  assert.deepEqual(briefValues('Read tokens.yml and rules.md. Use bg-primary. A list: e.g. this. # Heading'), [])
  assert.deepEqual(briefValues('body:has(.home-band) #logo { opacity: 0 } and --band-h'), ['body:has(.home-band) #logo { opacity:…', '.home-band', '#logo', 'body:has', '--band-h'])
  const long = `# Design brief\n\n${'Calm and warm, with room to breathe. '.repeat(60)}`
  assert.ok(Buffer.byteLength(long) > BRIEF_LIMIT)
  assert.match(briefRefusal(brief, long) ?? '', /would be \d+ bytes\. The brief is a few lines on the mood and the look, at most about 1\.5 KB/)
  assert.match(briefRefusal(long, `${long} More.`) ?? '', /would grow from \d+ to \d+ bytes\. A brief over about 1\.5 KB may only get shorter/)
  assert.equal(briefRefusal(long, long.slice(0, 1800)), null, 'shorter is fine even while still over')
  const withValues = `${brief}The band is 9rem.\n`
  assert.equal(briefRefusal(withValues, withValues.replace('Calm and warm', 'Calm, warm')), null, 'values already there may stay')
})

const tokens = parseTokens('colors:\n  page: "#ffffff"\n  ink: "#233452"\n  primary: "#d65050"\n  on-primary: "#ffffff"\n  pink: "#ff9191"\nradius:\n  card: 0.75rem\n')

test('rules that the tokens or the styles contradict are named', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-rule-check-'))
  const design = path.join(root, 'design')
  fs.mkdirSync(path.join(design, 'layouts', 'card'), { recursive: true })
  fs.writeFileSync(path.join(design, 'styles.css'), '.bg-pink { color: var(--color-ink); }\n.card {\n  box-shadow: 0 1px 2px var(--color-ink);\n}\n')
  fs.writeFileSync(path.join(design, 'shell.njk'), '<body class="bg-page text-ink"><a class="bg-primary">x</a></body>')
  fs.writeFileSync(path.join(design, 'layouts', 'card', 'template.njk'), '<div class="rounded-card"></div>')
  const found = ruleContradictions(
    ['Use pink (token pink) for type on dark grounds.', 'Corners stay square.', 'Keine Schatten auf Karten.', 'Buttons are #cf4545.', 'Buttons are #D65050 (token primary).', 'Headings are bold.'],
    tokens,
    design,
  )
  assert.deepEqual(found, [
    'design/rules.md: “Use pink (token pink) for type on dark grounds.”: the token pink is used by no layout, shell or stylesheet. Ask the person whether the rule still holds, then change the site or the rule.',
    'design/rules.md: “Corners stay square.”: it asks for square corners, but the token radius.card is 0.75rem. Ask the person whether the rule still holds, then change the site or the rule.',
    'design/rules.md: “Keine Schatten auf Karten.”: it asks for no shadows, but design/styles.css gives .card a shadow (line 2). Ask the person whether the rule still holds, then change the site or the rule.',
    'design/rules.md: “Buttons are #cf4545.”: #cf4545 is no token color now (the nearest is primary, #d65050). Ask the person whether the rule still holds, then change the site or the rule.',
  ])
})

test('the design tools refuse what a write adds, keep a messy file editable, advise after the build, and check_design reports it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-order-'))
  initSite(root)
  const tools = designTools(root)
  const styles = path.join(root, 'design', 'styles.css')
  fs.writeFileSync(styles, `${fs.readFileSync(styles, 'utf8')}\n.band { --band-h: 20rem; }\n.band { --band-h: 11rem; }\n`)

  await assert.rejects(
    () =>
      tools.edit_design.execute!(
        {
          path: 'styles.css',
          find: '.band { --band-h: 11rem; }',
          replace: '.band { --band-h: 11rem; }\n.band { --band-h: 9rem; }',
        },
        call,
      ),
    /\.band is already defined at the top level of design\/styles\.css/,
  )
  const edited = String(
    await tools.edit_design.execute!(
      {
        path: 'styles.css',
        find: '--band-h: 11rem',
        replace: '--band-h: 10rem',
      },
      call,
    ),
  )
  assert.match(edited, /Replaced one match in design\/styles\.css/)
  await assert.rejects(
    () =>
      tools.edit_design.execute!(
        {
          path: 'styles.css',
          find: '.band { --band-h: 10rem; }',
          replace: '.band { --band-h: 10rem; }\n.skip-link { left: 0 !important; }',
        },
        call,
      ),
    /adds !important/,
  )
  assert.ok(fs.readFileSync(styles, 'utf8').includes('--band-h: 10rem'), 'the refused write left the file alone')

  await tools.write_layout.execute!(
    {
      name: 'note',
      purpose: 'A short note.',
      slots: { body: { type: 'markdown', required: true } },
      template: '{% extends "shell.njk" %}{% block body %}<article class="note-card">{{ slots.body }}</article>{% endblock %}',
      style: '.note-card { padding: 1rem; }',
    },
    call,
  )
  await assert.rejects(
    () =>
      tools.edit_layout.execute!(
        {
          name: 'note',
          part: 'style',
          find: '.note-card { padding: 1rem; }',
          replace: '.note-card { padding: 1rem; }\n.note-card.note-card { padding: 2rem; }',
        },
        call,
      ),
    /\.note-card\.note-card repeats \.note-card to win specificity/,
  )
  writePage(root, {
    slug: 'a',
    layout: 'note',
    title: { de: 'A' },
    slots: { body: { de: 'Text.' } },
  })
  const advised = String(
    await tools.edit_design.execute!(
      {
        path: 'styles.css',
        find: '.band { --band-h: 20rem; }',
        replace: '.band { --band-h: 20rem; }\n.note-card h2 { margin: 0; }\n.ghost-class { color: var(--color-primary); }',
      },
      call,
    ),
  )
  assert.match(advised, /Structure check \(advice, nothing was refused\):/)
  assert.match(advised, /\.note-card h2 only reaches pages of the layout note\. It belongs in layouts\/note\/style\.css/)
  assert.match(advised, /\.ghost-class matches nothing on any generated page/)
  const quiet = String(
    await tools.edit_design.execute!(
      {
        path: 'styles.css',
        find: '.ghost-class { color: var(--color-primary); }',
        replace: '.ghost-class { color: var(--color-ink); }',
      },
      call,
    ),
  )
  assert.doesNotMatch(quiet, /Structure check/, 'a finding is told once')

  await assert.rejects(
    () =>
      tools.edit_design.execute!(
        {
          path: 'brief.md',
          find: 'Corners stay square.',
          replace: 'Corners stay square, cards have 12px padding.',
        },
        call,
      ),
    /design\/brief\.md was not written\. It would add 12px/,
  )
  const brief = String(
    await tools.edit_design.execute!(
      {
        path: 'brief.md',
        find: 'Corners stay square.',
        replace: 'Corners stay square, and the pages feel calm.',
      },
      call,
    ),
  )
  assert.match(brief, /Updated design\/brief\.md/)

  await tools.add_rule.execute!({ rule: 'Keine Schatten, nirgends.' }, call)
  fs.writeFileSync(styles, `${fs.readFileSync(styles, 'utf8')}\n.note-card { box-shadow: 0 1px 2px var(--color-ink); }\n`)
  const review = String(await tools.check_design.execute!({}, call))
  assert.match(review, /design\/styles\.css: 1 selector is defined more than once in the same media context \(\.band 2 times\)/)
  assert.match(review, /rules that match nothing on any generated page: .*\.ghost-class/)
  assert.doesNotMatch(review, /match nothing[^\n]*\.submenu/, 'the starter submenu is in the shell, under a condition')
  assert.match(review, /rules that only reach one layout's pages, which belong in that layout's style\.css: \.note-card h2, \.note-card \(note\)/)
  assert.match(review, /“Keine Schatten, nirgends\.”: it asks for no shadows, but design\/styles\.css gives \.\S+ a shadow \(line \d+\)/)
})

test('the prompt says the brief is words, not a log, and offers a rule after a second correction', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-order-prompt-'))
  initSite(root)
  const prompt = systemPrompt('edit', root)
  assert.match(prompt, /never a log of changes and holds no values/)
  assert.match(prompt, /when the brief and the code disagree, the code is right/)
  assert.match(prompt, /corrects the same kind of thing a second time in a chat .*offer in one sentence to keep it as a rule/)
  assert.match(prompt, /Do not add a later rule, a doubled selector such as \.a\.a, or !important to win over it/)
  assert.doesNotMatch(prompt, /update the brief/)
})
