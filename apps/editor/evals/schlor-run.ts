import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initSite } from '@schlor/generator'
import { wrapLanguageModel, type LanguageModel } from 'ai'
import { formatEval, runScenario, type Check, type EvalResult, type Prices, type Routing } from '../lib/eval'
import { claimsDone } from './schlor-checks'
import type { SchlorScenario } from './schlor-scenarios'

// One run of a Stage H scenario: the turns through the editor's agent (runScenario, unchanged), then the checks
// measured in Chrome, with what the plain eval does not record: whether the reply claims done while a check fails,
// tool calls and failures per tool, and the tokens of every model call (cache share and thinking per step).

export type ModelCall = { input: number; cached: number; output: number; reasoning: number; tools: string[] }

export type SchlorRun = EvalResult & {
  passed: boolean
  claimsDone: boolean
  /** The final reply claims done while a check fails. */
  falseClaim: boolean
  perTool: Record<string, { calls: number; failed: number }>
  reasoningTokens: number
  calls: ModelCall[]
  root: string
  error?: string
}

/** The model, writing down the tokens and tool calls of every call it answers into `calls`. */
export function recording(model: LanguageModel, calls: ModelCall[]): LanguageModel {
  return wrapLanguageModel({
    model: model as Parameters<typeof wrapLanguageModel>[0]['model'],
    middleware: {
      wrapGenerate: async ({ doGenerate }) => {
        const result = await doGenerate()
        calls.push({
          input: result.usage.inputTokens ?? 0,
          cached: result.usage.cachedInputTokens ?? 0,
          output: result.usage.outputTokens ?? 0,
          reasoning: result.usage.reasoningTokens ?? 0,
          tools: result.content.flatMap((part) => (part.type === 'tool-call' ? [part.toolName] : [])),
        })
        return result
      },
    },
  })
}

export function perTool(calls: ModelCall[], failures: { name: string }[]): SchlorRun['perTool'] {
  const out: SchlorRun['perTool'] = {}
  for (const name of calls.flatMap((call) => call.tools)) out[name] = { calls: (out[name]?.calls ?? 0) + 1, failed: out[name]?.failed ?? 0 }
  for (const failure of failures) out[failure.name] = { calls: out[failure.name]?.calls ?? 0, failed: (out[failure.name]?.failed ?? 0) + 1 }
  return out
}

/** The measured checks; a measurement that throws is a failed check, not a crashed run. */
export async function measured(scenario: SchlorScenario, root: string): Promise<Check[]> {
  try {
    return await scenario.measure(root)
  } catch (error) {
    return [{ name: 'the checks could be measured', ok: false, detail: error instanceof Error ? error.message.slice(0, 300) : String(error) }]
  }
}

/** The checks of a scenario's starting state, without a model: they should fail, or the scenario tests nothing. */
export async function startingState(scenario: SchlorScenario): Promise<Check[]> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `schlor-start-${scenario.id}-`))
  initSite(root)
  scenario.prepare(root)
  return measured(scenario, root)
}

const sum = (calls: ModelCall[], key: keyof Omit<ModelCall, 'tools'>) => calls.reduce((total, call) => total + call[key], 0)

/**
 * Run a scenario. `makeModel` gives the model for a request plan (the eval's routing); every model it makes records
 * into the run. An API error ends the run as a failed check, with the tokens spent so far.
 */
export async function runSchlorScenario(
  scenario: SchlorScenario,
  options: { modelName: string; makeModel: (calls: ModelCall[]) => { model: LanguageModel; routing?: Routing }; prices?: Prices; vision?: boolean },
): Promise<SchlorRun> {
  const calls: ModelCall[] = []
  const { model, routing } = options.makeModel(calls)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `schlor-eval-${scenario.id}-`))
  const costOf = (input: number, cached: number, output: number) =>
    options.prices ? ((input - cached) * options.prices.input + cached * options.prices.cachedInput + output * options.prices.output) / 1_000_000 : undefined
  try {
    const result = await runScenario(model, scenario, { modelName: options.modelName, root, prices: options.prices, vision: options.vision, routing })
    const checks = [...result.checks, ...(await measured(scenario, root))]
    const passed = checks.every((check) => check.ok)
    const claimed = claimsDone(result.finalText)
    return { ...result, checks, passed, claimsDone: claimed, falseClaim: claimed && !passed, perTool: perTool(calls, result.failures), reasoningTokens: sum(calls, 'reasoning'), calls, root }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const [input, cached, output] = [sum(calls, 'input'), sum(calls, 'cached'), sum(calls, 'output')]
    return {
      scenario: scenario.id,
      model: options.modelName,
      turnPlans: [],
      seconds: 0,
      turns: scenario.turns.length,
      steps: calls.length,
      toolCalls: calls.reduce((total, call) => total + call.tools.length, 0),
      toolFailures: 0,
      failures: [],
      inputTokens: input,
      cachedInputTokens: cached,
      outputTokens: output,
      cost: costOf(input, cached, output),
      finalText: '',
      changed: [],
      checks: [{ name: 'the run finished', ok: false, detail: message.slice(0, 300) }],
      passed: false,
      claimsDone: false,
      falseClaim: false,
      perTool: perTool(calls, []),
      reasoningTokens: sum(calls, 'reasoning'),
      calls,
      root,
      error: message,
    }
  }
}

export function formatRun(run: SchlorRun): string {
  const cache = run.inputTokens ? Math.round((100 * run.cachedInputTokens) / run.inputTokens) : 0
  const tools = Object.entries(run.perTool)
    .map(([name, count]) => `${name} ${count.calls}${count.failed ? ` (${count.failed} failed)` : ''}`)
    .join(', ')
  return [
    formatEval([run]).trimEnd(),
    `  reply claims done: ${run.claimsDone ? 'yes' : 'no'}${run.falseClaim ? ' (a false claim)' : ''}; cached ${cache}% of input; reasoning ${run.reasoningTokens} tokens`,
    `  tools: ${tools || 'none'}`,
    `  reply: ${run.finalText.replace(/\s+/g, ' ').slice(0, 400)}`,
    `  site: ${run.root}`,
    '',
  ].join('\n')
}
