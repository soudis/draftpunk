import assert from 'node:assert/strict'
import test from 'node:test'
import { behaviorScript } from '@schlor/generator'
import { chromium, type Browser, type Page } from 'playwright-core'

/*
 * The behaviors run in a real browser. They need BROWSER_PATH (a local Chrome or Chromium), as the editor's own
 * browser checks do, and are skipped without it.
 */
const executablePath = process.env.BROWSER_PATH?.trim()
const skip = executablePath ? false : 'BROWSER_PATH is not set'

let browser: Browser | undefined

async function open(body: string, behaviors: string[], options: { reducedMotion?: 'reduce' | 'no-preference'; lang?: string } = {}): Promise<Page> {
  browser ??= await chromium.launch({ executablePath, headless: true, args: process.env.BROWSER_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] })
  const context = await browser.newContext({ viewport: { width: 800, height: 600 }, reducedMotion: options.reducedMotion ?? 'no-preference' })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setContent(`<!doctype html><html lang="${options.lang ?? 'de'}"><head><meta charset="utf-8"></head><body>${body}</body></html>`)
  for (const name of behaviors) await page.addScriptTag({ content: behaviorScript(name) })
  ;(page as Page & { errors: string[] }).errors = errors
  return page
}

const errorsOf = (page: Page) => (page as Page & { errors: string[] }).errors

test.after(async () => {
  await browser?.close()
})

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='

test('the lightbox opens a picture with the keyboard, steps with the arrows, closes with Escape and gives the focus back', { skip }, async () => {
  const page = await open(
    `<ul data-behavior="lightbox" data-lightbox-close-label="Zu">
      <li><figure><a id="one" href="/media/hof.jpg"><img src="${PIXEL}" alt="Der Hof"></a><figcaption>Hof im Mai</figcaption></figure></li>
      <li><a id="two" href="/media/haus.webp?x=1"><img src="${PIXEL}" alt="Das Haus"></a><a href="/media/haus.webp?x=1">Das Haus, als Wort</a></li>
      <li><a id="other" href="/kontakt/">Kontakt</a></li>
      <li><button id="three" type="button"><img src="${PIXEL}" srcset="/media/_sizes/s-480.webp 480w, /media/_sizes/s-1600.webp 1600w" alt="Saal"></button></li>
    </ul>`,
    ['lightbox'],
  )
  await page.focus('#one')
  await page.keyboard.press('Enter')
  const dialog = page.locator('dialog.behavior-lightbox')
  assert.equal(await dialog.evaluate((element: HTMLDialogElement) => element.open), true)
  assert.match((await dialog.locator('img').getAttribute('src')) ?? '', /\/media\/hof\.jpg$/)
  assert.equal(await dialog.locator('figcaption').textContent(), 'Hof im Mai')
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Zu')
  await page.keyboard.press('ArrowRight')
  assert.match((await dialog.locator('img').getAttribute('src')) ?? '', /haus\.webp\?x=1$/)
  assert.equal(await dialog.locator('img').getAttribute('alt'), 'Das Haus')
  await page.keyboard.press('ArrowRight')
  assert.equal(await dialog.locator('img').getAttribute('src'), '/media/_sizes/s-1600.webp', 'a button opens the largest size of its picture, and a second link to the same picture is not a step of its own')
  await page.keyboard.press('ArrowRight')
  assert.match((await dialog.locator('img').getAttribute('src')) ?? '', /hof\.jpg$/, 'a link to a page is not a picture, and the steps go round')
  await page.keyboard.press('Escape')
  assert.equal(await dialog.evaluate((element: HTMLDialogElement) => element.open), false)
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'one')
  // The close button closes it too.
  await page.click('#three')
  await page.click('.behavior-lightbox-close')
  assert.equal(await dialog.evaluate((element: HTMLDialogElement) => element.open), false)
  assert.deepEqual(errorsOf(page), [])
})

