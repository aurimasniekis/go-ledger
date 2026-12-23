import { StatusBadge, type DataState } from '@/components/status-badge'
import { APPLICATION_OFF_NOTE, type OffReason } from '@/features/banking/application-off'
import type { BankError, FreshnessState } from '@/features/banking/types'
import { UNKNOWN_REASON } from '@/lib/freshness'

/**
 * Which badge a freshness state gets. The words are in the badge: colour is never the only signal. A failure never claims
 * a reconnect unless its error kind says so. A disconnected state needs its reason (useApplicationOff): without the
 * application named, a switched-off one would read as a disconnected bank.
 */
export function freshnessStatus(state: FreshnessState, error?: BankError | null, why?: OffReason): { status: DataState; label?: string } {
  switch (state) {
    case 'fresh':
      return { status: 'fresh' }
    case 'stale':
      return { status: 'stale', label: 'Stale' }
    case 'never_refreshed':
      return { status: 'never_fetched' }
    case 'reconnect_required':
      return { status: 'reconnect' }
    case 'disconnected':
      if (why === 'application_off') return { status: 'application_off' }
      if (why === 'loading' || why === 'unreadable') return { status: 'bank_unknown', label: UNKNOWN_REASON[why].label }
      return { status: 'disconnected', label: 'Bank disconnected' }
    case 'failed':
      if (error?.kind === 'reconnect_required') return { status: 'reconnect' }
      if (error && error.kind !== 'permanent') return { status: 'temporary' }
      return { status: 'error', label: 'Refresh failed' }
  }
}

export function FreshnessBadge({ state, error, why }: { state: FreshnessState; error?: BankError | null; why?: OffReason }) {
  return <StatusBadge {...freshnessStatus(state, error, why)} />
}

/** What a non-fresh state means for the figures shown next to it. */
export function freshnessNote(state: FreshnessState, why?: OffReason): string | null {
  switch (state) {
    case 'fresh':
      return null
    case 'stale':
      return 'Older than the freshness threshold: the figures may be out of date.'
    case 'never_refreshed':
      return 'Nothing has been fetched from this account yet.'
    case 'reconnect_required':
      return 'The bank consent has ended: nothing new is fetched until you reconnect. Stored data is as of the last successful refresh.'
    case 'disconnected':
      if (why === 'application_off') return APPLICATION_OFF_NOTE
      if (why === 'loading' || why === 'unreadable') return UNKNOWN_REASON[why].note
      return 'The bank is disconnected: nothing new is fetched. Stored data is history as of the last successful refresh.'
    case 'failed':
      return 'The last refresh failed. Stored data is from the last successful refresh.'
  }
}
