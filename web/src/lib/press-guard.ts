// A notification with an action can go while a press is already on its way to it: by its timer, or because a first
// press closed it. That press would reach whatever stood behind, which can be a button that decides something. So for a
// moment a press on the spot does nothing. Nothing is laid over the page: scrolling, the keyboard and a screen reader
// (a click without a press) work as before, and so does a press anywhere else.

/** How long the spot stays dead. */
export const PRESS_GUARD_MS = 1000

const PRESS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'auxclick', 'dblclick'] as const

/**
 * Guards `box` (viewport coordinates); returns how to stop at once. A notification's Dismiss stays pressable, and so
 * does a notification that was not there yet: it answers something done since, and its Undo is what the press is for.
 */
export function guardSpot(box: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>, ms = PRESS_GUARD_MS): () => void {
  if (box.right <= box.left || box.bottom <= box.top) return () => {}
  /** The press under way began on the spot in time: all of it is swallowed, however late its click comes. */
  let dead = false
  let over = false
  const there = new Set(document.querySelectorAll('[data-toast]'))
  const exempt = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return false
    const toast = target.closest('[data-toast]')
    return !!toast && (!there.has(toast) || !!target.closest('[data-dismiss]'))
  }
  const on = (e: Event) => {
    const p = e as MouseEvent
    if (e.type === 'pointerdown') {
      if (over) return stop()
      dead = p.clientX >= box.left && p.clientX <= box.right && p.clientY >= box.top && p.clientY <= box.bottom && !exempt(p.target)
    }
    // Enter, Space and a screen reader's activation are clicks with no press count.
    if (!dead || (e.type === 'click' && p.detail === 0)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (over && e.type === 'click') stop()
  }
  const timer = setTimeout(() => {
    over = true
    if (!dead) stop()
  }, ms)
  function stop() {
    clearTimeout(timer)
    for (const type of PRESS) window.removeEventListener(type, on, true)
  }
  for (const type of PRESS) window.addEventListener(type, on, true)
  return stop
}
