import fs from 'node:fs'
import path from 'node:path'
import { generate, pageUrl, pagesByLayout, parseTokens, readSiteConfig } from '@schlor/generator'
import { git } from '../git'
import { briefProblems, briefPrompt, cleanBrief, parseRuleConflicts, ruleConflicts, ruleLines, rulesPrompt, type RuleConflict } from './brief'
import {
  doubledSelectors,
  dropBoxless,
  dropGuards,
  dropSelectors,
  dropUnusedKeyframes,
  mergeStylesheet,
  movableRules,
  moveToLayouts,
  pageGuards,
  repeatedDefinitions,
  ruleProbes,
  undouble,
  type CssFinding,
  type RuleProbe,
} from './css-merge'
import { generatedPages, reaches, requirementOf } from '../design-reach'
import { scriptCopies, useLightbox, type ScriptCopy } from './behaviors'
import { addTakes, describeDifference, prove, renderBuild, sitePages, type PageProbe, type ProofPlan, type ProofResult, type Takes } from './proof'
import {
  removeFonts,
  removeLabels,
  removeLayouts,
  removeSlots,
  removeTokens,
  styleTexts,
  templateTexts,
  unreadSlots,
  unusedFonts,
  unusedLabels,
  unusedLayouts,
  unusedPictures,
  unusedTokens,
  type Removal,
  type UnusedPicture,
} from './unused'

/**
 * The cleanup (ADR 0028). It works on a copy of the draft: it merges the shared stylesheet, removes what nothing uses,
 * proves that every page still renders pixel for pixel the same, leaves out any part that does not, and rewrites the
 * brief. The result is a proposal: the person reads it in sentences and only then is it written as one change.
 */

export type CleanupPhase = 'copying' | 'building' | 'rendering' | 'merging' | 'checking' | 'proving' | 'writing the brief' | 'done'
export type Progress = (phase: CleanupPhase, done?: number, total?: number) => void
/** One answer from the model to one prompt. Absent when no model is set: then the brief stays as it is. */
export type Writer = (prompt: string) => Promise<string>

export type CleanupPart = { title: string; lines: string[] }
export type LeftOut = { what: string; why: string }

export type CleanupProposal = {
  /** The change of the draft the cleanup started from: it is written only onto that one. */
  base: string
  stylesheet: { before: number; after: number; repeated: { name: string; count: number }[] }
  parts: CleanupPart[]
  leftOut: LeftOut[]
  removed: Removal[]
  brief: { before: string; after: string | null; note?: string }
  rules: RuleConflict[]
  pictures: UnusedPicture[]
  proof: {
    pages: number
    same: number
    states: string
    noisy: { page: string; pixels: number; noise: number }[]
    unknown: { page: string; reason: string }[]
    differs: string[]
    perPage: { page: string; result: 'same' | 'noise' | 'differs' | 'unknown' }[]
  }
  /** Files of the site the change writes or removes, relative to its root. */
  files: { file: string; status: 'M' | 'D' | 'A' }[]
  /** The copy that holds the change. */
  workDir: string
  seconds: number
}

const SKIP = new Set(['.git', 'dist', 'published', 'dist.tmp', 'published.tmp', 'node_modules'])

/**
 * A copy of the site's files to build from. Pictures are hard links (or copies with the same time) so that the copies
 * of pictures the generator made for the site are found again, and the site's cache of them is shared.
 */
export function copySite(root: string, to: string): void {
  fs.rmSync(to, { recursive: true, force: true })
  fs.mkdirSync(to, { recursive: true })
  const copy = (from: string, into: string, link: boolean) => {
    fs.mkdirSync(into, { recursive: true })
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (SKIP.has(entry.name) && from === root) continue
      const source = path.join(from, entry.name)
      const target = path.join(into, entry.name)
      if (entry.isDirectory()) copy(source, target, link || (from === root && entry.name === 'media'))
      else if (entry.isFile()) {
        // Only pictures and fonts are linked: nothing writes them, while a text file in the copy may be written.
        if (link && /\.(jpe?g|png|webp|gif|svg|avif|woff2?)$/i.test(entry.name)) {
          try {
            fs.linkSync(source, target)
            continue
          } catch {
            // Another disk: a copy with the same time does as well.
          }
        }
        fs.copyFileSync(source, target)
        const stat = fs.statSync(source)
        fs.utimesSync(target, stat.atime, stat.mtime)
      }
    }
  }
  copy(root, to, false)
  // The generator keeps the smaller copies of pictures in .git/schlor-sizes; the work copies use the site's.
  const sizes = path.join(root, '.git', 'schlor-sizes')
  if (fs.existsSync(sizes)) {
    fs.mkdirSync(path.join(to, '.git'), { recursive: true })
    fs.symlinkSync(sizes, path.join(to, '.git', 'schlor-sizes'))
  }
}

