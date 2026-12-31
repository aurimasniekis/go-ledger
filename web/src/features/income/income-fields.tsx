import { useId, useState } from 'react'
import { AmountInput } from '@/components/amount-input'
import { Section } from '@/components/card'
import { Field } from '@/components/field'
import { SegmentedControl } from '@/components/segmented-control'
import { Switch } from '@/components/switch'
import { DateInput } from '@/components/ui/date-input'
import { Input, Select } from '@/components/ui/input'
import { holds, useMe } from '@/lib/auth'
import { useBankAccounts } from '@/features/bank-data/api'
import { formatCount } from '@/lib/format'
import { cn } from '@/lib/utils'
import { type IncomeValues, type Problems } from './model'
import type { IncomeAccount } from './types'

/** The accounts to choose from, or none where the caller may not read them. */
export function useAccountChoices(known: IncomeAccount | null | undefined): IncomeAccount[] {
  const can = holds(useMe().data?.grants, 'connections:read')
  const q = useBankAccounts(can)
  const list = (q.data ?? []).map((a) => ({ id: a.id, name: a.name || a.product || a.institution.name, institution: a.institution.name }))
  return known && !list.some((a) => a.id === known.id) ? [known, ...list] : list
}

/** The fields of an expected income, shared by the page that adds one and the Sheet that changes one. */
export function IncomeFields({ v, set, errors, disabled, account, payer, found, bare = false }: { v: IncomeValues; set: (e: Partial<IncomeValues>) => void; errors: Problems; disabled: boolean; account?: IncomeAccount | null; /** Whether the payer is known, so Ledger can link on its own. */ payer: boolean; /** How many payments the form was filled from. */ found?: number; /** In a Sheet: no cards. */ bare?: boolean }) {
  const id = useId()
  const accounts = useAccountChoices(account)
  // The checkbox has no word for "the working day after". An income that has it (from the API) keeps it until somebody
  // chooses otherwise, also after ticking and unticking.
  const [after] = useState(v.weekend === 'after')
  /** A date that is typed in part is not a value yet: it is kept as a mark, so that saving names the field. */
  const entry = (k: 'start_date' | 'end_date', ok: boolean) => {
    if (v.unread.includes(k) === ok) set({ unread: ok ? v.unread.replace(k, '') : v.unread + k })
  }
  const what = (
    <div className="space-y-3">
      <Field label="Name" name="name" error={errors.name}>
        {(p) => <Input {...p} data-autofocus="" autoComplete="off" maxLength={100} value={v.name} disabled={disabled} onChange={(e) => set({ name: e.target.value })} />}
      </Field>
      <div className="@container">
        <div className="grid grid-cols-1 items-start gap-3 @min-[34rem]:grid-cols-[auto_minmax(0,1fr)_7rem]">
          <div className="space-y-1">
            <p className="text-sm font-medium">The amount is</p>
            <SegmentedControl
              label="The amount is"
              segments={[
                { key: 'exact', label: 'Exact' },
                { key: 'about', label: 'About' },
              ]}
              value={v.amount_kind}
              disabled={disabled}
              onChange={(amount_kind) => set({ amount_kind })}
            />
          </div>
          <Field label="Usual amount" name="amount" error={errors.amount} hint={found ? 'The middle of the ' + formatCount(found) + ' payments.' : undefined}>
            {(p) => <AmountInput as={Input} {...p} autoComplete="off" value={v.amount} disabled={disabled} onChange={(e) => set({ amount: e.target.value })} />}
          </Field>
          <Field label="Currency" name="currency" error={errors.currency}>
            {(p) => <Input {...p} autoComplete="off" maxLength={3} value={v.currency} disabled={disabled} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />}
          </Field>
        </div>
      </div>
      <Field label="Account" name="account_id" error={errors.account_id} hint={v.account_id ? undefined : 'Without an account the income is listed, but no outlook counts it.'}>
        {(p) => (
          <Select {...p} value={v.account_id} disabled={disabled} onChange={(e) => set({ account_id: e.target.value })}>
            <option value="">No account</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}, {a.institution}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <p className="text-xs text-muted-foreground">
        {v.amount_kind === 'about'
          ? payer
            ? 'Within 10 % of it a payment from this payer is linked on its own. Anything further off is asked.'
            : 'The first payment is asked about, and your answer tells Ledger who pays. After that, one within 10 % is linked on its own.'
          : 'A payment of exactly this much near the day is linked on its own. Anything else is asked.'}
      </p>
    </div>
  )
  const when = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="max-w-full min-w-0 space-y-1">
        <p className="text-sm font-medium">Repeats</p>
        <SegmentedControl
          label="Repeats"
          segments={[
            { key: 'day_of_month', label: 'On a day of the month' },
            { key: 'last_working_day', label: 'Last working day' },
            { key: 'every_weeks', label: 'Every few weeks' },
          ]}
          value={v.kind}
          disabled={disabled}
          onChange={(kind) => set({ kind, every: (kind === 'every_weeks') !== (v.kind === 'every_weeks') ? (kind === 'every_weeks' ? '2' : '1') : v.every })}
        />
        {errors.kind && <p className="text-xs font-medium text-status-error">{errors.kind}</p>}
        </div>
        <Field label={v.kind === 'every_weeks' ? 'Every how many weeks' : 'Every how many months'} name="every" error={errors.every} className="w-44 max-w-full">
          {(p) => <Input {...p} inputMode="numeric" autoComplete="off" maxLength={2} value={v.every} disabled={disabled} onChange={(e) => set({ every: e.target.value })} />}
        </Field>
        <p className="-mt-1 basis-full text-xs text-muted-foreground">
          {v.kind === 'every_weeks' ? 'Counted from the first time. ' : ''}Working days are Monday to Friday. Public holidays are not known to Ledger.
        </p>
      </div>
      <div className="@container">
        <div className="grid grid-cols-1 items-start gap-3 @min-[26rem]:grid-cols-2">
          {v.kind === 'day_of_month' && (
            <Field label="Day of the month" name="day" error={errors.day} hint="31 is the last day of each month.">
              {(p) => <Input {...p} inputMode="numeric" autoComplete="off" maxLength={2} value={v.day} disabled={disabled} onChange={(e) => set({ day: e.target.value })} />}
            </Field>
          )}
          {v.kind !== 'last_working_day' && (
            <div className={cn('text-sm', v.kind === 'day_of_month' ? '@min-[26rem]:pt-6' : 'col-span-full')}>
              <label className="flex min-h-9 items-start gap-2.5 py-1.5 max-lg:min-h-11 max-lg:py-2.5">
                <input
                  type="checkbox"
                  name="weekend"
                  checked={v.weekend === 'before'}
                  disabled={disabled}
                  aria-invalid={errors.weekend ? true : undefined}
                  aria-describedby={errors.weekend || v.weekend === 'after' ? id + '-weekend' : undefined}
                  onChange={(e) => set({ weekend: e.target.checked ? 'before' : after ? 'after' : 'same' })}
                  className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                />
                <span className="min-w-0">If that is not a working day, the last working day before</span>
              </label>
              {(errors.weekend || v.weekend === 'after') && (
                <div id={id + '-weekend'} className="ml-6.5 text-xs">
                  {errors.weekend && <p className="font-medium text-status-error">{errors.weekend}</p>}
                  {v.weekend === 'after' && (
                    <p className="text-muted-foreground">
                      Now it moves to the Monday after.{' '}
                      <button type="button" disabled={disabled} onClick={() => set({ weekend: 'same' })} className="rounded-sm font-medium text-link underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                        Keep the day itself
                      </button>
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
          <Field label="First time" name="start_date" error={errors.start_date}>
            {(p) => <DateInput {...p} pickerLabel="Choose the first day" value={v.start_date} disabled={disabled} onChange={(start_date) => set({ start_date })} onEntry={(ok) => entry('start_date', ok)} />}
          </Field>
          <Field label="Last time (optional)" name="end_date" error={errors.end_date} hint="Empty means it goes on.">
            {(p) => <DateInput {...p} pickerLabel="Choose the last day" value={v.end_date} disabled={disabled} onChange={(end_date) => set({ end_date })} onEntry={(ok) => entry('end_date', ok)} />}
          </Field>
        </div>
      </div>
      <div className="flex items-start justify-between gap-3 border-t border-border pt-3 text-sm">
        <span className="min-w-0">
          <span id={id + '-stretch'} className="font-medium">
            Starts a new stretch in the outlook
          </span>
          <span id={id + '-stretch-hint'} className="block text-xs text-muted-foreground">
            Turn it off for a small regular sum.
          </span>
        </span>
        <Switch checked={v.starts_stretch} disabled={disabled} onChange={(starts_stretch) => set({ starts_stretch })} labelledBy={id + '-stretch'} describedBy={id + '-stretch-hint'} />
      </div>
    </div>
  )
  if (bare)
    return (
      <div className="space-y-4">
        {what}
        <div className="border-t border-border pt-4">{when}</div>
      </div>
    )
  return (
    <>
      <Section title="What comes in">{what}</Section>
      <Section title="When it comes">{when}</Section>
    </>
  )
}
