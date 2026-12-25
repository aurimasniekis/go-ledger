import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { useAnnounce } from '@/components/announcer'
import { Retry } from '@/components/state-panels'
import { useSessionEnd } from '@/lib/session-end'

// When /me has never been read and has failed, no grant is known and the actions that need one are not drawn. The shell
// says so once, under the page title, unless the page already says it itself (Unread, or a panel of its own).

export const ME_UNREAD = 'Ledger could not read what you may do, so some actions are missing.'

const Claim = createContext<(() => () => void) | null>(null)
const Line = createContext<(() => void) | null>(null)

/** For whatever says on a page that /me could not be read: the shell's line stands back while it is there. */
export function useSaysMeUnread(active: boolean) {
  const claim = useContext(Claim)
  useLayoutEffect(() => (active ? claim?.() : undefined), [claim, active])
}

export function MeUnreadProvider({ me, children }: { me: Pick<UseQueryResult<unknown>, 'data' | 'isFetched' | 'refetch'>; children: ReactNode }) {
  const [claims, setClaims] = useState(0)
  const [claim] = useState(() => () => {
    setClaims((n) => n + 1)
    return () => setClaims((n) => n - 1)
  })
  const { over } = useSessionEnd()
  // isFetched stays true while a failed query is asked again, so the line does not go and come with each try.
  const unread = me.data === undefined && me.isFetched && !over
  const shown = unread && claims === 0
  // Spoken here, not by the line: the line arrives with its text, and moves from page to page. Once until /me is read;
  // after a moment, as a page that says it itself may still be on its way.
  const announce = useAnnounce()
  const spoken = useRef(false)
  useEffect(() => {
    if (!unread) spoken.current = false
    if (!shown || spoken.current) return
    const timer = setTimeout(() => {
      spoken.current = true
      announce(ME_UNREAD)
    }, 500)
    return () => clearTimeout(timer)
  }, [unread, shown, announce])
  return (
    <Claim.Provider value={claim}>
      <Line.Provider value={shown ? () => void me.refetch() : null}>{children}</Line.Provider>
    </Claim.Provider>
  )
}

export function MeUnreadLine() {
  const retry = useContext(Line)
  if (!retry) return null
  return (
    <div data-me-unread className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-surface px-3 py-2">
      <p className="flex min-w-[min(12rem,100%)] flex-1 items-start gap-2 text-small text-muted-foreground">
        <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span className="min-w-0">{ME_UNREAD}</span>
      </p>
      <Retry onRetry={retry} />
    </div>
  )
}
