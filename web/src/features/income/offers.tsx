import { Fragment } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Sparkles } from 'lucide-react'
import { IconBox } from '@/components/card'
import { FormError } from '@/components/form-error'
import { Amount } from '@/components/formatted'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { useOnline } from '@/lib/connection'
import { actionProblem, useSave } from '@/lib/saves'
import { shortDay } from '@/features/estimate/model'
import { dismissOffer, incomePrefix, restoreOffer, useIncomeOffers } from './api'
import { comesOn, compareAmounts, partDay } from './model'
import type { IncomeOffer } from './types'

const COUNT = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve']

/** A regular incoming payment Ledger found. It is a question: nothing is added until the person has checked it. */
function OfferCard({ offer: o, canWrite, today }: { offer: IncomeOffer; canWrite: boolean; today?: string }) {
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const refresh = () => qc.invalidateQueries({ queryKey: [...incomePrefix, 'offers'] })
  const dismiss = useSave({
    what: 'The answer about ' + o.payer_name,
    mutationFn: () => dismissOffer(o.key),
    onSuccess: async () => {
      await refresh()
      toast({
        title: o.payer_name + ' is not offered again',
        undo: async () => {
          await restoreOffer(o.key)
          await refresh()
        },
      })
    },
  })
  const payments = [...o.payments].sort((a, b) => (a.date < b.date ? -1 : 1))
  const terms = o.split_draft ?? o.draft
  if (!terms) return null
  // The payments of a split salary differ by their part, so no one amount is usual.
  const side = o.draft && compareAmounts(payments.at(-1)!.amount, o.draft.amount)
  const id = 'offer-' + o.payments[0]!.transaction_id
  return (
    <li aria-labelledby={id} data-offer className="flex items-start gap-3 rounded-card border border-dashed border-primary bg-surface p-4 shadow-card sm:p-5">
      <IconBox icon={Sparkles} size="md" className="max-sm:hidden" />
      <div className="@container min-w-0 flex-1">
        <p className="text-xs font-semibold text-status-upcoming">Found in your transactions</p>
        <h3 id={id} className="mt-0.5 text-heading font-semibold [overflow-wrap:anywhere]">
          {o.payer_name} pays you {terms.amount_kind === 'about' && 'about '}
          <Amount amount={terms.amount.amount} currency={terms.amount.currency} /> {o.split_draft ? 'each month, in ' + o.split_draft.parts.length + ' parts' : comesOn(o.draft!.schedule, o.next_date)}
        </h3>
        {o.split_draft && (
          <p className="mt-1 text-small" data-testid="offer-parts">
            {o.split_draft.parts.map((p, i) => (
              <Fragment key={i}>
                {i > 0 && (i === o.split_draft!.parts.length - 1 ? ' and ' : ', ')}
                {p.share === 'amount' && p.amount ? <Amount amount={p.amount.amount} currency={p.amount.currency} /> : p.share === 'percent' ? p.percent + ' %' : 'the rest'} on {partDay(p.schedule)}
              </Fragment>
            ))}
            .
          </p>
        )}
        <p className="mt-1 mb-3 text-small text-muted-foreground">
          {COUNT[payments.length] ?? payments.length} payments fit.{side ? ' The newest was ' + (side < 0 ? 'lower' : 'higher') + '.' : ''} Is this income you expect? Nothing is added until you say so.
        </p>
        <ol className="grid grid-cols-2 gap-2 @min-[22rem]:grid-cols-3 @min-[42rem]:grid-cols-6">
          {payments.slice(-6).map((p) => (
            <li key={p.transaction_id} className="min-w-0 rounded-xl bg-muted px-2.5 py-2">
              <p className="text-label text-muted-foreground tabular-nums">{shortDay(p.date, today)}</p>
              <p className="text-small font-semibold tabular-nums">
                <Amount amount={p.amount.amount} currency={p.amount.currency} wrapCode />
              </p>
            </li>
          ))}
        </ol>
        <FormError className="mt-3" message={dismiss.error ? actionProblem(dismiss.error, 'Check whether it is still offered before you try again.') : undefined} />
        {canWrite && (
          <div className="mt-4 flex flex-wrap gap-2">
            <Button asChild>
              <Link to="/commitments/income/new" search={{ offer: o.key }} aria-label={'Check and add ' + o.payer_name}>
                Check and add
              </Link>
            </Button>
            <Button variant="outline" disabled={dismiss.isPending || !online} onClick={() => dismiss.mutate()} aria-label={'No, don’t expect it: ' + o.payer_name}>
              {dismiss.isPending ? 'Saving…' : 'No, don’t expect it'}
            </Button>
          </div>
        )}
      </div>
    </li>
  )
}

export function Offers({ enabled, canWrite, today }: { enabled: boolean; canWrite: boolean; today?: string }) {
  const q = useIncomeOffers(enabled)
  if (!enabled) return null
  if (q.isError && !q.data)
    return (
      <p role="status" className="text-small text-muted-foreground">
        Ledger could not look for regular income in your transactions.{' '}
        <button type="button" className="font-medium text-link underline" onClick={() => void q.refetch()}>
          Try again
        </button>
      </p>
    )
  if (!q.data?.length) return null
  return (
    <section aria-label="Found in your transactions">
      <h2 className="sr-only">Found in your transactions</h2>
      <ul className="space-y-3">
        {q.data.map((o) => (
          <OfferCard key={o.key} offer={o} canWrite={canWrite} today={today} />
        ))}
      </ul>
    </section>
  )
}
