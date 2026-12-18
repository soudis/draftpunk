import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { generate, parseTokens } from '@schlor/generator'
import sharp from 'sharp'
import { browserConfigured, closeBrowser } from '../browser'
import { ensureGit, git } from '../git'
import { listHistory } from '../history-log'
import { applyCleanup, cleanupMessage, discardUnusedPictures } from './apply'
import { scriptCopies, useLightbox } from './behaviors'
import { briefProblems, cleanBrief, parseRuleConflicts, ruleConflicts, ruleLines } from './brief'
import { addTakes, CleanupStopped, judge, prove, renderBuild, sitePages, tally, type ProofPlan, type Takes } from './proof'
import { changedFiles, copySite, describe, hoverTargets, keepWhatHolds, runCleanup, type CleanupProposal } from './run'
import { canMatch, markupSources } from './dead-selectors'
import { cancelCleanup, cleanupJob, estimateMinutes, follow, forgetCleanup, publicJob, resetCleanupForTests, startCleanup, timeLeft, type CleanupJob } from './job'
import { askToStop, clearStop, cleanupRefusal, cleanupRunning, replyRefusal, replyRunning, replyStarted, stopAsked } from './state'
import { sealSession } from '../session'
import { uiText } from '../ui-text'
import { duration, lineText, noteText } from '../../app/edit/cleanup'

const author = { name: 'Ana', email: 'ana@example.org' }

function gitSite(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-site-'))
  ensureGit(root, author)
  return root
}

