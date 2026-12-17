import type Database from 'better-sqlite3'

export type StepRecord = {
  sessionId: string
  turn: number
  step: number
  model: string
  task?: string
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  /** About how much of the input was the running turn: the input tokens in the share of characters the turn had. */
  turnInputTokens?: number
  finishReason: string
  tools: { name: string; error?: string }[]
}

export function migrateUsage(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS step_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      session_id TEXT NOT NULL,
      turn INTEGER NOT NULL,
      step INTEGER NOT NULL,
      model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL,
      cached_input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      finish_reason TEXT NOT NULL,
      tools TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS step_log_session ON step_log (session_id, turn, step);
    CREATE TABLE IF NOT EXISTS bad_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      session_id TEXT NOT NULL,
      turn INTEGER NOT NULL,
      tool_name TEXT NOT NULL,
      reason TEXT NOT NULL,
      raw_length INTEGER NOT NULL,
      raw_head TEXT NOT NULL,
      raw_tail TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS limitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      session_id TEXT NOT NULL,
      turn INTEGER NOT NULL,
      model TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      note TEXT NOT NULL
    );
  `)
  for (const column of ["task TEXT NOT NULL DEFAULT ''", 'turn_input_tokens INTEGER NOT NULL DEFAULT 0']) {
    try {
      database.exec(`ALTER TABLE step_log ADD COLUMN ${column}`)
    } catch {
      // The column is already there.
    }
  }
}

/** The input tokens of a step that were the running turn, from the share of characters the turn had in what was sent. */
export function turnInputTokens(inputTokens: number, sent: { turnChars: number; totalChars: number } | undefined): number {
  if (!sent || sent.totalChars <= 0) return 0
  return Math.round((inputTokens * Math.min(sent.turnChars, sent.totalChars)) / sent.totalChars)
}

export function recordStep(database: Database.Database, record: StepRecord, at = Date.now()): void {
  database
    .prepare(
      `INSERT INTO step_log (at, session_id, turn, step, model, task, input_tokens, cached_input_tokens, output_tokens, turn_input_tokens, finish_reason, tools)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      at,
      record.sessionId,
      record.turn,
      record.step,
      record.model,
      record.task ?? '',
      record.inputTokens,
      record.cachedInputTokens,
      record.outputTokens,
      record.turnInputTokens ?? 0,
      record.finishReason,
      JSON.stringify(record.tools),
    )
}

/** What a step produced, in the shape the log keeps: tool names and the full text of each failure. */
export function stepTools(content: readonly { type: string; toolName?: string; error?: unknown }[]): StepRecord['tools'] {
  const tools: StepRecord['tools'] = []
  for (const part of content) {
    if (part.type === 'tool-result' && part.toolName) tools.push({ name: part.toolName })
    if (part.type === 'tool-error' && part.toolName) {
      const error = part.error instanceof Error ? part.error.message : String(part.error)
      tools.push({ name: part.toolName, error: error.slice(0, 2000) })
    }
  }
  return tools
}

type Row = {
  session_id: string
  turn: number
  model: string
  task: string
  input_tokens: number
  cached_input_tokens: number
  output_tokens: number
  turn_input_tokens: number
  tools: string
}

export type UsageReport = {
  turns: number
  steps: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  cacheHitRate: number
  toolCalls: number
  toolFailures: number
  failureRate: number
  byTool: { name: string; calls: number; failures: number }[]
  byTask: { task: string; model: string; steps: number; inputTokens: number; outputTokens: number }[]
  largestTurnInputTokens: number
  /** Turns whose steps together read more than 2M input tokens. */
  turnsOver2M: number
  /** The share of input that was the running turn, in the steps that logged it. */
  turnShare: number
  failures: { name: string; error: string; count: number }[]
}

