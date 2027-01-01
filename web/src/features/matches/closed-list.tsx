import { useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { QueryState } from '@/components/query-state'
import { usePagedList } from '@/lib/paged'
import { matchesKey } from './api'
import { MatchTable } from './match-table'
import type { MatchOrigin, PaymentMatch } from './types'

type Outcome = 'both' | 'rejected' | 'reversed'
const OUTCOMES: { value: Outcome; label: string }[] = [
  { value: 'both', label: 'Rejected and reversed' },
  { value: 'rejected', label: 'Rejected (includes unmatched)' },
  { value: 'reversed', label: 'Reversed (payment bounced)' },
]
const ORIGINS: { value: MatchOrigin | ''; label: string }[] = [
  { value: '', label: 'Any origin' },
  { value: 'auto_rule', label: 'Matching rule' },
  { value: 'model_suggestion', label: 'Model suggestion' },
  { value: 'user', label: 'Created by a person' },
]
const noop = () => {}

/**
 * The Closed list: rejected and reversed matches. A row offers Undo while the server says it would take that rejection
 * back (match-table.tsx); everything else here is read only. It reuses the match card, which offers no action in these
 * states, so each entry shows the bank fact, who closed it and how it came (you, the engine, an API token or MCP) and its
 * history. Filters and paging are the server's (state, origin, order, cursor).
 */
export function ClosedList({ offline, occurrence, onLoaded }: { offline: boolean; occurrence?: string; /** Whether the list asked for has loaded. */ onLoaded: (loaded: boolean) => void }) {
  const uid = useId()
  const [outcome, setOutcome] = useState<Outcome>('both')
  const [origin, setOrigin] = useState<MatchOrigin | ''>('')
  const q = usePagedList<PaymentMatch>(matchesKey, '/api/v1/payment-matches', {
    state: outcome === 'both' ? ['rejected', 'reversed'] : outcome,
    origin: origin || undefined,
    order: '-updated_at',
    // Opened from one occurrence on the Monthly view: the server lists only its closed matches.
    occurrence_id: occurrence,
  })
  const loaded = q.data !== undefined
  useEffect(() => onLoaded(loaded), [loaded, onLoaded])
  const filtered = outcome !== 'both' || origin !== ''
  return (
    <div className="space-y-3" data-testid="closed-list">
      <p className="text-sm text-muted-foreground">
        Rejected suggestions are not suggested again. You can undo your latest rejection until you decide another match or something else changes its occurrence. After that, and for an unmatched one, “Match it after all…” makes a new match and keeps the old decision in the history; where the bank’s payment can no longer be used, the row says why. Details shows who closed each one and its history.
      </p>
      <form role="search" aria-label="Filter closed matches" className="grid max-w-2xl gap-3 sm:grid-cols-2" onSubmit={(e) => e.preventDefault()}>
        <label htmlFor={uid + '-outcome'} className="grid gap-1 text-sm">
          Outcome
          <Select id={uid + '-outcome'} value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome)}>
            {OUTCOMES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </label>
        <label htmlFor={uid + '-origin'} className="grid gap-1 text-sm">
          Origin
          <Select id={uid + '-origin'} value={origin} onChange={(e) => setOrigin(e.target.value as MatchOrigin | '')}>
            {ORIGINS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </label>
      </form>
      <QueryState query={q} label="closed matches">
        {(items) =>
          items.length === 0 ? (
            <p className="text-sm text-muted-foreground">{filtered ? 'No closed matches fit these filters.' : 'Nothing is closed yet: no suggestion was rejected and no match reversed.'}</p>
          ) : (
            <>
              <MatchTable items={items} label="Closed matches" offline={offline} onSaved={noop} />
              {q.hasNextPage && (
                <Button variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                  {q.isFetchingNextPage ? 'Loading…' : 'Load more'}
                </Button>
              )}
            </>
          )
        }
      </QueryState>
    </div>
  )
}