test('a brief with values, selectors or too many words is refused, each problem in a sentence', () => {
  assert.deepEqual(briefProblems('# Design brief\nWarm und ruhig: ein kräftiges Rot für Flächen, die zum Handeln rufen, viel Weiß, runde Ecken.'), [])
  const problems = briefProblems(`# Brief\nDas Band ist 9.75rem hoch, rot #d65050, 88 % Primär. .home-band und var(--band-h).\n${'Wort '.repeat(400)}`)
  assert.equal(problems.length, 2)
  assert.match(problems[0], /bytes long/)
  assert.match(problems[1], /9\.75rem, #d65050, \.home-band, --band-h/)
})

test('the model answer for a brief loses its fence and its preface', () => {
  assert.equal(cleanBrief('Here is the brief:\n```markdown\n# Design brief\nRuhig.\n```'), '# Design brief\nRuhig.\n')
  assert.equal(cleanBrief('Sure.\n# Design brief\nRuhig.'), '# Design brief\nRuhig.\n')
})

test('rules that name a color no token has, or a token nothing uses, are named; the model adds others it finds', () => {
  const tokens = parseTokens('colors:\n  primary: "#d65050"\n  red: "#d65050"\n  pink: "#ff9191"\n')
  const rules = ruleLines('# Rules\n- Zwei Akzentfarben: Rosa #ff9191 (Token pink) als Schrift, Rot #d65050 (Token red) als Fläche.\n- Gelb #f3cb64 für Hinweise.\n- Der Fuß zeigt das Förderlogo.\n')
  assert.equal(rules.length, 3)
  const design = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-rules-'))
  fs.writeFileSync(path.join(design, 'styles.css'), '.a { background: var(--color-red) }')
  const conflicts = ruleConflicts(rules, tokens, design)
  assert.deepEqual(
    conflicts.map((conflict) => (conflict.lines ?? []).map((line) => uiText('de', line.key, line.values)).join(' ')),
    ['Die Farbe „pink“ kommt auf keiner Seite vor.', 'Die Farbe #f3cb64 gibt es im Design nicht mehr; am nächsten kommt „pink“.'],
  )
  const fromModel = parseRuleConflicts('```json\n[{"rule": "Der Fuß zeigt das Förderlogo.", "why": "The footer shows it."}, {"rule": "invented", "why": "x"}]\n```', rules)
  assert.deepEqual(fromModel, [{ rule: 'Der Fuß zeigt das Förderlogo.', why: 'The footer shows it.' }])
  assert.deepEqual(parseRuleConflicts('no JSON here', rules), [])
})

test('of a step whose items change a page together, the ones that hold are kept and the others named', async () => {
  const bad = new Set(['c', 'f'])
  const tested: string[][] = []
  const left: string[] = []
  const kept = await keepWhatHolds(
    ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
    async (subset) => {
      tested.push(subset)
      const wrong = subset.find((item) => bad.has(item))
      return wrong ? `${wrong} changes /` : null
    },
    (item, why) => left.push(`${item}: ${why}`),
  )
  assert.deepEqual(kept, ['a', 'b', 'd', 'e', 'g'])
  assert.deepEqual(left, ['c: c changes /', 'f: f changes /'])
  assert.ok(tested.length < 14)
})

test('the elements to hover are the ones a :hover rule waits on', () => {
  const css = '.card:has(a):hover .card-title { color: red } main ul > li.border:hover h2 { color: red } a:hover > .menu-icon { opacity: 1 } .menu-group:focus-within > .submenu, .menu-group:hover > .submenu { opacity: 1 }'
  assert.deepEqual(hoverTargets(css), ['.card:has(a)', 'main ul > li.border', '.menu-group'])
})

test('the sentences of a proposal say what was removed and why', () => {
  const parts = describe(
    [
      { kind: 'overridden', text: '--band-h on .home-band', count: 7 },
      { kind: 'overridden', text: 'animation-range on #logo', count: 3 },
      { kind: 'unused-keyframes', text: '@keyframes band-away', count: 1 },
      { kind: 'guard', text: 'body:has(.home-band)', count: 40 },
    ],
    [
      { kind: 'token', name: 'colors.pink' },
      { kind: 'font', name: 'Archivo', detail: '3 faces' },
      { kind: 'layout', name: 'allies' },
      { kind: 'slot', name: 'article.footer_logo', detail: 'set on 65 pages' },
      { kind: 'slot', name: 'home.footer_logo', detail: 'set on 1 page' },
    ],
    true,
  )
  assert.deepEqual(parts.map((part) => uiText('de', part.title)), ['Die Gestaltungsregeln', 'Was nichts verwendet'])
  const text = parts.flatMap((part) => part.lines.map((line) => uiText('de', line.key, line.values))).join('\n')
  assert.match(text, /Angaben entfernt, die eine spätere Angabe ohnehin ersetzt \(10\): --band-h 7×, animation-range 3×\./)
  assert.match(text, /Eine Bedingung, die auf jeder Seite zutrifft, bei Regeln weggelassen \(40\): body:has\(\.home-band\)\./)
  assert.match(text, /Animationen entfernt, die nichts mehr abspielt: band-away\./)
  assert.match(text, /Die Schrift Archivo mit ihren Dateien \(3\) entfernt/)
  assert.match(text, /Felder entfernt, die keine Vorlage zeigt: footer_logo \(aus 2 Layouts und 66 Seiten\)\./)
  // The same sentences in English, from the same data; names are not translated.
  const english = parts.flatMap((part) => part.lines.map((line) => uiText('en', line.key, line.values))).join('\n')
  assert.match(english, /Removed settings that a later one replaces anyway \(10\): --band-h 7×, animation-range 3×\./)
  assert.ok(!/[äöüß]/.test(english))
})

function proposal(root: string, work: string, files: CleanupProposal['files']): CleanupProposal {
  return {
    base: git(root, ['rev-parse', 'HEAD']).trim(),
    stylesheet: { before: 42803, after: 21000, repeated: [] },
    parts: [],
    leftOut: [],
    removed: [{ kind: 'layout', name: 'allies' }],
    brief: { before: '', after: '# Design brief\nRuhig.\n' },
    rules: [],
    pictures: [],
    proof: { pages: 1, same: 1, sampled: 1, noisy: [], faint: [], unknown: [], differs: [], perPage: [] },
    files,
    workDir: work,
    seconds: 1,
  }
}

test('the cleanup is written as one change of the draft, only onto the change it started from', () => {
  const root = gitSite()
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-work-'))
  copySite(root, path.join(work, 'before'))
  copySite(root, path.join(work, 'after'))
  fs.writeFileSync(path.join(work, 'after', 'design', 'brief.md'), '# Design brief\nRuhig.\n')
  fs.rmSync(path.join(work, 'after', 'design', 'layouts', 'allies'), { recursive: true })
  const files = changedFiles(path.join(work, 'before'), path.join(work, 'after'))
  assert.deepEqual(files.map((file) => `${file.status} ${file.file}`).sort(), [
    'D design/layouts/allies/layout.yml',
    'D design/layouts/allies/style.css',
    'D design/layouts/allies/template.njk',
    'M design/brief.md',
  ])
  const ready = proposal(root, work, files)
  assert.equal(cleanupMessage(ready), 'Design aufgeräumt: Stylesheet von 41.8 KB auf 20.5 KB, ungenutzte Layouts (1), ein neues Briefing')
  assert.equal(cleanupMessage(ready, 'en'), 'Cleaned up the design: the stylesheet from 41.8 KB to 20.5 KB, unused layouts (1), a new brief')

  // A change made after the cleanup started: the proposal is refused, nothing is written.
  fs.writeFileSync(path.join(root, 'design', 'rules.md'), '# Rules\n- Ruhig.\n')
  git(root, ['add', '-A'])
  git(root, ['commit', '-m', 'Another change'], author)
  const refused = applyCleanup(root, ready, author)
  assert.deepEqual(refused, { ok: false, error: 'cleanup.error.changed' })
  assert.equal(uiText('de', 'cleanup.error.changed'), 'Der Entwurf hat sich geändert, seit das Aufräumen begonnen hat. Startet es neu.')
  assert.ok(fs.existsSync(path.join(root, 'design', 'layouts', 'allies')))

  // A work copy that lost a file is refused before anything is written.
  const lost = proposal(root, work, [...files, { file: 'design/gone.css', status: 'A' as const }])
  assert.deepEqual(applyCleanup(root, lost, author), { ok: false, error: 'cleanup.error.gone' })
  assert.equal(git(root, ['status', '--porcelain']).trim(), '')

  // A file that cannot be written after others were: the draft is put back as it was, nothing half done stays.
  fs.mkdirSync(path.join(work, 'after', 'design', 'broken.css'))
  const broken = proposal(root, work, [...files, { file: 'design/broken.css', status: 'A' as const }])
  const failed = applyCleanup(root, broken, author)
  assert.equal(failed.ok, false)
  assert.equal(failed.ok ? '' : failed.error, 'cleanup.error.write')
  assert.ok(fs.existsSync(path.join(root, 'design', 'layouts', 'allies', 'template.njk')))
  assert.equal(git(root, ['status', '--porcelain']).trim(), '')
  fs.rmSync(path.join(work, 'after', 'design', 'broken.css'), { recursive: true })

  const fresh = proposal(root, work, files)
  const written = applyCleanup(root, fresh, author)
  assert.ok(written.ok)
  assert.ok(!fs.existsSync(path.join(root, 'design', 'layouts', 'allies')))
  assert.equal(fs.readFileSync(path.join(root, 'design', 'brief.md'), 'utf8'), '# Design brief\nRuhig.\n')
  const newest = listHistory(root, 0, 1).entries[0]
  assert.equal(newest.kind, 'cleanup')
  assert.equal(newest.author, 'Ana')
  assert.equal(git(root, ['status', '--porcelain']).trim(), '')
})

test('pictures are discarded only when chosen and still unused, as a change of their own', () => {
  const root = gitSite()
  fs.writeFileSync(path.join(root, 'media', 'old-logo.png'), 'x')
  fs.writeFileSync(path.join(root, 'media', 'used.png'), 'x')
  fs.appendFileSync(path.join(root, 'content', 'pages', 'kontakt.yml'), '# /media/used.png\n')
  git(root, ['add', '-A'])
  git(root, ['commit', '-m', 'Pictures'], author)
  const result = discardUnusedPictures(root, ['old-logo.png', 'used.png', '../outside.png'], author)
  assert.ok(result.ok)
  assert.deepEqual(result.discarded, ['old-logo.png'])
  assert.ok(!fs.existsSync(path.join(root, 'media', 'old-logo.png')))
  assert.ok(fs.existsSync(path.join(root, 'media', 'used.png')))
  assert.equal(listHistory(root, 0, 1).entries[0].kind, 'picture')
  assert.deepEqual(discardUnusedPictures(root, ['used.png'], author), { ok: false, error: 'cleanup.error.picturesUsed' })
})

async function picture(file: string, paint: (pixels: Buffer) => void): Promise<string> {
  const pixels = Buffer.alloc(20 * 10 * 4, 255)
  paint(pixels)
  await sharp(pixels, { raw: { width: 20, height: 10, channels: 4 } }).png().toFile(file)
  return file
}

test('a picture that differs is a difference, unless it is the noise the page before shows in the same photo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-judge-'))
  // A page 20 px wide and 10 high, with two photos: rows 0 and 1, and rows 8 and 9.
  const plain = await picture(path.join(dir, 'a.png'), () => undefined)
  const noise = await picture(path.join(dir, 'b.png'), (pixels) => pixels.fill(250, 0, 4 * 3))
  const faint = await picture(path.join(dir, 'c.png'), (pixels) => pixels.fill(252, 4 * 15, 4 * 18))
  const dark = await picture(path.join(dir, 'd.png'), (pixels) => pixels.fill(0, 4 * 15, 4 * 18))
  const otherPhoto = await picture(path.join(dir, 'e.png'), (pixels) => pixels.fill(252, 4 * 160, 4 * 162))
  const outside = await picture(path.join(dir, 'f.png'), (pixels) => pixels.fill(252, 4 * 80, 4 * 82))
  const photos = [
    { x: 0, y: 0, width: 20, height: 2 },
    { x: 0, y: 8, width: 20, height: 2 },
  ]
  const take = (files: string[], hashes: string[]) => ({ hashes: new Set(hashes), file: files[files.length - 1], files, pictures: photos, page: '/', width: 'phone' as const, state: 'page' })
  assert.equal(await judge('/|phone|page', take([plain], ['h1']), take([plain], ['h1'])), 'same')
  // The page before gave two different pictures: 3 pixels of the first photo, 5 levels apart.
  const unsteady = take([plain, noise], ['h1', 'h2'])
  assert.deepEqual(await judge('/|phone|page', unsteady, take([faint], ['h3'])), { page: '/', pixels: 3, noise: 3 })
  // Further apart than the noise, in a photo that was steady, or outside any photo: a difference.
  for (const [file, pixels, away] of [[dark, 3, 0], [otherPhoto, 2, 0], [outside, 2, 2]] as const) {
    const verdict = await judge('/|phone|page', unsteady, take([file], ['h4']))
    assert.ok(typeof verdict === 'object' && 'key' in verdict, `${file}: ${JSON.stringify(verdict)}`)
    assert.equal(verdict.pixels, pixels)
    assert.equal(verdict.outside, away)
  }
  // A steady page has no noise to allow.
  const steady = await judge('/|phone|page', take([plain], ['h1']), take([faint], ['h3']))
  assert.ok(typeof steady === 'object' && 'key' in steady && steady.pixels === 3)
  // A few pixels by a level or two, anywhere, no eye sees: faint, and the page counts as the same, named.
  const edge = await picture(path.join(dir, 'g.png'), (pixels) => pixels.fill(254, 4 * 80, 4 * 87))
  assert.deepEqual(await judge('/|phone|page', take([plain], ['h1']), take([edge], ['h5'])), { page: '/', width: 'phone', state: 'page', pixels: 7, delta: 1 })
  // A level apart on many pixels is a new color of an area: a difference.
  const area = await picture(path.join(dir, 'h.png'), (pixels) => pixels.fill(254, 0, 4 * 100))
  const tinted = await judge('/|phone|page', take([plain], ['h1']), take([area], ['h6']))
  assert.ok(typeof tinted === 'object' && 'key' in tinted && tinted.pixels === 100)
})

