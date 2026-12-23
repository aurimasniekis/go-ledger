import { useEffect, type RefObject } from 'react'

/**
 * Keeps the card the person last pressed on where it is on screen, whatever appears, shrinks or disappears above it, so a
 * second press on the same spot stays on that card. Browsers do this once the page is scrolled (scroll anchoring), but not
 * at its top, not in every browser, and not for a block that shrinks where there is nothing left to scroll back. Here the
 * page is scrolled by the difference; what scrolling cannot make up becomes room above the list or below the page.
 * Cards are the list's `[data-place]` elements. A press outside the list (Run matching, a filter) lets go.
 */
export function useKeepPlace(list: RefObject<HTMLElement | null>, scope: string) {
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    let anchor: Element | null = null
    // `top` is where the card was with the page scrolled to `at`.
    let top = 0
    let at = 0
    let pad = 0
    let page: HTMLElement | null = null
    let box: HTMLElement | null = null
    const record = () => {
      if (!anchor?.isConnected) return
      top = anchor.getBoundingClientRect().top
      at = window.scrollY
    }
    // A scroll made here (or by the browser, and already answered) is reported a frame later. By then something else may
    // have moved the card, so only a scroll away from `at` says where the card now belongs.
    const scrolled = () => {
      if (window.scrollY !== at) record()
    }
    const restore = () => {
      if (!anchor?.isConnected || !box || !page) return
      let off = anchor.getBoundingClientRect().top - top
      if (Math.abs(off) < 1) {
        at = window.scrollY
        return
      }
      if (off > 0 && pad > 0) {
        const less = Math.min(pad, off)
        pad -= less
        box.style.paddingTop = pad + 'px'
        off -= less
      }
      window.scrollBy(0, off)
      off = anchor.getBoundingClientRect().top - top
      if (off >= 1) {
        // A short page has nothing to scroll to yet.
        page.style.minHeight = Math.ceil(window.innerHeight - page.getBoundingClientRect().top + off) + 'px'
        window.scrollBy(0, off)
      } else if (off <= -1) {
        pad -= off
        box.style.paddingTop = pad + 'px'
      }
      record()
    }
    const observer = new ResizeObserver(restore)
    observer.observe(document.body)
    const press = (e: Event) => {
      const el = list.current
      // A key with nothing focused (the pressed button went away) says nothing about where the person is.
      if (e.type === 'keydown' && e.target === document.body) return
      if (!el || !(e.target instanceof Element) || !el.contains(e.target)) {
        anchor = null
        return
      }
      box = el
      const section = el.closest('section')
      if (section && section !== page) {
        page = section
        observer.observe(section)
      }
      anchor = e.target.closest('[data-place]')
      record()
    }
    const presses = ['pointerdown', 'keydown', 'focusin'] as const
    for (const type of presses) document.addEventListener(type, press, true)
    window.addEventListener('scroll', scrolled, { capture: true, passive: true })
    window.addEventListener('resize', record)
    return () => {
      observer.disconnect()
      for (const type of presses) document.removeEventListener(type, press, true)
      window.removeEventListener('scroll', scrolled, { capture: true })
      window.removeEventListener('resize', record)
      if (box) box.style.paddingTop = ''
      if (page) page.style.minHeight = ''
    }
  }, [list, scope])
}
