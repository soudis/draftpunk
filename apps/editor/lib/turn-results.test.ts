import assert from 'node:assert/strict'
import test from 'node:test'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { ResultStore, SUMMARY_OVER, summarizeResult, withSummarizedResults } from './turn-results'

const findings = Array.from({ length: 40 }, (_value, index) => `Text #777 on #fff has contrast 4.1:1 and needs 4.5:1: .card-${index} p “Lorem ipsum dolor sit amet”.`)
const pageResult = ['Problems on /:', ...findings.flatMap((finding) => [`- mobile: ${finding}`, `- desktop: ${finding}`])].join('\n')

test('a long browser result is cut to each finding once, with the widths it was seen at, and names where the whole result is', () => {
  const summary = summarizeResult(pageResult, 'r1')
  assert.ok(pageResult.length > 8000)
  assert.ok(summary.length < SUMMARY_OVER + 300, `${summary.length} characters`)
  assert.match(summary, /^Problems on \/:\n- mobile, desktop: Text #777 on #fff has contrast 4\.1:1 and needs 4\.5:1: \.card-0 p/)
  assert.match(summary, /\[Summary of \d+ characters; \d+ more lines left out\. The whole result: read_result with id r1\.\]$/)
  assert.equal(summarizeResult('No problems found on / at mobile and desktop width.', 'r2'), 'No problems found on / at mobile and desktop width.')
})

test('a screenshot marker in a long result is never cut off', () => {
  const summary = summarizeResult(`${pageResult}\nPicture: [screenshot:s3]`, 'r1')
  assert.match(summary, /\[screenshot:s3\]$/)
})

test('browser tools come back summarized, other tools as they were, and read_result gives the whole result back in pieces', async () => {
  const store = new ResultStore()
  const tools: ToolSet = {
    check_page: tool({ description: 'x', inputSchema: z.object({}), execute: async () => pageResult }),
    read_design: tool({ description: 'x', inputSchema: z.object({}), execute: async () => pageResult }),
  }
  const wrapped = withSummarizedResults(tools, store)
  const call = (name: string, input: unknown = {}) => (wrapped[name].execute as (input: unknown, options: unknown) => Promise<string>)(input, { toolCallId: 'x', messages: [] })
  const summary = await call('check_page')
  assert.match(summary, /read_result with id r1/)
  assert.equal(await call('read_design'), pageResult)
  assert.equal(await call('read_result', { id: 'r1' }), pageResult)
  const piece = await call('read_result', { id: 'r1', offset: 100 })
  assert.equal(piece, pageResult.slice(100))
  await assert.rejects(call('read_result', { id: 'r9' }), /There is no result r9 in this turn/)
})