function read(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

function styles(root: string): string {
  return read(path.join(root, 'design', 'styles.css'))
}

/** The pages that also get scrolled and hovered: the home page and one page of each layout, the made pages too. */
export function samplePages(root: string, pages: string[]): string[] {
  const site = readSiteConfig(root)
  const lang = site.languages[0]?.id ?? 'de'
  const sample = new Set<string>(['/'])
  for (const slugs of pagesByLayout(root).values()) if (slugs[0]) sample.add(pageUrl(slugs[0], lang, site))
  for (const made of ['/blog/', '/kalender/', '/suche/']) sample.add(made)
  return pages.filter((page) => sample.has(page))
}

/** What to hover: for each selector with :hover, the element it waits on. */
export function hoverTargets(css: string): string[] {
  const targets = new Set<string>()
  for (const probe of ruleProbes(css)) {
    const at = probe.selector.indexOf(':hover')
    if (at < 0) continue
    let end = at + ':hover'.length
    // The compound that holds :hover goes on to the next combinator.
    while (end < probe.selector.length && !/[\s>+~]/.test(probe.selector[end])) end += 1
    const target = probe.selector.slice(0, end).replace(/:(hover|focus-visible|focus-within|focus|active)\b/g, '').trim()
    if (target && !/^(a|button|li|img|:root|html|body|\*)$/.test(target)) targets.add(target)
  }
  return [...targets].slice(0, 12)
}

/** Files of the design a step writes besides the shared stylesheet, by their path under the site, with their whole text. */
type Files = Record<string, string>

type Step = {
  name: string
  /** The items one can leave out one by one, when the step as a whole changes a page. */
  items: string[]
  apply: (css: string, items: Set<string>, files: Files) => { css: string; findings: CssFinding[]; files?: Files }
}

/**
 * Which layout each rule of the shared stylesheet reaches, for the rules that reach exactly one: the pages a browser
 * finds its selectors on, and part 4's reading of the built pages (design-reach), must both name that one layout.
 */
function oneLayoutRules(css: string, probes: RuleProbe[], pageProbes: [string, PageProbe][], dist: string): Map<string, string> {
  const built = generatedPages(dist, dist)
  const layoutOf = new Map(built.map((page) => [`/${page.file.replace(/index\.html$/, '')}`, page.layout]))
  const probeOf = new Map(probes.map((probe) => [probe.selector, probe.probe]))
  const targets = new Map<string, string>()
  for (const rule of movableRules(css)) {
    const layouts = new Set<string>()
    let known = true
    for (const selector of rule.selectors) {
      const probe = probeOf.get(selector)
      if (!probe) known = false
      for (const [key, page] of pageProbes) {
        if (!probe || !page.matched[probe]) continue
        const layout = layoutOf.get(key.replace(/@[^@]*$/, ''))
        if (layout) layouts.add(layout)
        else known = false
      }
      const need = requirementOf(selector)
      for (const page of built) if (reaches(page, need)) layouts.add(page.layout)
    }
    if (known && layouts.size === 1) targets.set(rule.key, [...layouts][0])
  }
  return targets
}

/** The templates of the design, by their path under design/. */
function designTemplateTexts(root: string): Record<string, string> {
  const design = path.join(root, 'design')
  const found: Record<string, string> = {}
  if (fs.existsSync(path.join(design, 'shell.njk'))) found['shell.njk'] = read(path.join(design, 'shell.njk'))
  for (const kind of ['layouts', 'sections']) {
    const dir = path.join(design, kind)
    if (!fs.existsSync(dir)) continue
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name, 'template.njk')
      if (fs.existsSync(file)) found[`${kind}/${name}/template.njk`] = read(file)
    }
  }
  return found
}

