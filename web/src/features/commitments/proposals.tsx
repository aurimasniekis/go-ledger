import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Amount, DateText } from '@/components/formatted'
import { FormError } from '@/components/form-error'
import { MerchantMark } from '@/components/marks'
import { holds } from '@/lib/auth'
import { splitErrors } from '@/lib/api'
import { useSave } from '@/lib/saves'
import { dismissProposal, proposalsKey, useInvalidate, useProposals } from '@/features/spending/api'
import type { Proposal } from '@/features/spending/types'

const ordinal = (n: number) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th')

function rhythm(p: Proposal) {
  const s = p.draft.schedule
  const day = ordinal(s.day)
  if (s.frequency === 'annual') return 'once a year'
  return s.interval === 1 ? `on the ${day} of each month` : `every ${s.interval} months, on the ${day}`
}

function ProposalCard({ proposal: p, canWrite }: { proposal: Proposal; canWrite: boolean }) {
  const invalidate = useInvalidate()
  const dismiss = useSave({ what: 'A dismissed proposal', mutationFn: () => dismissProposal(p), onSuccess: () => invalidate(proposalsKey) })
  const titleId = 'proposal-' + p.id
  return (
    <li aria-labelledby={titleId} className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-card border border-dashed border-primary bg-surface p-4">
      {p.merchant && <MerchantMark merchant={p.merchant} size="lg" />}
      <div className="min-w-0 flex-1 basis-64">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-link">
          <Sparkles aria-hidden className="size-3.5" />
          Found in your transactions
        </p>
        <h3 id={titleId} className="text-sm font-semibold [overflow-wrap:anywhere]">
          {p.name}, <Amount amount={p.amount.amount} currency={p.amount.currency} /> {rhythm(p)}
        </h3>
        <p className="text-small text-muted-foreground">
          {p.payments.length} payments:{' '}
          {p.payments.map((x, i) => (
            <span key={x.transaction_id}>
              {i > 0 && ', '}
              <Link to="/transactions/$id" params={{ id: x.transaction_id }} className="hover:underline">
                <DateText value={x.date} />
              </Link>
            </span>
          ))}
        </p>
        <FormError message={splitErrors(dismiss.error, []).form} />
      </div>
      {canWrite && (
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <Link to="/commitments/new" search={{ proposal: p.id }} aria-label={'Add as recurring: ' + p.name}>
              Add as recurring
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/commitments/new" search={{ proposal: p.id, contract: true }} aria-label={'It has an end: ' + p.name}>
              It has an end…
            </Link>
          </Button>
          <Button variant="ghost" disabled={dismiss.isPending} onClick={() => dismiss.mutate()} aria-label={'No, do not propose ' + p.name + ' again'}>
            No
          </Button>
        </div>
      )}
    </li>
  )
}

/**
 * Series of payments that look like commitments (ADR-0124), each to add, to add with an end, or to dismiss for good.
 * Needs banking:read and commitments:read; says so when there is nothing to propose only if `empty` is given.
 */
export function Proposals({ grants, empty, limit = 3 }: { grants: readonly string[]; empty?: boolean; limit?: number }) {
  const allowed = holds(grants, 'banking:read') && holds(grants, 'commitments:read')
  const query = useProposals(allowed)
  const items = query.data?.items ?? []
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, limit)
  if (!allowed || (!items.length && !empty)) return null
  return (
    <section aria-labelledby="proposals-title" className="space-y-2">
      <h2 id="proposals-title" className="text-heading font-semibold">
        Seen in your transactions
      </h2>
      {items.length === 0 ? (
        <p className="text-small text-muted-foreground">
          {query.isError ? 'The proposals could not be loaded.' : query.isPending ? 'Looking…' : 'Nothing new. A payment that comes back monthly, quarterly or yearly is proposed here after a few times; weekly series are not proposed.'}
        </p>
      ) : (
        <>
          <ul className="space-y-2">
            {shown.map((p) => (
              <ProposalCard key={p.id} proposal={p} canWrite={holds(grants, 'commitments:write')} />
            ))}
          </ul>
          {items.length > limit && (
            <Button variant="ghost" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Show fewer' : `Show ${items.length - limit} more`}
            </Button>
          )}
          <p className="text-xs text-muted-foreground">Weekly series are not proposed.</p>
        </>
      )}
    </section>
  )
}
