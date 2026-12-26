// What the month view says about bank data. It is the top bar's reading of the bank connections (pillReading, which is
// what Accounts and Bank connections read too), so the two cannot differ: renewed access, a switched-off application and
// an old bank date included. The server's own summary, read by the same rule, is used only by a person who may not read the connections.
import { oldestFetchOf, pillReading, type PillReading } from '@/components/shell/freshness-pill'
import { useApplicationOff } from '@/features/banking/application-off'
import { holds, useMe } from '@/lib/auth'
import { useReportingZone } from '@/lib/reporting-zone'
import type { MonthBankFreshness } from './types'

export interface BankLine {
  text: string
  /** The fetch the text speaks of, when there is one. */
  fetchedAt?: string
  /** Whether there is a bank connection, so bank matches are worth counting. */
  available: boolean
}

// The server's summary in the words below, for a person who may not read the connections. The server reads the banks by
// the same rule (ADR-0119), so the two say the same.
export function serverWords(s: MonthBankFreshness): string {
  const count = s.banks > 1 ? `${s.banks_affected} of ${s.banks} banks` : undefined
  const counted = (text: string) => (count ? `${text} (${count})` : text)
  switch (s.reading) {
    case 'none':
      return 'no bank connected'
    case 'fresh':
      return 'bank data current'
    case 'stale':
      return count ? `${count} stale` : 'bank data stale'
    case 'old_bank_date':
      return `${s.accounts > 1 ? 'oldest bank date' : 'bank date'} ${s.bank_date}`
    case 'bank_date_unknown':
      return 'bank date unknown'
    case 'failed':
      return counted('bank refresh failed')
    case 'reconnect_required':
      return counted('reconnect needed')
    case 'application_off':
      return counted('application off')
    case 'never_refreshed':
      return count && s.banks_affected < s.banks ? `${count} not fetched yet` : 'not fetched yet'
    case 'no_accounts':
      return 'no accounts'
    case 'disconnected':
      return 'no bank is being fetched'
    case 'unknown':
      return 'bank status unknown'
    default:
      return 'bank data state unknown'
  }
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

// The top bar's words in lower case, with its count: "1 of 2 banks stale", "reconnect needed (1 of 2 banks)",
// "bank date 2026-11-01", "no bank is being fetched". Only a fresh state is worded differently here.
export function words(r: PillReading): string {
  if (r.state === 'fresh') return 'bank data current'
  const count = r.state === 'failed' || r.state === 'reconnect' || r.state === 'app-off' ? r.detail : undefined
  return lower(r.short) + (count ? ` (${count})` : '')
}

export function useBankLine(server: MonthBankFreshness | undefined, now: number): BankLine | undefined {
  const me = useMe()
  const zone = useReportingZone()
  const { all, unknown } = useApplicationOff()
  if (!server) return undefined
  const fromServer: BankLine = {
    text: serverWords(server),
    fetchedAt: server.oldest_success_at ?? undefined,
    available: server.available,
  }
  if (!me.data || !holds(me.data.grants, 'connections:read')) return fromServer
  if (!all) return { text: unknown === 'unreadable' ? 'bank state not read' : 'bank state loading', available: server.available }
  return { text: words(pillReading(all, { online: true, now, timeZone: zone })), fetchedAt: oldestFetchOf(all), available: all.length > 0 }
}
