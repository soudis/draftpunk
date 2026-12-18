// The message of a reply's change of the draft. Its first line is a sentence the agent wrote about the change, so the
// history reads as what happened; the person's request goes into the body, so it is not lost. Before, the first line
// was the request itself, and a history of "ja", "4" and "mach weiter" could not be read without the chat.

const ACKNOWLEDGEMENT = /^(?:erledigt|fertig|gemacht|done|ok(?:ay)?|gerne|gern|alles klar|sure|great|perfekt|super)\b[\s!.,:]*$/i

/** A reply's text without markdown: headings, list marks, emphasis, code marks, and links as their words. */
function plain(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)/gm, '')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|[.,!?]|$)/g, '$1$2')
}

function bounded(sentence: string, max = 160): string {
  const line = sentence.replace(/\s+/g, ' ').trim()
  if (line.length <= max) return line
  return `${line.slice(0, max).replace(/\s+\S*$/, '')}…`
}

/** The sentences of a text, in order. */
function sentences(text: string): string[] {
  return plain(text)
    .split(/\n{2,}|\n(?=\S)/)
    .flatMap((block) => block.split(/(?<=[.!?])\s+(?=[A-ZÄÖÜ0-9"„“])/))
    .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

/**
 * The first line of a reply's change: the first sentence of the reply that says something (not "Erledigt!"). A reply
 * that the harness had to finish, or one with no words, is named by the request, marked as unfinished.
 */
export function replySubject(reply: string, request: string, unfinished = false): string {
  const asked = sentences(request)[0] ?? ''
  if (!unfinished) {
    const said = sentences(reply).find((sentence) => sentence.length >= 12 && !ACKNOWLEDGEMENT.test(sentence))
    if (said) return bounded(said)
  }
  if (!asked) return unfinished ? 'Unfinished reply' : 'Editor change'
  return bounded(unfinished ? `Unfinished reply to: ${asked}` : asked)
}

/**
 * The words a reply ends with: its text after the last step. A sentence written before the work ("Ich setze einen
 * Teaser unter die Einleitung.") says what is about to happen, not what changed, so it does not name the change.
 */
export function finalReplyText(parts: readonly { type: string; text?: string }[]): string {
  const lastStep = parts.reduce((last, part, index) => (part.type.startsWith('tool-') || part.type === 'dynamic-tool' ? index : last), -1)
  const texts = (from: number) => parts.slice(from).flatMap((part) => (part.type === 'text' && part.text?.trim() ? [part.text] : []))
  const after = texts(lastStep + 1)
  return (after.length > 0 ? after : texts(0)).join('\n\n')
}

/** The body of a reply's change: what the person asked for, in their words. */
export function requestBody(request: string): string {
  const text = request.trim()
  if (!text) return ''
  return `Request:\n${text.length > 4000 ? `${text.slice(0, 4000)}…` : text}`
}
