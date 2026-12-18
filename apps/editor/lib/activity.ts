const SITE_WRITES = new Set([
  'write_design',
  'write_layout',
  'edit_layout',
  'edit_design',
  'set_slot',
  'edit_slot',
  'fork_layout',
  'delete_layout',
  'replace_layout',
  'write_page',
  'write_event',
  'write_place',
  'delete_page',
  'delete_pages',
  'delete_event',
  'delete_place',
  'set_homepage_news',
  'save_picture',
  'fit_picture',
  'discard_picture',
  'accept_setup',
  'import_pages',
  'import_events',
  'copy_menu',
  'set_asset',
  'allow_embed',
  'set_picture_alt',
  'describe_pictures',
  'edit_picture',
  'svg_extract',
  'svg_edit',
  'write_svg',
  'trace_picture',
  'render_graphic',
  'generate_image',
])

export function toolPartName(part: { type: string; toolName?: string }): string | undefined {
  if (part.type === 'dynamic-tool' && part.toolName) return part.toolName
  return part.type.startsWith('tool-') ? part.type.slice(5) : undefined
}

export function savedChange(part: { type: string; toolName?: string; state?: string; output?: unknown }): string | null {
  const name = toolPartName(part)
  if (!name || !SITE_WRITES.has(name) || part.state !== 'output-available') return null
  if (typeof part.output === 'string' && part.output.trim()) {
    const first = part.output.trim().split('\n')[0]
    if (name === 'import_pages') return first.startsWith('No page was imported') ? null : first
    if (name === 'import_events') return first.startsWith('Imported') ? first : null
    if (name === 'describe_pictures') return first
    return part.output.trim()
  }
  return `Updated ${name.replaceAll('_', ' ')}.`
}

export function unchangedNote(
  parts: { type: string; toolName?: string; state?: string; output?: unknown; text?: string }[],
  status: string,
): string | null {
  if (status === 'submitted' || status === 'streaming') return null
  if (parts.some((part) => savedChange(part))) return null
  const spoke = parts.some((part) => part.type === 'text' && part.text?.trim())
  const usedTool = parts.some((part) => toolPartName(part))
  return usedTool && !spoke ? 'Nothing was saved.' : null
}

export type ToolKind = 'read' | 'change' | 'check' | 'other'

/** What a tool does, in one word, so the editor can say it in either language. */
export function toolKind(name: string): ToolKind {
  if (SITE_WRITES.has(name) || /^(?:add|propose|save|write|edit|set|fork|replace|delete)_/.test(name)) return 'change'
  if (/^(?:read|list|search|inspect|site_map)/.test(name)) return 'read'
  if (/^(?:check|preview)_/.test(name) || name === 'measure') return 'check'
  return 'other'
}

export type Activity = { kind: 'thinking' } | { kind: 'writing' } | { kind: 'tool'; tool: string }

export function activityState(
  messages: { role: string; parts: { type: string; state?: string }[] }[],
  status: string,
): Activity | null {
  if (status !== 'submitted' && status !== 'streaming') return null
  const assistant = [...messages].reverse().find((message) => message.role === 'assistant')
  const tool = assistant?.parts.find(
    (part) =>
      part.type.startsWith('tool-') &&
      part.state !== 'output-available' &&
      part.state !== 'output-error',
  )
  if (tool) return { kind: 'tool', tool: tool.type.replace(/^tool-/, '') }
  // It writes while words of its reply come in; between steps, or while it reasons, it thinks.
  const last = messages.at(-1)?.role === 'assistant' ? messages.at(-1)?.parts.at(-1) : undefined
  return status === 'streaming' && last?.type === 'text' && last.state === 'streaming' ? { kind: 'writing' } : { kind: 'thinking' }
}

export function activityLabel(
  messages: { role: string; parts: { type: string; state?: string }[] }[],
  status: string,
): string | null {
  const state = activityState(messages, status)
  if (!state) return null
  if (state.kind === 'tool') return `Using ${state.tool.replaceAll('_', ' ')}…`
  return state.kind === 'thinking' ? 'Thinking…' : 'Writing…'
}
