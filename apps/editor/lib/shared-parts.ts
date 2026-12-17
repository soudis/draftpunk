import fs from 'node:fs'
import path from 'node:path'
import { BEHAVIOR_NAMES, unknownBehaviors } from '@schlor/generator'

/*
 * Shared parts are shared, not copied (ADR 0029). A template that adds a script another template already holds is
 * refused, and the refusal names the behavior or the section to use instead (ADR 0025). A free script stays allowed
 * the first time, since a site may need something no behavior offers; the second use makes it a shared part.
 */

function isTemplate(rel: string): boolean {
  return rel === 'shell.njk' || /^(?:layouts|sections)\/[a-z0-9-]+\/template\.njk$/.test(rel)
}

/** Every template of the design, by its path under design/. */
function templates(root: string): string[] {
  const design = path.join(root, 'design')
  const found = fs.existsSync(path.join(design, 'shell.njk')) ? ['shell.njk'] : []
  for (const kind of ['layouts', 'sections']) {
    const dir = path.join(design, kind)
    if (!fs.existsSync(dir)) continue
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, 'template.njk'))) found.push(`${kind}/${entry.name}/template.njk`)
    }
  }
  return found
}

/** The scripts a template carries in its own text. A script loaded from a file, or data in JSON, is not one. */
export function inlineScripts(template: string): string[] {
  const scripts: string[] = []
  for (const match of template.replace(/\{#[\s\S]*?#\}/g, '').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(match[1]) || /\btype\s*=\s*["']?application\/(?:ld\+)?json/i.test(match[1])) continue
    if (match[2].trim()) scripts.push(match[2])
  }
  return scripts
}

function tokens(script: string): string[] {
  const code = script
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1 ')
    .replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g, ' tpl ')
  return code.match(/[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|'[^'\n]*'|"[^"\n]*"|`[^`]*`|[^\s\w]/g) ?? []
}

function shingles(list: string[]): Set<string> {
  const set = new Set<string>()
  for (let at = 0; at + 3 <= list.length; at += 1) set.add(list.slice(at, at + 3).join(' '))
  return set
}

/**
 * Whether two scripts are the same script: equal once comments and spacing are gone, or nearly so (at least 60% of their
 * runs of three tokens alike), or one is the other with a little added (75% of the shorter one's runs are in the longer
 * one, and it has at least 30). On schlor the five copies of the lightbox score 0.82 and more, other scripts 0.36 at most.
 */
export function sameScript(a: string, b: string): boolean {
  const left = tokens(a)
  const right = tokens(b)
  if (left.length < 12 || right.length < 12) return false
  if (left.join(' ') === right.join(' ')) return true
  const x = shingles(left)
  const y = shingles(right)
  let shared = 0
  for (const item of x) if (y.has(item)) shared += 1
  if (shared / (x.size + y.size - shared) >= 0.6) return true
  const smaller = Math.min(x.size, y.size)
  return smaller >= 30 && shared / smaller >= 0.75
}

/** The behavior a script does the work of, judged by what it touches, or undefined. */
export function behaviorFor(script: string): string | undefined {
  if (/showModal|lightbox|<dialog|zoom-in|figure-open/i.test(script)) return 'lightbox'
  if (/slide|carousel/i.test(script)) return 'slideshow'
  if (/IntersectionObserver/.test(script) && /reveal|opacity|visible|in-view|fade/i.test(script)) return 'reveal'
  if (/scroll(?:Y|Top)|pageYOffset|addEventListener\(\s*['"]scroll/.test(script) && /header|shrink|scrolled|compact|small/i.test(script)) return 'shrink-header'
  return undefined
}

const BEHAVIOR_HOW: Record<string, string> = {
  lightbox:
    'put data-behavior="lightbox" on the element that holds the pictures (each in a link to the picture, or a button that holds it), with data-lightbox-close-label="{{ labels.close }}"',
  slideshow: 'put data-behavior="slideshow" on the list whose items are the slides, with data-slideshow-interval="6" if it should move on by itself',
  reveal: 'put data-behavior="reveal" on each element that should fade in, with data-reveal-delay to stagger them',
  'shrink-header': 'put data-behavior="shrink-header" on the header in shell.njk, and the smaller look in styles.css as header[data-shrunk] { … }',
}

/** Why a template may not carry this script, or null. */
export function copiedScriptRefusal(root: string, rel: string, content: string): string | null {
  const target = rel.replaceAll('\\', '/')
  if (!isTemplate(target)) return null
  const design = path.join(root, 'design')
  const read = (file: string) => {
    try {
      return fs.readFileSync(path.join(design, file), 'utf8')
    } catch {
      return ''
    }
  }
  const had = inlineScripts(read(target))
  const added = inlineScripts(content).filter((script) => !had.some((old) => sameScript(old, script)))
  if (added.length === 0) return null
  for (const other of templates(root)) {
    if (other === target) continue
    const theirs = inlineScripts(read(other))
    for (const script of added) {
      if (!theirs.some((held) => sameScript(held, script))) continue
      const behavior = behaviorFor(script)
      const instead = behavior
        ? `Use the ${behavior} behavior instead: remove the script and ${BEHAVIOR_HOW[behavior]}. The generator then loads one tested script on every page that needs it. Switch the copy in design/${other} over too when you can.`
        : `Share it instead: move the markup and its script into a section (write_section) that both layouts show with {{ section('name', slots.x) }}, or into shell.njk if every page needs it, and take the script out of design/${other}. If a behavior does this work (${BEHAVIOR_NAMES.join(', ')}), use it.`
      return `design/${target} adds a script that design/${other} already holds. A script is written once, not copied. ${instead} Nothing was written.`
    }
  }
  return null
}

/** Why a template may not switch on these behaviors, or null: a name the generator does not ship does nothing. */
export function unknownBehaviorRefusal(rel: string, content: string): string | null {
  const target = rel.replaceAll('\\', '/')
  if (!isTemplate(target)) return null
  const unknown = unknownBehaviors(content)
  if (unknown.length === 0) return null
  return `design/${target} switches on ${unknown.map((name) => `"${name}"`).join(', ')} with data-behavior, which is not a behavior. The behaviors are ${BEHAVIOR_NAMES.join(', ')} (list_sections says what each does). For a script of the site's own, mark its element with another attribute, such as data-site-behavior. Nothing was written.`
}

export function sharedPartsRefusal(root: string, rel: string, content: string): string | null {
  return unknownBehaviorRefusal(rel, content) ?? copiedScriptRefusal(root, rel, content)
}