test('the pixel proof: a build that renders the same passes, a stylesheet change that moves a page is refused', { skip: !browserConfigured() && 'needs BROWSER_PATH or BROWSER_URL' }, async () => {
  const root = gitSite()
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-proof-'))
  copySite(root, path.join(work, 'before'))
  copySite(root, path.join(work, 'after'))
  const beforeDist = path.join(work, 'dist-before')
  generate(path.join(work, 'before'), beforeDist, { hints: false })
  const pages = sitePages(beforeDist).filter((page) => ['/', '/kontakt/'].includes(page))
  assert.equal(pages.length, 2)
  const plan: ProofPlan = { time: Date.parse('2026-12-17T10:00:00Z'), pages, scrollPages: ['/'], hovers: {} }
  try {
    // The same look, written differently: one rule written twice. The proof finds every page the same.
    const css = fs.readFileSync(path.join(work, 'before', 'design', 'styles.css'), 'utf8')
    fs.writeFileSync(path.join(work, 'before', 'design', 'styles.css'), `${css}\n.prose { line-height: 1.6; }\n`)
    fs.writeFileSync(path.join(work, 'after', 'design', 'styles.css'), `${css}\n.prose { line-height: 1.6; }\n.prose { line-height: 1.6; }\n`)
    generate(path.join(work, 'before'), beforeDist, { hints: false })
    const shots = path.join(work, 'shots-before')
    const takes: Takes = addTakes(new Map(), await renderBuild(beforeDist, plan, shots))
    const afterDist = path.join(work, 'dist-after')
    generate(path.join(work, 'after'), afterDist, { hints: false })
    const same = await prove({ before: { dist: beforeDist, takes, dir: shots }, after: { dist: afterDist, dir: path.join(work, 'shots-same') }, plan })
    assert.deepEqual(same.differs, [])
    assert.deepEqual(same.same, [...pages].sort())
    // A change that moves every page down by one pixel is refused, page by page.
    fs.writeFileSync(path.join(work, 'after', 'design', 'styles.css'), `${css}\n.prose { line-height: 1.6; }\nbody { margin-top: 1px; }\n`)
    generate(path.join(work, 'after'), afterDist, { hints: false })
    const moved = await prove({ before: { dist: beforeDist, takes, dir: shots }, after: { dist: afterDist, dir: path.join(work, 'shots-moved') }, plan })
    assert.deepEqual([...new Set(moved.differs.map((difference) => difference.page))].sort(), [...pages].sort())
    assert.deepEqual(moved.same, [])
  } finally {
    await closeBrowser()
    fs.rmSync(work, { recursive: true, force: true })
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a copy of the lightbox script is swapped for the behavior on the element that holds its pictures', () => {
  const script = `<script>
  (function () {
    var dialog = document.getElementById('figure-dialog');
    if (!dialog || !dialog.showModal) { return; }
    var big = dialog.querySelector('img');
    Array.prototype.forEach.call(document.querySelectorAll('[data-figure-open]'), function (opener) {
      opener.addEventListener('click', function () { big.src = opener.querySelector('img').src; dialog.showModal(); });
    });
  })();
</script>
`
  const dialog = `<dialog id="figure-dialog" class="lightbox">
  <form method="dialog"><button>{{ labels.close }}</button></form>
  <img src="" alt="">
</dialog>
`
  const gallery = `<section class="photos">
  <ul class="grid">
    {% for photo in slots.photos %}
    <li><button type="button" data-figure-open><img src="{{ photo }}" alt=""></button></li>
    {% endfor %}
  </ul>
</section>
${dialog}${script}`
  const swapped = useLightbox(gallery)
  assert.ok('text' in swapped)
  assert.equal(
    swapped.text,
    `<section class="photos">
  <ul class="grid" data-behavior="lightbox" data-lightbox-close-label="{{ labels.close }}">
    {% for photo in slots.photos %}
    <li><button type="button" data-figure-open><img src="{{ photo }}" alt=""></button></li>
    {% endfor %}
  </ul>
</section>
`,
  )
  // An opener that is a link, or a button without a picture, needs a judgement: the template stays.
  assert.deepEqual(useLightbox(gallery.replace('<img src="{{ photo }}" alt="">', 'Zoom')), { why: 'a button with data-figure-open holds no picture' })
  assert.deepEqual(useLightbox(gallery.replace(dialog, '')), { why: 'its dialog #figure-dialog is not in the template' })
  // The copies are found across templates, with the behavior that does their work.
  const copies = scriptCopies({ 'layouts/a/template.njk': gallery, 'layouts/b/template.njk': `<figure><button data-figure-open><img src="x.jpg"></button></figure>${dialog}${script}`, 'shell.njk': '<main></main>' })
  assert.deepEqual(copies.map((copy) => [copy.template, copy.behavior, copy.copies]), [
    ['layouts/a/template.njk', 'lightbox', ['layouts/b/template.njk']],
    ['layouts/b/template.njk', 'lightbox', ['layouts/a/template.njk']],
  ])
})

test('every page of a build is counted, the 404 page of each language too (schlor: 122, not 121)', () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-pages-'))
  for (const file of ['index.html', '404.html', 'kontakt/index.html', 'en/index.html', 'en/404.html', 'assets/x.html', 'media/y.html']) {
    fs.mkdirSync(path.dirname(path.join(dist, file)), { recursive: true })
    fs.writeFileSync(path.join(dist, file), '<p>x</p>')
  }
  assert.deepEqual(sitePages(dist), ['/', '/404.html', '/en/', '/en/404.html', '/kontakt/'])
})

