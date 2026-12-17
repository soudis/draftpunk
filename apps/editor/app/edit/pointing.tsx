'use client'

import './pointing.css'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { parseAt, pointScope, type PointChoice, type PointData, type PointScope } from '@/lib/pointing'
import type { EditorLanguage } from '@/lib/ui-text'

// Pointing at an element in the preview (Stage H, part 8): hovering outlines an element, a click or a tap attaches
// it to the message being written, and the editor asks whether the request is about this one or all like it.

const TEXT = {
  mode: { de: 'Zeigen', en: 'Point' },
  modeTitle: { de: 'Ein Element der Vorschau an die Nachricht hängen', en: 'Attach an element of the preview to the message' },
  hint: { de: 'Klickt ein Element an: es kommt in eure Nachricht. Mehrere gehen auch.', en: 'Click an element: it goes into your message. Several work too.' },
  ask: { de: 'Nur dieses, oder alle dieser Art?', en: 'Only this one, or all like it?' },
  one: { de: 'Nur dieses', en: 'Only this one' },
  all: { de: 'Alle dieser Art', en: 'All like it' },
  larger: { de: 'Größerer Teil', en: 'Larger part' },
  largerTitle: { de: 'Das Element nehmen, in dem dieses steckt', en: 'Take the element this one sits in' },
  remove: { de: 'Entfernen', en: 'Remove' },
  open: { de: 'Umfang offen', en: 'scope not chosen' },
  toggle: { de: 'Umfang wechseln', en: 'Change the scope' },
  attached: { de: 'Angehängte Elemente', en: 'Attached elements' },
  page: { de: 'nur diese Seite', en: 'this page only' },
  layout: { de: 'Layout {name}', en: 'layout {name}' },
  section: { de: 'Abschnitt {name}', en: 'section {name}' },
  site: { de: 'die ganze Website', en: 'the whole site' },
  shell: { de: 'Rahmen', en: 'shell' },
} as const

export function pointUi(language: EditorLanguage, key: keyof typeof TEXT, values: Record<string, string> = {}): string {
  return TEXT[key][language].replace(/\{(\w+)\}/g, (_all, name: string) => values[name] ?? '')
}

export function scopeWords(language: EditorLanguage, scope: PointScope): string {
  if (scope.kind === 'page') return pointUi(language, 'page')
  if (scope.kind === 'site') return pointUi(language, 'site')
  return pointUi(language, scope.kind, { name: scope.name ?? '' })
}

/** The element a pointer is over, as a person means it: the nearest one the generator marked. */
function targetOf(node: Element): Element {
  const found = node.closest('[data-dp],[data-content]') ?? node
  // The generator wraps a plain text in a span for its content hint. When that span is all its parent shows, the
  // person means the parent (the heading, the link), which the template wrote and the styles reach.
  const parent = found.parentElement
  if (!found.hasAttribute('data-dp') && parent?.hasAttribute('data-dp') && (parent.textContent ?? '').trim() === (found.textContent ?? '').trim()) return parent
  return found
}

function cssPath(element: Element): string {
  const parts: string[] = []
  let node: Element | null = element
  while (node && node.tagName !== 'BODY' && node.tagName !== 'HTML') {
    if (node.id && /^[A-Za-z][\w-]*$/.test(node.id)) {
      parts.unshift(`#${node.id}`)
      return parts.join(' > ')
    }
    const current: Element = node
    const parent: Element | null = current.parentElement
    const same = parent ? [...parent.children].filter((child) => child.tagName === current.tagName) : []
    const tag = current.tagName.toLowerCase()
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(current) + 1})` : tag)
    node = parent
  }
  parts.unshift('body')
  return parts.join(' > ')
}

function shownText(element: Element): string {
  if (element.tagName === 'IMG') {
    const image = element as HTMLImageElement
    return image.alt || (image.getAttribute('src') ?? '').split('/').pop() || ''
  }
  const text = (element.textContent ?? '').replace(/\s+/g, ' ').trim()
  return text.length > 80 ? `${text.slice(0, 79)}…` : text
}

/** What the generator says about an element, with the page, the width and the scroll the person saw. */
export function readPoint(element: Element, page: string, lang?: string): PointData {
  const doc = element.ownerDocument
  const win = doc.defaultView
  const marked = element.closest('[data-dp]')
  const at = marked?.getAttribute('data-dp') ?? undefined
  const carrier = element.closest('[data-dp-slot],[data-content]')
  const slot = element.getAttribute('data-dp-slot') ?? element.getAttribute('data-content') ?? carrier?.getAttribute('data-dp-slot') ?? carrier?.getAttribute('data-content') ?? undefined
  const copies = at ? doc.querySelectorAll(`[data-dp="${at.replace(/["\\]/g, '')}"]`).length : undefined
  return {
    id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    page,
    lang,
    width: Math.round(win?.innerWidth ?? 0),
    height: Math.round(win?.innerHeight ?? 0),
    scrollY: Math.round(win?.scrollY ?? 0),
    tag: element.tagName.toLowerCase(),
    classes: typeof element.className === 'string' ? element.className.trim().split(/\s+/).filter(Boolean).slice(0, 8) : [],
    text: shownText(element),
    selector: cssPath(element),
    at,
    slot,
    item: marked?.getAttribute('data-dp-item') ?? undefined,
    copies,
    layout: doc.body?.dataset.layout,
  }
}

