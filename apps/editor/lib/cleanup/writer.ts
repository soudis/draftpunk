import { generateText } from 'ai'
import { modelFor } from '../provider'
import type { Writer } from './run'

/** A writer for the cleanup's judgement (the brief, the rules) from the editor's model settings, or none without a key. */
export function cleanupWriter(settings: { baseURL: string; apiKey: string; model: string }): Writer | undefined {
  if (!settings.apiKey) return undefined
  const model = modelFor(settings, { task: 'design', model: settings.model, thinking: 'default' })
  return async (prompt) => (await generateText({ model, prompt, maxRetries: 2 })).text
}
