import { chatPieces } from './chat-pieces'

type Message = { parts: Parameters<typeof chatPieces>[0] }

/** How close to the end, in pixels, still counts as being at the end. */
export const BOTTOM_SLACK = 48

/**
 * The lines the conversation shows: each text of a message, and a reply's steps line. A line that grows (a reply
 * being written, a step being added) is still the same line.
 */
export function chatLineCount(messages: Message[], extra = 0): number {
  let lines = extra
  for (const message of messages) {
    const pieces = chatPieces(message.parts)
    const texts = pieces.filter((piece) => piece.kind === 'text').length
    const steps = pieces.some((piece) => piece.kind !== 'text') ? 1 : 0
    // A person's message is a line. A reply that shows nothing yet is not: its steps line or its text will be.
    lines += texts + steps
  }
  return lines
}

/** Whether the person is at the end of the conversation, or close enough to count. */
export function atBottom(box: { scrollTop: number; scrollHeight: number; clientHeight: number }, slack = BOTTOM_SLACK): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= slack
}

/**
 * Whether the conversation scrolls to its end after an update: always when a line was added, and otherwise only when
 * the person was at the end already, so they can read back while the agent works.
 */
export function followToEnd(update: { linesBefore: number; linesAfter: number; wasAtBottom: boolean }): boolean {
  return update.linesAfter > update.linesBefore || update.wasAtBottom
}
