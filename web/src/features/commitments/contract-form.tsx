import { useEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Info, TriangleAlert } from 'lucide-react'
import { AmountInput } from '@/components/amount-input'
import { useAnnounce } from '@/components/announcer'
import { Section } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { focusFirstInvalid } from '@/components/form-parts'
import { Amount, DateText } from '@/components/formatted'
import { useLeaveGuard } from '@/components/leave-guard'
import { SegmentedControl } from '@/components/segmented-control'
import { Button } from '@/components/ui/button'
import { DateInput } from '@/components/ui/date-input'
import { Input, Select } from '@/components/ui/input'
import { splitErrors } from '@/lib/api'
import { useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { kindOfUnsaved, mayBeSaved, notConfirmedText, Unanswered, useSave } from '@/lib/saves'
import { CONTRACT_KINDS } from '@/features/spending/contract-note'
import { contractKey, deleteContract, recurringPrefix, setContract, useInvalidate } from '@/features/spending/api'
import type { Contract, ContractKind } from '@/features/spending/types'
import { commitmentKey, getCommitment, patchCommitment, useInvalidateCommitments } from './api'
import { todayIso } from './form-model'
import type { Commitment } from './types'

const AMOUNTS = [
  ['total', 'Total in the contract', 'What it says is paid over its whole life.'],
  ['deposit', 'Paid at the start', 'A deposit or first payment.'],
  ['final', 'Closing payment', 'A final or buy-out payment.'],
  ['paid_before', 'Paid before Ledger', 'Instalments paid before your transactions start.'],
] as const
/** What only a contract with an end can say. */
const NEEDS_END = ['total', 'final']

const FIELDS = ['kind', 'signed_on', 'paid_before_count', 'total', 'deposit', 'final', 'paid_before']

type Ends = 'date' | 'open'

/**
 * Adds or changes a contract. When it ends is a fact of the commitment, so a changed end is saved there first and the
 * contract after it. When only the first is saved, the form says so, and trying again sends the contract alone. Taking the
 * end from a fixed term goes the other way round: the server refuses that while the contract is still one.
 */
export function ContractForm({ commitment, contract, onDone }: { commitment: Commitment; contract: Contract | null; onDone: () => void }) {
  const qc = useQueryClient()
  const nav = useNavigate()
  const online = useOnline()
  const announce = useAnnounce()
  const invalidate = useInvalidate()
  const invalidateCommitments = useInvalidateCommitments()
  const today = useMe().data?.reporting?.today ?? todayIso()
  const [start] = useState(() => ({
    ends: (commitment.end_date ? 'date' : 'open') as Ends,
    end: commitment.end_date ?? '',
    // Without an end it is not a fixed term, whatever was recorded while it had one.
    kind: (contract && (commitment.end_date || contract.kind !== 'fixed_term') ? contract.kind : commitment.end_date ? 'fixed_term' : '') as ContractKind | '',
    signed_on: contract?.signed_on ?? '',
    count: contract?.paid_before_count ? String(contract.paid_before_count) : '',
    ...(Object.fromEntries(AMOUNTS.map(([k]) => [k, contract?.[k]?.amount ?? ''])) as Record<(typeof AMOUNTS)[number][0], string>),
  }))
  const [v, setV] = useState(start)
  /** Dates typed in part: their text is not a date yet, so the value does not show it. */
  const [unread, setUnread] = useState({ end: false, signed_on: false })
  const [local, setLocal] = useState<Partial<Record<'end' | 'kind' | 'signed_on', string>>>({})
  const [removal, setRemoval] = useState({ confirmed: false, missing: false })
  const [removing, setRemoving] = useState(false)
  /** The end date this form saved, once it did. */
  const [saved, setSaved] = useState<{ end: string | null }>()
  /** The contract was saved before the end date could be taken away. */
  const [contractSaved, setContractSaved] = useState(false)
  const [failed, setFailed] = useState<'end' | 'contract'>('contract')
  const [unanswered] = useState(() => new Unanswered())
  const formRef = useRef<HTMLFormElement>(null)
  const noticeRef = useRef<HTMLDivElement>(null)
  const currency = commitment.amount.currency
  const end = v.ends === 'date' ? v.end : null
  const set = (e: Partial<typeof v>) => {
    setV((x) => ({ ...x, ...e }))
    setLocal((l) => Object.fromEntries(Object.entries(l).filter(([k]) => !(k in e) && !(k === 'end' && 'ends' in e))))
  }
  const done = async () => {
    await invalidate(contractKey(commitment.id), recurringPrefix)
    onDone()
  }
  const saveContract = async () => {
    setFailed('contract')
    const now = await setContract(commitment.id, contract?.version, {
      kind: v.kind,
      signed_on: v.signed_on || undefined,
      paid_before_count: v.count.trim() ? Number(v.count) : undefined,
      ...Object.fromEntries(AMOUNTS.map(([k]) => [k, v[k].trim() ? { amount: v[k].trim(), currency } : undefined])),
    })
    // A next try needs its version. A contract just added stays out of the page's data until the form is done with it.
    if (contract) qc.setQueryData(contractKey(commitment.id), now)
  }
  const save = useSave<void>({
    what: 'The contract',
    mutationFn: async () => {
      const contractFirst = end === null && !!commitment.end_date && contract?.kind === 'fixed_term'
      if (contractFirst) {
        await saveContract()
        setContractSaved(true)
      }
      if (end !== commitment.end_date) {
        setFailed('end')
        const now = await unanswered.save(
          { version: commitment.version, values: { end_date: end } },
          () => patchCommitment(commitment.id, commitment.version, { end_date: end }),
          () => getCommitment(commitment.id),
        )
        qc.setQueryData(commitmentKey(commitment.id), now)
        setSaved({ end })
        void invalidateCommitments()
      }
      if (!contractFirst) await saveContract()
    },
    onSuccess: async () => {
      announce('Contract saved.')
      await done()
    },
    onError: (e) => {
      // What may be stored is read, so that this page shows it instead of asking to send it twice.
      if (mayBeSaved(e)) void invalidate(contractKey(commitment.id))
      else if (failed === 'end') void invalidateCommitments()
    },
  })
  const onlyEnd = save.isError && failed === 'contract' && !!saved
  const onlyContract = save.isError && failed === 'end' && contractSaved
  const half = onlyEnd || onlyContract
  const dirty = !save.isSuccess && ((Object.keys(v) as (keyof typeof v)[]).some((k) => v[k] !== start[k]) || save.isPending || save.isError)
  const leave = useLeaveGuard(dirty, () => kindOfUnsaved([save.tracked]), save.tracked.drop)
  useEffect(() => {
    if (half) noticeRef.current?.focus()
  }, [half, save.failureCount, save.submittedAt])
  const errors = splitErrors(save.error, [...FIELDS, 'end_date'])
  const lost = !!save.error && mayBeSaved(save.error)
  const message = !save.error || half ? undefined : lost ? notConfirmedText(save.error, 'It may be saved: check this page before you try again.') : errors.form
  // An end before today takes unpaid due dates away, also overdue ones: it is asked about, as on the commitment.
  const past = !!end && end < today && end !== commitment.end_date
  const kinds = (Object.keys(CONTRACT_KINDS) as ContractKind[]).filter((k) => v.ends === 'date' || k !== 'fixed_term')
  const submit = () => {
    if (save.isPending) return
    const p: typeof local = {}
    if (v.ends === 'date') {
      if (unread.end || !v.end) p.end = 'Enter the last day as YYYY-MM-DD, or choose “No end yet”.'
      else if (v.end < commitment.start_date) p.end = 'The last day cannot be before the start, ' + commitment.start_date + '.'
    }
    if (!v.kind) p.kind = 'Choose what kind of contract it is.'
    if (unread.signed_on) p.signed_on = 'Enter the day as YYYY-MM-DD, or leave it empty.'
    setLocal(p)
    const ask = past && !p.end && !removal.confirmed
    setRemoval((r) => ({ ...r, missing: ask }))
    if (Object.keys(p).length > 0 || ask) return void setTimeout(() => focusFirstInvalid(formRef.current))
    save.mutate()
  }
  const cancel = () => {
    if (contract) onDone()
    else void nav({ to: '/commitments/$id', params: { id: commitment.id }, ignoreBlocker: !lost })
  }
  const busy = save.isPending
  const deposit = /^\d+(\.\d+)?$/.test(v.deposit.trim()) ? v.deposit.trim() : ''
  return (
    <form
      ref={formRef}
      noValidate
      aria-label={contract ? 'Change the contract' : 'Add a contract'}
      className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,45rem)_minmax(0,1fr)] lg:gap-5"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      {leave}
      {half && (
        <div ref={noticeRef} tabIndex={-1} role="alert" data-testid="contract-half-saved" className="flex items-start gap-3 rounded-card border border-status-overdue bg-surface p-4 shadow-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:p-5 lg:col-span-2">
          <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-xl bg-status-overdue-bg text-status-overdue">
            <TriangleAlert className="size-4" />
          </span>
          <div className="min-w-0">
            <h2 className="text-heading font-semibold">
              {onlyEnd ? 'The end date is saved, the contract is not' + (lost ? ' confirmed' : '') : 'The contract is saved, the end date is ' + (lost ? 'not confirmed' : 'still there')}
            </h2>
            <p className="mt-1 text-small text-muted-foreground">
              {onlyContract ? (
                <>
                  {!lost && commitment.end_date && (
                    <>
                      The commitment still ends on <DateText value={commitment.end_date} />.{' '}
                    </>
                  )}
                  {lost ? 'The server did not answer when the end date was taken away.' : (errors.form ?? errors.fields.end_date)} Your entries are still here: try again to take the end date away.
                </>
              ) : (
                <>
                  {saved?.end ? (
                    <>
                      The commitment now ends on <DateText value={saved.end} />.{' '}
                    </>
                  ) : (
                    'The commitment now has no end date. '
                  )}
                  {lost ? 'The server did not answer when the contract was saved.' : (errors.form ?? 'The contract was refused: see the marked fields.')} Your entries are still here, and trying again saves only the contract.
                </>
              )}
            </p>
          </div>
        </div>
      )}
      <div className="grid min-w-0 grid-cols-1 gap-4">
        <Section title="When does it end?">
          <SegmentedControl
            label="When does it end?"
            segments={[
              { key: 'date', label: 'On a date' },
              { key: 'open', label: 'No end yet' },
            ]}
            value={v.ends}
            disabled={busy}
            onChange={(ends) => {
              if (ends === v.ends) return
              set({ ends, kind: ends === 'open' ? (v.kind === 'fixed_term' ? '' : v.kind) : v.kind || 'fixed_term' })
              setUnread((u) => ({ ...u, end: false }))
            }}
          />
          {v.ends === 'date' ? (
            <div className="mt-3 space-y-3">
              <Field label="Last day" name="end_date" error={local.end ?? errors.fields.end_date} className="max-w-64">
                {(p) => <DateInput {...p} pickerLabel="Choose the last day" value={v.end} disabled={busy} onChange={(x) => set({ end: x })} onEntry={(ok) => setUnread((u) => ({ ...u, end: !ok }))} />}
              </Field>
              <p className="text-small text-muted-foreground">No payment is expected after it. Saving also writes this date to the commitment.</p>
              {past && (
                <div className="space-y-2 rounded-xl border border-status-error bg-status-error-bg p-3 text-small" data-testid="removal-warning">
                  <p className="font-medium text-status-error">
                    <DateText value={end} /> is before today. Unpaid due dates after it will be removed, including overdue ones, so they disappear from the monthly view and the outlook.
                  </p>
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-1 size-4"
                      checked={removal.confirmed}
                      disabled={busy}
                      aria-invalid={removal.missing || undefined}
                      onChange={(e) => setRemoval({ confirmed: e.target.checked, missing: false })}
                    />
                    <span>I understand that these due dates will be removed.</span>
                  </label>
                  {removal.missing && <p className="font-medium text-status-error">Confirm this before saving.</p>}
                </div>
              )}
            </div>
          ) : (
            <p className="mt-3 text-small text-muted-foreground">It runs on until you end it. You can set a date later, here or on the commitment.</p>
          )}
        </Section>
        <Section title="What you signed">
          <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
            <Field label="Kind" name="kind" error={local.kind ?? errors.fields.kind} hint={v.ends === 'open' ? 'Fixed term is offered with an end date.' : undefined}>
              {(p) => (
                <Select {...p} value={v.kind} disabled={busy} onChange={(e) => set({ kind: e.target.value as ContractKind })}>
                  {!v.kind && <option value="">Choose a kind</option>}
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {CONTRACT_KINDS[k]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Signed on (optional)" name="signed_on" error={local.signed_on ?? errors.fields.signed_on}>
              {(p) => <DateInput {...p} pickerLabel="Choose the day it was signed" value={v.signed_on} disabled={busy} onChange={(x) => set({ signed_on: x })} onEntry={(ok) => setUnread((u) => ({ ...u, signed_on: !ok }))} />}
            </Field>
            {/* A figure that is already recorded stays in sight, or saving would keep it unseen. */}
            {AMOUNTS.filter(([k]) => v.ends === 'date' || !NEEDS_END.includes(k) || start[k] || v[k]).map(([k, label, hint]) => (
              <Field key={k} label={label + ' (optional)'} name={k} hint={hint} error={errors.fields[k]}>
                {(p) => <AmountInput as={Input} {...p} value={v[k]} disabled={busy} onChange={(e) => set({ [k]: e.target.value })} />}
              </Field>
            ))}
            <Field label="Payments made before Ledger (optional)" name="paid_before_count" hint="How many." error={errors.fields.paid_before_count}>
              {(p) => <Input {...p} inputMode="numeric" pattern="[0-9]*" value={v.count} disabled={busy} onChange={(e) => set({ count: e.target.value })} />}
            </Field>
          </div>
        </Section>
      </div>
      <Section title="What you will see">
        <dl className="divide-y divide-border text-small [&>div]:flex [&>div]:flex-wrap [&>div]:justify-between [&>div]:gap-x-4 [&>div]:py-2 [&_dd]:font-medium [&_dt]:text-muted-foreground">
          <div>
            <dt>End date</dt>
            <dd>{v.ends === 'open' ? 'None yet' : v.end ? <><DateText value={v.end} />{saved?.end === v.end && ', saved'}</> : 'Not chosen yet'}</dd>
          </div>
          <div>
            <dt>Each time</dt>
            <dd>
              <Amount amount={commitment.amount.amount} currency={currency} />
            </dd>
          </div>
          {deposit && (
            <div>
              <dt>Paid at the start</dt>
              <dd>
                <Amount amount={deposit} currency={currency} />
              </dd>
            </div>
          )}
        </dl>
        <p className="mt-3 flex items-start gap-1.5 text-small text-muted-foreground">
          <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0">
            {v.ends === 'open' ? 'What is still to pay is not shown, because the contract has no end.' : 'What is paid so far and what is still to pay is worked out from its payments once the contract is saved.'}
          </span>
        </p>
        <div className="mt-4 space-y-3 border-t border-border pt-4">
          <FormError message={message} />
          {!online && <p className="text-small text-status-stale">You are offline: this cannot be saved now. What you entered stays here.</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !online}>
              {busy ? 'Saving…' : onlyEnd ? 'Try the contract again' : onlyContract ? 'Try again' : 'Save contract'}
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={cancel}>
              Cancel
            </Button>
            {contract && (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setRemoving(true)}>
                Remove contract
              </Button>
            )}
          </div>
        </div>
      </Section>
      {contract && (
        <ConfirmDialog
          open={removing}
          onOpenChange={setRemoving}
          title="Remove the contract?"
          description="The commitment, its due dates and its payments stay. What the contract added is forgotten."
          confirmLabel="Remove contract"
          destructive
          check="It is not known whether the contract was removed: check this page before you try again."
          onConfirm={async () => {
            await deleteContract(commitment.id, contract.version)
            await done()
          }}
        />
      )}
    </form>
  )
}