test('a page is counted once: the same when only its photos differ by their own noise, once per page however many pictures', () => {
  const noise = (page: string, pixels: number) => ({ page, pixels, noise: 500 })
  const differs = { key: '/b/|phone|page', page: '/b/', width: 'phone' as const, state: 'page', pixels: 40 }
  const result = tally(['/', '/a/', '/b/', '/c/'], [noise('/a/', 10), noise('/a/', 30), noise('/a/', 20), noise('/b/', 5), differs], [{ page: '/c/', reason: 'did not render' }])
  assert.deepEqual(result.same, ['/', '/a/'])
  // One line for /a/, with its largest picture; /b/ differs, so its noise is no news.
  assert.deepEqual(result.noisy, [{ page: '/a/', pixels: 30, noise: 500 }])
  assert.equal(result.differs.length, 1)
  // A faint difference keeps a page the same and names it once.
  const faint = (page: string, pixels: number) => ({ page, width: 'desktop' as const, state: 'page', pixels, delta: 1 })
  const quiet = tally(['/', '/venue/'], [faint('/venue/', 7), faint('/venue/', 3)], [])
  assert.deepEqual(quiet.same, ['/', '/venue/'])
  assert.deepEqual(quiet.faint, [faint('/venue/', 7)])
})

test('a selector no page matches goes when nothing the design can write would match it; anything uncertain stays', () => {
  const sources = markupSources(
    [
      '<ul>{% for item in items %}<li class="border-t border-border py-2">{{ item }}</li>{% endfor %}</ul>',
      '<li><img class="w-full border border-border" src="{{ image }}"></li>',
      '<div class="slide{{ \' is-active\' if loop.first }}"></div>',
      '<span class="{{ slots.tone }}"></span>',
      '<footer class="site-footer"><a href="/">{{ name }}</a></footer>',
    ],
    ['document.querySelector(".menu-group").classList.toggle("is-open") // the old .dates list'],
  )
  // The dead card system on schlor: no <li> carries the class border, though an <img> does.
  assert.equal(canMatch('main ul > li.border', sources), false)
  assert.equal(canMatch('main ul > li.border:hover .card-image', sources), false)
  assert.equal(canMatch('main ul > li.border a:not(.card-link)', sources), false)
  // Only a comment of a script names dates; the span whose class is a value could be anything, a list cannot.
  assert.equal(canMatch('ul.dates li', sources), false)
  assert.equal(canMatch('.dates li', sources), true)
  // Written by a template, a script, or a value of a template: it may match on a page tomorrow.
  assert.equal(canMatch('img.border', sources), true)
  // An escaped name, and a class in markup quoted inside YAML, are not read for sure: they stay.
  assert.equal(canMatch('.md\\:grid-cols-3', markupSources(['<div class="md:grid-cols-3"></div>'], [])), true)
  assert.equal(canMatch('li.note', markupSources(['body: "<li class=\\"note\\">Hinweis</li>"'], [])), true)
  assert.equal(canMatch('.slide.is-active', sources), true)
  assert.equal(canMatch('.menu-group.is-open', sources), true)
  assert.equal(canMatch('span.bg-pink', sources), true)
  assert.equal(canMatch('.bg-pink', sources), true)
  assert.equal(canMatch('div.bg-pink', sources), false)
  // Elements alone are written by content too, and states come and go: they stay.
  assert.equal(canMatch('footer h2', sources), true)
  assert.equal(canMatch('.site-footer a:hover', sources), true)
  assert.equal(canMatch('[open] > summary', sources), true)
})

