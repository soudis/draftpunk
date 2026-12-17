/* draftpunk behavior: reveal on scroll. Switched on with data-behavior="reveal" on each element that should fade in
 * when it scrolls into view. data-reveal-delay="150" waits that many milliseconds, which staggers a row of cards.
 * Nothing is hidden when the visitor asks for reduced motion, when this script does not run, or when the element is
 * already in view as the page opens. */
(() => {
  'use strict'
  const NAME = 'reveal'
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')

  const start = () => {
    if (reduced.matches || typeof IntersectionObserver !== 'function') return
    const elements = [...document.querySelectorAll(`[data-behavior~="${NAME}"]`)].filter((element) => !element.dataset.reveal)
    const seen = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          seen.unobserve(entry.target)
          entry.target.dataset.reveal = 'shown'
        }
      },
      { rootMargin: '0px 0px -10% 0px' },
    )
    for (const element of elements) {
      const box = element.getBoundingClientRect()
      if (box.top < window.innerHeight && box.bottom > 0) continue
      const delay = Number.parseFloat(element.getAttribute('data-reveal-delay') || '0')
      if (delay > 0) element.style.setProperty('--reveal-delay', `${delay}ms`)
      element.dataset.reveal = 'hidden'
      seen.observe(element)
    }
    // A visitor who turns on reduced motion while reading sees everything at once.
    reduced.addEventListener('change', () => {
      if (!reduced.matches) return
      seen.disconnect()
      for (const element of document.querySelectorAll('[data-reveal="hidden"]')) element.dataset.reveal = 'shown'
    })
    window.addEventListener('beforeprint', () => {
      for (const element of document.querySelectorAll('[data-reveal="hidden"]')) element.dataset.reveal = 'shown'
    })
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()