function layoutStyle(layout: string): string {
  return path.join('design', 'layouts', layout, 'style.css')
}

/** The texts that may name a keyframes, a class or an id the stylesheet holds. */
function otherTexts(root: string): string[] {
  const design = path.join(root, 'design')
  const shared = path.join(design, 'styles.css')
  return [...templateTexts(root), ...styleTexts(root).filter((text) => text !== read(shared))]
}

function sweepKeyframes(root: string, css: string, files: Files = {}): { css: string; findings: CssFinding[] } {
  return dropUnusedKeyframes(css, [...otherTexts(root), ...Object.values(files)])
}

export async function runCleanup(
  root: string,
  options: { workDir: string; write?: Writer; onProgress?: Progress; time?: number; concurrency?: number },
): Promise<CleanupProposal> {
  const started = Date.now()
  const report: Progress = options.onProgress ?? (() => undefined)
  const work = options.workDir
  const base = git(root, ['rev-parse', 'HEAD']).trim()
  report('copying')
  const before = path.join(work, 'before')
  const after = path.join(work, 'after')
  copySite(root, before)
  report('building')
  const beforeDist = path.join(work, 'dist-before')
  generate(before, beforeDist, { hints: false })
  const pages = sitePages(beforeDist)
  const originalCss = styles(before)
  const sample = samplePages(before, pages)
  const hovers = hoverTargets(originalCss)
  const plan: ProofPlan = { time: options.time ?? Date.now(), pages, scrollPages: sample, hovers: Object.fromEntries(sample.map((page) => [page, hovers])) }

  report('rendering', 0, pages.length * 2)
  const probes = ruleProbes(originalCss)
  const guards = pageGuards(originalCss)
  const baseline = await renderBuild(beforeDist, plan, path.join(work, 'shots-before'), {
    probe: { selectors: [...new Set(probes.map((probe) => probe.probe).filter((probe): probe is string => Boolean(probe)))], guards },
    onProgress: (done, total) => report('rendering', done, total),
    concurrency: options.concurrency,
  })
  const takes: Takes = addTakes(new Map(), baseline)
  const pageProbes = Object.values(baseline.probes)

  // What the pages say: which selectors match nothing, which match only elements without a box, which guards hold.
  const texts = [...templateTexts(before), ...otherTexts(before)].join('\n') + walkContent(before)
  const unusedSelectors = probes
    .filter((probe) => probe.probe && pageProbes.length > 0)
    .filter((probe) => pageProbes.every((page) => page.matched[probe.probe as string] === false))
    .filter((probe) => probe.names.some((name) => !new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(texts)))
    .map((probe) => probe.selector)
  const boxless = probes
    .filter((probe) => probe.probe)
    .filter((probe) => {
      const seen = pageProbes.filter((page) => page.matched[probe.probe as string])
      return seen.length > 0 && seen.every((page) => page.boxless[probe.probe as string])
    })
    .map((probe) => probe.selector)
  const holding = guards.filter((guard) => pageProbes.length > 0 && pageProbes.every((page) => page.guards[guard]))
  const oneLayout = oneLayoutRules(originalCss, probes, Object.entries(baseline.probes), beforeDist)
  // Script copies a behavior does the work of (part 5): those a swap needs no judgement for are swapped, the others named.
  const templates = designTemplateTexts(before)
  const shown = new Set(generatedPages(beforeDist, beforeDist).map((page) => `layouts/${page.layout}/template.njk`))
  const copies = scriptCopies(templates).filter((copy) => shown.has(copy.template) && copy.behavior === 'lightbox' && 'text' in useLightbox(templates[copy.template]))
  const copiesLeft = scriptCopies(templates).filter((copy) => !copies.some((item) => item.template === copy.template))

  // The steps, in order. The first is mechanical and cannot change a page; the others rest on what the pages said.
  const steps: Step[] = [
    { name: 'merge', items: [], apply: (css) => mergeStylesheet(css) },
    { name: 'keyframes', items: [], apply: (css) => sweepKeyframes(before, css) },
    { name: 'unused', items: unusedSelectors, apply: (css, items) => dropSelectors(css, items) },
    { name: 'boxless', items: boxless, apply: (css, items) => dropBoxless(css, items) },
    {
      name: 'guards',
      items: probes.map((probe) => probe.selector).filter((selector) => holding.some((guard) => selector === guard || selector.startsWith(`${guard} `))),
      apply: (css, items) => dropGuards(css, holding, items),
    },
    { name: 'doubled', items: doubledSelectors(originalCss), apply: (css, items) => undouble(css, items) },
    {
      name: 'layouts',
      items: [...oneLayout.keys()],
      apply: (css, items, files) => {
        const targets = new Map([...oneLayout].filter(([key]) => items.has(key)))
        const layoutCss = Object.fromEntries([...new Set(targets.values())].map((layout) => [layout, files[layoutStyle(layout)] ?? read(path.join(before, layoutStyle(layout)))]))
        const result = moveToLayouts(css, targets, layoutCss)
        const written: Files = {}
        for (const [layout, added] of Object.entries(result.moved)) written[layoutStyle(layout)] = `${layoutCss[layout].replace(/\s+$/, '')}${layoutCss[layout].trim() ? '\n\n' : ''}${added}\n`
        return { css: result.css, findings: result.findings, files: written }
      },
    },
    {
      name: 'behaviors',
      items: copies.map((copy) => copy.template),
      apply: (css, items, files) => {
        const written: Files = {}
        const findings: CssFinding[] = []
        for (const template of items) {
          const file = path.join('design', template)
          const swapped = useLightbox(files[file] ?? read(path.join(before, file)))
          if ('text' in swapped) {
            written[file] = swapped.text
            findings.push({ kind: 'behavior', text: `${template.replace(/^layouts\/|\/template\.njk$/g, '')}: lightbox`, count: 1 })
          }
        }
        return { css, findings, files: written }
      },
    },
    { name: 'keyframes', items: [], apply: (css, _items, files) => sweepKeyframes(before, css, files) },
  ]

  report('merging')
  copySite(before, after)
  const afterDist = path.join(work, 'dist-after')
  let round = 0
  // A proof renders every page it is given: its progress is shown under the phase it belongs to.
  let phase: CleanupPhase = 'proving'
  // Files a build wrote besides the stylesheet: the next build puts them back as they were before it writes its own.
  const written = new Set<string>()
  const build = (css: string, files: Files = {}): void => {
    fs.writeFileSync(path.join(after, 'design', 'styles.css'), css)
    for (const file of written) {
      const original = path.join(before, file)
      if (fs.existsSync(original)) fs.copyFileSync(original, path.join(after, file))
      else fs.rmSync(path.join(after, file), { force: true })
    }
    written.clear()
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(after, file)), { recursive: true })
      fs.writeFileSync(path.join(after, file), text)
      written.add(file)
    }
    generate(after, afterDist, { hints: false })
  }
  const check = async (css: string, only: string[], files: Files = {}): Promise<ProofResult> => {
    build(css, files)
    round += 1
    const dir = path.join(work, `shots-${round}`)
    try {
      return await prove({ before: { dist: beforeDist, takes, dir: path.join(work, 'shots-before') }, after: { dist: afterDist, dir }, plan: { ...plan, pages: only }, onProgress: (done, total) => report(phase, done, total) })
    } finally {
      // The pictures of a build that was judged are not needed again; a whole site's take is hundreds of megabytes.
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  // Everything at once first: on a site where it all holds, one proof is enough.
  const applyAll = (chosen: Map<number, Set<string>>): { css: string; findings: CssFinding[]; files: Files } => {
    let css = originalCss
    let files: Files = {}
    const findings: CssFinding[] = []
    steps.forEach((step, index) => {
      const items = chosen.get(index) ?? new Set(step.items)
      if (step.items.length > 0 && items.size === 0) return
      const result = step.apply(css, items, files)
      css = result.css
      files = { ...files, ...result.files }
      findings.push(...result.findings)
    })
    return { css, findings, files }
  }
  const checkAll = (chosen: Map<number, Set<string>>, only: string[]): Promise<ProofResult> => {
    const all = applyAll(chosen)
    return check(all.css, only, all.files)
  }
  const chosen = new Map<number, Set<string>>(steps.map((step, index) => [index, new Set(step.items)]))
  const leftOut: LeftOut[] = []
  report('proving')
  let result = await checkAll(chosen, pages)
  for (let attempt = 0; attempt < 3 && (result.differs.length > 0 || result.unknown.length > 0); attempt += 1) {
    // Find what changes the pages that changed: the steps one after the other, and of a step that does, its items.
    const failing = [...new Set([...result.differs.map((item) => item.page), ...result.unknown.map((item) => item.page)])]
    const probePages = failing.slice(0, 12)
    let css = originalCss
    let files: Files = {}
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index]
      const items = chosen.get(index) as Set<string>
      if (step.items.length > 0 && items.size === 0) continue
      const applied = step.apply(css, items, files)
      const nextFiles = { ...files, ...applied.files }
      if (applied.css === css && JSON.stringify(nextFiles) === JSON.stringify(files)) continue
      phase = 'checking'
      report('checking')
      const tried = await check(applied.css, probePages, nextFiles)
      if (tried.differs.length === 0 && tried.unknown.length === 0) {
        css = applied.css
        files = nextFiles
        continue
      }
      if (step.items.length === 0) {
        chosen.set(index, new Set())
        leftOut.push({ what: stepTitle(step.name), why: why(tried) })
        if (step.name === 'merge') {
          // The mechanical merge cannot change a page; if it did, nothing after it is safe to try.
          for (let later = index + 1; later < steps.length; later += 1) chosen.set(later, new Set())
          break
        }
        continue
      }
      const kept = await keepWhatHolds([...items], async (subset) => {
        const candidate = step.apply(css, new Set(subset), files)
        const proof = await check(candidate.css, probePages, { ...files, ...candidate.files })
        return proof.differs.length === 0 && proof.unknown.length === 0 ? null : why(proof)
      }, (item, reason) => leftOut.push({ what: `${stepTitle(step.name)}: ${itemName(step.name, item)}`, why: reason }))
      chosen.set(index, new Set(kept))
      const done = step.apply(css, new Set(kept), files)
      css = done.css
      files = { ...files, ...done.files }
    }
    phase = 'proving'
    report('proving')
    result = await checkAll(chosen, pages)
  }
  const merged = applyAll(chosen)
  if (result.differs.length > 0 || result.unknown.length > 0) {
    // Nothing that was tried held on every page: the stylesheet stays as it is.
    leftOut.push({ what: 'the whole stylesheet merge', why: why(result) })
    build(originalCss)
  } else build(merged.css, merged.files)
  const held = result.differs.length === 0 && result.unknown.length === 0
  const finalCss = held ? merged.css : originalCss
  const finalFiles: Files = held ? merged.files : {}

  // What nothing uses. Tokens are read from the stylesheet the build made, after the merge.
  const removed: Removal[] = []
  const builtCss = read(path.join(afterDist, 'assets', 'styles.css'))
  removed.push(...removeTokens(after, unusedTokens(after, builtCss)))
  removed.push(...removeFonts(after, unusedFonts(after)))
  removed.push(...removeLabels(after, unusedLabels(after)))
  removed.push(...removeLayouts(after, unusedLayouts(after)))
  removed.push(...removeSlots(after, unreadSlots(after)))
  phase = 'proving'
  report('proving')
  // A file a step wrote in a layout that is gone now is not written: no page showed it.
  const keptFiles = (): Files => Object.fromEntries(Object.entries(finalFiles).filter(([file]) => fs.existsSync(path.dirname(path.join(after, file)))))
  let final = await check(finalCss, pages, keptFiles())
  if (removed.length > 0 && (final.differs.length > 0 || final.unknown.length > 0)) {
    // A removal changed a page after all: none is kept, and the proof of the stylesheet alone stands.
    leftOut.push({ what: `removing ${removed.map((item) => `${item.kind} ${item.name}`).join(', ')}`, why: why(final) })
    removed.length = 0
    copySite(before, after)
    final = await check(finalCss, pages, keptFiles())
  }

  // The brief and the rules, from the site as it is after the change.
  report('writing the brief')
  const briefBefore = read(path.join(before, 'design', 'brief.md'))
  const brief: CleanupProposal['brief'] = { before: briefBefore, after: null }
  const rules = ruleLines(read(path.join(after, 'design', 'rules.md')))
  const tokens = parseTokens(read(path.join(after, 'design', 'tokens.yml')))
  const conflicts = ruleConflicts(rules, tokens, path.join(after, 'design'))
  if (options.write) {
    try {
      let text = cleanBrief(await options.write(briefPrompt(after, finalCss)))
      let problems = briefProblems(text)
      if (problems.length > 0) {
        text = cleanBrief(await options.write(`${briefPrompt(after, finalCss)}\n\n## Your first answer was refused\n${problems.join('; ')}.\n\n${text}`))
        problems = briefProblems(text)
      }
      if (problems.length === 0) {
        brief.after = text
        fs.writeFileSync(path.join(after, 'design', 'brief.md'), text)
      } else brief.note = `The new brief was not taken: ${problems.join('; ')}.`
      if (rules.length > 0) {
        const answer = await options.write(rulesPrompt(rules, brief.after ?? briefBefore, tokens, finalCss))
        for (const conflict of parseRuleConflicts(answer, rules)) if (!conflicts.some((item) => item.rule === conflict.rule)) conflicts.push(conflict)
      }
    } catch (error) {
      brief.note = `The brief was not rewritten: ${error instanceof Error ? error.message.split('\n')[0] : 'the model did not answer'}.`
    }
  } else brief.note = 'The brief was not rewritten: no model is set.'

  report('done')
  return {
    base,
    stylesheet: { before: Buffer.byteLength(originalCss), after: Buffer.byteLength(finalCss), repeated: repeatedDefinitions(finalCss) },
    parts: describe(held ? merged.findings : [], removed, finalCss !== originalCss, copiesLeft),
    leftOut,
    removed,
    brief,
    rules: conflicts,
    pictures: unusedPictures(after),
    proof: {
      pages: pages.length,
      same: final.same.length,
      states: `${sample.length} pages also scrolled and with the pointer on what reacts to it`,
      noisy: final.noisy,
      unknown: final.unknown,
      differs: final.differs.map(describeDifference),
      perPage: pages.map((page) => ({
        page,
        result: final.differs.some((item) => item.page === page) ? 'differs' : final.unknown.some((item) => item.page === page) ? 'unknown' : final.noisy.some((item) => item.page === page) ? 'noise' : 'same',
      })),
    },
    files: [...changedFiles(before, after), ...upgradeList(root, after, held && Object.keys(merged.files).some((file) => file.endsWith('.njk')))],
    workDir: work,
    seconds: Math.round((Date.now() - started) / 1000),
  }
}

