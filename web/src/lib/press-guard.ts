// A notification with an action can go while a press is already on its way to it: by its timer, or because a first
// press closed it. That press would reach whatever stood behind, which can be a button that decides something. So for a
// moment a press on the spot does nothing. Nothing is laid over the page: scrolling, the keyboard and a screen reader
// (a click without a press) work as before, and so does a press anywhere else.

/** How long the spot stays dead. */
export const PRESS_GUARD_MS = 1000

const PRESS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'auxclick', 'dblclick'] as const

/**
 * The press that is down now. A finger can be on a notification's button when its time runs out, and the browser then
 * gives the click to whatever is behind: a guard has to know of a press that began before it did.
 */
let down: { id: number; x: number; y: number } | null = null
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', (e) => { down = { id: e.pointerId, x: e.clientX, y: e.clientY } }, true)
  const up = (e: PointerEvent) => {
    if (down?.id === e.pointerId) down = null
  }
  window.addEventListener('pointerup', up, true)
  window.addEventListener('pointercancel', up, true)
}

/**
 * Guards `box` (viewport coordinates); returns how to stop at once. A notification's Dismiss stays pressable, and so
 * does a notification that was not there yet: it answers something done since, and its Undo is what the press is for.
 */
export function guardSpot(box: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>, ms = PRESS_GUARD_MS): () => void {
  if (box.right <= box.left || box.bottom <= box.top) return () => {}
  const inBox = (x: number, y: number) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
  /**
   * The press under way is on the spot: all of it is swallowed, however late its click comes. One already down when the
   * notification goes counts, whatever it began on there.
   */
  let dead = !!down && inBox(down.x, down.y)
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
      dead = inBox(p.clientX, p.clientY) && !exempt(p.target)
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
