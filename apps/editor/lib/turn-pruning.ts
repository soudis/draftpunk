import type { ModelMessage } from 'ai'
import { READ_TOOLS } from './history'

// The history budget limits earlier turns; this limits the running one. On schlor a turn sent its first stylesheet read
// again at every one of 27 steps. Each step now sends a tool result in full only while it is recent, and a read only
// until the same file is read again.

/** Results and call arguments at most this long stay as they are: a stub would save little and change the request. */
export const TURN_STUB_OVER = 1_500
/**
 * A result of one of the last this many steps stays in full. Older ones go in batches, every this many steps, so the
 * request changes in the middle only every fourth step and the provider's cache holds the rest of the time.
 */
export const TURN_KEEP_STEPS = 4
/** About where a turn gets expensive: at Gemini's cached price, more than the whole schlor setup chat on DeepSeek. */
export const TURN_INPUT_WARNING = 1_500_000

// Reads of the web are reads too, and listings are read again for the same reason.
const TURN_READS = new Set([...READ_TOOLS, 'read_layout', 'read_reference', 'read_page_text', 'site_map', 'list_layouts', 'list_design'])

// What a read narrows the file to. A read without any of these is of the whole file, and makes every earlier read of the file old.
const NARROWING = ['offset', 'part', 'selector', 'search', 'lang']

type Part = { type: string; [key: string]: unknown }
type Call = { toolName: string; input: Record<string, unknown>; step: number }

function parts(message: ModelMessage): Part[] {
  return Array.isArray(message.content) ? (message.content as unknown as Part[]) : []
}

function withParts(message: ModelMessage, content: Part[]): ModelMessage {
  return { ...message, content } as unknown as ModelMessage
}

function record(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {}
}

/** The file a read is of, and what it narrows it to: a read is old once a later read of the same file is of the whole of it, or of the same part. */
function readTarget(call: Call): { file: string; narrowed: string } {
  const narrowing: Record<string, unknown> = {}
  const rest: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(call.input)) {
    if (value === undefined || value === null || value === '' || value === false || (key === 'offset' && value === 0)) continue
    if (key === 'full') continue
    if (NARROWING.includes(key)) narrowing[key] = value
    else rest[key] = value
  }
  const sorted = (value: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))))
  return { file: `${call.toolName} ${sorted(rest)}`, narrowed: Object.keys(narrowing).length === 0 ? '' : sorted(narrowing) }
}

/** A few words for what a call was: the tool and its arguments, each shortened. */
export function callLabel(toolName: string, input: unknown): string {
  const args = Object.entries(record(input))
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => {
      const text = typeof value === 'string' ? value : JSON.stringify(value)
      return `${key} ${text.length > 60 ? `${text.slice(0, 57)}…` : text}`
    })
  return args.length === 0 ? toolName : `${toolName} (${args.join(', ')})`
}

function outputSize(output: unknown): number {
  return output === undefined ? 0 : JSON.stringify(output).length
}

function stubInput(input: Record<string, unknown>): Record<string, unknown> | null {
  let changed = false
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string' && value.length > TURN_STUB_OVER) {
      out[key] = `[${value.length} characters, sent in an earlier step of this turn.]`
      changed = true
    } else out[key] = value
  }
  return changed ? out : null
}

/**
 * The running turn, as each step sends it: a read that a later read of the same file replaced, and a result or a call
 * argument over about 1.5k characters from more than four steps back, become a line that says what they were, and the
 * chain of thought of those steps goes (DeepSeek accepts an empty one; on schlor it was most of a long turn). Earlier
 * turns are left to pruneHistory.
 *
 * Each result is stubbed once and then stays the same, so the request changes only where a result is stubbed and the
 * provider's cache keeps what comes before it.
 */
