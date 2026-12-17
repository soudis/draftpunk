import Database from 'better-sqlite3'
import { formatLimitations, formatReport, limitationReport, usageReport } from '../lib/usage-log'

// pnpm --filter @schlor/editor report -- --db path/to/chat.sqlite [--session id] [--model name] [--json]

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}

const file = option('db') ?? process.env.CHAT_DB
if (!file) {
  console.error('Give --db path/to/chat.sqlite, or set CHAT_DB.')
  process.exit(2)
}
const database = new Database(file, { readonly: true })
const filter = { sessionId: option('session'), model: option('model') }
const report = usageReport(database, filter)
const limitations = limitationReport(database, filter)
console.log(process.argv.includes('--json') ? JSON.stringify({ ...report, limitations }, null, 2) : `${formatReport(report)}\n\n${formatLimitations(limitations)}`)