test('the run says its step by name and number, counts pages, and reckons the time left from its pace', () => {
  const start = Date.parse('2026-12-18T10:00:00Z')
  const at = (seconds: number) => new Date(start + seconds * 1000).toISOString()
  const job: CleanupJob = { id: 'x', status: 'running', step: 'prepare', startedBy: 'Ana', startedAt: at(0), stepStartedAt: at(0), writes: true }
  follow(job, { step: 'photograph', done: 0, total: 122, unit: 'pages' }, at(30))
  follow(job, { step: 'photograph', done: 2, total: 122, unit: 'pages' }, at(50))
  // Too few pages yet to tell.
  assert.equal(timeLeft(job, start + 50_000), undefined)
  follow(job, { step: 'photograph', done: 61, total: 122, unit: 'pages' }, at(30 + 61 * 3))
  // 61 pages left at 3 s, two more proofs of 122 pages at that pace, and a minute for the brief.
  assert.equal(timeLeft(job, start + (30 + 61 * 3) * 1000), 61 * 3 + 2 * 122 * 3 + 60)
  const shown = publicJob(job, { now: start + (30 + 61 * 3) * 1000 })
  assert.equal(shown?.stepNumber, 2)
  assert.equal(shown?.steps, 6)
  assert.equal(uiText('de', 'cleanup.step', { number: shown?.stepNumber ?? 0, steps: shown?.steps ?? 0, name: uiText('de', 'cleanup.step.photograph') }), 'Schritt 2 von 6: Jede Seite fotografieren')
  assert.equal(uiText('de', 'cleanup.count.pages', { done: job.done ?? 0, total: job.total ?? 0 }), '61 von 122 Seiten')
  follow(job, { step: 'compare', done: 0, total: 122, unit: 'pages' }, at(30 + 122 * 3))
  assert.equal(job.secondsPerPage, 3)
  // Pages taken again, parts tried one by one, and the brief: no time left is told.
  follow(job, { step: 'compare', done: 4, total: 9, unit: 'pages', again: true }, at(900))
  assert.equal(timeLeft(job, start + 950_000), undefined)
  follow(job, { step: 'narrow', done: 2, total: 9, unit: 'parts' }, at(1000))
  assert.equal(timeLeft(job, start + 1_100_000), undefined)
  assert.equal(uiText('de', 'cleanup.count.parts', { done: 3, total: 9 }), 'Teil 3 von 9')
  follow(job, { step: 'brief' }, at(1500))
  assert.equal(timeLeft(job, start + 1_600_000), undefined)
  // Before it starts: about 15 to 30 minutes for schlor's pages, a few for a small site.
  assert.deepEqual(estimateMinutes(122), { low: 15, high: 35 })
  assert.deepEqual(estimateMinutes(121), { low: 15, high: 30 })
  assert.deepEqual(estimateMinutes(12), { low: 2, high: 4 })
})

