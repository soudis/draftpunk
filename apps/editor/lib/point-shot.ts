import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { browserConfigured, decideRoute, getBrowser, PREVIEW_ORIGIN } from './browser'
import { fulfillEmbed } from './embeds'

// The picture of a pointed element: the draft page opened at the width and scroll the person saw, a picture of
// that view, and the element's box cut out of it with a little room around. The browser is optional; without one
// the element is attached without a picture.

export type ShotRequest = {
  page: string
  width: number
  height: number
  scrollY: number
  rect: { x: number; y: number; width: number; height: number }
}

const ROOM = 8
const MAX_SIDE = 900

/** A request the browser may take, or null. Sizes are CSS pixels; the page is an address of the site. */
export function parseShotRequest(value: unknown): ShotRequest | null {
  if (!value || typeof value !== 'object') return null
  const input = value as Record<string, unknown>
  const number = (item: unknown, min: number, max: number) => (typeof item === 'number' && Number.isFinite(item) && item >= min && item <= max ? Math.round(item) : null)
  const page = typeof input.page === 'string' ? input.page : ''
  if (!page.startsWith('/') || page.startsWith('//') || page.includes('..') || page.length > 400 || /[\s\\]/.test(page)) return null
  const width = number(input.width, 200, 2400)
  const height = number(input.height, 200, 3000)
  const scrollY = number(input.scrollY, 0, 200_000)
  const box = input.rect as Record<string, unknown> | undefined
  if (width === null || height === null || scrollY === null || !box) return null
  const x = number(box.x, -10_000, 10_000)
  const y = number(box.y, -10_000, 10_000)
  const w = number(box.width, 0, 10_000)
  const h = number(box.height, 0, 10_000)
  if (x === null || y === null || w === null || h === null) return null
  return { page: page.split(/[?#]/)[0], width, height, scrollY, rect: { x, y, width: w, height: h } }
}

/** The part of the view to cut: the element's box with some room, inside the view. Null when nothing of it shows. */
export function cropBox(request: ShotRequest): { left: number; top: number; width: number; height: number } | null {
  const left = Math.max(0, request.rect.x - ROOM)
  const top = Math.max(0, request.rect.y - ROOM)
  const right = Math.min(request.width, request.rect.x + request.rect.width + ROOM)
  const bottom = Math.min(request.height, request.rect.y + request.rect.height + ROOM)
  if (right - left < 4 || bottom - top < 4) return null
  return { left, top, width: right - left, height: bottom - top }
}

/** A JPEG data URL of the element, or null without a browser or when the element is not in view. */
export async function shootPoint(root: string, request: ShotRequest): Promise<string | null> {
  if (!browserConfigured()) return null
  const box = cropBox(request)
  if (!box) return null
  const dist = path.join(root, 'dist')
  const browser = await getBrowser()
  const context = await browser.newContext({ viewport: { width: request.width, height: request.height }, deviceScaleFactor: 1 })
  try {
    await context.route('**/*', async (route) => {
      const decision = decideRoute(dist, route.request().url())
      if (decision.kind === 'file') return route.fulfill({ status: 200, contentType: decision.type, body: fs.readFileSync(decision.file) })
      if (decision.kind === 'missing') return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' })
      if (await fulfillEmbed(route, dist)) return
      return route.abort()
    })
    const page = await context.newPage()
    await page.goto(`${PREVIEW_ORIGIN}${request.page}`, { waitUntil: 'load', timeout: 15_000 })
    await page.evaluate('document.fonts ? document.fonts.ready.then(() => true) : true').catch(() => undefined)
    if (request.scrollY > 0) {
      await page.evaluate(`window.scrollTo({ top: ${request.scrollY}, behavior: 'instant' })`)
      // Sticky headers and scroll-driven styles settle after the scroll.
      await page.waitForTimeout(250)
    }
    const view = await page.screenshot({ type: 'png' })
    const picture = await sharp(view)
      .extract(box)
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 72 })
      .toBuffer()
    return `data:image/jpeg;base64,${picture.toString('base64')}`
  } finally {
    await context.close().catch(() => undefined)
  }
}
