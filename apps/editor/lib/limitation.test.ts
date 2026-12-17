import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { initSite } from '@schlor/generator'
import Database from 'better-sqlite3'
import { agentRun } from './agent'
import { chatPieces } from './chat-pieces'
import type { LimitationNote } from './tools'
import { turnSummary } from './turn-summary'
import { formatLimitations, limitationReport, migrateUsage, recordLimitation } from './usage-log'

const call = { toolCallId: 'c', messages: [] }

test('the agent can leave a limitation report, and it reaches the chat database through the run', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schlor-limitation-'))
  initSite(root)
  const seen: LimitationNote[] = []
  for (const mode of ['edit', 'setup'] as const) assert.ok(agentRun(mode, root).tools.report_limitation, `${mode} has the tool`)
  const tool = agentRun('edit', root, { onLimitation: (report) => seen.push(report) }).tools.report_limitation
  const answer = await tool.execute!({ note: '  write_page refused to drop the slot badge, and the person had asked for it.  ', tool: 'write_page' }, call)
  assert.match(String(answer), /^Recorded for the people who build draftpunk\. Carry on/)
  assert.deepEqual(seen, [{ tool: 'write_page', note: 'write_page refused to drop the slot badge, and the person had asked for it.' }])
  await assert.rejects(async () => tool.execute!({ note: '   ' }, call), /Write what stopped you/)
})

test('limitation reports are kept next to the broken calls and listed by the report script', () => {
  const database = new Database(':memory:')
  assert.deepEqual(limitationReport(database), [], 'a database from before limitation reports has none')
  migrateUsage(database)
  recordLimitation(database, { sessionId: 's1', turn: 3, model: 'glm-5', tool: 'check_page', note: 'check_page cannot see a page behind a login.' }, Date.UTC(2026, 11, 17, 9, 30))
  recordLimitation(database, { sessionId: 's2', turn: 1, model: 'gemini-4-neon', note: 'There is no tool to move a page in the menu.' }, Date.UTC(2026, 11, 17, 10, 0))
  assert.equal(limitationReport(database).length, 2)
  const one = limitationReport(database, { sessionId: 's1' })
  assert.deepEqual(one, [{ at: '2026-12-17T09:30:00.000Z', sessionId: 's1', turn: 3, model: 'glm-5', tool: 'check_page', note: 'check_page cannot see a page behind a login.' }])
  assert.equal(formatLimitations(one), 'limitation reports\n2026-12-17 09:30 s1 turn 3 glm-5 check_page: check_page cannot see a page behind a login.')
  assert.equal(formatLimitations([]), 'limitation reports: none')
})

test('the person does not see a limitation report, in the chat or in a turn summary', () => {
  const pieces = chatPieces([
    { type: 'tool-report_limitation', state: 'output-available', output: 'Recorded for the people who build draftpunk.' },
    { type: 'text', text: 'Das Badge konnte ich nicht entfernen.' },
  ])
  assert.deepEqual(pieces, [{ kind: 'text', text: 'Das Badge konnte ich nicht entfernen.' }])
  const end = { steps: 40, stepLimit: 40, finishReason: 'tool-calls', lastStepText: false }
  assert.equal(turnSummary([{ tool: 'report_limitation', target: '' }], end, 'de'), turnSummary([], end, 'de'))
})
