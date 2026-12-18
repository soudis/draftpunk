import fs from 'node:fs'
import path from 'node:path'
import { listLayoutNames, parseTokens, readLayout, tokenSummary, type Tokens } from '@schlor/generator'
import { BRIEF_LIMIT, briefValues } from '../brief-check'
import { ruleProblems } from '../rule-check'
import type { EditorLanguage } from '../ui-text'
import type { CleanupLine } from './run'

export { BRIEF_LIMIT }

/**
 * The design brief, rewritten from the site as it is (ADR 0027): a few lines on the mood and the look, at most about
 * 1.5 KB, with no values and no selectors. Facts that the tokens and the styles hold are read from there, so the brief
 * cannot contradict them. Writing it needs judgement, so a model writes it; what it may write is checked here.
 */

/** What a new brief may not be (part 4's checks, ADR 0027): longer than the limit, or holding a value or a selector. */
export function briefProblems(text: string): string[] {
  const problems: string[] = []
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > BRIEF_LIMIT) problems.push(`it is ${bytes} bytes long; at most ${BRIEF_LIMIT}`)
  const values = [...new Set(briefValues(text))]
  if (values.length > 0) problems.push(`it holds values or selectors (${values.slice(0, 4).join(', ')}${values.length > 4 ? ', …' : ''}); say them in words`)
  return problems
}

function read(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

/** The class names a stylesheet gives a look to, without the utilities: what the site's parts are called. */
function parts(css: string): string[] {
  const names = new Set<string>()
  for (const match of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?=[\s,:{>.[+~)])/g)) names.add(match[1])
  return [...names].filter((name) => !/^(bg|text|border|rounded|font|p[xytblr]?|m[xytblr]?|w|h|max|min|grid|flex|gap|js|is|has)(-|$)/.test(name)).slice(0, 40)
}

/** What the model is given: the site as it is now, and the old brief for its mood only. */
export function briefPrompt(root: string, css: string): string {
  const design = path.join(root, 'design')
  const tokens = parseTokens(read(path.join(design, 'tokens.yml')))
  const layouts = listLayoutNames(design)
    .map((name) => {
      try {
        const layout = readLayout(design, name)
        return layout.purpose ? `- ${name}: ${layout.purpose}` : ''
      } catch {
        return ''
      }
    })
    .filter(Boolean)
  const old = read(path.join(design, 'brief.md')).trim()
  const rules = read(path.join(design, 'rules.md')).trim()
  return [
    'You rewrite the design brief of a website. Every chat that changes the site starts from it, and a brief that says something the site does not do misleads it.',
    '',
    'Write the brief new, from the site as it is now (below). Rules for the brief:',
    `- At most ${Math.round(BRIEF_LIMIT * 0.85)} bytes of Markdown: a title line "# Design brief" and a few short paragraphs or a short list.`,
    '- The mood and the shared look in words: what the site should feel like, its colors by name and role (a warm red for surfaces that call to act), its type voices, its shapes and corners, how it moves.',
    '- No values: no hex colors, no px, rem, em or percent, no milliseconds, no selectors, no class or token names, no var(). The tokens and the stylesheet hold the values.',
    '- Not a log of changes, no history ("now", "no longer", "instead of before"), not one page\'s words, not individual layouts.',
    '- When the old brief and the site disagree, the site is right: describe what the stylesheet and the tokens do.',
    '- Write in the language of the old brief.',
    '',
    'Reply with the brief only, no preface.',
    '',
    '## The tokens',
    tokenSummary(tokens),
    '',
    '## The parts the stylesheet gives a look to',
    parts(css).join(', '),
    '',
    '## The layouts',
    layouts.join('\n'),
    '',
    '## The rules the person set',
    rules || '(none)',
    '',
    '## The stylesheet, as it is now',
    css.length > 24_000 ? `${css.slice(0, 24_000)}\n/* … cut */` : css,
    '',
    '## The old brief (for its mood; its values may be wrong)',
    old || '(none)',
  ].join('\n')
}