test('a stopped cleanup ends as stopped, leaves no work folder, and writes nothing', async () => {
  const root = gitSite()
  const head = git(root, ['rev-parse', 'HEAD']).trim()
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-stop-'))
  const stopped = new AbortController()
  stopped.abort()
  await assert.rejects(runCleanup(root, { workDir: path.join(work, 'run'), signal: stopped.signal }), CleanupStopped)

  const previous = process.env.CLEANUP_DIR
  process.env.CLEANUP_DIR = path.join(work, 'jobs')
  try {
    resetCleanupForTests()
    const job = startCleanup(root, 'Ana')
    assert.equal(cleanupRunning(), true)
    assert.equal(cancelCleanup()?.status, 'cancelling')
    assert.equal(cleanupRunning(), true)
    for (let wait = 0; wait < 200 && job.status === 'cancelling'; wait += 1) await new Promise((done) => setTimeout(done, 25))
    assert.equal(job.status, 'cancelled')
    assert.equal(cleanupRunning(), false)
    assert.deepEqual(fs.existsSync(process.env.CLEANUP_DIR) ? fs.readdirSync(process.env.CLEANUP_DIR) : [], [])
    assert.equal(git(root, ['rev-parse', 'HEAD']).trim(), head)
    assert.equal(git(root, ['status', '--porcelain']).trim(), '')
    // A folder left by a run the editor lost with a restart is told, not forgotten.
    resetCleanupForTests()
    fs.mkdirSync(path.join(process.env.CLEANUP_DIR, 'old-run'), { recursive: true })
    assert.equal(cleanupJob()?.status, 'lost')
    forgetCleanup()
    assert.equal(cleanupJob(), null)
  } finally {
    resetCleanupForTests()
    if (previous === undefined) delete process.env.CLEANUP_DIR
    else process.env.CLEANUP_DIR = previous
    fs.rmSync(work, { recursive: true, force: true })
  }
})

