import { useCallback, useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

// The tab bar's press-and-hold label viewer (C-UI-TS-1 follow-up, decision C-UI-TS-4, docs/design-system.md): the bar
// keeps its 11 px labels, and holding a tab (touch or pen) or keeping keyboard focus on it shows that tab's icon and
// label at the user's text size in a card above the bar, as the iOS Large Content Viewer does. It is a visual aid only:
// aria-hidden, no pointer events, never focused; the tabs' accessible names do not change.

/** How long a touch or pen press is held before the viewer shows. */
export const HOLD_MS = 500
/** How long a tab keeps keyboard focus (:focus-visible) before the viewer shows. */
export const FOCUS_MS = 600
/** Moving further than this before the hold time ends is a swipe or a scroll, not a hold. */
export const SLOP_PX = 10
/** The synthetic click a released hold may produce is swallowed until the next press, or for at most this long. */
const SWALLOW_MS = 1000

/** D1: the viewer is on only while the text size is above 100 % (the root font size above 16 px). */
export function textEnlarged(): boolean {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) > 16
}

export type ViewerShown = { key: string; via: 'touch' | 'key' } | null

type Press = { id: number; x: number; y: number; timer: number | undefined; held: boolean; nav: HTMLElement }

const tabOf = (el: EventTarget | Element | null): HTMLElement | null =>
  el instanceof Element ? el.closest<HTMLElement>('[data-tab]') : null

/** The tab under a point, if it is one of this bar's. */
function tabAt(nav: HTMLElement, x: number, y: number): HTMLElement | null {
  const t = tabOf(document.elementFromPoint(x, y))
  return t && nav.contains(t) ? t : null
}

/**
 * The viewer's state and the handlers for the bar's nav element. Each tab carries data-tab with its key.
 * - Touch and pen (D4: not mouse): a press held for HOLD_MS without moving SLOP_PX shows the viewer; sliding swaps it to
 *   the tab under the finger; releasing over a tab activates that tab once (D2: the hook clicks it and swallows the
 *   synthetic click that may follow); releasing elsewhere, or a cancelled pointer, does nothing.
 * - Keyboard (D3): FOCUS_MS of :focus-visible on a tab shows it; moving focus to another tab swaps it at once; leaving
 *   the bar or Escape hides it.
 * - D1: all of it only while textEnlarged() (read at each press and focus); `enabled` follows it for the bar's styles.
 */
export function useTabLabelViewer(isEnabled: () => boolean = textEnlarged) {
  const [shown, setShown] = useState<ViewerShown>(null)
  const [enabled, setEnabled] = useState(isEnabled)
  const press = useRef<Press | null>(null)
  const focusTimer = useRef<number | undefined>(undefined)
  const swallowUntil = useRef(0)

  const endPress = useCallback(() => {
    if (press.current) window.clearTimeout(press.current.timer)
    press.current = null
  }, [])

  const check = useCallback(() => {
    const on = isEnabled()
    setEnabled(on)
    return on
  }, [isEnabled])

  // The text size can change while the page is open (browser settings, zoom of the text only): a 1rem probe tells.
  const probe = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = probe.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (!check()) {
        endPress()
        window.clearTimeout(focusTimer.current)
        setShown(null)
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [check, endPress])

  // D2: the click a browser may send after a released hold must not activate the tab a second time (or land on the More
  // sheet that the release just opened). Swallowed once, before the next press starts.
  useEffect(() => {
    const onClick = (e: globalThis.MouseEvent) => {
      if (swallowUntil.current === 0) return
      const live = performance.now() < swallowUntil.current
      swallowUntil.current = 0
      if (!live) return
      e.preventDefault()
      e.stopPropagation()
    }
    const onDown = () => {
      swallowUntil.current = 0
    }
    window.addEventListener('click', onClick, true)
    window.addEventListener('pointerdown', onDown, true)
    return () => {
      window.removeEventListener('click', onClick, true)
      window.removeEventListener('pointerdown', onDown, true)
      window.clearTimeout(focusTimer.current)
      if (press.current) window.clearTimeout(press.current.timer)
    }
  }, [])

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return
    const tab = tabOf(e.target)
    // A new press replaces a held one (a second finger): its card goes too, or neither release would close it.
    if (press.current?.held) setShown(null)
    endPress()
    if (!tab || !check()) return
    const p: Press = { id: e.pointerId, x: e.clientX, y: e.clientY, timer: undefined, held: false, nav: e.currentTarget }
    p.timer = window.setTimeout(() => {
      p.held = true
      window.clearTimeout(focusTimer.current)
      setShown({ key: tab.dataset.tab!, via: 'touch' })
    }, HOLD_MS)
    press.current = p
  }

  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const p = press.current
    if (!p || p.id !== e.pointerId) return
    if (!p.held) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP_PX) endPress()
      return
    }
    const t = tabAt(p.nav, e.clientX, e.clientY)
    const key = t?.dataset.tab
    setShown((s) => (key ? (s?.key === key && s.via === 'touch' ? s : { key, via: 'touch' }) : null))
  }

  const onPointerUp = (e: PointerEvent<HTMLElement>) => {
    const p = press.current
    if (!p || p.id !== e.pointerId) return
    endPress()
    if (!p.held) return // a tap: the browser's own click does the rest
    setShown(null)
    const t = tabAt(p.nav, e.clientX, e.clientY)
    if (t) t.click()
    swallowUntil.current = performance.now() + SWALLOW_MS
  }

  const onPointerCancel = (e: PointerEvent<HTMLElement>) => {
    const p = press.current
    if (!p || p.id !== e.pointerId) return
    endPress()
    if (p.held) setShown(null)
  }

  // The native long-press menu (and iOS's link preview) would cover the viewer: off for a touch or pen press on a tab
  // while the viewer is enabled. A mouse's right click and the 100 % text size keep it.
  const onContextMenu = (e: MouseEvent<HTMLElement>) => {
    if (press.current && tabOf(e.target)) e.preventDefault()
  }

  const onFocus = (e: FocusEvent<HTMLElement>) => {
    const tab = tabOf(e.target)
    window.clearTimeout(focusTimer.current)
    if (!tab || !check() || !matchesFocusVisible(tab)) return
    const key = tab.dataset.tab!
    if (shown?.via === 'key') {
      setShown({ key, via: 'key' })
      return
    }
    focusTimer.current = window.setTimeout(() => setShown({ key, via: 'key' }), FOCUS_MS)
  }

  const onBlur = (e: FocusEvent<HTMLElement>) => {
    window.clearTimeout(focusTimer.current)
    if (tabOf(e.relatedTarget) && e.currentTarget.contains(e.relatedTarget as Node)) return
    setShown((s) => (s?.via === 'key' ? null : s))
  }

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape') return
    window.clearTimeout(focusTimer.current)
    if (shown?.via !== 'key') return
    e.preventDefault()
    setShown(null)
  }

  return {
    shown,
    enabled,
    probe,
    navProps: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onContextMenu, onFocus, onBlur, onKeyDown },
  }
}

