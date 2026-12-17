import fs from 'node:fs'
import path from 'node:path'
import type { Tokens } from '@schlor/generator'
import { briefFindings, briefRefusal } from './brief-check'
import { cssStructureRefusal, cssStructureSummary } from './css-structure'
import { designTemplates, generatedPages, inlineScripts, reachFindings } from './design-reach'
import { ruleContradictions } from './rule-check'
import { readRules } from './rules'

export { reachAdvice } from './design-reach'

/**
 * Why a design write is refused for its structure, or null: a stylesheet that adds a structural mistake
 * (ADR 0025), or a brief that gains values or length (ADR 0027). Only what the write adds counts.
 */
export function designOrderRefusal(rel: string, before: string, after: string): string | null {
  const normalized = rel.replaceAll('\\', '/')
  if (normalized === 'brief.md') return briefRefusal(before, after)
  return cssStructureRefusal(normalized, before, after)
}

function list(items: string[], limit = 6): string {
  return `${items.slice(0, limit).join(', ')}${items.length > limit ? `, and ${items.length - limit} more` : ''}`
}

/** For check_design: how organized the design is, one line per kind of finding. Advice. */
export function organizationReport(root: string, tokens: Tokens): string[] {
  const designDir = path.join(root, 'design')
  const lines: string[] = []
  const styles = [
    'styles.css',
    ...(fs.existsSync(path.join(designDir, 'layouts'))
      ? fs
          .readdirSync(path.join(designDir, 'layouts'))
          .sort()
          .map((name) => `layouts/${name}/style.css`)
      : []),
  ].filter((rel) => fs.existsSync(path.join(designDir, rel)))
  const pages = generatedPages(root)
  const templates = designTemplates(designDir)
  for (const rel of styles) {
    const css = fs.readFileSync(path.join(designDir, rel), 'utf8')
    const summary = cssStructureSummary(rel, css)
    if (summary) lines.push(`- ${summary}`)
    const findings = reachFindings(rel, css, pages, templates)
    const unmatched = findings.filter((finding) => finding.includes(' matches nothing ')).map((finding) => finding.split(' matches nothing ')[0])
    if (unmatched.length > 0) lines.push(`- design/${rel}: rules that match nothing on ${rel === 'styles.css' ? 'any generated page' : "this layout's pages"}: ${list(unmatched)}. Remove them, or check the class names against the templates.`)
    const owned = new Map<string, string[]>()
    for (const finding of findings) {
      const match = /^(.*) only reaches pages of the layout (\S+)\. /.exec(finding)
      if (match) owned.set(match[2], [...(owned.get(match[2]) ?? []), match[1]])
    }
    if (owned.size > 0) {
      lines.push(`- design/${rel}: rules that only reach one layout's pages, which belong in that layout's style.css: ${[...owned].map(([name, selectors]) => `${list(selectors, 4)} (${name})`).join('; ')}.`)
    }
  }
  const holders = new Map<string, string[]>()
  for (const template of templates) for (const script of new Set(inlineScripts(template.text))) holders.set(script, [...(holders.get(script) ?? []), `design/${template.rel}`])
  for (const [script, files] of holders) {
    if (files.length < 2) continue
    lines.push(`- The script that starts “${script.slice(0, 50)}…” is copied in ${list(files, 4)}. Keep one copy in shell.njk that looks for the elements it needs.`)
  }
  const brief = path.join(designDir, 'brief.md')
  if (fs.existsSync(brief)) for (const finding of briefFindings(fs.readFileSync(brief, 'utf8'))) lines.push(`- ${finding}`)
  for (const finding of ruleContradictions(readRules(root), tokens, designDir)) lines.push(`- ${finding}`)
  return lines
}
