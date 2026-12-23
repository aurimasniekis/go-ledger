import { useId, useState } from 'react'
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
 * The Closed list: rejected and reversed matches, read only. A person's own reject can be taken back
 * for a while (ADR-0045 amendment), but the list does not know which ones, so only the reject's toast offers it. It reuses the match card, which
 * offers no action in these states, so each entry shows the bank fact, who closed it and how it came (you, the engine,
 * an API token or MCP) and its history. Filters and paging are the server's (state, origin, order, cursor).
 */
export function ClosedList({ offline, occurrence }: { offline: boolean; occurrence?: string }) {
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
  const filtered = outcome !== 'both' || origin !== ''
  return (
    <div className="space-y-3" data-testid="closed-list">
      <p className="text-sm text-muted-foreground">
        Closed matches are read only here. A rejected suggestion is not suggested again; right after you reject a single one, its notification offers Undo. An unmatched or reversed match is final. A reversed match was right but its payment bounced, so its occurrence reopened. The most recently closed come first; Details shows who closed each and its history.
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
