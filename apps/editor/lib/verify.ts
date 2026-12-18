import { generate, pagesByLayout, pageUrl, readSiteConfig, slotExpectations } from '@schlor/generator'
import { ReplyGate, shotId, type Look } from './before-after'
import { browserConfigured } from './browser'
import { doneCheckProblem, type DoneCheck } from './done-checks'
import { auditPage, DEFAULT_WATCH, pagePath, type ViewportName } from './page-audit'
import { defaultScope, describeReach, reachesNoPage, scopeReach, type Reach, type Scope } from './scope'
import { fail } from './tool-kit'

/** A browser check put off because more writes were waiting: the pages it would have looked at, and whether to compare. */
type Deferred = { root: string; paths: string[]; review: boolean }

/**
 * What the harness knows about the design changes of one reply: what was already reported, so the same problem is not
 * told twice; the pictures and done checks of the before and after comparison; and a queue, so the writes of one step
 * run one after the other. pending counts the writes in the queue, the running one included; while more are waiting,
 * a design write leaves its browser check to the last of them (deferred), so a step of many edits is looked at once.
 */
export type Verifier = { seen: Set<string>; gate: ReplyGate; queue: Promise<unknown>; pending: number; deferred: Deferred | null }

export function createVerifier(): Verifier {
  return { seen: new Set(), gate: new ReplyGate(), queue: Promise.resolve(), pending: 0, deferred: null }
}

/**
 * Run a write after the ones queued before it. When the queue is empty after it and a browser check is still put off
 * (the last write failed, or was not a design write), that check runs now and its report is added to this result.
 */
export function exclusive<T>(verifier: Verifier, run: () => Promise<T>): Promise<T> {
  verifier.pending += 1
  const next = verifier.queue.then(run, run).then(
    async (value) => {
      verifier.pending -= 1
      if (typeof value !== 'string') return value
      const late = await flushDeferred(verifier)
      return (late ? `${value}\n${late}` : value) as T
    },
    async (error: unknown) => {
      verifier.pending -= 1
      const late = await flushDeferred(verifier)
      if (late && error instanceof Error) error.message = `${error.message}\n${late}`
      throw error
    },
  )
  verifier.queue = next.catch(() => undefined)
  return next
}

async function flushDeferred(verifier: Verifier): Promise<string> {
  const deferred = verifier.deferred
  if (verifier.pending > 0 || !deferred) return ''
  verifier.deferred = null
  return look(deferred.root, verifier, deferred.paths, deferred.review)
}

const GENERATED_PATH: Record<string, string> = { calendar: '/kalender/', archive: '/blog/' }
const MAX_PAGES = 4

/** The pages that show a design change: those that use the layout, or one page per layout when the change is global. */
export function pagesToCheck(root: string, layout?: string): string[] {
  const site = readSiteConfig(root)
  const lang = site.languages[0]?.id ?? 'de'
  const url = (slug: string) => pageUrl(slug, lang, site)
  if (layout) {
    if (GENERATED_PATH[layout]) return [GENERATED_PATH[layout]]
    if (layout === 'event') return []
    return (pagesByLayout(root).get(layout) ?? []).slice(0, 2).map(url)
  }
  const paths = new Set<string>(['/'])
  for (const slugs of pagesByLayout(root).values()) {
    if (slugs[0]) paths.add(url(slugs[0]))
    if (paths.size >= MAX_PAGES) break
  }
  return [...paths]
}

/** What a design write is for: the file, how far it reaches, what must be true afterwards, and whether the look must stay the same. */
export type DesignIntent = { target: string; scope?: Scope; checks?: DoneCheck[]; look?: Look }

/** What the harness settled before a design write: the pages its scope reaches (none for the brief), and the line that lists them. */
export type WritePlan = { reach: Reach | null; line: string; note?: string }

/**
 * Before a design write: refuse a scope or a done check that is wrong, list the pages the scope reaches, and take the
 * pictures of them that the after comparison needs. Throws only for the agent's mistakes, never for the browser.
 */
export async function beforeDesignWrite(root: string, verifier: Verifier, intent: DesignIntent): Promise<WritePlan> {
  const checks = intent.checks ?? []
  for (const check of checks) {
    const problem = doneCheckProblem(check)
    if (problem) fail(`${problem} Nothing was written.`)
    if (check.page) pagePath(root, check.page)
  }
  // The brief and the rules reach no page, so a write to them is not compared, even with a scope.
  const scope = reachesNoPage(intent.target) ? null : (intent.scope ?? defaultScope(intent.target))
  if (!scope) return { reach: null, line: '' }
  const reach = scopeReach(root, scope, intent.target)
  const line = describeReach(reach)
  if (!browserConfigured()) {
    return { reach, line: checks.length > 0 ? `${line} (No browser here, so the done checks cannot be run.)` : line }
  }
  const pathOf = (page?: string) => (page ? pagePath(root, page) : (reach.checked[0] ?? '/'))
  // The pictures from before have to show the draft as it is, which another person or a content edit may have changed.
  if (!verifier.gate.started) {
    try {
      generate(root)
    } catch (error) {
      return { reach, line, note: `(The site could not be built for the pictures before the change: ${reason(error)}.)` }
    }
  }
  const note = await verifier.gate.prepare(root, reach.checked, checks, pathOf, intent.look)
  return { reach, line, note: note ?? undefined }
}

