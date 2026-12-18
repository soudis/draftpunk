import fs from 'node:fs'
import path from 'node:path'
import { closeBrowser } from '../lib/browser'
import { runCleanup } from '../lib/cleanup/run'
import { cleanupWriter } from '../lib/cleanup/writer'

// Run the cleanup on a site without the editor, and write the proposal as JSON. It never writes to the site.
// BROWSER_PATH=/usr/bin/chromium npx tsx scripts/cleanup.ts <site folder> <work folder> [--no-brief]
// The brief is rewritten with LLM_API_KEY, LLM_BASE_URL and LLM_MODEL when they are set.

async function main() {
  const [site, work] = process.argv.slice(2)
  if (!site || !work) {
    console.error('Give the site folder and a work folder.')
    process.exit(2)
  }
  const write = process.argv.includes('--no-brief')
    ? undefined
    : cleanupWriter({ baseURL: process.env.LLM_BASE_URL ?? '', apiKey: process.env.LLM_API_KEY ?? '', model: process.env.LLM_MODEL ?? '' })
  let last = ''
  const proposal = await runCleanup(path.resolve(site), {
    workDir: path.resolve(work),
    write,
    onProgress: ({ step, done, total, unit, again }) => {
      const line = done === undefined ? step : `${step}${again ? ' again' : ''} ${done}/${total} ${unit}`
      if (line !== last && (done === undefined || done === total || done % 10 === 0)) console.error(`${new Date().toISOString().slice(11, 19)} ${line}`)
      last = line
    },
  })
  fs.writeFileSync(path.join(path.resolve(work), 'proposal.json'), JSON.stringify(proposal, null, 2))
  console.log(JSON.stringify({ ...proposal, proof: { ...proposal.proof, perPage: undefined } }, null, 2))
  await closeBrowser()
}

main().catch(async (error) => {
  console.error(error)
  await closeBrowser()
  process.exit(1)
})
