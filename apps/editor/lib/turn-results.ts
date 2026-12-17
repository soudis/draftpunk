import type { ToolSet } from 'ai'
import { z } from 'zod'
import { defineTool, fail } from './tool-kit'
import { screenshotIds, screenshotMarker } from './screenshots'

// A browser result lists findings, often the same one at two widths or on many elements. The history gets the findings
// once each, up to about 1.5k characters; the whole result is kept here for the turn and read_result gives it back.

/** Tools whose results come from a browser and are summarized. Add a new browser tool here. */
export const SUMMARIZED_TOOLS = new Set(['check_page', 'check_site', 'inspect_website', 'preview_page', 'measure', 'compare_pages', 'run_done_checks'])
/** A result at most this long goes into the history as it is. */
export const SUMMARY_OVER = 1_500
const RESULT_READ_LIMIT = 24_000

export class ResultStore {
  private results = new Map<string, { toolName: string; text: string }>()

  add(toolName: string, text: string): string {
    const id = `r${this.results.size + 1}`
    this.results.set(id, { toolName, text })
    return id
  }

  get(id: string): { toolName: string; text: string } | undefined {
    return this.results.get(id)
  }
}

// "- mobile: X" and "- desktop: X" are one finding at two widths.
const WIDTH_LINE = /^- (mobile|desktop|phone|tablet|\d+px): (.*)$/

/** A result cut to what matters: its first line, then each finding once with the widths it was seen at, up to about 1.5k characters. */
export function summarizeResult(text: string, id: string): string {
  if (text.length <= SUMMARY_OVER) return text
  const lines = text.split('\n')
  const head = lines[0]
  const findings = new Map<string, string[]>()
  const order: string[] = []
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue
    const match = WIDTH_LINE.exec(line)
    const key = match ? match[2] : line
    if (!findings.has(key)) {
      findings.set(key, [])
      order.push(key)
    }
    if (match) findings.get(key)?.push(match[1])
  }
  const kept: string[] = []
  let size = head.length
  let left = 0
  for (const key of order) {
    const widths = findings.get(key) ?? []
    const line = widths.length > 0 ? `- ${[...new Set(widths)].join(', ')}: ${key}` : key
    const shown = line.length > 400 ? `${line.slice(0, 397)}…` : line
    if (size + shown.length > SUMMARY_OVER) {
      left += 1
      continue
    }
    kept.push(shown)
    size += shown.length + 1
  }
  // A picture marker must reach the model, or the picture is never shown.
  const markers = screenshotIds(text)
    .map(screenshotMarker)
    .filter((marker) => !kept.some((line) => line.includes(marker)) && !head.includes(marker))
  const note = `[Summary of ${text.length} characters${left > 0 ? `; ${left} more ${left === 1 ? 'line' : 'lines'} left out` : ''}. The whole result: read_result with id ${id}.]`
  const pictures = markers.length > 0 ? `\n${markers.join(' ')}` : ''
  return [head, ...kept, note].join('\n') + pictures
}

/** The tools, with browser results summarized and kept whole in the store, and read_result to get one back. */
export function withSummarizedResults(tools: ToolSet, store: ResultStore, names: Set<string> = SUMMARIZED_TOOLS): ToolSet {
  const wrapped: ToolSet = {}
  for (const [name, tool] of Object.entries(tools)) {
    const execute = tool.execute
    if (!names.has(name) || !execute) {
      wrapped[name] = tool
      continue
    }
    wrapped[name] = {
      ...tool,
      execute: async (input: unknown, options: unknown) => {
        const result = await (execute as (input: unknown, options: unknown) => unknown)(input, options)
        if (typeof result !== 'string' || result.length <= SUMMARY_OVER) return result
        return summarizeResult(result, store.add(name, result))
      },
    } as ToolSet[string]
  }
  wrapped.read_result = defineTool('read_result', {
    description:
      'Read the whole result of a check that came back summarized in this turn, by the id its summary names. A long result comes back in pieces; the reply names the offset to continue from.',
    input: z.object({
      id: z.string().describe('Required. The id from the summary, such as r1.'),
      offset: z.number().int().min(0).optional().describe('Optional character offset to continue a long result.'),
    }),
    execute: ({ id, offset }) => {
      const found = store.get(id.trim())
      if (!found) fail(`There is no result ${id} in this turn. Results are kept for the turn they were made in: run the check again.`)
      const start = Math.min(offset ?? 0, found.text.length)
      const end = Math.min(found.text.length, start + RESULT_READ_LIMIT)
      const rest = end < found.text.length ? `\n\n[Characters ${start}–${end} of ${found.text.length}. Call again with offset ${end} for the rest.]` : ''
      return `${found.text.slice(start, end)}${rest}`
    },
  })
  return wrapped
}
