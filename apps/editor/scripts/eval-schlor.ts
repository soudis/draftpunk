import fs from 'node:fs'
import { closeBrowser } from '../lib/browser'
import { modelSupportsVision } from '../lib/model-catalog'
import { modelFor } from '../lib/provider'
import type { RequestPlan } from '../lib/routing'
import { formatRun, recording, runSchlorScenario, startingState, type SchlorRun } from '../evals/schlor-run'
import { schlorScenarios } from '../evals/schlor-scenarios'

// The Stage H evals on the schlor fixture (evals/schlor-scenarios.ts). Each scenario's turns go through the editor's
// agent; then checks are measured in Chrome. BROWSER_PATH (or BROWSER_URL) must point at a Chrome, for the checks and
// for the agent's previews. The key comes from LLM_API_KEY.
// pnpm --filter @schlor/editor eval:schlor -- [--scenario id|all] [--network] [--out runs.jsonl]
//   [--base-url URL] [--model NAME] [--thinking auto|off|default] [--price 0.15,0.003,0.6]   (USD per million tokens: input, cached input, output)
// --no-agent measures each scenario's starting state without a model; every scenario should fail there.

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}

const flag = (name: string) => process.argv.includes(`--${name}`)

async function main() {
  if (!process.env.BROWSER_PATH && !process.env.BROWSER_URL) {
    console.error('Set BROWSER_PATH (or BROWSER_URL): the checks measure the site in Chrome.')
    process.exit(2)
  }
  const wanted = option('scenario') ?? 'all'
  const chosen = schlorScenarios.filter((scenario) => (wanted === 'all' ? flag('network') || !scenario.network : scenario.id === wanted))
  if (chosen.length === 0) {
    console.error(`No scenario ${wanted}. Choose one of: ${schlorScenarios.map((scenario) => scenario.id).join(', ')}, or all.`)
    process.exit(2)
  }
  if (flag('no-agent')) {
    for (const scenario of chosen.filter((item) => !item.network)) {
      console.log(`${scenario.id}: starting state`)
      for (const check of await startingState(scenario)) console.log(`  ${check.ok ? '✔' : '✖'} ${check.name}${check.detail && !check.ok ? ` — ${check.detail}` : ''}`)
    }
    await closeBrowser()
    return
  }
  const baseURL = option('base-url') ?? process.env.LLM_BASE_URL
  const modelName = option('model') ?? process.env.LLM_MODEL
  const apiKey = process.env.LLM_API_KEY
  if (!baseURL || !modelName || !apiKey) {
    console.error('Set LLM_API_KEY, and give --base-url and --model (or LLM_BASE_URL and LLM_MODEL).')
    process.exit(2)
  }
  const price = option('price')?.split(',').map(Number)
  const prices = price && price.length === 3 && price.every(Number.isFinite) ? { input: price[0], cachedInput: price[1], output: price[2] } : undefined
  const thinking = option('thinking') ?? process.env.LLM_THINKING
  // The same settings and routing as scripts/eval.ts, with no second model.
  const settings = { baseURL, apiKey, model: modelName, contentModel: '', thinking: (thinking === 'off' || thinking === 'default' ? thinking : 'auto') as 'auto' | 'off' | 'default' }
  const out = option('out')
  const runs: SchlorRun[] = []
  for (const scenario of chosen) {
    console.error(`running ${scenario.id} on ${modelName}…`)
    const run = await runSchlorScenario(scenario, {
      modelName,
      prices,
      vision: modelSupportsVision(baseURL, modelName, process.env.LLM_VISION),
      makeModel: (calls) => {
        const make = (plan: RequestPlan) => recording(modelFor(settings, plan), calls)
        return { model: make({ task: 'design', model: modelName, thinking: 'default' }), routing: { settings, modelFor: make } }
      },
    })
    runs.push(run)
    if (out) fs.appendFileSync(out, `${JSON.stringify(run)}\n`)
    console.log(formatRun(run))
  }
  await closeBrowser()
  const cost = runs.reduce((total, run) => total + (run.cost ?? 0), 0)
  console.log(`${runs.filter((run) => run.passed).length} of ${runs.length} passed, ${runs.filter((run) => run.falseClaim).length} false claims of done, $${cost.toFixed(3)}`)
  process.exit(runs.every((run) => run.passed) ? 0 : 1)
}

void main()
