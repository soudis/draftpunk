/* draftpunk behavior: lightbox. Switched on with data-behavior="lightbox" on an element that holds pictures.
 * A link to a picture, a button that holds a picture, or an element with data-lightbox-src opens the picture large in
 * a dialog. Escape or the close button closes it, the arrow keys step through the pictures of the same element.
 * Without this script a link still opens its picture. */
(() => {
  'use strict'
  const NAME = 'lightbox'
  const PICTURE = /\.(?:jpe?g|png|webp|gif|avif|svg)(?:[?#].*)?$/i
  const words = {
    de: { close: 'Schließen', previous: 'Vorheriges Bild', next: 'Nächstes Bild', dialog: 'Bild' },
    en: { close: 'Close', previous: 'Previous picture', next: 'Next picture', dialog: 'Picture' },
  }
  const lang = (document.documentElement.lang || 'en').slice(0, 2).toLowerCase()
  const fallback = words[lang] || words.en

  // The largest picture an <img> offers: the widest entry of its srcset, else its src.
  const largest = (img) => {
    const set = img.getAttribute('srcset')
    if (!set) return img.currentSrc || img.src
    let best = { url: img.src, width: 0 }
    for (const part of set.split(',')) {
      const [url, size] = part.trim().split(/\s+/)
      const width = Number.parseFloat(size) || 0
      if (url && width >= best.width) best = { url, width }
    }
    return best.url
  }

  const sourceOf = (opener) => {
    if (opener.dataset.lightboxSrc) return opener.dataset.lightboxSrc
    if (opener.tagName === 'A') return opener.getAttribute('href')
    const img = opener.querySelector('img')
    return img ? largest(img) : ''
  }

  const captionOf = (opener) => {
    const figure = opener.closest('figure')
    const caption = figure?.querySelector('figcaption')
    if (caption?.textContent.trim()) return caption.textContent.trim()
    return opener.querySelector('img')?.getAttribute('alt') || ''
  }

  const openersIn = (root) => {
    const found = []
    const candidates = root.matches('a, button, [data-lightbox-src]') ? [root] : []
    candidates.push(...root.querySelectorAll('a[href], button, [data-lightbox-src]'))
    for (const element of candidates) {
      if (element.dataset.lightboxSrc) found.push(element)
      else if (element.tagName === 'A' && PICTURE.test(element.getAttribute('href') || '')) found.push(element)
      else if (element.tagName === 'BUTTON' && element.querySelector('img')) found.push(element)
    }
    return found
  }

  const button = (className, label, path) => {
    const element = document.createElement('button')
    element.type = 'button'
    element.className = className
    element.setAttribute('aria-label', label)
    element.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    return element
  }

  const setUp = (root) => {
    if (root.dataset.lightboxReady) return
    const openers = openersIn(root)
    if (openers.length === 0 || typeof HTMLDialogElement !== 'function') return
    root.dataset.lightboxReady = 'true'
    const option = (key) => root.getAttribute(`data-lightbox-${key}-label`) || fallback[key]

    const dialog = document.createElement('dialog')
    dialog.className = 'behavior-lightbox'
    dialog.setAttribute('aria-label', option('dialog'))
    const figure = document.createElement('figure')
    const img = document.createElement('img')
    img.alt = ''
    const caption = document.createElement('figcaption')
    figure.append(img, caption)
    const close = button('behavior-lightbox-close', option('close'), 'M6 6l12 12M18 6L6 18')
    const previous = button('behavior-lightbox-previous', option('previous'), 'M15 5l-7 7 7 7')
    const next = button('behavior-lightbox-next', option('next'), 'M9 5l7 7-7 7')
    dialog.append(figure, close)
    document.body.append(dialog)

    // Two openers of the same picture (the picture and its label, say) are one step.
    const pictures = []
    const step = openers.map((opener) => {
      const source = sourceOf(opener)
      let at = pictures.findIndex((picture) => picture.source === source)
      if (at === -1) at = pictures.push({ source, opener }) - 1
      else if (!pictures[at].opener.querySelector('img') && opener.querySelector('img')) pictures[at].opener = opener
      return at
    })

    let current = 0
    let returnTo = null
    const show = (index) => {
      current = (index + pictures.length) % pictures.length
      const opener = pictures[current].opener
      img.src = pictures[current].source
      img.alt = opener.querySelector('img')?.getAttribute('alt') || ''
      const text = captionOf(opener)
      caption.textContent = text
      caption.hidden = !text
    }
    const open = (index) => {
      returnTo = document.activeElement
      show(index)
      dialog.showModal()
      close.focus()
    }

    openers.forEach((opener, index) => {
      opener.addEventListener('click', (event) => {
        if (event.defaultPrevented || event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        open(step[index])
      })
    })
    close.addEventListener('click', () => dialog.close())
    previous.addEventListener('click', () => show(current - 1))
    next.addEventListener('click', () => show(current + 1))
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close()
    })
    dialog.addEventListener('keydown', (event) => {
      if (pictures.length < 2) return
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        show(current - 1)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        show(current + 1)
      }
    })
    if (pictures.length > 1) dialog.append(previous, next)
    dialog.addEventListener('close', () => {
      img.removeAttribute('src')
      if (typeof returnTo?.focus === 'function') returnTo.focus()
    })
  }

  const start = () => {
    for (const root of document.querySelectorAll(`[data-behavior~="${NAME}"]`)) setUp(root)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()