function walkContent(root: string): string {
  const out: string[] = []
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ya?ml|md)$/.test(entry.name)) out.push(read(full))
    }
  }
  walk(path.join(root, 'content'))
  return out.join('\n')
}

/**
 * Keep the items of a step that leave every page the same: all of them if they do, else halves, down to single items.
 * `test` answers null when a set of items holds, or why it does not. Items that do not hold on their own are named.
 */
export async function keepWhatHolds(items: string[], test: (subset: string[]) => Promise<string | null>, onLeftOut: (item: string, why: string) => void): Promise<string[]> {
  const kept: string[] = []
  const visit = async (chunk: string[]): Promise<void> => {
    if (chunk.length === 0) return
    const reason = await test([...kept, ...chunk])
    if (reason === null) {
      kept.push(...chunk)
      return
    }
    if (chunk.length === 1) {
      onLeftOut(chunk[0], reason)
      return
    }
    const half = Math.ceil(chunk.length / 2)
    await visit(chunk.slice(0, half))
    await visit(chunk.slice(half))
  }
  await visit(items)
  return kept
}

function why(result: ProofResult): string {
  const first = result.differs[0]
  if (first) return `${describeDifference(first)}${result.differs.length > 1 ? `, and ${result.differs.length - 1} more` : ''}`
  const unknown = result.unknown[0]
  return unknown ? `${unknown.page} ${unknown.reason}` : 'a page changed'
}

