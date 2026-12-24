import { useLoadAll } from '@/features/organisation/api'
import { holds, useMe } from '@/lib/auth'
import { UNKNOWN_REASON, type FetchState } from '@/lib/freshness'
import { useConnections } from './api'
import type { BankConnection } from './types'

/**
 * A bank that reads as disconnected only because its bank application is switched off (ADR-0066 point 8). Its stored
 * status is still active, so its balances still count (ADR-0112). The server reports no_provider for exactly these
 * connections, also with background refresh off; a bank the person disconnected never carries it.
 */
export const onlyApplicationOff = (c: Pick<BankConnection, 'status' | 'schedule'>) => c.status === 'disconnected' && c.schedule?.state === 'no_provider'

/**
 * Why a bank that reads as disconnected does so: its application is off, the person disconnected it, or that is not known
 * because the bank connections (or, for a transaction, the accounts) are still loading or could not be read. No screen
 * names a reason it does not know.
 */
export type OffReason = 'application_off' | 'disconnected' | keyof typeof UNKNOWN_REASON

/** The fetch state each reason reads as, for a chip or a freshness line. */
export const OFF_FETCH: Record<OffReason, FetchState> = {
  application_off: 'application_off',
  disconnected: 'disconnected',
  loading: 'bank_loading',
  unreadable: 'bank_unreadable',
  accounts_loading: 'bank_loading',
  accounts_unreadable: 'bank_unreadable',
}

/** What the bank connections say about the banks behind a total (see accountsFetch). */
export interface BankOff {
  /** The connections whose application is switched off. */
  behind: ReadonlySet<string>
  /** Set while not all connections are known: any bank might be one of them. */
  unknown?: 'loading' | 'unreadable'
  /** The connection behind an account, when it is listed: it says whether the bank's access has ended or was renewed. */
  of?: (connectionId: string | undefined) => BankConnection | undefined
}

export const APPLICATION_OFF_NOTE = 'The bank application is turned off: nothing new is fetched until it is turned on again.'

/**
 * The bank connections, read for the one thing only they say: which banks have their application switched off.
 * `behind` holds those connections' ids; `unknown` says the list is not there (yet), and a background reload keeps what
 * was known. Without connections:read it is never there. `reason` is for a bank or account that already reads as disconnected;
 * `leftOut` says the outlook left it out of its totals as disconnected, which only a bank the person disconnected is.
 */
export function useApplicationOff() {
  const me = useMe()
  const allowed = holds(me.data?.grants, 'connections:read')
  const q = useConnections(allowed)
  useLoadAll(q)
  const all = q.data ?? []
  const behind: ReadonlySet<string> = new Set(all.filter(onlyApplicationOff).map((c) => c.id))
  const loading = me.isPending || (allowed && (q.isPending || q.isFetching || (q.hasNextPage && !q.isFetchNextPageError)))
  const known = q.data !== undefined && !q.hasNextPage
  const unknown = known ? undefined : me.isPending || (allowed && !q.isError) ? 'loading' : 'unreadable'
  const of = (connectionId: string | undefined) => all.find((x) => x.id === connectionId)
  const reason = (connectionId: string | undefined, leftOut = false): OffReason => {
    const c = of(connectionId)
    if (c && onlyApplicationOff(c)) return 'application_off'
    if (c?.status === 'disconnected' || leftOut) return 'disconnected'
    // Not listed, or listed with an older status than the one on screen.
    return loading ? 'loading' : 'unreadable'
  }
  return { all: known ? all : undefined, behind, unknown, of, reason } satisfies BankOff & { reason: typeof reason; all: BankConnection[] | undefined }
}
