/* draftpunk behavior: slideshow. Switched on with data-behavior="slideshow" on an element whose children are the
 * slides, such as a <ul> of pictures. It shows one slide at a time with buttons to step back and forward, the arrow keys
 * when it has focus, and with data-slideshow-interval="6" it moves on by itself every six seconds, pausing while the
 * pointer or the focus is on it, and never when the visitor asks for reduced motion.
 * Without this script every slide is shown as the template lays them out. */
(() => {
  'use strict'
  const NAME = 'slideshow'
  const words = {
    de: { previous: 'Zurück', next: 'Weiter', slideshow: 'Bilderfolge', of: 'von' },
    en: { previous: 'Previous', next: 'Next', slideshow: 'Slideshow', of: 'of' },
  }
  const lang = (document.documentElement.lang || 'en').slice(0, 2).toLowerCase()
  const fallback = words[lang] || words.en
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')

  const button = (className, label, path) => {
    const element = document.createElement('button')
    element.type = 'button'
    element.className = className
    element.setAttribute('aria-label', label)
    element.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    return element
  }

  const setUp = (list) => {
    if (list.dataset.slideshowReady) return
    const slides = [...list.children]
    if (slides.length < 2) return
    list.dataset.slideshowReady = 'true'
    const option = (key) => list.getAttribute(`data-slideshow-${key}-label`) || fallback[key]
    const seconds = Number.parseFloat(list.getAttribute('data-slideshow-interval') || '0')
    const loop = list.getAttribute('data-slideshow-loop') !== 'false'

    const frame = document.createElement('div')
    frame.className = 'behavior-slideshow'
    frame.setAttribute('role', 'region')
    frame.setAttribute('aria-roledescription', 'carousel')
    frame.setAttribute('aria-label', list.getAttribute('aria-label') || option('slideshow'))
    list.before(frame)
    frame.append(list)
    const controls = document.createElement('div')
    controls.className = 'behavior-slideshow-controls'
    const previous = button('behavior-slideshow-previous', option('previous'), 'M15 5l-7 7 7 7')
    const next = button('behavior-slideshow-next', option('next'), 'M9 5l7 7-7 7')
    const status = document.createElement('p')
    status.className = 'behavior-slideshow-status'
    status.setAttribute('aria-live', 'polite')
    controls.append(previous, status, next)
    frame.append(controls)
    if (!list.hasAttribute('tabindex')) list.tabIndex = 0

    let current = 0
    const show = (index, moved) => {
      const last = slides.length - 1
      current = loop ? (index + slides.length) % slides.length : Math.min(Math.max(index, 0), last)
      slides.forEach((slide, at) => {
        const on = at === current
        slide.hidden = !on
        slide.setAttribute('aria-roledescription', 'slide')
        slide.setAttribute('aria-label', `${at + 1} ${option('of')} ${slides.length}`)
        if (on && moved) {
          slide.classList.remove('behavior-slideshow-in')
          void slide.offsetWidth
          slide.classList.add('behavior-slideshow-in')
        }
      })
      status.textContent = `${current + 1} / ${slides.length}`
      previous.disabled = !loop && current === 0
      next.disabled = !loop && current === last
      list.dataset.slideshowCurrent = String(current + 1)
    }

    let timer = 0
    let paused = false
    const stop = () => {
      window.clearInterval(timer)
      timer = 0
    }
    const run = () => {
      stop()
      if (seconds > 0 && !paused && !reduced.matches && !document.hidden) timer = window.setInterval(() => show(current + 1, true), seconds * 1000)
    }
    const pause = (on) => {
      paused = on
      run()
    }

    previous.addEventListener('click', () => {
      show(current - 1, true)
      run()
    })
    next.addEventListener('click', () => {
      show(current + 1, true)
      run()
    })
    list.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        show(current - 1, true)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        show(current + 1, true)
      }
    })
    frame.addEventListener('pointerenter', () => pause(true))
    frame.addEventListener('pointerleave', () => pause(frame.contains(document.activeElement)))
    frame.addEventListener('focusin', () => pause(true))
    frame.addEventListener('focusout', (event) => pause(frame.contains(event.relatedTarget) || frame.matches(':hover')))
    document.addEventListener('visibilitychange', run)
    reduced.addEventListener('change', run)
    show(0, false)
    run()
  }

  const start = () => {
    for (const list of document.querySelectorAll(`[data-behavior~="${NAME}"]`)) setUp(list)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()
