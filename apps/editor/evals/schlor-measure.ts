import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { decideRoute, getBrowser, PREVIEW_ORIGIN } from '../lib/browser'

// Measurements of a generated site in the same Chrome the editor uses, independent of what the agent says.
// Each function opens a page of `dist`, measures in the page, and returns plain numbers; the judging is in
// schlor-checks.ts, so it can be tested without a browser.

export type View = { width: number; height: number; reducedMotion?: boolean }

export const DESKTOP: View = { width: 1280, height: 800 }
export const PHONE: View = { width: 375, height: 812 }

export type Box = { x: number; y: number; width: number; height: number }

/** Open a page of the generated site, run `work` on it, and close it. Nothing leaves the generated site. */
export async function withPage<T>(root: string, urlPath: string, view: View, work: (page: Page) => Promise<T>): Promise<T> {
  const dist = path.join(root, 'dist')
  const browser = await getBrowser()
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    reducedMotion: view.reducedMotion ? 'reduce' : 'no-preference',
  })
  try {
    await context.route('**/*', async (route) => {
      const decision = decideRoute(dist, route.request().url())
      if (decision.kind === 'file') return route.fulfill({ status: 200, contentType: decision.type, body: fs.readFileSync(decision.file) })
      if (decision.kind === 'missing') return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' })
      return route.abort()
    })
    const page = await context.newPage()
    await page.goto(`${PREVIEW_ORIGIN}${urlPath}`, { waitUntil: 'load', timeout: 20_000 })
    await page.evaluate('document.fonts ? document.fonts.ready.then(() => true) : true').catch(() => undefined)
    await settle(page)
    return await work(page)
  } finally {
    await context.close().catch(() => undefined)
  }
}

/** Wait two frames, then until no finite animation or transition on the document timeline is running (at most 1.5 s). */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(SETTLE_SOURCE).catch(() => undefined)
}

const SETTLE_SOURCE = `new Promise((resolve) => {
  const started = performance.now();
  const frame = () => new Promise((done) => requestAnimationFrame(() => done(null)));
  const busy = () => document.getAnimations().some((animation) => {
    if (animation.playState !== 'running' || animation.timeline !== document.timeline) return false;
    const timing = animation.effect && animation.effect.getComputedTiming();
    return Boolean(timing && Number.isFinite(timing.endTime));
  });
  (async () => {
    await frame(); await frame();
    while (busy() && performance.now() - started < 1500) await frame();
    await frame();
    resolve(true);
  })();
})`

async function scrollTo(page: Page, y: number): Promise<void> {
  await page.evaluate(`window.scrollTo(0, ${y}); true`)
  await settle(page)
}

