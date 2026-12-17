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
import { addTakes, judge, prove, renderBuild, sitePages, type ProofPlan, type Takes } from './proof'
import { changedFiles, copySite, describe, hoverTargets, keepWhatHolds, type CleanupProposal } from './run'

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
    conflicts.map((conflict) => conflict.why),
    ['the token pink is used by no layout, shell or stylesheet', '#f3cb64 is no token color now (the nearest is pink, #ff9191)'],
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
  const text = parts.flatMap((part) => part.lines).join('\n')
  assert.match(text, /Removed 10 declarations that a later one of the same selector overrides: --band-h 7×, animation-range 3×/)
  assert.match(text, /Took the condition body:has\(\.home-band\) off 40 selectors/)
  assert.match(text, /Removed the font Archivo \(3 faces\)/)
  assert.match(text, /Removed the slot footer_logo from 2 layouts and 66 pages: no template reads it\./)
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
    proof: { pages: 1, same: 1, states: '', noisy: [], unknown: [], differs: [], perPage: [] },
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
  assert.equal(cleanupMessage(ready), 'Cleaned up the design: the stylesheet from 41.8 KB to 20.5 KB, 1 unused layout, a new brief')

  // A change made after the cleanup started: the proposal is refused, nothing is written.
  fs.writeFileSync(path.join(root, 'design', 'rules.md'), '# Rules\n- Ruhig.\n')
  git(root, ['add', '-A'])
  git(root, ['commit', '-m', 'Another change'], author)
  const refused = applyCleanup(root, ready, author)
  assert.deepEqual(refused, { ok: false, error: 'The draft changed since the cleanup started. Start it again.' })
  assert.ok(fs.existsSync(path.join(root, 'design', 'layouts', 'allies')))

  // A work copy that lost a file is refused before anything is written.
  const lost = proposal(root, work, [...files, { file: 'design/gone.css', status: 'A' as const }])
  assert.deepEqual(applyCleanup(root, lost, author), { ok: false, error: 'The copy the cleanup worked on is gone. Start it again.' })
  assert.equal(git(root, ['status', '--porcelain']).trim(), '')

  // A file that cannot be written after others were: the draft is put back as it was, nothing half done stays.
  fs.mkdirSync(path.join(work, 'after', 'design', 'broken.css'))
  const broken = proposal(root, work, [...files, { file: 'design/broken.css', status: 'A' as const }])
  const failed = applyCleanup(root, broken, author)
  assert.equal(failed.ok, false)
  assert.match(failed.ok ? '' : failed.error, /the draft is as it was/)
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
  assert.deepEqual(discardUnusedPictures(root, ['used.png'], author), { ok: false, error: 'None of these pictures is unused any more.' })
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
