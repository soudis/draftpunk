import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/*
 * A behavior is a tested script the generator ships, for something a page does when a visitor scrolls, clicks or waits.
 * A layout, a section or the shell switches one on with data-behavior="name" on an element, and sets its options with
 * data-<name>-<option> attributes. Only a page that uses a behavior loads its script, from the site itself. Each script
 * works without the others, honours reduced motion, and leaves the page usable when it does not run.
 */

const behaviorDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../behaviors')

export type BehaviorOption = { name: string; meaning: string }

export type BehaviorDef = { name: string; purpose: string; usage: string; options: BehaviorOption[] }

export const BEHAVIORS: BehaviorDef[] = [
  {
    name: 'lightbox',
    purpose: 'opens a picture large in a dialog; Escape or the close button closes it, the arrow keys step through the pictures of the same element',
    usage:
      'on an element that holds the pictures. A link to a picture (<a href="{{ item.src }}"><img …></a>), a button that holds a picture, or an element with data-lightbox-src opens. Without the script a link still opens its picture.',
    options: [
      { name: 'data-lightbox-close-label', meaning: 'what a screen reader says for the close button, such as {{ labels.close }} (default: Close/Schließen)' },
      { name: 'data-lightbox-previous-label, data-lightbox-next-label', meaning: 'the same for the arrows' },
    ],
  },
  {
    name: 'slideshow',
    purpose: 'shows the children of an element one at a time, with buttons and the arrow keys to step through them',
    usage: 'on a list whose items are the slides. Without the script every slide is shown as the template lays them out.',
    options: [
      { name: 'data-slideshow-interval', meaning: 'seconds before it moves on by itself; none by default, and never with reduced motion or while the pointer or focus is on it' },
      { name: 'data-slideshow-loop', meaning: '"false" stops at the last slide' },
      { name: 'data-slideshow-previous-label, data-slideshow-next-label', meaning: 'what a screen reader says for the buttons' },
    ],
  },
  {
    name: 'reveal',
    purpose: 'fades an element in as it scrolls into view',
    usage: 'on each element to reveal. Nothing is hidden with reduced motion, without the script, or when it is in view as the page opens.',
    options: [
      { name: 'data-reveal-delay', meaning: 'milliseconds to wait, to stagger a row of cards' },
      { name: '--reveal-distance', meaning: 'a custom property in the styles: how far it rises (default 1.5rem)' },
    ],
  },
  {
    name: 'shrink-header',
    purpose: 'marks the header data-shrunk="true" once the page has scrolled, so the styles can make it smaller',
    usage: 'on the header in shell.njk, with the smaller look in styles.css: header[data-shrunk] { … }. Without the script the header keeps its full size.',
    options: [{ name: 'data-shrink-header-at', meaning: 'pixels scrolled before it shrinks (default 80)' }],
  },
]

export const BEHAVIOR_NAMES = BEHAVIORS.map((behavior) => behavior.name)

export function behaviorScriptPath(name: string): string {
  return `/assets/behaviors/${name}.js`
}

const ATTRIBUTE = /\sdata-behavior\s*=\s*(["'])([^"']*)\1/gi

/** The behavior names an HTML text or a template switches on, known or not, in order of first use. */
export function behaviorNames(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(ATTRIBUTE)) {
    for (const name of match[2].replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g, ' ').split(/\s+/)) if (name) found.add(name)
  }
  return [...found]
}

/** The behaviors a page uses that the generator ships. */
export function behaviorsUsed(html: string): string[] {
  return behaviorNames(html).filter((name) => BEHAVIOR_NAMES.includes(name))
}

/** Behavior names in a template that the generator does not ship, for a warning when a design file is written. */
export function unknownBehaviors(template: string): string[] {
  return behaviorNames(template).filter((name) => !BEHAVIOR_NAMES.includes(name))
}

/** Load the script of each behavior the page uses, from the site, after everything else on the page. */
export function addBehaviorScripts(html: string): { html: string; used: string[] } {
  const used = behaviorsUsed(html)
  if (used.length === 0) return { html, used }
  const tags = used.map((name) => `<script src="${behaviorScriptPath(name)}" defer></script>`).join('')
  const at = html.search(/<\/body>/i)
  return { html: at === -1 ? `${html}${tags}` : `${html.slice(0, at)}${tags}${html.slice(at)}`, used }
}

export function behaviorScript(name: string): string {
  return fs.readFileSync(path.join(behaviorDir, `${name}.js`), 'utf8')
}

/** Write the scripts of the behaviors the site uses into its assets. */
export function writeBehaviorScripts(outDir: string, used: Iterable<string>): void {
  const names = [...new Set(used)].filter((name) => BEHAVIOR_NAMES.includes(name))
  if (names.length === 0) return
  const dir = path.join(outDir, 'assets', 'behaviors')
  fs.mkdirSync(dir, { recursive: true })
  for (const name of names) fs.writeFileSync(path.join(dir, `${name}.js`), behaviorScript(name))
}

function templateFiles(designDir: string): string[] {
  const files = [path.join(designDir, 'shell.njk')]
  for (const kind of ['layouts', 'sections']) {
    const dir = path.join(designDir, kind)
    if (!fs.existsSync(dir)) continue
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) files.push(path.join(dir, entry.name, 'template.njk'))
  }
  return files.filter((file) => fs.existsSync(file))
}

/** The behaviors the design switches on anywhere: the shell, a layout or a section. */
export function designBehaviors(designDir: string): string[] {
  const found = new Set<string>()
  for (const file of templateFiles(designDir)) for (const name of behaviorsUsed(fs.readFileSync(file, 'utf8'))) found.add(name)
  return BEHAVIOR_NAMES.filter((name) => found.has(name))
}

/**
 * The styles of the behaviors the design uses, in the components layer, so any rule of the site's own (which is not in
 * a layer) wins over them. A design that uses no behavior gets nothing.
 */
export function behaviorCss(designDir: string): string {
  const parts = designBehaviors(designDir).flatMap((name) => {
    const file = path.join(behaviorDir, `${name}.css`)
    return fs.existsSync(file) ? [fs.readFileSync(file, 'utf8').trim()] : []
  })
  return parts.length === 0 ? '' : `@layer components {\n${parts.join('\n')}\n}`
}

/** The behaviors, their use and their options, as the agent reads them. */
export function formatBehaviors(): string {
  return BEHAVIORS.map((behavior) => {
    const options = behavior.options.map((option) => `${option.name} (${option.meaning})`).join('; ')
    return `- ${behavior.name}: ${behavior.purpose}. Put data-behavior="${behavior.name}" ${behavior.usage}\n  options: ${options}`
  }).join('\n')
}