// In-page helpers, shared by the measurements below. Plain JavaScript in a string, so no compiler helper ends up in it.
const HELPERS = `
const opacityOf = (el) => { let value = 1; for (let node = el; node && node.nodeType === 1; node = node.parentElement) value *= Number(getComputedStyle(node).opacity || 1); return value; };
const shown = (el) => { const style = getComputedStyle(el); return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse'; };
const boxOf = (rect) => ({ x: Math.round(rect.x * 10) / 10, y: Math.round(rect.y * 10) / 10, width: Math.round(rect.width * 10) / 10, height: Math.round(rect.height * 10) / 10 });
const inFooter = (el) => Boolean(el.closest('footer'));
const pictureLike = (el) => {
  if (el.tagName === 'IMG' || el.tagName === 'svg' || el.tagName === 'SVG' || el.tagName === 'PICTURE') return true;
  const style = getComputedStyle(el);
  return (style.backgroundImage && style.backgroundImage !== 'none') || (style.maskImage && style.maskImage !== 'none') || (style.webkitMaskImage && style.webkitMaskImage !== 'none');
};
const logoish = (el) => { for (let node = el; node && node.nodeType === 1; node = node.parentElement) { if (/logo/i.test((node.getAttribute('class') || '') + ' ' + (node.id || ''))) return true; } return false; };
// A logo is a picture (an image, an SVG, a background or a mask) in an element whose class or id says logo, outside the footer.
const logoCandidates = () => Array.from(document.querySelectorAll('body *')).filter((el) => !inFooter(el) && pictureLike(el) && logoish(el) && !(el.parentElement && el.parentElement.closest('svg')));
// Seen: at least 12 by 12 px, at least half of it inside the window, at least half opaque, and at its centre nothing opaque on top of it.
const visibleLogo = (el) => {
  if (!shown(el)) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width < 12 || rect.height < 12) return null;
  const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right), top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
  if (right <= left || bottom <= top) return null;
  if ((right - left) * (bottom - top) < 0.5 * rect.width * rect.height) return null;
  const opacity = opacityOf(el);
  if (opacity < 0.5) return null;
  // Layers above it that are see-through (under half opaque, or painting no background and no picture) do not hide it.
  let reached = false;
  for (const hit of document.elementsFromPoint((left + right) / 2, (top + bottom) / 2)) {
    if (hit === el || el.contains(hit) || hit.contains(el)) { reached = true; break; }
    if (opacityOf(hit) < 0.5) continue;
    const background = getComputedStyle(hit).backgroundColor;
    if ((background && background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent') || pictureLike(hit)) break;
  }
  if (!reached) return null;
  return { box: boxOf(rect), opacity: Math.round(opacity * 100) / 100 };
};
const textNodes = (el) => { const out = []; const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let node = walker.nextNode(); node; node = walker.nextNode()) { if (node.textContent.trim() && !node.parentElement.closest('svg') && shown(node.parentElement)) out.push(node); } return out; };
const canvas = document.createElement('canvas').getContext('2d');
// The text of an element as the eye sees it: its baseline, the middle of its capitals, its font size.
const textMetrics = (el) => {
  const nodes = textNodes(el);
  if (!nodes.length) return null;
  const range = document.createRange();
  range.setStartBefore(nodes[0]); range.setEndAfter(nodes[nodes.length - 1]);
  const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
  if (!rects.length) return null;
  const parent = nodes[0].parentElement;
  const style = getComputedStyle(parent);
  canvas.font = style.font || (style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily);
  const text = nodes.map((node) => node.textContent.trim()).join(' ');
  const shownText = style.textTransform === 'uppercase' ? text.toUpperCase() : style.textTransform === 'lowercase' ? text.toLowerCase() : text;
  const metrics = canvas.measureText(shownText);
  const first = rects[0];
  const baseline = first.top + metrics.fontBoundingBoxAscent + (first.height - metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2;
  // The middle of a capital: where the eye puts the middle of a line of menu text.
  const capMiddle = baseline - canvas.measureText('H').actualBoundingBoxAscent / 2;
  return { text, baseline: Math.round(baseline * 10) / 10, capMiddle: Math.round(capMiddle * 10) / 10, fontSize: parseFloat(style.fontSize), box: boxOf(first) };
};
const headerNav = () => Array.from(document.querySelectorAll('header nav, nav')).find((nav) => !inFooter(nav)) || null;
// The bar the menu sits in: the nearest ancestor of the menu that sticks or is fixed, else the nearest that is nearly as wide as the window.
const barOf = (nav) => {
  for (let node = nav.parentElement; node && node !== document.body; node = node.parentElement) { const position = getComputedStyle(node).position; if (position === 'sticky' || position === 'fixed') return node; }
  for (let node = nav.parentElement; node && node !== document.body; node = node.parentElement) { if (node.getBoundingClientRect().width >= 0.9 * innerWidth) return node; }
  return nav;
};
const onScreen = (el) => { if (!shown(el)) return false; const rect = el.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight && opacityOf(el) > 0.1; };
// Top-level entries: links of the menu that are not inside a list of sub-entries, and not the language picker.
const menuEntries = (nav) => Array.from(nav.querySelectorAll('a[href]')).filter((link) => !link.hasAttribute('hreflang') && !link.closest('[class*="lang"]') && !link.closest('ul ul, nav ul ul, .submenu, [class*="submenu"], [class*="dropdown"]') && onScreen(link));
`

export type LogoSample = { scrollY: number; logos: Box[] }

