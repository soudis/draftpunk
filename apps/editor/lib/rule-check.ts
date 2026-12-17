import fs from 'node:fs'
import path from 'node:path'
import { nearestColor, type Tokens } from '@schlor/generator'
import { type CssRule, parseCss } from './css-structure'
import { designTemplates } from './design-reach'

/**
 * Rules of the person that the site no longer follows, where that can be read without judgement:
 * a color that is no token value, a token that no design file uses, square corners against a radius,
 * no shadows against a shadow. The person decides whether the rule or the site changes.
 */

type Design = {
  styles: { rel: string; css: string }[]
  templates: { rel: string; text: string }[]
}

function readDesign(designDir: string): Design {
  const styles: { rel: string; css: string }[] = []
  const shared = path.join(designDir, 'styles.css')
  if (fs.existsSync(shared)) styles.push({ rel: 'styles.css', css: fs.readFileSync(shared, 'utf8') })
  const layouts = path.join(designDir, 'layouts')
  if (fs.existsSync(layouts)) {
    for (const name of fs.readdirSync(layouts).sort()) {
      const file = path.join(layouts, name, 'style.css')
      if (fs.existsSync(file))
        styles.push({
          rel: `layouts/${name}/style.css`,
          css: fs.readFileSync(file, 'utf8'),
        })
    }
  }
  return { styles, templates: designTemplates(designDir) }
}

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function usesColor(design: Design, name: string): boolean {
  const variable = new RegExp(`--color-${escaped(name)}(?![\\w-])`)
  const utility = new RegExp(`(?<![\\w-])(?:[a-z-]+:)*(?:bg|text|border|from|to|via|ring|fill|stroke|outline|decoration|accent|caret|divide|shadow|placeholder)-${escaped(name)}(?![\\w-])`)
  // In a stylesheet a selector such as .bg-pink only says how the class looks; the class is used where a template or an @apply names it.
  const applied = (css: string) => [...css.matchAll(/@apply\s+([^;}]+)/g)].some((match) => utility.test(match[1]))
  return design.styles.some((item) => variable.test(item.css) || applied(item.css)) || design.templates.some((item) => variable.test(item.text) || utility.test(item.text))
}

function normalizeHex(hex: string): string {
  const bare = hex.slice(1).toLowerCase()
  return `#${bare.length === 3 || bare.length === 4 ? [...bare].map((digit) => digit + digit).join('') : bare}`.slice(0, 7)
}

const SQUARE =
  /\b(?:square|sharp)\s+corners\b|\bcorners\s+(?:stay|are|remain|always)\s+(?:square|sharp)|\bno\s+(?:rounded|round)\b|\beckig|\bkantig|\bkeine\s+(?:abgerundeten|runden)\s+ecken|\bohne\s+(?:abrundung|rundung)/i
const NO_SHADOW = /\bno\s+(?:drop\s+)?shadows?\b|\bwithout\s+(?:a\s+)?shadows?\b|\bkeine?n?\s+schatten|\bohne\s+schatten/i
const NOTHING = /^(?:0|0px|0rem|none|initial|unset)$/i

function radiusUse(tokens: Tokens, design: Design): string | null {
  const token = Object.entries(tokens.radius).find(([, value]) => !NOTHING.test(value.trim()))
  if (token) return `the token radius.${token[0]} is ${token[1]}`
  for (const style of design.styles) {
    const rule = parseCss(style.css).find((entry): entry is CssRule => entry.kind === 'rule' && entry.declarations.some((item) => /^border(?:-[a-z]+)*-radius$/.test(item.property) && !NOTHING.test(item.value)))
    if (rule) return `design/${style.rel} rounds ${rule.selector} (line ${rule.line})`
  }
  for (const template of design.templates) {
    const used = /(?<![\w-])rounded(?:-(?!none\b)[\w-]+)?(?![\w-])/.exec(template.text.replace(/\{#[\s\S]*?#\}/g, ''))
    if (used) return `design/${template.rel} uses ${used[0]}`
  }
  return null
}

function shadowUse(design: Design): string | null {
  for (const style of design.styles) {
    const rule = parseCss(style.css).find((entry): entry is CssRule => entry.kind === 'rule' && entry.declarations.some((item) => item.property === 'box-shadow' && !NOTHING.test(item.value)))
    if (rule) return `design/${style.rel} gives ${rule.selector} a shadow (line ${rule.line})`
  }
  for (const template of design.templates) {
    const used = /(?<![\w-])(?:[a-z-]+:)*shadow(?:-(?!none\b)(?:sm|md|lg|xl|2xl|inner))?(?![\w-])/.exec(template.text.replace(/\{#[\s\S]*?#\}/g, ''))
    if (used) return `design/${template.rel} uses ${used[0]}`
  }
  return null
}

/** For each rule that the site contradicts, the rule and what contradicts it, each as a short clause. */
export function ruleProblems(rules: string[], tokens: Tokens, designDir: string): { rule: string; problems: string[] }[] {
  if (rules.length === 0) return []
  const design = readDesign(designDir)
  const values = new Set(Object.values(tokens.colors).map(normalizeHex))
  const found: { rule: string; problems: string[] }[] = []
  for (const rule of rules) {
    const problems: string[] = []
    for (const hex of rule.match(/(?<![\w&])#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![\w-])/g) ?? []) {
      if (Object.keys(tokens.colors).length === 0 || values.has(normalizeHex(hex))) continue
      const near = nearestColor(tokens, hex)
      problems.push(`${hex} is no token color now${near ? ` (the nearest is ${near.name}, ${near.value})` : ''}`)
    }
    const named = [...rule.matchAll(/\btoken\s+[`'"“„]?([a-z][\w-]*)|`([a-z][\w-]*)`/gi)].map((match) => (match[1] ?? match[2]).toLowerCase())
    for (const name of new Set(named)) {
      if (!(name in tokens.colors)) continue
      if (!usesColor(design, name)) problems.push(`the token ${name} is used by no layout, shell or stylesheet`)
    }
    if (SQUARE.test(rule)) {
      const round = radiusUse(tokens, design)
      if (round) problems.push(`it asks for square corners, but ${round}`)
    }
    if (NO_SHADOW.test(rule)) {
      const shadow = shadowUse(design)
      if (shadow) problems.push(`it asks for no shadows, but ${shadow}`)
    }
    if (problems.length > 0) found.push({ rule, problems })
  }
  return found
}

/** For each rule that the site contradicts, one line naming the rule and what contradicts it. */
export function ruleContradictions(rules: string[], tokens: Tokens, designDir: string): string[] {
  return ruleProblems(rules, tokens, designDir).map(({ rule, problems }) => {
    const quoted = rule.length > 70 ? `${rule.slice(0, 67)}…` : rule
    return `design/rules.md: “${quoted}”: ${problems.join('; ')}. Ask the person whether the rule still holds, then change the site or the rule.`
  })
}
