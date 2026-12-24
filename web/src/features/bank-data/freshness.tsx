import { StatusBadge, type DataState } from '@/components/status-badge'
import { APPLICATION_OFF_NOTE, type OffReason } from '@/features/banking/application-off'
import type { FreshnessState } from '@/features/banking/types'
import { UNKNOWN_REASON } from '@/lib/freshness'

/**
 * Which badge a freshness state gets. The words are in the badge: colour is never the only signal, and they are the words
 * the freshness chip on Accounts uses. Pass the state from shownFreshness, which decides when a failure is a reconnect. A disconnected state needs its reason (useApplicationOff): without the
 * application named, a switched-off one would read as a disconnected bank.
 */
export function freshnessStatus(state: FreshnessState, why?: OffReason): { status: DataState; label?: string } {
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
      if (why && why !== 'disconnected') return { status: why === 'loading' || why === 'accounts_loading' ? 'bank_loading' : 'bank_unknown' }
      return { status: 'disconnected' }
    case 'failed':
      return { status: 'error', label: 'Refresh failed' }
  }
}

export function FreshnessBadge({ state, why }: { state: FreshnessState; why?: OffReason }) {
  return <StatusBadge {...freshnessStatus(state, why)} />
}

/**
 * For an account whose access was renewed and that was not fetched since: it is not the threshold that made it so. There
 * are figures from before the renewal only when the account was ever fetched.
 */
export function renewedNote(lastSuccessAt: string | null | undefined): string {
  return lastSuccessAt ? 'Access is renewed, but nothing was fetched since. The figures are from before the renewal.' : 'Access is renewed, but nothing has been fetched from this account yet.'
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
      if (why && why !== 'disconnected') return UNKNOWN_REASON[why].note
      return 'The bank is disconnected: nothing new is fetched. Stored data is history as of the last successful refresh.'
    case 'failed':
      return 'The last refresh failed. Stored data is from the last successful refresh.'
  }
}
