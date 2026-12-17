// The readable text of a public page, as markdown with picture and link addresses, read from the rendered page.
// Scripts have run, so text that a script adds or decodes (an email address, a lazy picture) is in it.

/** Something a page shows in a frame (a video, a map, a booking calendar): it has no text to take, so a link stands in its place. */
export type Embed = { url: string; title: string; host: string }

export type RawText = {
  title: string
  markdown: string
  headings: string[]
  empty?: boolean
  /** The frames of the page, each written into the text as a link. */
  embeds?: Embed[]
  /** For a picture taken at a larger size than the page showed: the address the page showed, to use when the larger one cannot be saved. */
  fallbacks?: Record<string, string>
}

// Runs inside the page. A string, so a build step cannot rewrite it; String.raw keeps its backslashes as they are.
export const TEXT_SOURCE = String.raw`(() => {
  if (!document.body) return { empty: true, title: '', markdown: '', headings: [], embeds: [], fallbacks: {} }
  const SKIP = 'script, style, noscript, template, svg, iframe, canvas, nav, header, footer, aside, form, select, [role=navigation], [role=banner], [role=contentinfo], [role=search], [aria-hidden=true], [hidden]'
  const CHROME = 'nav, header, footer, aside, [role=navigation], [role=banner], [role=contentinfo], [role=complementary]'
  const BLOCKS = 'p, h1, h2, h3, h4, h5, h6, ul, ol, table, blockquote, img, iframe'
  const MAX_WIDTH = 2048
  const shown = (el) => {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    return cs.display !== 'none' && cs.visibility !== 'hidden' && (r.width > 0 || r.height > 0 || el.tagName === 'BR')
  }
  const abs = (value) => { try { return new URL(value, document.baseURI).href } catch { return '' } }
  const escape = (text) => text.replace(/([\\*_])/g, '\\$1')
  const pick = () => {
    const named = document.querySelector('main, [role=main], article')
    if (named && named.innerText.trim().length > 40) return named
    let best = document.body, score = 0
    for (const el of document.body.querySelectorAll('div, section')) {
      if (el.matches(SKIP) || el.closest('nav, header, footer, aside')) continue
      const own = [...el.children].filter((c) => /^(P|H[1-6]|UL|OL|BLOCKQUOTE|TABLE|FIGURE)$/.test(c.tagName)).reduce((n, c) => n + c.innerText.length, 0)
      if (own > score) { score = own; best = el }
    }
    if (best === document.body) return best
    // A page builder (Elementor, Divi) puts a page's sections side by side with no main around them, so the block
    // with the most text is one section of several. Its parents are taken up to the one beside the header, menu,
    // sidebar or footer; a parent whose other words are mostly links (a menu that is not marked as one) is not.
    let node = best
    while (node.parentElement && node.parentElement !== document.body) {
      const parent = node.parentElement
      if ([...parent.querySelectorAll(CHROME)].some((el) => !node.contains(el))) break
      const extra = (parent.innerText || '').length - (node.innerText || '').length
      const links = [...parent.querySelectorAll('a')].filter((a) => !node.contains(a)).reduce((n, a) => n + (a.innerText || '').length, 0)
      if (extra > 200 && links > extra * 0.6) break
      node = parent
    }
    return node
  }
  const embeds = []
  const fallbacks = {}
  // A frame (a video, a map, a booking calendar) has no text to take: a link to it stands in its place.
  const frame = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 100 || r.height < 50 || getComputedStyle(el).visibility === 'hidden') return ''
    let url = abs(el.getAttribute('src') || el.getAttribute('data-src') || el.getAttribute('data-lazy-src') || '')
    if (!/^https?:/i.test(url)) return ''
    try {
      const u = new URL(url)
      const youtube = /(^|\.)youtube(-nocookie)?\.com$/.test(u.hostname) && /^\/embed\/([\w-]+)/.exec(u.pathname)
      if (youtube) url = 'https://www.youtube.com/watch?v=' + youtube[1]
      const vimeo = u.hostname === 'player.vimeo.com' && /^\/video\/(\d+)/.exec(u.pathname)
      if (vimeo) url = 'https://vimeo.com/' + vimeo[1]
      const host = new URL(url).hostname.replace(/^www\./, '')
      const title = (el.getAttribute('title') || '').replace(/\s+/g, ' ').replace(/[\[\]]/g, '').trim()
      embeds.push({ url, title, host })
      return '[' + escape(title ? title + ' (' + host + ')' : host) + '](' + url + ')'
    } catch { return '' }
  }
  const picture = (img) => {
    const r = img.getBoundingClientRect()
    if (r.width < 40 || r.height < 40) return ''
    const seen = img.currentSrc || img.src
    if (!seen || seen.startsWith('data:')) return ''
    // The largest size the page offers up to about 2000 pixels wide: the upload behind it can be four times that.
    let chosen = '', width = 0
    for (const part of (img.getAttribute('srcset') || '').split(',')) {
      const bits = part.trim().split(/\s+/)
      const w = /^(\d+)w$/.exec(bits[1] || '')
      const url = bits[0] ? abs(bits[0]) : ''
      if (!w || !url || url.startsWith('data:')) continue
      if (Number(w[1]) <= MAX_WIDTH && Number(w[1]) > width) { chosen = url; width = Number(w[1]) }
    }
    if (!chosen) {
      // A gallery shows a small copy and links to the large picture, which is then the size the site offers.
      const link = img.closest('a')
      const href = link ? abs(link.getAttribute('href') || '') : ''
      if (href && /\.(jpe?g|png|webp|gif)(\?|$)/i.test(href) && (img.naturalWidth || r.width) < 800) chosen = href
    }
    if (!chosen) chosen = seen
    if (chosen !== seen) fallbacks[chosen] = seen
    return chosen
  }
  const piece = (child) => {
    if (child.nodeType === 3) return escape(child.textContent.replace(/\s+/g, ' '))
    if (child.nodeType !== 1) return ''
    const el = child
    if (el.tagName === 'IFRAME') return frame(el)
    if (el.matches(SKIP) || !shown(el)) return ''
    const tag = el.tagName
    if (tag === 'BR') return '\n'
    if (tag === 'IMG') { const src = picture(el); return src ? '![' + (el.alt || '').replace(/\]/g, '') + '](' + src + ')' : '' }
    const text = inline(el)
    if (!text.trim()) return ''
    if (tag === 'A') { const href = el.getAttribute('href') || ''; const url = /^(mailto:|tel:)/i.test(href) ? href : /^javascript:/i.test(href) || href.startsWith('#') ? '' : abs(href); return url ? '[' + text.trim() + '](' + url + ')' : text }
    if (tag === 'STRONG' || tag === 'B') return '**' + text.trim() + '** '
    if (tag === 'EM' || tag === 'I') return '*' + text.trim() + '* '
    return text
  }
  const inline = (node) => {
    let out = ''
    for (const child of node.childNodes) out += piece(child)
    return out
  }
  const blocks = []
  // Words that sit loose in a block, beside a picture or a list, are a paragraph of their own, not dropped.
  const walk = (el) => {
    let run = ''
    const flush = () => { const t = run.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim(); if (t) blocks.push(t); run = '' }
    for (const child of el.childNodes) {
      if (child.nodeType === 3) { run += piece(child); continue }
      if (child.nodeType !== 1) continue
      const tag = child.tagName
      if (tag === 'IFRAME') { const link = frame(child); if (link) { flush(); blocks.push(link) } continue }
      if (child.matches(SKIP) || !shown(child)) continue
      if (/^H[1-6]$/.test(tag)) { flush(); const t = inline(child).replace(/\s+/g, ' ').trim(); if (t) blocks.push('#'.repeat(Number(tag[1])) + ' ' + t); continue }
      if (tag === 'P' || tag === 'FIGCAPTION' || tag === 'SUMMARY') { flush(); const t = inline(child).replace(/[ \t]+/g, ' ').trim(); if (t) blocks.push(t); continue }
      if (tag === 'UL' || tag === 'OL') {
        flush()
        const items = [...child.children].filter((li) => li.tagName === 'LI' && shown(li)).map((li, i) => (tag === 'OL' ? i + 1 + '. ' : '- ') + inline(li).replace(/\s+/g, ' ').trim()).filter((l) => l.length > 3)
        if (items.length) blocks.push(items.join('\n'))
        continue
      }
      if (tag === 'BLOCKQUOTE') { flush(); const t = inline(child).replace(/\s+/g, ' ').trim(); if (t) blocks.push('> ' + t); continue }
      if (tag === 'HR') { flush(); blocks.push('---'); continue }
      if (tag === 'IMG') { const src = picture(child); if (src) { flush(); blocks.push('![' + (child.alt || '') + '](' + src + ')') } continue }
      if (tag === 'TABLE') {
        flush()
        const rows = [...child.querySelectorAll('tr')].map((tr) => '| ' + [...tr.children].map((c) => inline(c).replace(/\s+/g, ' ').trim()).join(' | ') + ' |')
        if (rows.length) blocks.push(rows.join('\n'))
        continue
      }
      if (child.querySelector(BLOCKS)) { flush(); walk(child); continue }
      if (tag === 'BR' || getComputedStyle(child).display.startsWith('inline')) { run += piece(child); continue }
      flush()
      const t = inline(child).replace(/[ \t]+/g, ' ').trim()
      if (t) blocks.push(t)
    }
    flush()
  }
  walk(pick())
  if (blocks.length === 0) walk(document.body)
  const markdown = blocks.join('\n\n').replace(/\n{3,}/g, '\n\n')
  return { title: document.title, markdown, headings: blocks.filter((b) => /^#{1,3} /.test(b)).slice(0, 20), embeds, fallbacks }
})()`

