import type { TextStreamPart, ToolSet } from 'ai'
import { UNSEEN_TOOLS } from './chat-pieces'
import { toolKind } from './activity'
import { type EditorLanguage, type TextKey, uiText } from './ui-text'

/** One tool call of a turn, as the harness saw it: what it was called on, and whether it failed. */
export type ToolLogEntry = { tool: string; target: string; error?: string }

/** How a turn ended: how many steps it took, why its last step stopped, and whether that step wrote any words. */
export type TurnEnd = { steps: number; stepLimit: number; finishReason: string; lastStepText: boolean; stopped?: boolean }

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

/** What a change was made to, in the person's words: never a tool or a file name. */
export type ChangeArea = 'look' | 'colors' | 'menu' | 'labels' | 'brief' | 'rules' | 'pages' | 'events' | 'pictures' | 'setup' | 'other'

const AREA_BY_TOOL: Record<string, ChangeArea> = {
  copy_menu: 'menu',
  add_rule: 'rules',
  add_font: 'look',
  allow_embed: 'look',
  write_page: 'pages',
  set_slot: 'pages',
  edit_slot: 'pages',
  delete_page: 'pages',
  delete_pages: 'pages',
  set_homepage_news: 'pages',
  import_pages: 'pages',
  write_event: 'events',
  write_place: 'events',
  delete_event: 'events',
  delete_place: 'events',
  import_events: 'events',
  accept_setup: 'setup',
  propose_setup: 'setup',
}

const PICTURE_TOOLS = /^(?:save_picture|fit_picture|discard_picture|set_asset|set_picture_alt|describe_pictures|edit_picture|svg_\w+|write_svg|trace_picture|render_graphic|generate_image)$/

/** The part of the site a change touched, from the tool and the file it was called on. */
export function changeArea(tool: string, target: string): ChangeArea {
  if (AREA_BY_TOOL[tool]) return AREA_BY_TOOL[tool]
  if (PICTURE_TOOLS.test(tool)) return 'pictures'
  if (/(?:design|layout|section)/.test(tool)) {
    if (/tokens\.ya?ml$/.test(target)) return 'colors'
    if (/nav\.ya?ml$/.test(target)) return 'menu'
    if (/labels\.ya?ml$/.test(target)) return 'labels'
    if (/brief\.md$/.test(target)) return 'brief'
    if (/rules\.md$/.test(target)) return 'rules'
    return 'look'
  }
  return 'other'
}

/**
 * The words the harness adds to a reply that ended short, written from the tool log, so a reply is never empty and
 * never claims more than the log shows. It says in plain words what was changed and what did not work, without tool
 * names, files or error texts: those are in the steps. When the reply gate holds the last design change back, it says
 * that change is not done. Null when the turn ended as it should.
 */
export function turnSummary(log: ToolLogEntry[], end: TurnEnd, language: EditorLanguage, gate?: GateVerdict | null): string | null {
  if (!endedShort(end)) return null
  const say = (key: TextKey, values?: Record<string, string | number>) => uiText(language, key, values)
  const areas = new Map<ChangeArea, { done: number; failed: number }>()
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
    const area = changeArea(entry.tool, entry.target)
    const count = areas.get(area) ?? { done: 0, failed: 0 }
    if (entry.error) count.failed += 1
    else count.done += 1
    areas.set(area, count)
  })
  const lines = [end.stopped ? say('summary.stopped') : end.steps >= end.stepLimit ? say('summary.limit', { count: end.stepLimit }) : say('summary.cut'), '', say('summary.log')]
  if (areas.size === 0) lines.push(`- ${say('summary.none')}`)
  for (const [area, count] of areas) {
    const where = say(`summary.area.${area}`)
    if (count.done > 0) lines.push(`- ${count.done === 1 ? say('summary.doneOne', { area: where }) : say('summary.doneMany', { count: count.done, area: where })}`)
    if (count.failed > 0) lines.push(`- ${count.failed === 1 ? say('summary.failedOne', { area: where }) : say('summary.failedMany', { count: count.failed, area: where })}`)
  }
  if (reads > 0) lines.push('', say('summary.reads', { count: reads }))
  if (gate?.blocking) lines.push('', say(gate.unchanged ? 'summary.heldUnchanged' : gate.failing.length > 0 ? 'summary.heldFailing' : 'summary.held'))
  else if (lastChange >= 0 && lastCheck < lastChange) lines.push('', say('summary.unchecked'))
  lines.push('', say('summary.next'))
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
  /** Whether the person asked the turn to stop, read when the turn ends. */
  stopped?: () => boolean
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
          const summary = turnSummary(log, { steps, stepLimit: options.stepLimit, finishReason, lastStepText: stepText, stopped: options.stopped?.() }, options.language, options.gate?.())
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