function stepTitle(name: string): string {
  switch (name) {
    case 'merge':
      return 'joining rules of one selector'
    case 'keyframes':
      return 'removing keyframes no animation uses'
    case 'unused':
      return 'removing a selector no page matches'
    case 'boxless':
      return 'removing box properties of an element without a box'
    case 'guards':
      return 'taking off a guard that holds on every page'
    case 'doubled':
      return 'writing a doubled class once'
    case 'layouts':
      return 'moving a rule into the one layout it reaches'
    case 'behaviors':
      return 'using the lightbox behavior instead of a copy of its script'
    default:
      return name
  }
}

/** An item of a step as the person reads it: a moved rule by its selectors, a template by its layout. */
function itemName(step: string, item: string): string {
  if (step === 'layouts') return item.slice(item.indexOf('|') + 1)
  if (step === 'behaviors') return `the layout ${item.replace(/^layouts\/|\/template\.njk$/g, '')}`
  return item
}

function list(items: string[], max = 6): string {
  const shown = items.slice(0, max).join(', ')
  return items.length > max ? `${shown} and ${items.length - max} more` : shown
}

/** What the change does, in sentences, grouped by part. */
export function describe(findings: CssFinding[], removed: Removal[], cssChanged: boolean, copiesLeft: ScriptCopy[] = []): CleanupPart[] {
  const parts: CleanupPart[] = []
  const of = (kind: CssFinding['kind']) => findings.filter((finding) => finding.kind === kind)
  if (cssChanged) {
    const lines: string[] = []
    const overridden = of('overridden')
    if (overridden.length > 0) {
      const total = overridden.reduce((sum, finding) => sum + finding.count, 0)
      lines.push(`Removed ${total} declaration${total === 1 ? '' : 's'} that a later one of the same selector overrides: ${list(overridden.map((finding) => `${finding.text.split(' on ')[0]} ${finding.count}×`))}.`)
    }
    const keyframes = of('keyframes')
    if (keyframes.length > 0) lines.push(`Removed the earlier of two definitions of ${list(keyframes.map((finding) => finding.text))}; only the last one counted.`)
    const unusedKeyframes = of('unused-keyframes')
    if (unusedKeyframes.length > 0) lines.push(`Removed ${list(unusedKeyframes.map((finding) => finding.text))}: no animation uses them any more.`)
    const merged = of('merged')
    if (merged.length > 0) lines.push(`Joined the rules of ${merged.length} selector${merged.length === 1 ? '' : 's'} that were written several times into one each: ${list(merged.map((finding) => finding.text))}.`)
    const guards = of('guard')
    if (guards.length > 0) {
      const count = guards.reduce((sum, finding) => sum + finding.count, 0)
      lines.push(`Took the condition ${list(guards.map((finding) => finding.text))} off ${count} selector${count === 1 ? '' : 's'}: it holds on every page.`)
    }
    const doubled = of('doubled')
    if (doubled.length > 0) lines.push(`Wrote ${list(doubled.map((finding) => finding.text))} with the class once.`)
    const unused = of('unused-rule')
    if (unused.length > 0) lines.push(`Removed ${unused.length} selector${unused.length === 1 ? '' : 's'} that no page matches and no template names: ${list(unused.map((finding) => finding.text))}.`)
    const boxless = of('no-box')
    if (boxless.length > 0) lines.push(`Removed ${boxless.length} declaration${boxless.length === 1 ? '' : 's'} that cannot apply, on an element with display: contents: ${list(boxless.map((finding) => finding.text))}.`)
    const moved = of('moved')
    if (moved.length > 0) {
      const byLayout = new Map<string, string[]>()
      for (const finding of moved) {
        const [selectors, layout] = finding.text.split(' → ')
        byLayout.set(layout, [...(byLayout.get(layout) ?? []), selectors])
      }
      const counted = [...byLayout].map(([layout, rules]) => `${rules.length} to ${layout}`)
      lines.push(`Moved ${moved.length} rule${moved.length === 1 ? '' : 's'} that reach the pages of one layout only into that layout's style.css (${list(counted, 8)}): ${list(moved.map((finding) => finding.text.split(' → ')[0]))}.`)
    }
    parts.push({ title: 'The stylesheet', lines })
  }
  const behaviors = of('behavior')
  const sharedLines: string[] = []
  if (behaviors.length > 0) {
    const layouts = behaviors.map((finding) => finding.text.split(':')[0])
    sharedLines.push(`The layout${layouts.length === 1 ? '' : 's'} ${list(layouts)} now use${layouts.length === 1 ? 's' : ''} the lightbox behavior instead of ${layouts.length === 1 ? 'its own copy' : 'their own copies'} of its script and dialog.`)
  }
  for (const copy of copiesLeft) {
    const where = copy.template.replace(/^layouts\/|\/template\.njk$/g, '')
    const others = copy.copies.map((other) => other.replace(/^layouts\/|\/template\.njk$/g, ''))
    sharedLines.push(`${where} holds a script that ${list(others)} also hold${others.length === 1 ? 's' : ''}${copy.behavior ? `; the ${copy.behavior} behavior may do its work` : ''}. It was left as it is: swapping it needs a judgement the cleanup does not make.`)
  }
  if (sharedLines.length > 0) parts.push({ title: 'Shared parts', lines: sharedLines })
  const by = (kind: Removal['kind']) => removed.filter((item) => item.kind === kind)
  const unusedLines: string[] = []
  if (by('token').length > 0) unusedLines.push(`Removed the token${by('token').length === 1 ? '' : 's'} ${list(by('token').map((item) => item.name), 12)}: no rule, utility or template uses ${by('token').length === 1 ? 'it' : 'them'}.`)
  for (const font of by('font')) unusedLines.push(`Removed the font ${font.name} (${font.detail}) and its files: no token, rule or template names it.`)
  if (by('label').length > 0) unusedLines.push(`Removed the label${by('label').length === 1 ? '' : 's'} ${list(by('label').map((item) => item.name), 12)}: no template reads ${by('label').length === 1 ? 'it' : 'them'}.`)
  if (by('layout').length > 0) unusedLines.push(`Removed the layout${by('layout').length === 1 ? '' : 's'} ${list(by('layout').map((item) => item.name))}: no page uses ${by('layout').length === 1 ? 'it' : 'them'}.`)
  const slots = by('slot')
  if (slots.length > 0) {
    const names = [...new Set(slots.map((item) => item.name.split('.')[1]))]
    const pages = slots.reduce((sum, item) => sum + Number(/\d+/.exec(item.detail ?? '')?.[0] ?? 0), 0)
    unusedLines.push(`Removed the slot${names.length > 1 ? 's' : ''} ${list(names)} from ${slots.length} layout${slots.length === 1 ? '' : 's'} and ${pages} page${pages === 1 ? '' : 's'}: no template reads ${names.length > 1 ? 'them' : 'it'}.`)
  }
  if (unusedLines.length > 0) parts.push({ title: 'What nothing uses', lines: unusedLines })
  return parts
}

