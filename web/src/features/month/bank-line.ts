// What the month view says about bank data. It is the top bar's reading of the bank connections (pillReading, which is
// what Accounts and Bank connections read too), so the two cannot differ: renewed access, a switched-off application and
// an old bank date included. The server's own summary is used only by a person who may not read the connections.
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

const SERVER_WORDS: Record<string, string> = {
  fresh: 'bank data current',
  stale: 'bank data stale',
  never_refreshed: 'bank connected, nothing fetched yet',
  failed: 'latest bank fetch failed',
  disconnected: 'a bank connection is disconnected',
  reconnect_required: 'a bank connection needs a new consent',
  unknown: 'bank status unknown',
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

function words(r: PillReading): string {
  switch (r.state) {
    case 'fresh':
      return 'bank data current'
    case 'stale':
      return 'bank data stale'
    case 'failed':
      return 'latest bank fetch failed'
    case 'reconnect':
      return 'a bank connection needs a new consent'
    case 'app-off':
      return 'a bank application is off'
    // "bank date 2026-11-01", "bank date unknown", "1 of 2 banks not fetched yet", "no bank is being fetched".
    default:
      return lower(r.short)
  }
}

export function useBankLine(server: MonthBankFreshness | undefined, now: number): BankLine | undefined {
  const me = useMe()
  const zone = useReportingZone()
  const { all, unknown } = useApplicationOff()
  if (!server) return undefined
  const fromServer: BankLine = {
    text: server.available ? (SERVER_WORDS[server.state] ?? 'bank data state unknown') : server.state === 'unknown' ? 'bank status unknown' : 'no bank connected',
    fetchedAt: server.available ? (server.last_success_at ?? undefined) : undefined,
    available: server.available,
  }
  if (!me.data || !holds(me.data.grants, 'connections:read')) return fromServer
  if (!all) return { text: unknown === 'unreadable' ? 'bank state not read' : 'bank state loading', available: server.available }
  return { text: words(pillReading(all, { online: true, now, timeZone: zone })), fetchedAt: oldestFetchOf(all), available: all.length > 0 }
}
