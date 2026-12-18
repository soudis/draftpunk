import { savedChange, toolPartName } from './activity'
import { stripLeakedCalls } from './leaked-calls'

/** One step of a reply. A failed step, with what went wrong, is shown only among the expanded steps, never in the conversation. */
export type ToolEntry = { label: string; done: boolean; failed?: boolean; error?: string }

export type ChatPiece =
  | { kind: 'text'; text: string }
  | { kind: 'tools'; entries: ToolEntry[] }
  | { kind: 'saves'; lines: string[] }

type Part = {
  type: string
  toolName?: string
  state?: string
  output?: unknown
  errorText?: string
  text?: string
}

export function chatPieces(parts: Part[]): ChatPiece[] {
  const pieces: ChatPiece[] = []
  let tools: ToolEntry[] = []
  let saves: string[] = []
  const flushTools = () => {
    if (tools.length === 0) return
    pieces.push({ kind: 'tools', entries: tools })
    tools = []
  }
  const flushSaves = () => {
    if (saves.length === 0) return
    pieces.push({ kind: 'saves', lines: saves })
    saves = []
  }
  for (const part of parts) {
    if (part.type === 'text' && part.text?.trim()) {
      // A tool call the model wrote as text (an older chat may hold one) is not shown.
      const shown = stripLeakedCalls(part.text)
      if (!shown.trim()) continue
      flushTools()
      flushSaves()
      pieces.push({ kind: 'text', text: shown })
      continue
    }
    const name = toolPartName(part)
    if (!name || UNSEEN_TOOLS.has(name)) continue
    if (part.state === 'output-error') {
      flushSaves()
      const error = typeof part.errorText === 'string' ? part.errorText.split('\n')[0].trim().slice(0, 240) : ''
      tools.push({ label: toolLabel(name), done: true, failed: true, ...(error ? { error } : {}) })
      continue
    }
    const change = savedChange(part)
    if (change) {
      flushTools()
      saves.push(change)
      continue
    }
    flushSaves()
    tools.push({ label: toolLabel(name), done: part.state === 'output-available' })
  }
  flushTools()
  flushSaves()
  return pieces
}

/** Tools the person does not see: what they record is for the people who build draftpunk. */
export const UNSEEN_TOOLS = new Set(['report_limitation'])

function toolLabel(name: string): string {
  const words = name.replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The tools whose result is a new picture in the media library. */
const PICTURE_MAKERS = new Set(['edit_picture', 'svg_extract', 'svg_edit', 'write_svg', 'trace_picture', 'render_graphic', 'generate_image'])

/** The pictures the agent made in this message, by file name in the media library, in the order it made them. */
export function madePictures(parts: Part[]): { file: string; generated: boolean }[] {
  const found = new Map<string, boolean>()
  for (const part of parts) {
    const name = toolPartName(part)
    if (!name || !PICTURE_MAKERS.has(name) || part.state !== 'output-available' || typeof part.output !== 'string') continue
    const file = /^Saved \/media\/([\w./-]+\.(?:png|jpe?g|webp|gif|svg))(?=[,. ]|$)/i.exec(part.output)?.[1]
    if (file) found.set(file, name === 'generate_image')
  }
  return [...found.entries()].map(([file, generated]) => ({ file, generated }))
}
