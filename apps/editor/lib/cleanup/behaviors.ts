import { behaviorFor, inlineScripts, sameScript } from '../shared-parts'

/**
 * Script copies replaced by the behavior that does their work (ADR 0029). Part 5's checks find the copies
 * (`sameScript`) and the behavior (`behaviorFor`). Here a copy is swapped only where the swap needs no judgement: a
 * lightbox whose openers are buttons that hold a picture, inside one element of the template. The template loses the
 * script and its dialog, and that element gets `data-behavior="lightbox"`. Anything else is named and left as it is.
 */

export type ScriptCopy = { template: string; behavior?: string; copies: string[] }

/** The inline scripts that another template also holds, by template (paths under design/). */
export function scriptCopies(templates: Record<string, string>): ScriptCopy[] {
  const scripts = Object.entries(templates).flatMap(([template, text]) => inlineScripts(text).map((script) => ({ template, script })))
  const found: ScriptCopy[] = []
  for (const item of scripts) {
    const copies = scripts.filter((other) => other.template !== item.template && sameScript(item.script, other.script)).map((other) => other.template)
    if (copies.length === 0) continue
    if (found.some((copy) => copy.template === item.template && copy.behavior === behaviorFor(item.script))) continue
    found.push({ template: item.template, behavior: behaviorFor(item.script), copies: [...new Set(copies)] })
  }
  return found
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])

type Element = { name: string; start: number; openEnd: number; end: number }

/** The elements of a template with where they open and close, or null when its tags do not pair up. */
function elements(template: string): Element[] | null {
  // Template tags and comments are blanked with spaces, so positions stay the same.
  const plain = template.replace(/\{#[\s\S]*?#\}|\{%[\s\S]*?%\}|\{\{[\s\S]*?\}\}|<!--[\s\S]*?-->/g, (match) => ' '.repeat(match.length))
  const stack: { name: string; start: number; openEnd: number }[] = []
  const found: Element[] = []
  for (const match of plain.matchAll(/<(\/?)([a-zA-Z][\w-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*?(\/?)>/g)) {
    const name = match[2].toLowerCase()
    const at = match.index ?? 0
    if (match[1]) {
      const open = stack.pop()
      if (!open || open.name !== name) return null
      found.push({ ...open, end: at + match[0].length })
    } else if (!match[3] && !VOID.has(name)) stack.push({ name, start: at, openEnd: at + match[0].length })
  }
  return stack.length === 0 ? found : null
}

/** Where each {% for %} … {% endfor %} of a template starts and ends. */
function loops(template: string): { start: number; end: number }[] {
  const stack: number[] = []
  const found: { start: number; end: number }[] = []
  for (const match of template.matchAll(/\{%-?\s*(for|endfor)\b[\s\S]*?%\}/g)) {
    if (match[1] === 'for') stack.push(match.index ?? 0)
    else {
      const start = stack.pop()
      if (start !== undefined) found.push({ start, end: (match.index ?? 0) + match[0].length })
    }
  }
  return found
}

/**
 * The template with its copy of the lightbox swapped for the behavior, or why that needs judgement. The script must
 * open a dialog found by its id, and every opener it names must be a button that holds a picture.
 */
export function useLightbox(template: string): { text: string } | { why: string } {
  const blocks = [...template.matchAll(/[ \t]*<script\b([^>]*)>([\s\S]*?)<\/script>[ \t]*\n?/gi)].filter((match) => !/\bsrc\s*=/i.test(match[1]) && behaviorFor(match[2]) === 'lightbox')
  if (blocks.length !== 1) return { why: 'it holds more than one lightbox script' }
  const script = blocks[0][2]
  const id = /getElementById\(\s*['"]([\w-]+)['"]\s*\)/.exec(script)?.[1]
  const opener = /querySelector(?:All)?\(\s*['"]\[([\w-]+)\]['"]\s*\)/.exec(script)?.[1]
  if (!id || !opener) return { why: 'its script does not name its dialog and its buttons plainly' }
  const dialog = new RegExp(`[ \\t]*<dialog\\b[^>]*\\bid=["']${id}["'][^>]*>[\\s\\S]*?</dialog>[ \\t]*\\n?`, 'i').exec(template)
  if (!dialog) return { why: `its dialog #${id} is not in the template` }
  let text = template
  for (const cut of [blocks[0], dialog].sort((a, b) => (b.index ?? 0) - (a.index ?? 0))) text = text.slice(0, cut.index) + text.slice((cut.index ?? 0) + cut[0].length)
  const openers = [...text.matchAll(new RegExp(`<([a-zA-Z][\\w-]*)\\b[^>]*\\b${opener}\\b[^>]*>`, 'g'))]
  if (openers.length === 0) return { why: `no element carries ${opener}` }
  if (openers.some((match) => match[1].toLowerCase() !== 'button')) return { why: `an element with ${opener} is not a button` }
  const all = elements(text)
  if (!all) return { why: 'its tags do not pair up outside the template tags' }
  for (const match of openers) {
    const button = all.find((element) => element.start === match.index && element.name === 'button')
    if (!button || !/<img\b/i.test(text.slice(button.openEnd, button.end))) return { why: `a button with ${opener} holds no picture` }
  }
  // An opener in a loop is repeated on the page: the element that holds them all is outside the loop.
  let first = openers[0].index ?? 0
  let last = openers[openers.length - 1].index ?? 0
  for (const loop of loops(text)) {
    if (openers.some((match) => (match.index ?? 0) > loop.start && (match.index ?? 0) < loop.end)) {
      first = Math.min(first, loop.start)
      last = Math.max(last, loop.end)
    }
  }
  // The smallest element that holds every opener.
  const holder = all.filter((element) => element.start < first && element.end > last).sort((a, b) => a.end - a.start - (b.end - b.start))[0]
  if (!holder) return { why: 'no one element holds all its pictures' }
  const open = text.slice(holder.start, holder.openEnd)
  if (/\bdata-behavior\s*=/.test(open)) return { why: 'the element that holds the pictures already has a behavior' }
  const closeLabel = /labels\.close\b/.test(dialog[0]) ? ' data-lightbox-close-label="{{ labels.close }}"' : ''
  const tagEnd = open.endsWith('/>') ? open.length - 2 : open.length - 1
  const changed = `${open.slice(0, tagEnd)} data-behavior="lightbox"${closeLabel}${open.slice(tagEnd)}`
  text = text.slice(0, holder.start) + changed + text.slice(holder.openEnd)
  return { text: `${text.replace(/\n{3,}$/, '\n').replace(/\s+$/, '')}\n` }
}
