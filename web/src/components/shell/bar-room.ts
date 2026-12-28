import { useLayoutEffect, useState } from 'react'

/**
 * What the top bar has room for of Ghost mode's button: with its words, the icon alone, or nothing (the account menu
 * holds the switch). Large text narrows the column in ems, which a media query does not see, so the column is measured.
 */
export type BarRoom = 'words' | 'icon' | 'none'

// The content column's width, in the text size, from which the freshness pill keeps its one line beside each.
const FOR_ICON = 35
const FOR_WORDS = 42

export function barRoom(width: number, fontSize: number): BarRoom {
  // Not laid out (a test without layout): nothing says there is no room.
  const ems = width > 0 ? width / (fontSize || 16) : Infinity
  return ems >= FOR_WORDS ? 'words' : ems >= FOR_ICON ? 'icon' : 'none'
}

export function useBarRoom(el: HTMLElement | null): BarRoom {
  const [room, setRoom] = useState<BarRoom>('words')
  useLayoutEffect(() => {
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const s = getComputedStyle(el)
      setRoom(barRoom(el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), parseFloat(getComputedStyle(document.documentElement).fontSize)))
    }
    measure()
    // Its padding is in rem, so a change of the text size changes the observed box too.
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return room
}
