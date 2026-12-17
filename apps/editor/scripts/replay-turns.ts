import Database from 'better-sqlite3'
import { convertToModelMessages, type ModelMessage, type UIMessage } from 'ai'
import { DEFAULT_BUDGET_CHARS, pruneHistory, withoutEmptyReplies } from '../lib/history'
import { pruneTurn, TURN_INPUT_WARNING } from '../lib/turn-pruning'

// Replays stored turns of a chat step by step through what a step sends now (the history pruned, the running turn pruned),
// offline, and sets the input tokens the step log recorded beside an estimate of what the same steps would send now.
// The tool results are the stored ones, so a read by selector, which would be shorter, is not in the estimate.
//
// pnpm --filter @schlor/editor replay -- --db path/to/chat.sqlite --session id --turns 102,107 [--json]

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}

// Fitted by least squares on 104 steps of seven schlor turns with thinking on, from what main's pruning sent then
// (December 2026, deepseek-flash): about 24k tokens of system prompt and tools, 3.37 characters a token of text and
// tool work, 3.93 of chain of thought. Mean error 0.8%. On the 50 steps that ran with thinking off, text alone
// predicts the logged tokens within about 20%.
const FIXED_TOKENS = Number(option('fixed') ?? 24_000)
const CHARS_PER_TOKEN = Number(option('chars-per-token') ?? 3.37)
const REASONING_CHARS_PER_TOKEN = Number(option('reasoning-chars-per-token') ?? 3.93)

export type Sent = { chars: number; reasoningChars: number; turnChars: number }

export function measure(messages: ModelMessage[]): Sent {
  const start = messages.map((message) => message.role).lastIndexOf('user')
  let chars = 0
  let reasoningChars = 0
  let turnChars = 0
  messages.forEach((message, index) => {
    const content = Array.isArray(message.content) ? (message.content as { type: string }[]) : [message.content]
    for (const part of content) {
      const size = JSON.stringify(part).length
      if (typeof part === 'object' && part.type === 'reasoning') reasoningChars += size
      else chars += size
      if (index >= start) turnChars += size
    }
  })
  return { chars, reasoningChars, turnChars }
}

export function estimateTokens(sent: Sent): number {
  return Math.round(FIXED_TOKENS + sent.chars / CHARS_PER_TOKEN + sent.reasoningChars / REASONING_CHARS_PER_TOKEN)
}

type Step = { turn: number; step: number; logged: number; loggedCached: number; sent: Sent; estimate: number; turnShare: number; samePrefix: number }

/** The share of what a step sends that starts the same as what the step before it sent: what the provider's cache can hold. */
function samePrefix(previous: ModelMessage[], next: ModelMessage[]): number {
  let same = 0
  for (let index = 0; index < Math.min(previous.length, next.length); index += 1) {
    const text = JSON.stringify(next[index])
    if (text !== JSON.stringify(previous[index])) break
    same += text.length
  }
  const total = next.reduce((sum, message) => sum + JSON.stringify(message).length, 0)
  return total ? same / total : 0
}

async function main() {
  const file = option('db') ?? process.env.CHAT_DB
  const sessionId = option('session')
  const turns = (option('turns') ?? '').split(',').filter(Boolean).map(Number)
  const budget = Number(option('budget') ?? DEFAULT_BUDGET_CHARS)
  if (!file || !sessionId || turns.length === 0) {
    console.error('Give --db path/to/chat.sqlite, --session id and --turns 1,2,3.')
    process.exit(2)
  }
  const database = new Database(file, { readonly: true })
  const row = database.prepare('SELECT messages FROM sessions WHERE id = ?').get(sessionId) as { messages: string } | undefined
  if (!row) {
    console.error(`No chat ${sessionId}.`)
    process.exit(2)
  }
  const stored = withoutEmptyReplies(JSON.parse(row.messages) as UIMessage[])
  const logged = database.prepare('SELECT step, input_tokens, cached_input_tokens FROM step_log WHERE session_id = ? AND turn = ? ORDER BY step')
  const users = stored.flatMap((message, index) => (message.role === 'user' ? [index] : []))

  const steps: Step[] = []
  for (const turn of turns) {
    const userIndex = users[turn - 1]
    if (userIndex === undefined) continue
    const before = stored.slice(0, userIndex + 1)
    const reply = stored[userIndex + 1]
    // The stored reply holds every step of the turn; a step sent the steps before it.
    const replySteps: UIMessage['parts'][] = []
    for (const part of reply?.role === 'assistant' ? reply.parts : []) {
      if (part.type === 'step-start' || replySteps.length === 0) replySteps.push([])
      replySteps[replySteps.length - 1].push(part)
    }
    const log = logged.all(sessionId, turn) as { step: number; input_tokens: number; cached_input_tokens: number }[]
    let previous: ModelMessage[] = []
    for (let step = 1; step <= Math.max(replySteps.length, log.length); step += 1) {
      const done = replySteps.slice(0, step - 1).flat()
      const ui: UIMessage[] = done.length > 0 ? [...before, { ...(reply as UIMessage), parts: done }] : before
      const messages = pruneTurn(pruneHistory(await convertToModelMessages(ui), budget))
      const sent = measure(messages)
      const estimate = estimateTokens(sent)
      const row = log.find((item) => item.step === step)
      steps.push({ turn, step, logged: row?.input_tokens ?? 0, loggedCached: row?.cached_input_tokens ?? 0, sent, estimate, turnShare: sent.turnChars / (sent.chars + sent.reasoningChars), samePrefix: step === 1 ? 0 : samePrefix(previous, messages) })
      previous = messages
    }
  }
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(steps))
    return
  }
  for (const turn of turns) {
    const own = steps.filter((step) => step.turn === turn)
    if (own.length === 0) continue
    const loggedTotal = own.reduce((total, step) => total + step.logged, 0)
    const estimateTotal = own.reduce((total, step) => total + step.estimate, 0)
    const k = (value: number) => `${Math.round(value / 1000)}k`
    const loggedUncached = own.reduce((total, step) => total + step.logged - step.loggedCached, 0)
    // A step reads from the cache what starts the same as the step before; the first step of a turn, nothing new to it.
    const estimateUncached = own.reduce((total, step, index) => total + (index === 0 ? step.estimate - (own[0].logged ? Math.min(step.estimate, own[0].loggedCached) : 0) : step.estimate * (1 - step.samePrefix)), 0)
    console.log(
      `turn ${turn}: ${own.length} steps, logged ${(loggedTotal / 1e6).toFixed(2)}M (${k(loggedUncached)} not from the cache), now about ${(estimateTotal / 1e6).toFixed(2)}M (about ${k(estimateUncached)} not from the cache) input tokens`,
    )
    console.log(`  per step logged: ${own.map((step) => k(step.logged)).join(' ')}`)
    console.log(`  per step now:    ${own.map((step) => k(step.estimate)).join(' ')}`)
    console.log(`  running turn, share of what a step sends: ${own.map((step) => `${Math.round(step.turnShare * 100)}%`).join(' ')}`)
    console.log(`  same start as the step before (cacheable): ${own.slice(1).map((step) => `${Math.round(step.samePrefix * 100)}%`).join(' ')}`)
    let running = 0
    const warned = own.findIndex((step) => (running += step.estimate) >= TURN_INPUT_WARNING)
    if (warned >= 0) console.log(`  the warning would come before step ${warned + 2}`)
  }
}

await main()
