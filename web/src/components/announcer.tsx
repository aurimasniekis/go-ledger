import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { hideAmounts, spokenText } from '@/lib/format'
import { useGhost } from '@/lib/ghost'
import { onSessionLeft } from '@/lib/session-end'

export type Politeness = 'polite' | 'assertive'
export type Announce = (message: string, politeness?: Politeness) => void

const AnnounceContext = createContext<Announce>(() => {})

/**
 * Speaks a message to screen-reader users without moving focus. Two live regions stay mounted for
 * the life of the shell (a region added together with its text is often not announced). They carry
 * aria-live and no role, so they never count as the page's "alert" or "status":
 * "polite" for outcomes (saved, month changed) and "assertive" for failures and lost connection.
 * Use it for the result of something the user did; text that belongs to a form or panel stays in
 * that panel with its own role. Outside a provider it does nothing, so components stay testable.
 */
export function AnnouncerProvider({ children }: { children: ReactNode }) {
  // Said again as hidden: what was announced stays in the page after Ghost mode is switched on.
  useGhost()
  const said = (t: string) => spokenText(hideAmounts(t))
  const [text, setText] = useState<Record<Politeness, string>>({ polite: '', assertive: '' })
  const flip = useRef({ polite: false, assertive: false })
  // Pending "set" timers. They are cleared on unmount so none fires after the shell is gone (a timer that
  // outlives its test environment throws outside any component).
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const pending = timers.current
    return () => {
      pending.forEach(clearTimeout)
      pending.clear()
    }
  }, [])
  // An announcement names what was done: none, said or still waiting, outlives a session that ended.
  useEffect(
    () =>
      onSessionLeft(() => {
        timers.current.forEach(clearTimeout)
        timers.current.clear()
        setText({ polite: '', assertive: '' })
      }),
    [],
  )
  const announce = useCallback<Announce>((message, politeness = 'polite') => {
    // Clear first, then set, and alternate a trailing no-break space, so repeating the same message is announced again.
    flip.current[politeness] = !flip.current[politeness]
    const next = message + (flip.current[politeness] ? '\xA0' : '')
    setText((t) => ({ ...t, [politeness]: '' }))
    const id = setTimeout(() => {
      timers.current.delete(id)
      setText((t) => ({ ...t, [politeness]: next }))
    }, 50)
    timers.current.add(id)
  }, [])
  return (
    <AnnounceContext.Provider value={announce}>
      {children}
      <div className="sr-only">
        <div aria-live="polite" aria-atomic="true" data-announcer="polite">
          {said(text.polite)}
        </div>
        <div aria-live="assertive" aria-atomic="true" data-announcer="assertive">
          {said(text.assertive)}
        </div>
      </div>
    </AnnounceContext.Provider>
  )
}

export function useAnnounce(): Announce {
  return useContext(AnnounceContext)
}
