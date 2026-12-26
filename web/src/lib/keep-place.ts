import { useEffect, type RefObject } from 'react'

/** How long the page has to stand still before room off the screen closes. */
const REST_MS = 200

/**
 * Keeps the card the person last pressed on where it is on screen, whatever appears, shrinks or disappears above it, so a
 * second press on the same spot stays on that card. It never has to tell a person's scroll from the page's:
 * - The card's place in the *document* changes with the layout only, never with a scroll. When it has changed, the page is
 *   scrolled by exactly that much, from wherever the person has scrolled to.
 * - While a card is held (`data-keeps-place` on the root) nothing else makes up for the layout: scroll anchoring is off
 *   (index.css; Safari has none, and nothing has any at the top of a page), the session notice leaves it to this, and the
 *   page keeps its height, so a shorter page cannot pull the scroll back.
 * What scrolling cannot make up becomes room above the list, or below the page. Cards are the list's `[data-place]`
 * elements. A press outside the list (Run matching, a filter) or a new window width lets go.
 *
 * A decided card (`data-decided`) is as tall as it was while it was open, which leaves it mostly empty. That room closes
 * once the card is wholly off the screen and the page has come to rest with no finger on it. Nothing on the screen moves:
 * what is above the screen is made up for with the scroll, what is below it cannot be seen. A column beside the list
 * (`data-beside-list`) would move with that scroll, so while it is on the screen the cards above keep their room.
 */
export function useKeepPlace(list: RefObject<HTMLElement | null>, scope: string) {
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const root = document.documentElement
    const body = document.body
    let card: Element | null = null
    let box: HTMLElement | null = null
    // Where the card is in the document when nothing is left to make up for.
    let place = 0
    let pad = 0
    let width = window.innerWidth
    const now = (el: Element) => el.getBoundingClientRect().top + window.scrollY
    const setPad = (px: number) => {
      pad = px
      box!.style.paddingTop = px + 'px'
    }
    /** Scrolls by `px` and says what is missing from it. */
    const scroll = (px: number) => {
      const from = window.scrollY
      window.scrollBy({ top: px, behavior: 'instant' })
      return px - (window.scrollY - from)
    }
    const settle = () => {
      if (!card?.isConnected) return
      let off = now(card) - place
      if (Math.abs(off) >= 1) {
        if (off > 0 && pad > 0) {
          const less = Math.min(pad, off)
          setPad(pad - less)
          off -= less
        }
        let missing = scroll(off)
        if (missing >= 1) {
          // A short page has nothing to scroll to yet.
          body.style.minHeight = Math.ceil(window.scrollY + window.innerHeight + missing) + 'px'
          missing = scroll(missing)
        } else if (missing <= -1) {
          setPad(pad - missing)
          missing = 0
        }
        place = now(card) - missing
      }
      const height = root.scrollHeight + 'px'
      if (root.scrollHeight > window.innerHeight && body.style.minHeight !== height) body.style.minHeight = height
    }
    // At once when the page changes itself: a busy browser can take several frames to report a size, and a press in between
    // would meet the moved cards. The sizes are for the rest (a font, text that wraps).
    const changes = new MutationObserver(settle)
    const letGo = () => {
      card = null
      changes.disconnect()
      delete root.dataset.keepsPlace
    }
    const observer = new ResizeObserver(settle)
    const closeRoom = () => {
      const el = list.current
      if (!el) return
      settle()
      const from = el.getBoundingClientRect()
      const besideInView = [...document.querySelectorAll('[data-beside-list]')].some((x) => {
        const r = x.getBoundingClientRect()
        return r.left >= from.right && r.bottom > 0 && r.top < window.innerHeight
      })
      const held = 'keepsPlace' in root.dataset
      // Neither the browser nor `settle` makes up for this: it is made up for here.
      root.dataset.keepsPlace = ''
      for (const at of el.querySelectorAll<HTMLElement>('[data-place]')) {
        if (!at.querySelector('[data-decided]')) continue
        const { top, bottom } = at.getBoundingClientRect()
        const above = bottom <= 0
        if (above ? besideInView : top < window.innerHeight) continue
        const height = at.offsetHeight
        // Read before: near the end of the page the browser pulls the scroll back by itself as the page gets shorter.
        const y = window.scrollY
        // The block holds its new height from here on (HeldHeight).
        at.style.minHeight = ''
        const less = height - at.offsetHeight
        if (less < 1) continue
        // Down to the height the page has without that room, never so short that it pulls the scroll back.
        if (body.style.minHeight) body.style.minHeight = Math.max(parseFloat(body.style.minHeight) - less, y - (above ? less : 0) + window.innerHeight) + 'px'
        if (above) window.scrollTo({ top: y - less, behavior: 'instant' })
        if (card && at !== card && at.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING) place -= less
      }
      if (!held) requestAnimationFrame(() => { if (!card) delete root.dataset.keepsPlace })
    }
    let rest: ReturnType<typeof setTimeout> | undefined
    let touching = false
    const atRest = () => {
      clearTimeout(rest)
      if (!touching) rest = setTimeout(closeRoom, REST_MS)
    }
    const touched = (e: TouchEvent) => {
      touching = e.touches.length > 0
      atRest()
    }
    const touches = ['touchstart', 'touchend', 'touchcancel'] as const
    for (const type of touches) document.addEventListener(type, touched, { capture: true, passive: true })
    window.addEventListener('scroll', atRest, { passive: true })
    const press = (e: Event) => {
      // A key with nothing focused (the pressed button went away) says nothing about where the person is.
      if (e.type === 'keydown' && e.target === body) return
      // What moved in this same frame is made up for first, so it is never taken for the card's place.
      settle()
      const el = list.current
      card = el && e.target instanceof Element && el.contains(e.target) ? e.target.closest('[data-place]') : null
      if (!card) return letGo()
      root.dataset.keepsPlace = ''
      changes.observe(body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] })
      place = now(card)
      if (el !== box) {
        box = el
        observer.disconnect()
        // The page keeps its height, so a change above the list shows in the blocks around the list, not in the body.
        for (let at = el; at && at !== body; at = at.parentElement) observer.observe(at)
      }
      settle()
    }
    // Everything is laid out again in a new width: neither the height that was kept nor the room left above the list is
    // the right one any more.
    const resized = () => {
      if (window.innerWidth === width) return
      width = window.innerWidth
      letGo()
      body.style.minHeight = ''
      pad = 0
      if (box) box.style.paddingTop = ''
    }
    const presses = ['pointerdown', 'keydown', 'focusin'] as const
    for (const type of presses) document.addEventListener(type, press, true)
    window.addEventListener('resize', resized)
    return () => {
      clearTimeout(rest)
      for (const type of touches) document.removeEventListener(type, touched, true)
      window.removeEventListener('scroll', atRest)
      observer.disconnect()
      for (const type of presses) document.removeEventListener(type, press, true)
      window.removeEventListener('resize', resized)
      letGo()
      body.style.minHeight = ''
      if (box) box.style.paddingTop = ''
    }
  }, [list, scope])
}