test('a cleanup does not start while a chat reply is writing the draft', async () => {
  const previous = process.env.EDITOR_SESSION_SECRET
  process.env.EDITOR_SESSION_SECRET = 'test-secret'
  try {
    resetCleanupForTests()
    const { POST } = await import('../../app/api/cleanup/route')
    const token = await sealSession({ sub: 'ana', name: 'Ana', email: 'ana@example.org', exp: Date.now() + 600_000 })
    const start = () => POST(new Request('http://editor.test/api/cleanup', { method: 'POST', headers: { cookie: `schlor_editor=${encodeURIComponent(token)}`, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'start', language: 'de' }) }))
    const ended = replyStarted()
    assert.equal(replyRunning(), true)
    const refused = await start()
    assert.equal(refused.status, 409)
    assert.match(((await refused.json()) as { error: string }).error, /^Gerade schreibt eine Antwort/)
    assert.equal(cleanupJob(), null)
    ended()
    ended()
    assert.equal(replyRunning(), false)
    // Unsaved files in the draft with no reply running get their own answer.
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-unsaved-'))
    const previousRoot = process.env.SITE_ROOT
    process.env.SITE_ROOT = site
    try {
      git(site, ['init', '-q', '-b', 'draft'])
      fs.writeFileSync(path.join(site, 'left.txt'), 'half written')
      const unsaved = await start()
      assert.equal(unsaved.status, 409)
      assert.match(((await unsaved.json()) as { error: string }).error, /nicht gespeichert/)
      assert.equal(cleanupJob(), null)
    } finally {
      if (previousRoot === undefined) delete process.env.SITE_ROOT
      else process.env.SITE_ROOT = previousRoot
      fs.rmSync(site, { recursive: true, force: true })
    }
  } finally {
    resetCleanupForTests()
    if (previous === undefined) delete process.env.EDITOR_SESSION_SECRET
    else process.env.EDITOR_SESSION_SECRET = previous
  }
})