/** The logos a reader sees at each scroll position, from the top of the page. */
export async function logoAtScroll(root: string, urlPath: string, view: View, positions: number[]): Promise<LogoSample[]> {
  return withPage(root, urlPath, view, async (page) => {
    const samples: LogoSample[] = []
    for (const y of positions) {
      await scrollTo(page, y)
      const result = (await page.evaluate(`(() => { ${HELPERS}
        return { scrollY: Math.round(scrollY), logos: logoCandidates().map(visibleLogo).filter(Boolean).map((item) => item.box) };
      })()`)) as LogoSample
      samples.push(result)
    }
    return samples
  })
}

export type LogoLink = { scrollY: number; visible: number; links: string[] }

/** For each visible logo, where a click on its middle leads (the href of the link it lands in, or '' for none). */
export async function logoLinks(root: string, urlPath: string, view: View, positions: number[]): Promise<LogoLink[]> {
  return withPage(root, urlPath, view, async (page) => {
    const out: LogoLink[] = []
    for (const y of positions) {
      await scrollTo(page, y)
      out.push(
        (await page.evaluate(`(() => { ${HELPERS}
          const seen = logoCandidates().map(visibleLogo).filter(Boolean);
          const links = seen.map((item) => {
            const x = item.box.x + item.box.width / 2, y = item.box.y + item.box.height / 2;
            const hit = document.elementFromPoint(x, y);
            const link = hit && hit.closest('a[href]');
            return link && getComputedStyle(hit).pointerEvents !== 'none' ? new URL(link.getAttribute('href'), location.href).pathname : '';
          });
          return { scrollY: Math.round(scrollY), visible: seen.length, links };
        })()`)) as LogoLink,
      )
    }
    return out
  })
}

export type TextBox = { text: string; baseline: number; capMiddle: number; fontSize: number; box: Box }
export type MenuLine = { bar: Box | null; entries: TextBox[]; picker: TextBox[] }

/**
 * The menu's top-level entries, the language picker and the bar they sit in, at a scroll position. On a phone the menu
 * is closed, so the entries are what the bar shows (the menu button).
 */
export async function menuLine(root: string, urlPath: string, view: View, scrollY: number): Promise<MenuLine> {
  return withPage(root, urlPath, view, async (page) => {
    await scrollTo(page, scrollY)
    return (await page.evaluate(`(() => { ${HELPERS}
      const nav = headerNav();
      if (!nav) return { bar: null, entries: [], picker: [] };
      const bar = barOf(nav);
      let items = menuEntries(nav);
      if (!items.length) items = Array.from(bar.querySelectorAll('label[for], button, [aria-controls], [aria-expanded]')).filter(onScreen);
      const entries = items.map(textMetrics).filter(Boolean);
      const lang = nav.querySelector('a[hreflang]') || bar.querySelector('a[hreflang]');
      let picker = [];
      if (lang) {
        let box = lang.parentElement;
        while (box && box !== nav && box.parentElement !== nav && !/lang/i.test(box.getAttribute('class') || '')) box = box.parentElement;
        const holder = box && box !== nav ? box : lang;
        picker = Array.from(holder.querySelectorAll('*')).concat([holder]).filter((el) => onScreen(el) && Array.from(el.childNodes).some((node) => node.nodeType === 3 && /[A-Za-z]/.test(node.textContent))).map(textMetrics).filter(Boolean).filter((item) => /[A-Za-z]/.test(item.text));
      }
      return { bar: boxOf(bar.getBoundingClientRect()), entries, picker };
    })()`)) as MenuLine
  })
}

export type HoverFrames = {
  found: boolean
  /** Distinct looks of the card's picture from the moment the pointer arrives, frame by frame, for 2.6 s. */
  frames: number
  /** The picture looks different once hovered. */
  changed: boolean
  /** The first frame that differs from rest already is the final look. */
  jumped: boolean
  /** Milliseconds from the first changed frame to the first frame that has the final look. */
  rampMs: number
  heightBefore: number
  heightAfter: number
}

/**
 * The first card's picture at rest and on every frame of 2.6 s of hovering, compared by its computed transform, scale,
 * size, position and crop. A zoom that jumps changes in one frame; one that animates passes through frames between.
 */