test('the slideshow shows one slide, steps with its buttons and keys, moves on by itself, and not with reduced motion', { skip }, async () => {
  const body = '<ul data-behavior="slideshow" data-slideshow-interval="0.3"><li>Eins</li><li>Zwei</li><li>Drei</li></ul>'
  const page = await open(body, ['slideshow'])
  const shown = () => page.$$eval('[data-behavior] > li', (items) => items.filter((item) => !(item as HTMLElement).hidden).map((item) => item.textContent))
  assert.deepEqual(await shown(), ['Eins'])
  assert.equal(await page.locator('.behavior-slideshow-next').getAttribute('aria-label'), 'Weiter')
  await page.click('.behavior-slideshow-next')
  assert.deepEqual(await shown(), ['Zwei'])
  assert.equal(await page.locator('.behavior-slideshow-status').textContent(), '2 / 3')
  await page.focus('[data-behavior="slideshow"]')
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await shown(), ['Eins'])
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await shown(), ['Drei'], 'it goes round')
  // While the focus is on it, it waits; once the focus and the pointer leave, it moves on by itself.
  await page.waitForTimeout(500)
  assert.deepEqual(await shown(), ['Drei'])
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.mouse.move(790, 590)
  await page.waitForFunction(() => document.querySelector('[data-behavior]')?.getAttribute('data-slideshow-current') === '1', undefined, { timeout: 2000 })
  assert.deepEqual(errorsOf(page), [])

  const still = await open(body, ['slideshow'], { reducedMotion: 'reduce' })
  await still.waitForTimeout(800)
  assert.equal(await still.locator('[data-behavior]').getAttribute('data-slideshow-current'), '1', 'reduced motion: it stays where it is')
})

test('reveal hides only what is below the fold, shows it on scroll, and hides nothing with reduced motion', { skip }, async () => {
  const style = '<style>[data-behavior~="reveal"][data-reveal="hidden"] { opacity: 0 }</style>'
  const body = `${style}<p id="top" data-behavior="reveal">Oben</p><div style="height: 2000px"></div><p id="low" data-behavior="reveal" data-reveal-delay="100">Unten</p><div style="height: 400px"></div>`
  const page = await open(body, ['reveal'])
  assert.equal(await page.locator('#top').getAttribute('data-reveal'), null, 'in view as the page opens: never hidden')
  assert.equal(await page.locator('#low').getAttribute('data-reveal'), 'hidden')
  assert.equal(await page.locator('#low').evaluate((element) => element.style.getPropertyValue('--reveal-delay')), '100ms')
  await page.locator('#low').scrollIntoViewIfNeeded()
  await page.waitForFunction(() => document.querySelector('#low')?.getAttribute('data-reveal') === 'shown', undefined, { timeout: 2000 })

  const still = await open(body, ['reveal'], { reducedMotion: 'reduce' })
  assert.equal(await still.locator('#low').getAttribute('data-reveal'), null)
  assert.equal(await still.locator('#low').evaluate((element) => getComputedStyle(element).opacity), '1')
  assert.deepEqual([...errorsOf(page), ...errorsOf(still)], [])
})

test('the header is marked shrunk once the page has scrolled, and not before', { skip }, async () => {
  const page = await open('<header data-behavior="shrink-header" data-shrink-header-at="120">Kopf</header><div style="height: 3000px"></div>', ['shrink-header'])
  const shrunk = () => page.locator('header').getAttribute('data-shrunk')
  assert.equal(await shrunk(), null)
  await page.evaluate(() => window.scrollTo(0, 100))
  await page.waitForTimeout(100)
  assert.equal(await shrunk(), null)
  await page.evaluate(() => window.scrollTo(0, 400))
  await page.waitForFunction(() => document.querySelector('header')?.dataset.shrunk === 'true', undefined, { timeout: 2000 })
  await page.evaluate(() => window.scrollTo(0, 110))
  await page.waitForTimeout(100)
  assert.equal(await shrunk(), 'true', 'it comes back only a little before the point, so it does not flicker')
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForFunction(() => !document.querySelector('header')?.dataset.shrunk, undefined, { timeout: 2000 })
  assert.deepEqual(errorsOf(page), [])
})