test('while a cleanup runs, the chat route refuses a new turn in the editor language, and other writes wait too', async () => {
  const previous = process.env.EDITOR_SESSION_SECRET
  process.env.EDITOR_SESSION_SECRET = 'test-secret'
  try {
    const { POST } = await import('../../app/api/chat/route')
    const token = await sealSession({ sub: 'ana', name: 'Ana', email: 'ana@example.org', exp: Date.now() + 600_000 })
    const request = (language: string) =>
      new Request('http://editor.test/api/chat', { method: 'POST', headers: { cookie: `schlor_editor=${encodeURIComponent(token)}`, 'content-type': 'application/json' }, body: JSON.stringify({ messages: [], language }) })
    const now = new Date().toISOString()
    resetCleanupForTests({ id: 'x', status: 'running', step: 'compare', startedBy: 'Ana', startedAt: now, stepStartedAt: now })
    const refused = await POST(request('de'))
    assert.equal(refused.status, 409)
    assert.deepEqual(await refused.json(), { error: 'Gerade läuft das Aufräumen. Bis es fertig ist, wartet das Bearbeiten – sonst wäre seine Arbeit verloren.' })
    const english = await POST(request('en'))
    assert.match(((await english.json()) as { error: string }).error, /^The cleanup is running\./)
    assert.equal(cleanupRefusal('de')?.status, 409)
    // Once it is done, the turn goes on past the guard.
    resetCleanupForTests({ id: 'x', status: 'ready', step: 'brief', startedBy: 'Ana', startedAt: now, stepStartedAt: now })
    assert.equal(cleanupRefusal('de'), null)
    assert.notEqual((await POST(request('de'))).status, 409)
  } finally {
    resetCleanupForTests()
    if (previous === undefined) delete process.env.EDITOR_SESSION_SECRET
    else process.env.EDITOR_SESSION_SECRET = previous
  }
})

test('what the dialog shows is plain German: where a page changed, what was left out, how long it took', () => {
  assert.equal(noteText('de', { page: '/kontakt/', width: 'phone', state: 'top', pixels: 120 }), '/kontakt/ bei Handy-Breite (erster Bildschirm): 120 Pixel anders')
  assert.equal(noteText('de', { page: '/', width: 'desktop', state: 'page', heights: [2400, 2410], more: 2 }), '/ bei Desktop-Breite: vorher 2400 px hoch, nachher 2410 px und 2 weitere')
  assert.equal(noteText('de', { page: '/en/404.html', width: 'phone', failed: true }), '/en/404.html bei Handy-Breite: ließ sich nicht fotografieren')
  assert.equal(noteText('en', { page: '/', width: 'desktop', state: 'hover-x', pixels: 3 }), '/ at desktop width (with the pointer on it): 3 pixels differ')
  assert.equal(lineText('de', { key: 'cleanup.left.behaviors', values: { item: 'venue' } }), 'Die eingebaute Bildansicht verwenden: venue')
  assert.equal(lineText('de', { key: 'cleanup.left.all' }), 'Alle Änderungen an den Gestaltungsregeln')
  assert.equal(uiText('de', 'cleanup.proof', { same: 122, pages: 122 }), '122 von 122 Seiten sehen bei Handy- und Desktop-Breite genauso aus wie vorher.')
  assert.equal(duration('de', 20), 'unter 1 min')
  assert.equal(uiText('de', 'cleanup.took', { time: duration('de', 17 * 60 + 10) }), 'Hat 17 min gedauert.')
  assert.equal(uiText('de', 'cleanup.bar.running', { time: duration('de', 12 * 60) }), 'Aufräumen läuft · 12 min')
})

test('while a turn writes the draft, publishing, a second turn and going back in the history wait; a stop is asked per chat', async () => {
  resetCleanupForTests()
  assert.equal(replyRefusal('de'), null)
  const ended = replyStarted()
  const refused = replyRefusal('de')
  assert.equal(refused?.status, 409)
  assert.match(((await refused!.json()) as { error: string }).error, /^Der Assistent ändert die Website gerade/)
  ended()
  assert.equal(replyRefusal('en'), null)
  assert.equal(stopAsked('chat-a'), false)
  askToStop('chat-a')
  assert.equal(stopAsked('chat-a'), true)
  assert.equal(stopAsked('chat-b'), false)
  clearStop('chat-a')
  assert.equal(stopAsked('chat-a'), false)
})