export function formatText(url: string, raw: RawText): string {
  if (raw.empty || !raw.markdown.trim()) throw new Error(`${url} shows no text to read. It may need a login, block automated readers, or be made of pictures.`)
  const embeds = raw.embeds ?? []
  const framed = embeds.length > 0 ? `\n\nShown in a frame, with no text to read (a link stands in its place): ${embeds.map((embed) => embed.url).join(', ')}` : ''
  return `URL: ${url}\nTitle: ${raw.title}\n\n${raw.markdown}${framed}`
}

// The day a page says it was published, as YYYY-MM-DD, or an empty string. Runs inside the page.
export const DATE_SOURCE = `(() => {
  const pick = (value) => { const m = /^(\\d{4}-\\d{2}-\\d{2})/.exec(String(value || '').trim()); return m ? m[1] : '' }
  const meta = document.querySelector('meta[property="article:published_time"], meta[itemprop="datePublished"], meta[name="date"], meta[name="dcterms.date"]')
  if (meta && pick(meta.content)) return pick(meta.content)
  const time = document.querySelector('time[datetime]')
  if (time && pick(time.getAttribute('datetime'))) return pick(time.getAttribute('datetime'))
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    const m = /"datePublished"\\s*:\\s*"(\\d{4}-\\d{2}-\\d{2})/.exec(script.textContent || '')
    if (m) return m[1]
  }
  return ''
})()`
