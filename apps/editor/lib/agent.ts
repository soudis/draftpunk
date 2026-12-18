import { stepCountIs, type LanguageModel, type ModelMessage, type StopCondition, type ToolSet } from 'ai'
import { browserConfigured } from './browser'
import { pruneHistory } from './history'
import type { EditorMode } from './mode'
import { systemPrompt } from './prompt'
import type { ResolvedImageSettings } from './image-settings'
import { screenshotIds, ScreenshotStore } from './screenshots'
import { type LimitationNote, toolsFor } from './tools'
import { pruneTurn, turnInputWarning, turnShare } from './turn-pruning'
import { ResultStore, withSummarizedResults } from './turn-results'
import { createVerifier, type Verifier } from './verify'
import { gatedModel } from './claim-gate'
import { exactValues } from './exact-values'

export const STEP_LIMIT = 40
/** From this step on, the model is told how many steps are left, so it ends with a change it checked and a reply. */
export const STEP_WARNING = 30

/** The note the model gets from step 30: the steps left, and what to do with them. */
export function stepWarning(stepNumber: number): ModelMessage {
  const left = STEP_LIMIT - stepNumber
  return {
    role: 'user',
    content: `[draftpunk: this is step ${stepNumber + 1} of at most ${STEP_LIMIT} in this reply; ${left} ${left === 1 ? 'is' : 'are'} left. Start nothing new. Finish the change you are on, check it, and write your reply: what changed, what you checked, and what is still open. The person can ask you to continue in the next message.]`,
  }
}

type ToolCallInput = { type: 'tool-call'; toolCallId: string; toolName: string; input: string; providerExecuted?: boolean }

/** Control characters that a model writes raw inside a JSON string (a new line, a tab) are not valid there. Escape them. */
function escapeControlCharacters(text: string): string {
  let out = ''
  let inString = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (char === '\\') {
        out += char + (text[index + 1] ?? '')
        index += 1
      } else if (char === '"') {
        inString = false
        out += char
      } else if (char === '\n') out += '\\n'
      else if (char === '\r') out += '\\r'
      else if (char === '\t') out += '\\t'
      else out += char
    } else {
      if (char === '"') inString = true
      out += char
    }
  }
  return out
}

function dropTrailingCommas(text: string): string {
  return text.replace(/,(\s*[}\]])(?=(?:[^"\\]|\\.|"(?:[^"\\]|\\.)*")*$)/g, '$1')
}

/** The marker a tool turns into a short instruction when its arguments could not be read at all. */
export const INVALID_JSON = '__invalid_json'

/**
 * Models sometimes send tool arguments as code-fenced JSON, as a JSON string that holds JSON, with raw new lines
 * inside a string, or with a trailing comma. Repair those, which changes no word. Arguments that are cut off or
 * broken in another way are not guessed at: the tool is told so in a few words instead of echoing them back.
 */
export function repairToolInput(toolCall: ToolCallInput): ToolCallInput | null {
  let text = toolCall.input.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/u.exec(text)
  if (fenced) text = fenced[1]
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidates = [text, dropTrailingCommas(escapeControlCharacters(text))]
    let parsed: unknown
    let ok = false
    for (const candidate of candidates) {
      try {
        parsed = JSON.parse(candidate)
        ok = true
        break
      } catch {
        // Try the next form.
      }
    }
    if (!ok) {
      const start = text.indexOf('{')
      const end = text.lastIndexOf('}')
      if (start === -1 || end <= start || attempt > 0) return { ...toolCall, input: JSON.stringify({ [INVALID_JSON]: true }) }
      text = text.slice(start, end + 1)
      continue
    }
    if (typeof parsed === 'string') {
      text = parsed
      continue
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { ...toolCall, input: JSON.stringify(parsed) }
    return { ...toolCall, input: JSON.stringify({ [INVALID_JSON]: true }) }
  }
  return { ...toolCall, input: JSON.stringify({ [INVALID_JSON]: true }) }
}

export const SCREENSHOT_TOOLS = new Set(['preview_page', 'look_at_picture', 'edit_picture', 'svg_extract', 'svg_edit', 'write_svg', 'trace_picture', 'render_graphic', 'generate_image'])

/**
 * A tool result can only carry text to the model. A picture from preview_page, or from a tool that edits or draws a picture, is put in front of it
 * as a user message for the next step, and is gone from the step after that.
 */
export function attachScreenshots(messages: ModelMessage[], store: ScreenshotStore): ModelMessage[] {
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'tool') return messages
  const parts = (last.content as { type: string; toolName?: string; output?: unknown }[]).filter((part) => part.type === 'tool-result' && SCREENSHOT_TOOLS.has(String(part.toolName)))
  const pictures = parts.flatMap((part) => screenshotIds(JSON.stringify(part.output ?? ''))).flatMap((id) => {
    const found = store.get(id)
    return found ? [{ type: 'image' as const, image: found.data, mediaType: found.mediaType }] : []
  })
  if (pictures.length === 0) return messages
  const names = [...new Set(parts.map((part) => String(part.toolName)))]
  return [...messages, { role: 'user', content: [{ type: 'text', text: `The ${pictures.length === 1 ? 'picture' : 'pictures'} from ${names.join(', ')}:` }, ...pictures] }]
}