/**
 * The list of format upgrades, when the change puts a data-behavior in a template and the draft does not list them all
 * yet: else the next build would take that attribute for the design's own and rename it (part 5's upgrade).
 */
function upgradeList(root: string, after: string, behaviors: boolean): { file: string; status: 'M' | 'A' }[] {
  const rel = path.join('design', 'upgrades.yml')
  if (!behaviors || !fs.existsSync(path.join(after, rel)) || read(path.join(root, rel)) === read(path.join(after, rel))) return []
  return [{ file: 'design/upgrades.yml', status: fs.existsSync(path.join(root, rel)) ? 'M' : 'A' }]
}

/** The files the change writes or removes, compared with the copy it started from. */
export function changedFiles(before: string, after: string): { file: string; status: 'M' | 'D' | 'A' }[] {
  const files: { file: string; status: 'M' | 'D' | 'A' }[] = []
  const walk = (dir: string) => {
    const full = path.join(before, dir)
    if (!fs.existsSync(full)) return
    for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
      const rel = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== '.git') walk(rel)
        continue
      }
      const other = path.join(after, rel)
      const name = rel.split(path.sep).join('/')
      if (!fs.existsSync(other)) files.push({ file: name, status: 'D' })
      else if (!fs.readFileSync(path.join(before, rel)).equals(fs.readFileSync(other))) files.push({ file: name, status: 'M' })
    }
  }
  for (const dir of ['design', 'content', path.join('media', 'fonts')]) walk(dir)
  // A layout's style.css the cleanup made, for rules that reach only that layout.
  const layouts = path.join(after, 'design', 'layouts')
  if (fs.existsSync(layouts)) {
    for (const name of fs.readdirSync(layouts)) {
      const rel = path.join('design', 'layouts', name, 'style.css')
      if (fs.existsSync(path.join(after, rel)) && !fs.existsSync(path.join(before, rel))) files.push({ file: rel.split(path.sep).join('/'), status: 'A' })
    }
  }
  return files
}
