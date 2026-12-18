import fs from 'node:fs'
import path from 'node:path'
import type { Route } from 'playwright-core'
import { safeFetch } from './safe-fetch'

/** The other sites the person allowed pages of this build to load from, as the generator wrote them. */
export function allowedEmbeds(dir: string): string[] {
  try {
    const list: unknown = JSON.parse(fs.readFileSync(path.join(dir, 'embeds.json'), 'utf8'))
    return Array.isArray(list) ? list.filter((origin): origin is string => typeof origin === 'string' && /^https:\/\/[a-z0-9.-]+$/.test(origin)) : []
  } catch {
    return []
  }
}

// Headers that describe the body as it came over the wire; the body handed on is already decoded.
const WIRE_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'set-cookie'])

/**
 * Answers a preview page's request to a site the person allowed for an embed. The preview browser reaches no other
 * host itself, so the request goes through the checked fetch here (public addresses only, no redirect followed).
 * False when the address is not on such a site: the caller stops the request then.
 */
export async function fulfillEmbed(route: Route, dist: string): Promise<boolean> {
  const request = route.request()
  let origin: string
  try {
    origin = new URL(request.url()).origin
  } catch {
    return false
  }
  if (!allowedEmbeds(dist).includes(origin)) return false
  if (request.method() !== 'GET' && request.method() !== 'HEAD') {
    await route.abort()
    return true
  }
  try {
    const response = await safeFetch(request.url(), { method: request.method(), headers: { accept: request.headers().accept ?? '*/*' }, maxBytes: 10_000_000 })
    const headers: Record<string, string> = {}
    response.headers.forEach((value, name) => {
      if (!WIRE_HEADERS.has(name.toLowerCase())) headers[name] = value
    })
    await route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) })
  } catch {
    await route.abort()
  }
  return true
}