async function audits(root: string, verifier: Verifier, paths: string[], pictures: Map<string, Buffer>): Promise<string> {
  const expectations = slotExpectations(root)
  const views: ViewportName[] = ['mobile', 'desktop']
  // The first screens are scrolled through on the first page only: a header and its logos are the same on the others.
  const done = await Promise.all(
    paths.flatMap((path, index) =>
      views.map((view) =>
        auditPage(root, path, view, { expectations, restPicture: verifier.gate.wants(path, view), ...(index === 0 ? { watch: DEFAULT_WATCH } : {}) }),
      ),
    ),
  )
  for (const audit of done) if (audit.restPicture) pictures.set(shotId({ path: audit.path, viewport: audit.viewport, state: {} }), audit.restPicture)
  // A finding that several pages share (the header's contrast, say) is told once, with the pages.
  const fresh = new Map<string, string[]>()
  for (const audit of done) {
    const width = audit.viewport === 'mobile' ? 'phone' : 'desktop'
    for (const finding of audit.findings) {
      const key = `${audit.path}|${audit.viewport}|${finding}`
      if (verifier.seen.has(key)) continue
      verifier.seen.add(key)
      const shared = `${width}|${finding}`
      fresh.set(shared, [...(fresh.get(shared) ?? []), audit.path])
    }
  }
  if (fresh.size === 0) return `Checked ${paths.join(', ')} in a browser at phone and desktop width: nothing new is wrong.`
  const lines = [...fresh.entries()].map(([shared, where]) => {
    const [width, ...finding] = shared.split('|')
    return `${where.join(', ')} (${width}): ${finding.join('|')}`
  })
  return `Checked in a browser:\n- ${lines.join('\n- ')}\nFix these before you finish.`
}

const reason = (error: unknown) => (error instanceof Error ? error.message.split('\n')[0] : 'unknown error')

/**
 * After a design change: look at the pages its scope reaches in a browser and say what is wrong, once; compare them with
 * the pictures from before the reply's first design change; and run the reply's done checks. Does nothing without a
 * browser, and a failing browser never fails the change.
 */
export async function verifyDesign(root: string, verifier: Verifier, layout?: string, plan?: WritePlan): Promise<string> {
  if (plan && !plan.reach) return ''
  const lines = plan?.line ? [plan.line] : []
  if (!browserConfigured()) return lines.join('\n')
  if (plan?.note) lines.push(plan.note)
  const own = plan?.reach ? plan.reach.checked : pagesToCheck(root, layout)
  const before = verifier.deferred
  const paths = [...new Set([...(before?.paths ?? []), ...own])]
  const review = Boolean(plan) || Boolean(before?.review)
  if (verifier.pending > 1) {
    // More writes of this step are waiting: the last of them looks at every page these changes reach, once.
    verifier.deferred = { root, paths, review }
    lines.push('(More design changes of this step are waiting: the browser looks once, after the last of them, and reports there.)')
    return lines.join('\n')
  }
  verifier.deferred = null
  const seen = await look(root, verifier, paths.slice(0, MAX_LOOKED), review)
  if (seen) lines.push(seen)
  return lines.join('\n')
}

// The most pages one look covers when it looks for several writes of a step.
const MAX_LOOKED = 4

/** Audit the pages in a browser, and (review) compare with the pictures from before and run the done checks. */
async function look(root: string, verifier: Verifier, paths: string[], review: boolean): Promise<string> {
  // The audits take the pictures at rest on their way; the comparison takes the rest and runs the done checks.
  const pictures = new Map<string, Buffer>()
  const checked = paths.length === 0 ? Promise.resolve('') : audits(root, verifier, paths, pictures).catch((error) => `(The browser check did not run: ${reason(error)}.)`)
  const [seen, gate] = await Promise.all([
    checked,
    review ? verifier.gate.review(root, checked.then(() => pictures)).catch((error) => ({ report: `(The before and after comparison did not run: ${reason(error)}.)` })) : null,
  ])
  return [seen, gate?.report].filter(Boolean).join('\n')
}
