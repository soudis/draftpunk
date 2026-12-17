import type { TextStreamPart, ToolSet } from 'ai'
import { UNSEEN_TOOLS } from './chat-pieces'
import { toolKind } from './activity'
import type { EditorLanguage } from './ui-text'

/** One tool call of a turn, as the harness saw it: what it was called on, and whether it failed. */
export type ToolLogEntry = { tool: string; target: string; error?: string }

/** How a turn ended: how many steps it took, why its last step stopped, and whether that step wrote any words. */
export type TurnEnd = { steps: number; stepLimit: number; finishReason: string; lastStepText: boolean }

/** What a tool call was about, read off its arguments: a page, a file, a layout, a picture. */
export function toolTarget(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const record = input as Record<string, unknown>
  for (const key of ['slug', 'path', 'file', 'name', 'layout', 'slugs', 'source_prefix', 'url', 'source', 'selector']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 80)
    if (Array.isArray(value) && value.length > 0) return `${value.slice(0, 3).join(', ')}${value.length > 3 ? ` and ${value.length - 3} more` : ''}`
  }
  return ''
}

/** What the reply gate said of the turn's last design change, when it holds it back: see GateResult in before-after.ts. */
export type GateVerdict = { blocking: boolean; unchanged: boolean; failing: string[] }

/** Whether the turn ended short: at the step cap, for a reason other than a finished answer, or with no words. */
export function endedShort(end: TurnEnd): boolean {
  return end.steps >= end.stepLimit || end.finishReason !== 'stop' || !end.lastStepText
}

const WORDS = {
  de: {
    limit: (steps: number) => `Diese Antwort hat ihre Grenze von ${steps} Schritten erreicht und wurde abgebrochen, bevor ich sie zu Ende schreiben konnte.`,
    cut: 'Diese Antwort wurde abgebrochen, bevor ich sie zu Ende schreiben konnte.',
    log: 'Was in dieser Antwort geschehen ist, laut Protokoll:',
    none: 'Es wurde nichts geändert.',
    failed: 'fehlgeschlagen',
    times: (count: number) => `${count}×`,
    unchecked: 'Nach der letzten Änderung wurde nichts angesehen oder geprüft: ob sie wirkt, ist nicht bestätigt.',
    held: (verdict: GateVerdict) =>
      `Die letzte Designänderung ist nicht fertig: ${[
        verdict.unchanged ? 'vorher und nachher sieht die Seite gleich aus' : '',
        verdict.failing.length > 0 ? `diese Prüfung schlägt fehl: ${verdict.failing.join('; ')}` : '',
      ]
        .filter(Boolean)
        .join(', und ')}.`,
    reads: (count: number) => `Dazu ${count} Lese- und Prüfschritte.`,
    next: 'Schreib „weiter“, damit ich dort weitermache, oder sag, was anders sein soll.',
  },
  en: {
    limit: (steps: number) => `This reply reached its limit of ${steps} steps and was stopped before I could finish writing it.`,
    cut: 'This reply was stopped before I could finish writing it.',
    log: 'What happened in this reply, from its log:',
    none: 'Nothing was changed.',
    failed: 'failed',
    times: (count: number) => `${count}×`,
    unchecked: 'Nothing was looked at or checked after the last change: whether it works is not confirmed.',
    held: (verdict: GateVerdict) =>
      `The last design change is not done: ${[
        verdict.unchanged ? 'the page looks the same before and after it' : '',
        verdict.failing.length > 0 ? `this check fails: ${verdict.failing.join('; ')}` : '',
      ]
        .filter(Boolean)
        .join(', and ')}.`,
    reads: (count: number) => `Besides that, ${count} steps that read or checked.`,
    next: 'Write “continue” and I will pick up from there, or say what should be different.',
  },
} as const

/**
 * The words the harness adds to a reply that ended short, written from the tool log, so a reply is never empty and
 * never claims more than the log shows. When the reply gate holds the last design change back, it says that change is
 * not done. Null when the turn ended as it should.
 */
export function turnSummary(log: ToolLogEntry[], end: TurnEnd, language: EditorLanguage, gate?: GateVerdict | null): string | null {
  if (!endedShort(end)) return null
  const words = WORDS[language]
  const changes = new Map<string, { line: string; count: number }>()
  let lastChange = -1
  let lastCheck = -1
  let reads = 0
  log.forEach((entry, index) => {
    if (UNSEEN_TOOLS.has(entry.tool)) return
    const kind = toolKind(entry.tool)
    if (kind !== 'change') {
      reads += 1
      if (kind === 'check' && !entry.error) lastCheck = index
      return
    }
    if (!entry.error) lastChange = index
    const line = `${entry.tool}${entry.target ? ` ${entry.target}` : ''}${entry.error ? ` — ${words.failed}: ${entry.error.split('\n')[0].slice(0, 140)}` : ''}`
    const known = changes.get(line)
    if (known) known.count += 1
    else changes.set(line, { line, count: 1 })
  })
  const lines = [end.steps >= end.stepLimit ? words.limit(end.stepLimit) : words.cut, '', words.log]
  if (changes.size === 0) lines.push(`- ${words.none}`)
  for (const { line, count } of [...changes.values()].slice(0, 20)) lines.push(`- ${line}${count > 1 ? ` (${words.times(count)})` : ''}`)
  if (changes.size > 20) lines.push(`- …`)
  if (reads > 0) lines.push('', words.reads(reads))
  if (gate?.blocking) lines.push('', words.held(gate))
  else if (lastChange >= 0 && lastCheck < lastChange) lines.push('', words.unchecked)
  lines.push('', words.next)
  return lines.join('\n')
}

/**
 * A stream transform for a chat turn: it keeps the tool log as the turn runs, and when the turn ends short it writes
 * the summary into the reply before the stream finishes, so the person sees it and the chat stores it.
 */
export function summaryTransform<TOOLS extends ToolSet>(options: {
  stepLimit: number
  language: EditorLanguage
  onSummary?: () => void
  /** The reply gate's latest verdict, read when the turn ends. */
  gate?: () => GateVerdict | null | undefined
}) {
  return () => {
    const log: ToolLogEntry[] = []
    const byCall = new Map<string, number>()
    let steps = 0
    let finishReason = 'unknown'
    let stepText = false
    return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(part, controller) {
        if (part.type === 'start-step') stepText = false
        else if (part.type === 'text-delta' && part.text.trim()) stepText = true
        else if (part.type === 'finish-step') {
          steps += 1
          finishReason = part.finishReason
        } else if (part.type === 'tool-call') {
          byCall.set(part.toolCallId, log.length)
          log.push({ tool: part.toolName, target: toolTarget(part.input) })
        } else if (part.type === 'tool-error') {
          const index = byCall.get(part.toolCallId)
          const message = part.error instanceof Error ? part.error.message : String(part.error)
          if (index !== undefined) log[index].error = message
          else log.push({ tool: part.toolName, target: toolTarget(part.input), error: message })
        } else if (part.type === 'finish') {
          const summary = turnSummary(log, { steps, stepLimit: options.stepLimit, finishReason, lastStepText: stepText }, options.language, options.gate?.())
          if (summary) {
            options.onSummary?.()
            const id = `turn-summary-${steps}`
            controller.enqueue({ type: 'text-start', id })
            controller.enqueue({ type: 'text-delta', id, text: `${stepText ? '\n\n' : ''}${summary}` })
            controller.enqueue({ type: 'text-end', id })
          }
        }
        controller.enqueue(part)
      },
    })
  }
}
