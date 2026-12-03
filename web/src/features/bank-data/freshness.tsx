import { StatusBadge, type DataState } from '@/components/status-badge'
import type { BankError, FreshnessState } from '@/features/banking/types'

/** Which badge a freshness state gets. The words are in the badge: colour is never the only signal. A failure never claims a reconnect unless its error kind says so. */
export function freshnessStatus(state: FreshnessState, error?: BankError | null): { status: DataState; label?: string } {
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
      return { status: 'disconnected', label: 'Bank disconnected' }
    case 'failed':
      if (error?.kind === 'reconnect_required') return { status: 'reconnect' }
      if (error && error.kind !== 'permanent') return { status: 'temporary' }
      return { status: 'error', label: 'Refresh failed' }
  }
}

export function FreshnessBadge({ state, error }: { state: FreshnessState; error?: BankError | null }) {
  return <StatusBadge {...freshnessStatus(state, error)} />
}

/** What a non-fresh state means for the figures shown next to it. */
export function freshnessNote(state: FreshnessState): string | null {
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
      return 'The bank is disconnected: nothing new is fetched. Stored data is history as of the last successful refresh.'
    case 'failed':
      return 'The last refresh failed. Stored data is from the last successful refresh.'
  }
}
