// ADR-0112 point 5: a bank behind a switched-off application. The bank-data routes show it and its accounts as
// disconnected (ADR-0066 point 8), but the outlook reads the stored status, which is not: it still counts them. An
// account or bank shown as disconnected whose outlook freshness is anything else is therefore one of these.
import { useState } from 'react'
import type { Outlook } from '@/features/outlook/types'

export const STILL_COUNTS = 'Its last balance still counts.'

export interface ApplicationOff {
  /** Accounts behind a switched-off application, and whether a balance of theirs is in a total. */
  accounts: Map<string, { counts: boolean }>
  /** Their bank connections. */
  connections: Set<string>
}

export function applicationOff(shown: { id: string; connection_id: string; connection_status: string }[], o: Outlook | undefined): ApplicationOff {
  const out: ApplicationOff = { accounts: new Map(), connections: new Set() }
  for (const s of shown) {
    if (s.connection_status !== 'disconnected') continue
    const a = o?.accounts.find((x) => x.id === s.id)
    if (!a || a.freshness.state === 'disconnected') continue
    // The server's reasons that keep a balance in a total: counted, or uncounted only for what the account is.
    out.accounts.set(s.id, { counts: a.not_counted_reason === null || a.not_counted_reason === 'purpose_not_counted' || a.not_counted_reason === 'owed' })
    out.connections.add(s.connection_id)
  }
  return out
}

/**
 * applicationOff, held while either side is being read again: a bank disconnected a moment ago reads as disconnected in
 * fresh bank data before the outlook has been read again, and must not be called a switched-off application.
 */
export function useApplicationOff(shown: Parameters<typeof applicationOff>[0], o: Outlook | undefined, settled: boolean): ApplicationOff {
  const [held, setHeld] = useState<{ key: string; value: ApplicationOff }>({ key: '', value: applicationOff([], undefined) })
  if (!settled) return held.value
  const value = applicationOff(shown, o)
  const key = JSON.stringify([[...value.accounts], [...value.connections]])
  if (key !== held.key) setHeld({ key, value })
  return value
}