export async function hoverFrames(root: string, urlPath: string, view: View, selector: string): Promise<HoverFrames> {
  return withPage(root, urlPath, view, async (page) => {
    const none: HoverFrames = { found: false, frames: 0, changed: false, jumped: false, rampMs: 0, heightBefore: 0, heightAfter: 0 }
    const card = page.locator(selector).first()
    if ((await card.count()) === 0) return none
    await card.scrollIntoViewIfNeeded()
    await page.mouse.move(1, 1)
    await settle(page)
    const box = await card.boundingBox()
    if (!box) return none
    await page.evaluate(`(() => {
      const card = document.querySelectorAll(${JSON.stringify(selector)})[0];
      const picture = card.querySelector('img, picture, svg, [style*="background"]') || card;
      const look = () => { const style = getComputedStyle(picture); const rect = picture.getBoundingClientRect();
        return [style.transform, style.scale, style.translate, style.objectPosition, style.objectFit, style.backgroundSize, style.backgroundPosition, style.clipPath, style.filter,
          Math.round(rect.x * 10), Math.round(rect.y * 10), Math.round(rect.width * 10), Math.round(rect.height * 10)].join('|'); };
      window.__look = { rest: look(), frames: [] };
      const started = performance.now();
      const tick = (now) => { window.__look.frames.push([Math.round(now - started), look()]); if (now - started < 2600) requestAnimationFrame(tick); else window.__look.done = true; };
      requestAnimationFrame(tick);
      return true;
    })()`)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.waitForFunction('window.__look && window.__look.done', undefined, { timeout: 6000 })
    const look = (await page.evaluate('window.__look')) as { rest: string; frames: [number, string][] }
    const after = await card.boundingBox()
    return { ...judgeFrames(look.rest, look.frames), found: true, heightBefore: Math.round(box.height), heightAfter: Math.round(after?.height ?? 0) }
  })
}

/** What a sequence of looks says: how many differ, whether the change came in one frame, how long it took. */
export function judgeFrames(rest: string, frames: [number, string][]): Pick<HoverFrames, 'frames' | 'changed' | 'jumped' | 'rampMs'> {
  const final = frames.length ? frames[frames.length - 1][1] : rest
  const firstChange = frames.findIndex(([, look]) => look !== rest)
  if (firstChange === -1 || final === rest) return { frames: new Set(frames.map(([, look]) => look)).size, changed: false, jumped: false, rampMs: 0 }
  const firstFinal = frames.findIndex(([, look]) => look === final)
  return {
    frames: new Set(frames.slice(firstChange).map(([, look]) => look)).size,
    changed: true,
    jumped: firstFinal === firstChange,
    rampMs: frames[firstFinal][0] - frames[firstChange][0],
  }
}

export type BarColors = { bar: string; primary: string }

/** The background of the bar the menu sits in, and the value of --color-primary, at a scroll position. */
export async function barColors(root: string, urlPath: string, view: View, scrollY: number): Promise<BarColors> {
  return withPage(root, urlPath, view, async (page) => {
    await scrollTo(page, scrollY)
    return (await page.evaluate(`(() => { ${HELPERS}
      const nav = headerNav();
      const bar = nav ? barOf(nav) : null;
      return { bar: bar ? getComputedStyle(bar).backgroundColor : '', primary: getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim() };
    })()`)) as BarColors
  })
}

/** The colors the page uses (backgrounds, text, borders) as rgb() strings, with how many elements use each. */
export async function usedColors(root: string, urlPath: string, view: View): Promise<Record<string, number>> {
  return withPage(root, urlPath, view, async (page) =>
    (await page.evaluate(`(() => {
      const counts = {};
      for (const el of document.querySelectorAll('body, body *')) {
        const style = getComputedStyle(el);
        for (const value of [style.backgroundColor, style.color, style.borderTopColor, style.borderBottomColor]) {
          if (!value || value === 'rgba(0, 0, 0, 0)') continue;
          counts[value] = (counts[value] || 0) + 1;
        }
      }
      return counts;
    })()`)) as Record<string, number>,
  )
}
