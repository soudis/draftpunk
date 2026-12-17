/* draftpunk behavior: a header that shrinks on scroll. Switched on with data-behavior="shrink-header" on the header.
 * Once the page has scrolled past data-shrink-header-at pixels (default 80) the header gets data-shrunk="true", and the
 * site's own styles say what that looks like, for example header[data-shrunk] { padding-block: 0.5rem }. It comes
 * back a little before that point, so it does not flicker. Without this script the header keeps its full size. */
(() => {
  'use strict'
  const NAME = 'shrink-header'

  const setUp = (header) => {
    if (header.dataset.shrinkHeaderReady) return
    header.dataset.shrinkHeaderReady = 'true'
    const at = Number.parseFloat(header.getAttribute('data-shrink-header-at') || '80')
    const back = Math.max(0, at - 24)
    let waiting = false
    const update = () => {
      waiting = false
      const y = window.scrollY
      const shrunk = header.dataset.shrunk === 'true'
      if (!shrunk && y > at) header.dataset.shrunk = 'true'
      else if (shrunk && y < back) delete header.dataset.shrunk
    }
    window.addEventListener(
      'scroll',
      () => {
        if (waiting) return
        waiting = true
        window.requestAnimationFrame(update)
      },
      { passive: true },
    )
    update()
  }

  const start = () => {
    for (const header of document.querySelectorAll(`[data-behavior~="${NAME}"]`)) setUp(header)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()