/** The rule lines of rules.md, without the title. */
export function ruleLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, ''))
}

/** A rule the site contradicts: why, as sentences for the dialog (the checks) or in the person's words (the model). */
export type RuleConflict = { rule: string; why?: string; lines?: CleanupLine[] }

/** One of part 4's findings about a rule, as a sentence the dialog writes in the editor's language. */
export function ruleLine(problem: string): CleanupLine {
  const color = /^(#[0-9a-fA-F]{3,6}) is no token color now(?: \(the nearest is ([\w-]+), (#[0-9a-fA-F]{3,6})\))?/.exec(problem)
  if (color) return color[2] ? { key: 'cleanup.rule.colorNear', values: { color: color[1], near: color[2] } } : { key: 'cleanup.rule.color', values: { color: color[1] } }
  const token = /^the token ([\w-]+) is used by no/.exec(problem)
  if (token) return { key: 'cleanup.rule.unusedToken', values: { name: token[1] } }
  if (problem.startsWith('it asks for square corners')) return { key: 'cleanup.rule.round' }
  if (problem.startsWith('it asks for no shadows')) return { key: 'cleanup.rule.shadow' }
  return { key: 'cleanup.rule.other' }
}

/** Rules the site contradicts where that can be read without judgement: part 4's check of a rule against the design. */
export function ruleConflicts(rules: string[], tokens: Tokens, designDir: string): RuleConflict[] {
  return ruleProblems(rules, tokens, designDir).map(({ rule, problems }) => ({ rule, lines: problems.map(ruleLine) }))
}

/** What the model is asked about the rules: which say the opposite of the site. */
export function rulesPrompt(rules: string[], brief: string, tokens: Tokens, css: string, language: EditorLanguage = 'de'): string {
  return [
    'Below are the rules a person set for the look of their website, the brief, the tokens and the stylesheet.',
    'Which rules say something the tokens or the stylesheet do not do, or the opposite of what they do? A rule that the site simply follows is fine.',
    `Reply with JSON only: an array of objects {"rule": the rule exactly as written, "why": one short sentence in ${language === 'en' ? 'English' : 'German'}}. An empty array when none contradicts.`,
    'Write "why" for a person who is not technical: what one sees on the site, without class names, selectors, file names or code values.',
    '',
    '## Rules',
    ...rules.map((rule) => `- ${rule}`),
    '',
    '## Brief',
    brief,
    '',
    '## Tokens',
    tokenSummary(tokens),
    '',
    '## Stylesheet',
    css.length > 24_000 ? `${css.slice(0, 24_000)}\n/* … cut */` : css,
  ].join('\n')
}

/** The model's answer about the rules, read leniently: only rules that exist are kept. */
export function parseRuleConflicts(answer: string, rules: string[]): RuleConflict[] {
  const start = answer.indexOf('[')
  const end = answer.lastIndexOf(']')
  if (start < 0 || end < start) return []
  try {
    const items = JSON.parse(answer.slice(start, end + 1)) as { rule?: unknown; why?: unknown }[]
    return items
      .filter((item) => typeof item.rule === 'string' && typeof item.why === 'string')
      .map((item) => ({ rule: rules.find((rule) => rule.trim() === String(item.rule).trim().replace(/^[-*]\s+/, '')) ?? '', why: String(item.why).trim() }))
      .filter((item) => item.rule && item.why)
  } catch {
    return []
  }
}

/** The brief as the model wrote it, without a code fence or a preface around it. */
export function cleanBrief(answer: string): string {
  const fenced = /```(?:markdown|md)?\n([\s\S]*?)```/.exec(answer)
  const text = (fenced ? fenced[1] : answer).trim()
  const start = text.indexOf('# ')
  return `${(start > 0 ? text.slice(start) : text).trim()}\n`
}