/** What one step sends: the history pruned, the running turn pruned, the pictures of the last step, and a warning when the turn is expensive. */
export function prepareMessages(
  messages: ModelMessage[],
  stepNumber: number,
  steps: { usage: { inputTokens?: number } }[],
  context: { system: string; screenshots: ScreenshotStore; onPrepared?: (step: PreparedStep) => void },
): ModelMessage[] {
  const sent = pruneTurn(pruneHistory(messages))
  const share = turnShare(sent)
  context.onPrepared?.({ stepNumber, turnChars: share.turnChars, totalChars: share.totalChars + context.system.length })
  const warning = turnInputWarning(steps.reduce((total, step) => total + (step.usage.inputTokens ?? 0), 0))
  const withPictures = attachScreenshots(sent, context.screenshots)
  return warning ? [...withPictures, { role: 'user', content: warning }] : withPictures
}

export type AgentRun = {
  system: string
  tools: ToolSet
  stopWhen: StopCondition<ToolSet>[]
  maxOutputTokens?: number
  prepareStep: (options: { stepNumber: number; messages: ModelMessage[]; steps?: { usage: { inputTokens?: number } }[]; model?: LanguageModel }) => { messages: ModelMessage[]; toolChoice?: 'none'; model?: LanguageModel }
  experimental_repairToolCall: (options: { toolCall: ToolCallInput; error: unknown }) => Promise<ToolCallInput | null>
}

/** The settings the chat route and the eval runner both give to streamText. */
export type BadCallInfo = { toolName: string; reason: string; raw: string }

/** What a step sent, in characters: the running turn and all of it with the system prompt. */
export type PreparedStep = { stepNumber: number; turnChars: number; totalChars: number }

export function agentRun(
  mode: EditorMode,
  root: string,
  options: {
    vision?: boolean
    cacheDir?: string
    maxOutputTokens?: number
    onBadCall?: (call: BadCallInfo) => void
    onPrepared?: (step: PreparedStep) => void
    /** Where the agent's limitation reports go. */
    onLimitation?: (report: LimitationNote) => void
    /** The image service in force, when one is set up. */
    image?: ResolvedImageSettings
    /** The person's message this turn answers: the hex colors and sizes in it are used as given. */
    request?: string
    /** The email of the person in this chat: the prompt lists the draft's last changes by other people. */
    person?: string
    /** What the harness knows about this reply's design changes; the chat route shares it with the turn summary. */
    verifier?: Verifier
    /** Whether the person asked the turn to stop: it then ends after the step it is on. */
    stopped?: () => boolean
  } = {},
): AgentRun {
  const screenshots = new ScreenshotStore()
  const verifier = options.verifier ?? createVerifier()
  const system = systemPrompt(mode, root, new Date(), { browser: browserConfigured(), vision: options.vision, person: options.person })
  return {
    system,
    tools: withSummarizedResults(
      toolsFor(mode, root, {
        vision: options.vision,
        screenshots,
        verifier,
        cacheDir: options.cacheDir,
        image: options.image,
        asked: exactValues(options.request ?? ''),
        onLimitation: options.onLimitation,
      }),
      new ResultStore(),
    ),
    stopWhen: [stepCountIs(STEP_LIMIT), () => options.stopped?.() === true],
    maxOutputTokens: options.maxOutputTokens,
    prepareStep: ({ stepNumber, messages, steps, model }) => ({
      messages: [
        ...prepareMessages(messages, stepNumber, steps ?? [], { system, screenshots, onPrepared: options.onPrepared }),
        // At the end, so the part of the prompt that is cached stays as it was.
        ...(stepNumber >= STEP_WARNING ? [stepWarning(stepNumber)] : []),
      ],
      // A design change the harness did not see change, or whose done check fails, cannot be called done (ADR 0024).
      ...gatedModel(verifier.gate, model),
      ...(stepNumber >= STEP_LIMIT - 1 ? { toolChoice: 'none' as const } : {}),
    }),
    experimental_repairToolCall: async ({ toolCall, error }) => {
      const name = (error as { name?: string } | undefined)?.name
      if (name === 'AI_NoSuchToolError') {
        options.onBadCall?.({ toolName: toolCall.toolName, reason: 'no such tool', raw: toolCall.input })
        return null
      }
      const repaired = repairToolInput(toolCall)
      if (repaired && INVALID_JSON in (JSON.parse(repaired.input) as Record<string, unknown>)) {
        options.onBadCall?.({ toolName: toolCall.toolName, reason: 'arguments could not be read', raw: toolCall.input })
      }
      return repaired
    },
  }
}
