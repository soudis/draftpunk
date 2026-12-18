import { z } from 'zod'
import { fail } from './tool-kit'

function occurrences(source: string, find: string): number {
  let count = 0
  let from = 0
  while (from <= source.length) {
    const at = source.indexOf(find, from)
    if (at < 0) break
    count += 1
    from = at + find.length
  }
  return count
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Replace text that appears once. A change that cannot be placed exactly says why: the text is not
 * there, it differs in spacing, or it appears more than once and needs more around it.
 */
export function replaceOnce(source: string, find: string, replace: string, label: string, all = false): { text: string; count: number } {
  if (find === '') fail(`${label}: find is empty.`)
  const count = occurrences(source, find)
  if (count === 0) {
    const loose = new RegExp(find.trim().split(/\s+/).map(escapeRegExp).join('\\s+')).exec(source)
    if (loose) fail(`${label}: no exact match. The text is there with different spacing or line breaks: ${JSON.stringify(loose[0].slice(0, 200))}. Copy it exactly.`)
    fail(`${label}: that text is not there. Read it again and copy the part to change.`)
  }
  if (count > 1 && !all) fail(`${label}: that text appears ${count} times. Add surrounding text so it appears once, or set all to true to replace every one.`)
  return { text: all ? source.split(find).join(replace) : source.replace(find, () => replace), count }
}

export type Replacement = { find: string; replace: string; all?: boolean }

/**
 * Apply several replacements in order to one text, all or nothing: when one cannot be placed, nothing is changed and
 * the error says which one and why. Counts the matches replaced in all.
 */
export function replaceEach(source: string, edits: Replacement[], label: string): { text: string; count: number } {
  let text = source
  let count = 0
  for (const [index, edit] of edits.entries()) {
    try {
      const done = replaceOnce(text, edit.find, edit.replace, label, edit.all)
      text = done.text
      count += done.count
    } catch (error) {
      if (edits.length === 1 || !(error instanceof Error)) throw error
      const earlier = index > 0 && /not there|no exact match/.test(error.message) ? ' An earlier replacement of this call may have changed it.' : ''
      fail(`Replacement ${index + 1} of ${edits.length}: ${error.message}${earlier} Nothing was written.`)
    }
  }
  return { text, count }
}

/** The replacements of an edit call: the edits list, or the single find and replace. */
export function replacementsOf(input: { find?: string; replace?: string; all?: boolean; edits?: Replacement[] }): Replacement[] {
  const many = Boolean(input.edits?.length)
  // A model often fills the unused fields with empty strings: next to edits, an empty find or replace is not given.
  const single = many ? Boolean(input.find) || Boolean(input.replace) : input.find !== undefined || input.replace !== undefined
  if (many && single) fail('Give either find and replace, or edits, not both. Nothing was written.')
  if (input.edits?.length) return input.edits
  if (input.find === undefined || input.replace === undefined) fail('Give find and replace, or edits with several of them. Nothing was written.')
  return [{ find: input.find, replace: input.replace, all: input.all }]
}

/** The fields of an edit tool that say what to replace: one find and replace, or several in edits. */
export function replacementFields(source: string) {
  return {
    find: z.string().optional().describe(`The exact text to replace, copied from ${source}. With replace; or use edits for several changes.`),
    replace: z.string().optional().describe('The new text for find. May be empty to delete the found text.'),
    all: z.boolean().optional().describe('Optional. Replace every match of find instead of requiring one.'),
    edits: z
      .array(
        z.object({
          find: z.string().describe('Required. The exact text to replace.'),
          replace: z.string().describe('Required. The new text. May be empty.'),
          all: z.boolean().optional().describe('Optional. Replace every match.'),
        }),
      )
      .min(1)
      .optional()
      .describe(
        `Instead of find and replace: several replacements in this file, applied in order and checked once. Make every change you need to this file in one call. If one does not match, nothing is written and the error names which one.`,
      ),
  }
}