function matchesFocusVisible(el: Element): boolean {
  try {
    return el.matches(':focus-visible')
  } catch {
    return el.matches(':focus')
  }
}

/** The 1rem probe the hook watches for text-size changes. */
export function RemProbe({ probe }: { probe: RefObject<HTMLSpanElement | null> }) {
  return <span ref={probe} aria-hidden className="pointer-events-none invisible absolute top-0 left-0 size-[1rem]" />
}

export type ViewerTab = { key: string; label: string; icon: LucideIcon }

/**
 * The card: the tab's icon and label at the user's text size, hung 0.75rem above the bar (inside the nav), centred, at
 * most the screen less 1rem a side. More shows its count in words, as its accessible name says it. In: 120 ms opacity
 * and scale from .96 (opacity only under reduced motion); out: 80 ms opacity.
 */
export function TabLabelViewer({ shown, tabs, current, review }: { shown: ViewerShown; tabs: ViewerTab[]; current: string | undefined; review: { count: number; urgent: boolean } }) {
  // The last tab shown stays rendered while the card fades out.
  const [last, setLast] = useState(shown?.key ?? null)
  if (shown && shown.key !== last) setLast(shown.key)
  const t = tabs.find((x) => x.key === (shown?.key ?? last))
  if (!t) return null
  const on = t.key === current
  const Icon = t.icon
  return (
    <div
      aria-hidden
      data-shell="tab-label"
      data-state={shown ? 'open' : 'closed'}
      className={cn(
        'pointer-events-none absolute bottom-full left-1/2 z-30 mb-3 flex w-max min-w-[min(9rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] origin-bottom -translate-x-1/2 flex-col items-center gap-[min(0.5rem,2.5vw)] rounded-[20px] border border-border-control/50 bg-surface-raised px-[min(1.5rem,6vw)] pt-[min(1.25rem,5vw)] pb-[min(1rem,4vw)] text-center shadow-md select-none',
        shown
          ? 'visible opacity-100 animate-[tab-label-in_120ms_ease-out] motion-reduce:animate-[tab-label-fade_120ms_ease-out]'
          : 'invisible opacity-0 transition-[opacity,visibility] duration-[80ms]',
      )}
    >
      <Icon aria-hidden className={cn('size-9', on ? 'text-primary' : 'text-foreground')} />
      <span className={cn('text-heading font-semibold break-words', on && 'text-primary')}>{t.label}</span>
      {t.key === 'more' && review.count > 0 && (
        <span className={cn('rounded-chip px-2 text-small font-semibold text-surface tabular-nums', review.urgent ? 'bg-status-overdue' : 'bg-status-upcoming')}>
          {review.count} waiting
        </span>
      )}
    </div>
  )
}
