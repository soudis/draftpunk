import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse, stringify } from 'yaml'
import { GENERATED_LAYOUTS, layoutExists, layoutFolder } from './layouts'

const seedDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../seed')

/**
 * A site made before a generated page existed (the search, say) has no design for it, and so no page. The design of a site is
 * its own, so nothing is overwritten: a generated layout the site lacks is copied from the starter, and so are the labels it
 * needs that the site has no text for. A file or a label the site has is never touched.
 */
export function upgradeDesign(root: string): { layouts: string[]; labels: string[]; upgrades: string[] } {
  const design = path.join(root, 'design')
  const added = { layouts: [] as string[], labels: [] as string[], upgrades: [] as string[] }
  if (!fs.existsSync(path.join(design, 'shell.njk'))) return added
  added.upgrades = upgradeFormat(root)
  for (const name of GENERATED_LAYOUTS) {
    const from = path.join(seedDir, 'design', 'layouts', name)
    if (layoutExists(design, name) || !fs.existsSync(from)) continue
    fs.cpSync(from, layoutFolder(design, name), { recursive: true })
    added.layouts.push(name)
  }
  const own = path.join(design, 'labels.yml')
  const starter = path.join(seedDir, 'design', 'labels.yml')
  if (fs.existsSync(own) && fs.existsSync(starter)) {
    const have = parse(fs.readFileSync(own, 'utf8')) as Record<string, unknown> | null
    const wanted = parse(fs.readFileSync(starter, 'utf8')) as Record<string, unknown> | null
    const missing = Object.entries(wanted ?? {}).filter(([key]) => !Object.prototype.hasOwnProperty.call(have ?? {}, key))
    if (missing.length > 0) {
      const text = fs.readFileSync(own, 'utf8')
      fs.appendFileSync(own, `${text.endsWith('\n') ? '' : '\n'}${stringify(Object.fromEntries(missing))}`)
      added.labels.push(...missing.map(([key]) => key))
    }
  }
  return added
}

/*
 * A change of format reaches an existing site through a step here that runs once (ADR 0028): it carries the site's
 * content and design over so that no page looks different, and it tidies nothing. design/upgrades.yml lists the steps a
 * site has had; the starter lists them all, so a new site runs none. A step never takes away what the person made.
 */
type UpgradeStep = { name: string; apply: (design: string) => string[] }

const UPGRADE_STEPS: UpgradeStep[] = [{ name: 'sections-and-behaviors', apply: sectionsAndBehaviors }]

export const UPGRADE_NAMES = UPGRADE_STEPS.map((step) => step.name)

export function upgradesDone(root: string): string[] {
  try {
    const list = parse(fs.readFileSync(path.join(root, 'design', 'upgrades.yml'), 'utf8')) as unknown
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

/** Apply the format upgrades the site has not had yet, in order, and record each. Returns what each step changed. */
export function upgradeFormat(root: string): string[] {
  const design = path.join(root, 'design')
  const done = upgradesDone(root)
  const changed: string[] = []
  for (const step of UPGRADE_STEPS) {
    if (done.includes(step.name)) continue
    changed.push(...step.apply(design).map((line) => `${step.name}: ${line}`))
    done.push(step.name)
    fs.writeFileSync(
      path.join(design, 'upgrades.yml'),
      `# The format upgrades this design already has. The generator applies the others once and adds them here.\n${stringify(done)}`,
    )
  }
  return changed
}

// The attributes a design now uses to switch on a behavior and to mark a section, and the dataset names scripts read them by.
const NEW_ATTRIBUTES: [RegExp, string][] = [
  [/\bdata-behavior(?![\w-])/g, 'data-site-behavior'],
  [/\bdata-section(?![\w-])/g, 'data-site-section'],
  [/\bdataset\.behavior\b/g, 'dataset.siteBehavior'],
  [/\bdataset\.section\b/g, 'dataset.siteSection'],
]

/**
 * Sections and behaviors (ADR 0029). Their files and slot types are new, so an older design needs none of them. What
 * could change a page is a design that already uses data-behavior or data-section for something of its own: the
 * generator would load a behavior's script for it, or scope a section's styles to it. Those are renamed to
 * data-site-behavior and data-site-section in every template and stylesheet, which keeps the page as it was.
 */
function sectionsAndBehaviors(design: string): string[] {
  const files = ['shell.njk', 'styles.css']
  for (const kind of ['layouts', 'sections']) {
    const dir = path.join(design, kind)
    if (!fs.existsSync(dir)) continue
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) files.push(`${kind}/${entry.name}/template.njk`, `${kind}/${entry.name}/style.css`)
    }
  }
  const changed: string[] = []
  for (const rel of files) {
    const file = path.join(design, rel)
    if (!fs.existsSync(file)) continue
    const text = fs.readFileSync(file, 'utf8')
    const next = NEW_ATTRIBUTES.reduce((current, [pattern, name]) => current.replace(pattern, name), text)
    if (next === text) continue
    fs.writeFileSync(file, next)
    changed.push(`renamed data-behavior and data-section to data-site-behavior and data-site-section in design/${rel}`)
  }
  return changed
}

function starterBlock(pattern: RegExp): string | undefined {
  try {
    return pattern.exec(fs.readFileSync(path.join(seedDir, 'design', 'shell.njk'), 'utf8'))?.[0]
  } catch {
    return undefined
  }
}

/**
 * What the starter's shell has that this site's shell lacks, as advice for the agent: the parts of a design that a file copy
 * cannot add, because the site's shell is its own. Each line says what is missing and holds the starter's lines to put in.
 */
export function upgradeAdvice(root: string, hasSubmenus: boolean): string[] {
  const design = path.join(root, 'design')
  let shell: string
  try {
    shell = fs.readFileSync(path.join(design, 'shell.njk'), 'utf8')
  } catch {
    return []
  }
  const advice: string[] = []
  if (layoutExists(design, 'search') && !/site-search|\{%\s*if\s+search\s*%\}/.test(shell)) {
    const block = starterBlock(/\{% if search %\}[\s\S]*?\{% endif %\}/)
    if (block) advice.push(`The site has a search page but its header has no search field. Put this in the menu of design/shell.njk, after the links:\n${block}`)
  }
  if (hasSubmenus && !/breadcrumbs/.test(shell)) {
    const block = starterBlock(/\{% if breadcrumbs and breadcrumbs\.length > 2 %\}[\s\S]*?<\/nav>\s*\{% endif %\}/)
    if (block) advice.push(`Pages under a menu parent and posts can show the way down to them. Put this in design/shell.njk just before <main>:\n${block}`)
  }
  return advice
}
