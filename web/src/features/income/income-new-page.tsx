import { useRef, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { Breadcrumb } from '@/components/breadcrumb'
import { Section } from '@/components/card'
import { FormError } from '@/components/form-error'
import { focusFirstInvalid } from '@/components/form-parts'
import { Amount, DateText } from '@/components/formatted'
import { useLeaveGuard } from '@/components/leave-guard'
import { Money } from '@/components/money'
import { PageHeader } from '@/components/page-header'
import { NoAccess } from '@/components/page-state'
import { FailedState, LoadingState } from '@/components/state-panels'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { splitErrors } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { useOnPage } from '@/lib/on-page'
import { kindOfUnsaved, mayBeSaved, notConfirmedText, useSave } from '@/lib/saves'
import { About, BankChip } from '@/features/estimate/chips'
import { plural } from '@/features/estimate/model'
import { DayBlock } from '@/features/estimate/open-row'
import { createIncome, incomeKey, useIncomeOffers, useInvalidateIncome } from './api'
import { IncomeFields, useAccountChoices } from './income-fields'
import { check, comesOn, compareAmounts, draftOf, fieldOf, movedBecause, nextTimes, scheduleOf, valuesOf, weekdayName, type IncomeValues, type Problems } from './model'
import type { ExpectedIncome, IncomeDraft, IncomeOffer } from './types'

/** The server's refusal, as messages for the form's fields and one for the form. */
export function serverProblems(error: unknown): { fields: Problems; form?: string } {
  if (!error) return { fields: {} }
  if (mayBeSaved(error)) return { fields: {}, form: notConfirmedText(error) + ' What you entered is still here.' }
  const { fields, form } = splitErrors(error, ['name', 'amount.amount', 'amount.currency', 'amount', 'account_id', 'schedule.day', 'schedule.every', 'schedule.weekend', 'schedule', 'start_date', 'end_date'])
  const out: Problems = {}
  for (const [k, text] of Object.entries(fields)) {
    const f = fieldOf(k)
    if (f) out[f] ??= text
  }
  return { fields: out, form: form ? 'Not saved: ' + form : undefined }
}

/** What the entries mean: the sentence and the next days, before anything is saved. */
function Look({ v, today, accountName }: { v: IncomeValues; today: string; accountName?: string }) {
  const bad = check(v)
  const ready = !bad.amount && !bad.currency && !bad.day && !bad.every && !bad.start_date && !bad.end_date
  if (!ready) return <p className="text-small text-muted-foreground">Fill in the amount, when it comes and the first time to see its next days here.</p>
  const s = scheduleOf(v)
  const times = nextTimes(s, v.start_date, v.end_date, today)
  return (
    <>
      <p className="text-small">
        {v.amount_kind === 'about' ? 'About ' : ''}
        <strong className="font-semibold">
          <Amount amount={v.amount} currency={v.currency} />
        </strong>{' '}
        {comesOn(s, v.start_date)}
        {accountName ? ', to ' + accountName : ''}.
      </p>
      <h3 className="mt-4 mb-1 text-label font-semibold tracking-wider text-muted-foreground uppercase">Next times</h3>
      {times.length === 0 ? (
        <p className="text-small text-muted-foreground">No more times: the last one has passed.</p>
      ) : (
        <ul data-testid="next-times" className="divide-y divide-border">
          {times.map((t) => (
            <li key={t.scheduled} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <DayBlock date={t.expected} />
              <span className="min-w-[min(6rem,100%)] flex-1 text-small">
                {weekdayName(t.expected)}
                {movedBecause(s, t) && <span className="block text-xs text-muted-foreground">{movedBecause(s, t)}</span>}
              </span>
              <span className="ml-auto text-right text-small">
                {v.amount_kind === 'about' && <About />}
                <Money amount={v.amount} currency={v.currency} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function Evidence({ offer }: { offer: IncomeOffer }) {
  const payments = [...offer.payments].sort((a, b) => (a.date < b.date ? 1 : -1))
  const newest = payments[0]
  const side = newest && compareAmounts(newest.amount, offer.draft.amount)
  return (
    <Section title="The payments it comes from" action={<BankChip />}>
      <ul className="divide-y divide-border text-small">
        {payments.map((p) => (
          <li key={p.transaction_id} className="flex flex-wrap justify-between gap-x-3 py-2 tabular-nums">
            <Link to="/transactions/$id" params={{ id: p.transaction_id }} className="rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              <DateText value={p.date} />
            </Link>
            <span className="font-medium">
              <Amount amount={p.amount.amount} currency={p.amount.currency} />
            </span>
          </li>
        ))}
      </ul>
      {!!side && (
        <p className="mt-3 flex items-start gap-1.5 text-small text-muted-foreground">
          <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          The newest was {side < 0 ? 'lower' : 'higher'} than the usual amount.
        </p>
      )}
    </Section>
  )
}

/** /commitments/income/new: by hand, or filled in from payments Ledger found (?offer). */
export function IncomeNewPage({ offer: key }: { offer?: string }) {
  const me = useMe()
  const grants = me.data?.grants
  const canWrite = holds(grants, 'income:write')
  const offers = useIncomeOffers(!!key && holds(grants, 'banking:read') && canWrite)
  const offer = offers.data?.find((o) => o.key === key)
  const waiting = !me.data ? !me.isError : !!key && holds(grants, 'banking:read') && canWrite && offers.isPending
  return (
    <section aria-labelledby="income-new-title">
      <Breadcrumb>
        <Link to="/commitments/income">Expected income</Link>
      </Breadcrumb>
      <PageHeader
        titleId="income-new-title"
        title="Add expected income"
        pending={waiting}
        description={offer ? 'Filled in from ' + plural(offer.payments.length, 'payment') + ' in your transactions. Check it before you save.' : 'Nothing is saved until the server confirms it.'}
      />
      {waiting ? (
        <LoadingState label="the form" />
      ) : me.isError && !me.data ? (
        <FailedState title="Could not load your permissions" error={me.error} onRetry={() => void me.refetch()} />
      ) : !canWrite ? (
        <NoAccess>Your role cannot add expected income (it lacks income:write).</NoAccess>
      ) : (
        <>
          {key && !offer && (
            <p role="status" className="mb-3 text-small">
              {offers.isError ? 'The payments found could not be loaded, so the form starts empty.' : 'That income is no longer offered, so the form starts empty.'}
            </p>
          )}
          <NewForm key={offer?.key ?? ''} draft={offer?.draft} offer={offer} today={me.data!.reporting?.today ?? ''} currency={me.data!.reporting?.currency ?? ''} />
        </>
      )}
    </section>
  )
}

function NewForm({ draft, offer, today, currency }: { draft?: IncomeDraft; offer?: IncomeOffer; today: string; currency: string }) {
  const nav = useNavigate()
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const onPage = useOnPage()
  const refresh = useInvalidateIncome()
  const [start] = useState(() => ({ ...valuesOf(draft, currency), ...(offer ? { start_date: offer.next_date } : {}) }))
  const [v, setV] = useState<IncomeValues>(start)
  const [local, setLocal] = useState<Problems>({})
  const formRef = useRef<HTMLFormElement>(null)
  const save = useSave<ExpectedIncome, IncomeDraft>({
    what: 'The expected income',
    mutationFn: createIncome,
    onSuccess: async (i) => {
      qc.setQueryData(incomeKey(i.id), i)
      await refresh()
      toast({ title: i.name + ' added', description: 'It is in the outlook, the month and Home from now on.' })
      if (onPage.current) await nav({ to: '/commitments/income/$id', params: { id: i.id }, ignoreBlocker: true })
    },
    onError: () => setTimeout(() => focusFirstInvalid(formRef.current)),
  })
  const dirty = !save.isSuccess && ((Object.keys(v) as (keyof IncomeValues)[]).some((k) => v[k] !== start[k]) || save.isPending || (save.isError && mayBeSaved(save.error)))
  const leave = useLeaveGuard(dirty, () => kindOfUnsaved([save.tracked]), save.tracked.drop)
  const server = serverProblems(save.error)
  const set = (e: Partial<IncomeValues>) => {
    setV((x) => ({ ...x, ...e }))
    setLocal((l) => Object.fromEntries(Object.entries(l).filter(([k]) => !(k in e))))
  }
  const accounts = useAccountChoices(offer?.account)
  const submit = () => {
    if (save.isPending) return
    const p = check(v)
    setLocal(p)
    if (Object.keys(p).length > 0) return void setTimeout(() => focusFirstInvalid(formRef.current))
    save.mutate(draftOf(v, draft?.payer_key ?? null))
  }
  return (
    <form
      ref={formRef}
      noValidate
      aria-labelledby="income-new-title"
      className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,45rem)_minmax(0,1fr)] lg:gap-5"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}    >
      {leave}
      <div className="grid min-w-0 grid-cols-1 gap-4">
        <IncomeFields v={v} set={set} errors={{ ...server.fields, ...local }} disabled={save.isPending} account={offer?.account} payer={!!draft?.payer_key} found={offer?.payments.length} />
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-4">
        <Section title="How it will look">
          <Look v={v} today={today} accountName={accounts.find((a) => a.id === v.account_id)?.name} />
          <div className="mt-3 border-t border-border pt-4">
            <FormError className="mb-3" message={server.form} />
            {!online && <p className="mb-3 text-small text-status-stale">You are offline: this cannot be saved now. What you entered stays here.</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={save.isPending || !online}>
                {save.isPending ? 'Saving…' : 'Save expected income'}
              </Button>
              <Button type="button" variant="outline" disabled={save.isPending} onClick={() => void nav({ to: '/commitments/income', ignoreBlocker: !(save.isError && mayBeSaved(save.error)) })}>
                Cancel
              </Button>
            </div>
          </div>
        </Section>
        {offer && <Evidence offer={offer} />}
      </div>
    </form>
  )
}