export function usageReport(database: Database.Database, filter: { sessionId?: string; model?: string } = {}): UsageReport {
  const clauses: string[] = []
  const values: string[] = []
  if (filter.sessionId) {
    clauses.push('session_id = ?')
    values.push(filter.sessionId)
  }
  if (filter.model) {
    clauses.push('model = ?')
    values.push(filter.model)
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const rows = database
    .prepare(`SELECT session_id, turn, model, task, input_tokens, cached_input_tokens, output_tokens, turn_input_tokens, tools FROM step_log ${where} ORDER BY id`)
    .all(...values) as Row[]
  const turnInput = new Map<string, number>()
  const byTool = new Map<string, { calls: number; failures: number }>()
  const failures = new Map<string, { name: string; error: string; count: number }>()
  const tasks = new Map<string, { task: string; model: string; steps: number; inputTokens: number; outputTokens: number }>()
  let input = 0
  let cached = 0
  let output = 0
  let turnPart = 0
  let turnLogged = 0
  for (const row of rows) {
    if (row.turn_input_tokens > 0) {
      turnPart += row.turn_input_tokens
      turnLogged += row.input_tokens
    }
    input += row.input_tokens
    cached += row.cached_input_tokens
    output += row.output_tokens
    const taskKey = `${row.task}|${row.model}`
    const task = tasks.get(taskKey) ?? { task: row.task || 'unknown', model: row.model, steps: 0, inputTokens: 0, outputTokens: 0 }
    task.steps += 1
    task.inputTokens += row.input_tokens
    task.outputTokens += row.output_tokens
    tasks.set(taskKey, task)
    const key = `${row.session_id}:${row.turn}`
    turnInput.set(key, (turnInput.get(key) ?? 0) + row.input_tokens)
    for (const tool of JSON.parse(row.tools) as StepRecord['tools']) {
      const entry = byTool.get(tool.name) ?? { calls: 0, failures: 0 }
      entry.calls += 1
      if (tool.error) {
        entry.failures += 1
        const short = tool.error.slice(0, 160)
        const known = failures.get(`${tool.name}:${short}`) ?? { name: tool.name, error: short, count: 0 }
        known.count += 1
        failures.set(`${tool.name}:${short}`, known)
      }
      byTool.set(tool.name, entry)
    }
  }
  const calls = [...byTool.values()].reduce((total, item) => total + item.calls, 0)
  const failed = [...byTool.values()].reduce((total, item) => total + item.failures, 0)
  return {
    turns: turnInput.size,
    steps: rows.length,
    inputTokens: input,
    cachedInputTokens: cached,
    outputTokens: output,
    cacheHitRate: input ? cached / input : 0,
    toolCalls: calls,
    toolFailures: failed,
    failureRate: calls ? failed / calls : 0,
    byTool: [...byTool.entries()].map(([name, item]) => ({ name, ...item })).sort((a, b) => b.calls - a.calls),
    byTask: [...tasks.values()].sort((a, b) => b.inputTokens - a.inputTokens),
    largestTurnInputTokens: Math.max(0, ...turnInput.values()),
    turnsOver2M: [...turnInput.values()].filter((value) => value > 2_000_000).length,
    turnShare: turnLogged ? turnPart / turnLogged : 0,
    failures: [...failures.values()].sort((a, b) => b.count - a.count),
  }
}

export function formatReport(report: UsageReport): string {
  const pct = (value: number) => `${(value * 100).toFixed(1)}%`
  const lines = [
    `turns ${report.turns}, steps ${report.steps}`,
    `input tokens ${report.inputTokens} (cached ${report.cachedInputTokens}, ${pct(report.cacheHitRate)}), output tokens ${report.outputTokens}`,
    `largest turn: ${report.largestTurnInputTokens} input tokens; ${report.turnsOver2M} turns over 2M${report.turnShare > 0 ? `; the running turn was ${pct(report.turnShare)} of the input` : ''}`,
    `tool calls ${report.toolCalls}, failed ${report.toolFailures} (${pct(report.failureRate)})`,
    '',
    'task      model                 steps    input   output',
    ...report.byTask.map((item) => `${item.task.padEnd(9)} ${item.model.padEnd(21)} ${String(item.steps).padStart(5)} ${String(item.inputTokens).padStart(8)} ${String(item.outputTokens).padStart(8)}`),
    '',
    'tool                 calls  failed',
    ...report.byTool.map((tool) => `${tool.name.padEnd(20)} ${String(tool.calls).padStart(5)}  ${String(tool.failures).padStart(6)}`),
  ]
  if (report.failures.length > 0) {
    lines.push('', 'failures')
    for (const failure of report.failures.slice(0, 10)) lines.push(`${String(failure.count).padStart(4)}× ${failure.name}: ${failure.error}`)
  }
  return lines.join('\n')
}

export type BadCall = { sessionId: string; turn: number; toolName: string; reason: string; raw: string }

/**
 * A tool call whose arguments could not be read is replaced by a marker, so the cause would be lost. The start
 * and the end of what the model wrote are kept: the end shows whether it was cut off.
 */
export function recordBadCall(database: Database.Database, call: BadCall, at = Date.now()): void {
  database
    .prepare('INSERT INTO bad_calls (at, session_id, turn, tool_name, reason, raw_length, raw_head, raw_tail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(at, call.sessionId, call.turn, call.toolName, call.reason, call.raw.length, call.raw.slice(0, 3_000), call.raw.length > 3_000 ? call.raw.slice(-1_000) : '')
}

export type Limitation = { sessionId: string; turn: number; model: string; tool?: string; note: string }

/** A limitation report: where draftpunk stopped the agent, in its words. */
export function recordLimitation(database: Database.Database, limitation: Limitation, at = Date.now()): void {
  database
    .prepare('INSERT INTO limitations (at, session_id, turn, model, tool_name, note) VALUES (?, ?, ?, ?, ?, ?)')
    .run(at, limitation.sessionId, limitation.turn, limitation.model, limitation.tool ?? '', limitation.note.slice(0, 2_000))
}

export type LimitationRow = { at: string; sessionId: string; turn: number; model: string; tool: string; note: string }

export function limitationReport(database: Database.Database, filter: { sessionId?: string; model?: string } = {}): LimitationRow[] {
  const clauses: string[] = []
  const values: string[] = []
  if (filter.sessionId) {
    clauses.push('session_id = ?')
    values.push(filter.sessionId)
  }
  if (filter.model) {
    clauses.push('model = ?')
    values.push(filter.model)
  }
  // A database from before limitation reports has no such table.
  const known = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'limitations'").get()
  if (!known) return []
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const rows = database.prepare(`SELECT at, session_id, turn, model, tool_name, note FROM limitations ${where} ORDER BY id`).all(...values) as {
    at: number
    session_id: string
    turn: number
    model: string
    tool_name: string
    note: string
  }[]
  return rows.map((row) => ({ at: new Date(row.at).toISOString(), sessionId: row.session_id, turn: row.turn, model: row.model, tool: row.tool_name, note: row.note }))
}

export function formatLimitations(rows: LimitationRow[]): string {
  if (rows.length === 0) return 'limitation reports: none'
  return ['limitation reports', ...rows.map((row) => `${row.at.slice(0, 16).replace('T', ' ')} ${row.sessionId} turn ${row.turn} ${row.model}${row.tool ? ` ${row.tool}` : ''}: ${row.note}`)].join('\n')
}
