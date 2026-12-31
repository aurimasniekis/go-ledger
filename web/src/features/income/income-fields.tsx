import { useId, type ReactNode } from 'react'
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
import { type IncomeValues, type Problems } from './model'
import { SplitFields } from './split-fields'
import type { IncomeAccount } from './types'
import { WeekendBox } from './weekend-box'

type Often = 'month' | 'parts' | 'weeks'

/** The accounts to choose from, or none where the caller may not read them. */
export function useAccountChoices(known: IncomeAccount | null | undefined): IncomeAccount[] {
  const can = holds(useMe().data?.grants, 'connections:read')
  const q = useBankAccounts(can)
  const list = (q.data ?? []).map((a) => ({ id: a.id, name: a.name || a.product || a.institution.name, institution: a.institution.name }))
  return known && !list.some((a) => a.id === known.id) ? [known, ...list] : list
}

/** The fields of an expected income, shared by the page that adds one and the Sheet that changes one. */
export function IncomeFields({ v, set, errors, disabled, account, payer, found, bare = false, kept = false, note }: { v: IncomeValues; set: (e: Partial<IncomeValues>) => void; errors: Problems; disabled: boolean; account?: IncomeAccount | null; /** Whether the payer is known, so Ledger can link on its own. */ payer: boolean; /** How many payments the form was filled from. */ found?: number; /** In a Sheet: no cards. */ bare?: boolean; /** Changing one that exists: a single income does not become a split one, nor the other way round. */ kept?: boolean; /** Under "How often". */ note?: ReactNode }) {
  const id = useId()
  const accounts = useAccountChoices(account)
  /** A date that is typed in part is not a value yet: it is kept as a mark, so that saving names the field. */
  const entry = (k: 'start_date' | 'end_date', ok: boolean) => {
    if (v.unread.includes(k) === ok) set({ unread: ok ? v.unread.replace(k, '') : v.unread + k })
  }
  const often: Often = v.split ? 'parts' : v.kind === 'every_weeks' ? 'weeks' : 'month'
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
          <Field label={v.split ? 'Whole salary of a month' : 'Usual amount'} name="amount" error={errors.amount} hint={found && !v.split ? 'The middle of the ' + formatCount(found) + ' payments.' : undefined}>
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
          : (v.split ? 'A payment of exactly a part’s amount' : 'A payment of exactly this much') + ' near the day is linked on its own. Anything else is asked.'}
      </p>
    </div>
  )
  const when = (
    <div className="space-y-3">
      {!(kept && v.split) && (
        <div className="max-w-full min-w-0 space-y-1">
          <p className="text-sm font-medium">How often</p>
          <SegmentedControl
            label="How often"
            segments={[{ key: 'month' as Often, label: 'Once a month' }, ...(kept ? [] : [{ key: 'parts' as Often, label: 'In parts' }]), { key: 'weeks' as Often, label: 'By weeks' }]}
            value={often}
            disabled={disabled}
            onChange={(to) => {
              if (to === often) return
              const weeks = to === 'weeks'
              set({ split: to === 'parts', ...(weeks !== (v.kind === 'every_weeks') ? { kind: weeks ? 'every_weeks' : 'day_of_month', every: weeks ? '2' : '1' } : {}) })
            }}
          />
          {errors.kind && <p className="text-xs font-medium text-status-error">{errors.kind}</p>}
          <p className="text-xs text-muted-foreground">
            {v.split ? 'One salary, paid on two to four days of each month. ' : v.kind === 'every_weeks' ? 'Counted from the first time. ' : ''}Working days are Monday to Friday. Public holidays are not known to Ledger.
          </p>
          {note}
        </div>
      )}
      {v.split ? (
        <SplitFields v={v} set={set} errors={errors} disabled={disabled} />
      ) : (
        <div className="flex flex-wrap items-start gap-3">
          {v.kind !== 'every_weeks' && (
            <div className="max-w-full min-w-0 space-y-1">
              <p className="text-sm font-medium">It comes on</p>
              <SegmentedControl
                label="It comes on"
                segments={[
                  { key: 'day_of_month', label: 'A day of the month' },
                  { key: 'last_working_day', label: 'The last working day' },
                ]}
                value={v.kind}
                disabled={disabled}
                onChange={(kind) => set({ kind })}
              />
            </div>
          )}
          <Field label={v.kind === 'every_weeks' ? 'Every how many weeks' : 'Every how many months'} name="every" error={errors.every} hint={v.kind === 'every_weeks' ? '1 is every week.' : undefined} className="w-44 max-w-full">
            {(p) => <Input {...p} inputMode="numeric" autoComplete="off" maxLength={2} value={v.every} disabled={disabled} onChange={(e) => set({ every: e.target.value })} />}
          </Field>
        </div>
      )}
      <div className="@container">
        <div className="grid grid-cols-1 items-start gap-3 @min-[26rem]:grid-cols-2">
          {!v.split && v.kind === 'day_of_month' && (
            <Field label="Day of the month" name="day" error={errors.day} hint="31 is the last day of each month.">
              {(p) => <Input {...p} inputMode="numeric" autoComplete="off" maxLength={2} value={v.day} disabled={disabled} onChange={(e) => set({ day: e.target.value })} />}
            </Field>
          )}
          {!v.split && v.kind !== 'last_working_day' && (
            <WeekendBox value={v.weekend} error={errors.weekend} disabled={disabled} onChange={(weekend) => set({ weekend })} className={v.kind === 'day_of_month' ? '@min-[26rem]:pt-6' : 'col-span-full'} />
          )}
          <Field label="First time" name="start_date" error={errors.start_date} hint={v.split ? 'No part comes before it.' : undefined}>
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
