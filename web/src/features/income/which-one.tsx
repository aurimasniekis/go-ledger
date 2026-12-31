import { useId, useState } from 'react'
import { Info } from 'lucide-react'
import { FormError } from '@/components/form-error'
import { Amount, DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { SheetContent } from '@/components/sheet'
import { GuardedSheet, SheetCancel, useSheetUnsaved } from '@/components/sheet-guard'
import { FailedState, LoadingState } from '@/components/state-panels'
import { Button } from '@/components/ui/button'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { lostAnswer, notConfirmedText } from '@/lib/saves'
import { cn } from '@/lib/utils'
import { useTransactions } from '@/features/bank-data/api'
import { About } from '@/features/estimate/chips'
import { dateOfDay, dayNumber, daysBetween, plural } from '@/features/estimate/model'
import { compareAmounts } from './model'
import type { IncomeDay, Money as MoneyT } from './types'
import { useDayAnswer } from './use-day'

interface Candidate {
  id: string
  text: string
  date: string
  amount: MoneyT
  pending?: boolean
  known?: boolean
}

/** Why a payment is offered: facts to compare, never a claim that it is the one. */
function why(c: Candidate, d: IncomeDay): string {
  const side = compareAmounts(c.amount, d.amount)
  const amount = side === 0 ? 'Same amount' : side === undefined ? 'Another currency' : side < 0 ? 'Less than expected' : 'More than expected'
  const off = daysBetween(d.expected_date, c.date)
  const day = off === 0 ? 'on the expected day' : plural(Math.abs(off), 'day') + (off > 0 ? ' later' : ' earlier')
  return amount + ', ' + day + (c.known ? ', from the known payer' : '')
}

const ROW = 'flex cursor-pointer items-start gap-3 rounded-xl border p-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring'

/**
 * "Which payment is it?" (ADR-0126): the transactions Ledger asks about, or every incoming one near the day when the
 * person looks for it. Two parts of one salary can both be chosen; they add up at the server.
 */
export function WhichOneSheet({ day: d, search = false, focusBack, onClose }: { day: IncomeDay; /** Opened to look for a payment, not to answer a question. */ search?: boolean; focusBack: () => boolean; onClose: () => void }) {
  return (
    <GuardedSheet onClose={onClose}>
      <SheetContent
        title={'Which payment is ' + d.name + '?'}
        description={
          <>
            {d.amount_kind === 'about' && 'About '}
            <Amount amount={d.amount.amount} currency={d.amount.currency} />, expected <DateText value={d.expected_date} />
          </>
        }
        focusInstead={focusBack}
      >
        <Form d={d} search={search || d.questions.length === 0} onClose={onClose} />
      </SheetContent>
    </GuardedSheet>
  )
}

function Form({ d, search, onClose }: { d: IncomeDay; search: boolean; onClose: () => void }) {
  const id = useId()
  const online = useOnline()
  const grants = useMe().data?.grants
  const [wide, setWide] = useState(search)
  const canList = holds(grants, 'connections:read')
  const around = (n: number) => dateOfDay(dayNumber(d.expected_date) + n)
  const txs = useTransactions(
    { direction: 'in', status: 'booked', reported: 'yes', ...(d.account_id ? { account: d.account_id } : {}), from: around(-10), to: around(40) },
    { match: false, search: false, category: false, merchant: false },
    wide && canList,
  )
  const asked: Candidate[] = d.questions.map((q) => ({ id: q.transaction_id, text: q.text ?? 'Bank payment', date: q.date, amount: q.amount, pending: q.pending, known: q.known_payer }))
  const linked = new Set(d.arrivals.filter((a) => a.state === 'confirmed').map((a) => a.transaction_id))
  const others: Candidate[] = wide ? (txs.data ?? []).filter((t) => t.amount.currency === d.amount.currency && !linked.has(t.id) && !asked.some((a) => a.id === t.id)).map((t) => ({ id: t.id, text: t.counterparty ?? t.description ?? 'Bank payment', date: t.date, amount: t.amount })) : []
  const all = [...asked, ...others]
  const [chosen, setChosen] = useState<string[]>([])
  const [none, setNone] = useState(false)
  const m = useDayAnswer(onClose)
  useSheetUnsaved((chosen.length > 0 || none) && !m.isSuccess, m.tracked)
  const toggle = (k: string) => {
    setNone(false)
    setChosen((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]))
  }
  const submit = () => {
    if (m.isPending) return
    if (none) return m.mutate({ day: d, refuse: asked.map((a) => a.id) })
    if (chosen.length > 0) m.mutate({ day: d, link: chosen })
  }
  return (
    <form
      noValidate
      aria-label={'Which payment is ' + d.name + '?'}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <fieldset>
        <legend className="mb-2 text-small text-muted-foreground">Choose the bank payment, or both when it came in two parts.</legend>
        <div className="grid grid-cols-1 gap-2">
          {all.map((c, i) => {
            const on = chosen.includes(c.id)
            return (
              <label key={c.id} data-candidate={c.id} className={cn(ROW, on ? 'border-primary bg-secondary' : 'border-border hover:bg-muted/40', c.pending && 'cursor-not-allowed opacity-70')}>
                <input type="checkbox" name={id} checked={on} disabled={c.pending || m.isPending} data-autofocus={i === 0 ? '' : undefined} onChange={() => toggle(c.id)} className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-none" />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="text-sm font-semibold">{c.text}</span>
                    <Money amount={c.amount.amount} currency={c.amount.currency} />
                  </span>
                  <span className={cn('block text-xs', on ? 'text-secondary-foreground' : 'text-muted-foreground')}>
                    <DateText value={c.date} />
                    {c.pending && ' · not booked yet: it can be linked once the bank has booked it'}
                  </span>
                  <span className="mt-1 block text-xs font-medium">{why(c, d)}</span>
                </span>
              </label>
            )
          })}
          {asked.length > 0 && (
            <label className={cn(ROW, none ? 'border-primary bg-secondary' : 'border-border hover:bg-muted/40')}>
              <input
                type="checkbox"
                checked={none}
                disabled={m.isPending}
                onChange={() => {
                  setChosen([])
                  setNone(!none)
                }}
                className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-none"
              />
              <span className="text-sm font-semibold">{asked.length > 1 ? 'None of these, it has not come yet' : 'Not this one, it has not come yet'}</span>
            </label>
          )}
        </div>
      </fieldset>
      {wide && canList && txs.isPending && <LoadingState label="incoming payments" className="mt-3" />}
      {wide && canList && txs.isError && !txs.data && (
        <div className="mt-3">
          <FailedState bare title="The incoming payments are not loaded" error={txs.error} onRetry={() => void txs.refetch()} />
        </div>
      )}
      {wide && !canList && asked.length === 0 && <p className="mt-3 text-small text-muted-foreground">Your role cannot read bank transactions (it lacks connections:read), so there is none to choose from.</p>}
      {wide && txs.data && others.length === 0 && asked.length === 0 && (
        <p className="mt-3 text-small text-muted-foreground">
          No other booked payment came in {d.account ? 'on ' + d.account.name + ' ' : ''}around <DateText value={d.expected_date} />.
        </p>
      )}
      {wide && txs.hasNextPage && (
        <Button type="button" variant="outline" size="sm" className="mt-3" disabled={txs.isFetchingNextPage} onClick={() => void txs.fetchNextPage()}>
          Show more payments
        </Button>
      )}
      {!wide && canList && (
        <Button type="button" variant="ghost" size="sm" className="mt-2" onClick={() => setWide(true)}>
          Look for another payment
        </Button>
      )}
      {asked.length > 0 && (
        <p className="mt-4 flex items-start gap-1.5 text-small text-muted-foreground">
          <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0">
            Booked payments are in the bank balance already. Until you choose, the estimate does not add that part of {d.amount_kind === 'about' && <About />}
            <Amount amount={d.amount.amount} currency={d.amount.currency} />, so it can’t be counted twice.
          </span>
        </p>
      )}
      <FormError className="mt-4" message={m.error ? (lostAnswer(m.error) ? notConfirmedText(m.error) : 'Not saved: ' + m.error.message) : undefined} />
      {!online && <p className="mt-4 text-small text-status-stale">You are offline: this cannot be saved now.</p>}
      <div className="mt-5 flex flex-wrap gap-2">
        <Button type="submit" disabled={(!none && chosen.length === 0) || m.isPending || !online}>
          {m.isPending ? 'Saving…' : none ? 'Not this income' : chosen.length > 1 ? 'Link these payments' : 'Link this payment'}
        </Button>
        <SheetCancel variant="outline" onCancel={onClose} busy={m.isPending}>
          Decide later
        </SheetCancel>
      </div>
    </form>
  )
}