const HOVER = 'dp-point-hover'
const PICK = 'dp-point-pick'

function box(doc: Document, id: string, solid: boolean): HTMLDivElement {
  const existing = doc.getElementById(id) as HTMLDivElement | null
  if (existing) return existing
  const div = doc.createElement('div')
  div.id = id
  Object.assign(div.style, {
    position: 'fixed',
    pointerEvents: 'none',
    zIndex: '2147483647',
    boxSizing: 'border-box',
    border: solid ? '2px solid #2f6fde' : '2px dashed #2f6fde',
    background: solid ? 'rgba(47, 111, 222, 0.12)' : 'transparent',
    borderRadius: '2px',
    display: 'none',
  })
  const label = doc.createElement('span')
  Object.assign(label.style, {
    position: 'absolute',
    left: '-2px',
    bottom: '100%',
    font: '600 11px/1.4 system-ui, sans-serif',
    color: 'white',
    background: '#2f6fde',
    padding: '1px 5px',
    borderRadius: '2px 2px 0 0',
    whiteSpace: 'nowrap',
  })
  div.appendChild(label)
  doc.documentElement.appendChild(div)
  return div
}

function place(div: HTMLDivElement, element: Element | null) {
  if (!element?.isConnected) {
    div.style.display = 'none'
    return
  }
  const rect = element.getBoundingClientRect()
  Object.assign(div.style, { display: 'block', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` })
  const label = div.firstElementChild as HTMLElement | null
  if (label) {
    const part = parseAt(element.closest('[data-dp]')?.getAttribute('data-dp') ?? undefined)
    label.textContent = `${element.tagName.toLowerCase()}${part ? ` · ${part.kind === 'shell' ? 'shell' : `${part.kind} ${part.name}`}` : ''}`
    // A label above the top of the view goes inside the box.
    label.style.bottom = rect.top < 18 ? 'auto' : '100%'
    label.style.top = rect.top < 18 ? '0' : 'auto'
  }
}

type PointerState = { active: boolean; hovered: Element | null; picked: Element | null }

/**
 * Pointing inside the preview's document. `sync` installs it once per loaded page and follows `active`; a picked
 * element stays outlined until the question is answered. Same origin, so the editor reads the page directly.
 */
export function usePointer(previewRef: RefObject<HTMLIFrameElement | null>, onPoint: (element: Element) => void) {
  const state = useRef<PointerState>({ active: false, hovered: null, picked: null })
  const onPointRef = useRef(onPoint)
  onPointRef.current = onPoint
  const elements = useRef(new Map<string, Element>())

  function doc(): Document | null {
    try {
      return previewRef.current?.contentDocument ?? null
    } catch {
      return null
    }
  }

  function redraw() {
    const current = doc()
    if (!current?.documentElement) return
    place(box(current, HOVER, false), state.current.active ? state.current.hovered : null)
    place(box(current, PICK, true), state.current.picked)
  }

  function sync(active: boolean) {
    state.current.active = active
    const current = doc()
    if (!current?.documentElement) return
    current.documentElement.dataset.pointing = active ? '1' : '0'
    current.documentElement.style.cursor = active ? 'crosshair' : ''
    if (!active) state.current.hovered = null
    if (state.current.picked && !state.current.picked.isConnected) state.current.picked = null
    redraw()
    if (current.documentElement.dataset.pointBound === '1') return
    current.documentElement.dataset.pointBound = '1'
    const on = () => current.documentElement.dataset.pointing === '1'
    const hover = (event: Event) => {
      if (!on()) return
      const view = current.defaultView
      const target = view && event.target instanceof view.Element ? targetOf(event.target) : null
      if (target === state.current.hovered) return
      state.current.hovered = target
      redraw()
    }
    current.addEventListener('pointerover', hover, true)
    current.addEventListener('pointerdown', hover, true)
    current.addEventListener('mousedown', (event) => {
      if (on()) event.preventDefault()
    }, true)
    current.addEventListener('click', (event) => {
      if (!on()) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      const node = event.target as Node | null
      const element = node && node.nodeType === 3 ? node.parentElement : (node as Element | null)
      if (!element || element === current.documentElement) return
      const target = targetOf(element)
      state.current.picked = target
      state.current.hovered = null
      redraw()
      onPointRef.current(target)
    }, true)
    current.addEventListener('submit', (event) => {
      if (on()) event.preventDefault()
    }, true)
    current.defaultView?.addEventListener('scroll', redraw, { passive: true })
    current.defaultView?.addEventListener('resize', redraw)
  }

  return {
    sync,
    /** Keep the element of a point, for the larger part and for the outline. */
    remember(id: string, element: Element) {
      elements.current.set(id, element)
    },
    element(id: string): Element | null {
      const found = elements.current.get(id)
      return found?.isConnected ? found : null
    },
    /** Outline one element as the one the question is about, or none. */
    pick(element: Element | null) {
      state.current.picked = element
      redraw()
    },
    /** The marked element a pointed one sits in. */
    larger(id: string): Element | null {
      const found = elements.current.get(id)
      const parent = found?.parentElement
      if (!parent || parent.tagName === 'HTML') return null
      return parent.closest('[data-dp]') ?? parent
    },
  }
}

/** The one-line question after a click: only this one, or all like it. */
export function PointQuestion({
  language,
  point,
  onAnswer,
  onLarger,
  onRemove,
}: {
  language: EditorLanguage
  point: PointData
  onAnswer: (choice: PointChoice) => void
  onLarger: () => void
  onRemove: () => void
}) {
  const all = pointScope(point, 'all')
  return (
    <div className="point-ask" role="group" aria-label={pointUi(language, 'ask')}>
      <span className="point-ask-text">{pointUi(language, 'ask')}</span>
      <button type="button" className="point-answer" onClick={() => onAnswer('one')}>
        {pointUi(language, 'one')}
      </button>
      <button type="button" className="point-answer" onClick={() => onAnswer('all')} title={scopeWords(language, all)}>
        {pointUi(language, 'all')} <span className="point-reach">· {scopeWords(language, all)}</span>
      </button>
      <button type="button" className="quiet-button" title={pointUi(language, 'largerTitle')} aria-label={pointUi(language, 'larger')} onClick={onLarger}>
        ↑<span className="point-larger-word"> {pointUi(language, 'larger')}</span>
      </button>
      <button type="button" className="icon-button small" aria-label={pointUi(language, 'remove')} title={pointUi(language, 'remove')} onClick={onRemove}>
        ×
      </button>
    </div>
  )
}

function chipName(point: PointData): string {
  const slot = point.slot?.split('|')[1]
  const words = slot
    ? slot.split('.').filter((piece) => piece !== 'slots' && !/^[a-z]{2}$/.test(piece)).map((piece) => (/^\d+$/.test(piece) ? `#${Number(piece) + 1}` : piece)).join(' ')
    : point.text.slice(0, 24)
  return words ? `${point.tag} · ${words}` : point.tag
}

/** The attached elements as small chips with their picture: in the composer (removable) and in a sent message. */
export function PointChips({
  language,
  points,
  onRemove,
  onToggle,
}: {
  language: EditorLanguage
  points: PointData[]
  onRemove?: (id: string) => void
  onToggle?: (id: string) => void
}) {
  if (points.length === 0) return null
  return (
    <ul className="point-chips" aria-label={pointUi(language, 'attached')}>
      {points.map((point) => {
        const scope = point.choice ? scopeWords(language, pointScope(point, point.choice)) : pointUi(language, 'open')
        return (
          <li className="point-chip" key={point.id} title={`${point.page} · ${point.width}px\n${point.selector}`}>
            {point.picture ? <img src={point.picture} alt="" /> : <span className="point-chip-mark" aria-hidden="true">⌖</span>}
            <span className="point-chip-text">
              <span className="point-chip-name">{chipName(point)}</span>
              {onToggle ? (
                <button type="button" className="point-chip-scope" title={pointUi(language, 'toggle')} onClick={() => onToggle(point.id)}>
                  {scope}
                </button>
              ) : (
                <span className="point-chip-scope">{scope}</span>
              )}
            </span>
            {onRemove && (
              <button type="button" className="point-chip-remove" aria-label={pointUi(language, 'remove')} onClick={() => onRemove(point.id)}>
                ×
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** Ask the editor's server for the picture of a pointed element, as the page showed it. */
export async function fetchPointPicture(point: PointData, element: Element): Promise<string | null> {
  const rect = element.getBoundingClientRect()
  try {
    const response = await fetch('/api/point', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ page: point.page, width: point.width, height: point.height, scrollY: point.scrollY, rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height } }),
    })
    if (!response.ok) return null
    const data = (await response.json()) as { picture?: string | null }
    return typeof data.picture === 'string' ? data.picture : null
  } catch {
    return null
  }
}

/** The address of the site a preview address shows: /preview/kontakt/ → /kontakt/. */
export function sitePath(pathname: string): string {
  if (pathname === '/preview' || pathname === '/preview/') return '/'
  return pathname.startsWith('/preview/') ? pathname.slice('/preview'.length) : pathname
}

/**
 * Everything pointing needs in the editor: the mode, the attached elements, and the element the question is about.
 * `sync` is called when the preview loads a page.
 */
export function usePointing(previewRef: RefObject<HTMLIFrameElement | null>, options: { onAnswered?: () => void } = {}) {
  const [active, setActive] = useState(false)
  const [points, setPoints] = useState<PointData[]>([])
  const [asking, setAsking] = useState<string | null>(null)
  const activeRef = useRef(active)
  activeRef.current = active
  const onAnsweredRef = useRef(options.onAnswered)
  onAnsweredRef.current = options.onAnswered
  const pointer = usePointer(previewRef, (element) => attach(element))

  function attach(element: Element, replacing?: string) {
    const doc = element.ownerDocument
    let path = '/'
    try {
      path = sitePath(doc.defaultView?.location.pathname ?? '/')
    } catch {
      // The preview is the site's own page; without its address the point names the root.
    }
    const point = readPoint(element, path, doc.documentElement.lang || undefined)
    pointer.remember(point.id, element)
    pointer.pick(element)
    setPoints((list) => (replacing ? list.map((item) => (item.id === replacing ? point : item)) : [...list, point]))
    setAsking(point.id)
    void fetchPointPicture(point, element).then((picture) => {
      if (picture) setPoints((list) => list.map((item) => (item.id === point.id ? { ...item, picture } : item)))
    })
  }

  useEffect(() => {
    pointer.sync(active)
  }, [active])

  function forget(id: string) {
    setPoints((list) => list.filter((item) => item.id !== id))
    if (asking === id) {
      setAsking(null)
      pointer.pick(null)
    }
  }

  return {
    active,
    points,
    asking: points.find((item) => item.id === asking) ?? null,
    setActive,
    /** The preview loaded a page. */
    sync: () => pointer.sync(activeRef.current),
    answer(choice: PointChoice) {
      setPoints((list) => list.map((item) => (item.id === asking ? { ...item, choice } : item)))
      setAsking(null)
      pointer.pick(null)
      onAnsweredRef.current?.()
    },
    larger() {
      if (!asking) return
      const parent = pointer.larger(asking)
      if (parent) attach(parent, asking)
    },
    remove: forget,
    toggle(id: string) {
      setPoints((list) => list.map((item) => (item.id === id ? { ...item, choice: item.choice === 'one' ? 'all' : 'one' } : item)))
    },
    /** The message went out with the points: start again. */
    clear() {
      setPoints([])
      setAsking(null)
      pointer.pick(null)
      setActive(false)
    },
  }
}

/** The switch beside Edit Mode. */
export function PointToggle({ language, active, onChange }: { language: EditorLanguage; active: boolean; onChange: () => void }) {
  return (
    <label className="edit-mode point-mode">
      <input type="checkbox" role="switch" checked={active} onChange={onChange} aria-description={pointUi(language, 'modeTitle')} />
      <span className="edit-mode-switch" aria-hidden="true" />
      {pointUi(language, 'mode')}
    </label>
  )
}