export function pruneTurn(messages: ModelMessage[]): ModelMessage[] {
  let start = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') {
      start = index
      break
    }
  }
  const calls = new Map<string, Call>()
  const stepOf = new Map<number, number>()
  let steps = 0
  for (let index = start + 1; index < messages.length; index += 1) {
    const message = messages[index]
    if (message.role !== 'assistant') continue
    steps += 1
    stepOf.set(index, steps)
    for (const part of parts(message)) {
      if (part.type === 'tool-call') calls.set(String(part.toolCallId), { toolName: String(part.toolName), input: record(part.input), step: steps })
    }
  }
  if (steps === 0) return messages

  // For every read, whether a later read of the same file takes its place.
  const replaced = new Map<string, number>()
  const reads = [...calls.entries()].filter(([, call]) => TURN_READS.has(call.toolName))
  for (const [id, call] of reads) {
    const target = readTarget(call)
    for (const [laterId, later] of reads) {
      if (later.step <= call.step) continue
      const next = readTarget(later)
      if (next.file === target.file && (next.narrowed === '' || next.narrowed === target.narrowed)) {
        replaced.set(id, later.step)
        break
      }
    }
  }

  // Steps up to this one are old: it moves by TURN_KEEP_STEPS at a time, and leaves at least that many recent steps.
  const oldUpTo = Math.floor((steps - TURN_KEEP_STEPS) / TURN_KEEP_STEPS) * TURN_KEEP_STEPS
  const old = (step: number) => step <= oldUpTo
  return messages.map((message, index) => {
    if (index <= start) return message
    if (message.role === 'assistant') {
      let changed = false
      const kept = old(stepOf.get(index) ?? steps) ? parts(message).filter((part) => part.type !== 'reasoning') : parts(message)
      if (kept.length !== parts(message).length) changed = true
      const content = kept.map((part) => {
        if (part.type !== 'tool-call') return part
        const call = calls.get(String(part.toolCallId))
        if (!call || !old(call.step)) return part
        const input = stubInput(call.input)
        if (!input) return part
        changed = true
        return { ...part, input }
      })
      return changed ? withParts(message, content) : message
    }
    if (message.role !== 'tool') return message
    let changed = false
    const content = parts(message).map((part) => {
      if (part.type !== 'tool-result') return part
      const call = calls.get(String(part.toolCallId))
      if (!call) return part
      const size = outputSize(part.output)
      if (size <= TURN_STUB_OVER) return part
      const label = callLabel(call.toolName, call.input)
      const laterRead = replaced.get(String(part.toolCallId))
      let value: string | null = null
      if (laterRead !== undefined) value = `[${label}, from step ${call.step} of this turn: ${size} characters, dropped. The read in step ${laterRead} replaces it.]`
      else if (old(call.step)) value = `[${label}, from step ${call.step} of this turn: ${size} characters, dropped as old. Call it again if you need it.]`
      if (value === null) return part
      changed = true
      return { ...part, output: { type: 'text', value } }
    })
    return changed ? withParts(message, content) : message
  })
}

/** How many characters of a request are the running turn, and how many it has in all. */
export function turnShare(messages: ModelMessage[]): { turnChars: number; totalChars: number } {
  let start = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') {
      start = index
      break
    }
  }
  let turnChars = 0
  let totalChars = 0
  messages.forEach((message, index) => {
    const size = typeof message.content === 'string' ? message.content.length : JSON.stringify(message.content).length
    totalChars += size
    if (index >= start) turnChars += size
  })
  return { turnChars, totalChars }
}

/** A note for the end of the request once the turn has read more than about 1.5M input tokens, or null. */
export function turnInputWarning(inputTokens: number): string | null {
  if (inputTokens < TURN_INPUT_WARNING) return null
  const millions = (inputTokens / 1_000_000).toFixed(1)
  return `Note from the editor: this turn has already sent ${millions}M input tokens to the model, which is expensive. Finish what is needed for the request with few more steps: read a part of a file (read_design with selector or search) rather than all of it, and do not look again at what you already checked. If the rest is large, do the part that matters now, then say what is left and ask the person whether to go on.`
}
