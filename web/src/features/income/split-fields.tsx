import { useEffect, useId, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { AmountInput } from '@/components/amount-input'
import { Field } from '@/components/field'
import { Money } from '@/components/money'
import { SegmentedControl } from '@/components/segmented-control'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { ApiError } from '@/lib/api'
import { About } from '@/features/estimate/chips'
import { useSplitAmounts } from './api'
import { amountsInput, MOST_PARTS, newPart, type IncomeValues, type PartValues, type Problems } from './model'
import { PercentInput } from './percent-input'
import type { Money as MoneyT } from './types'
import { WeekendBox } from './weekend-box'

export interface PartAmounts {
  /** One for each part, in order; undefined while the entries are not complete or not worked out yet. */
  amounts?: MoneyT[]
  working: boolean
  /** Why the server refuses the parts as they are, or that it could not be asked. */
  problem?: string
}

/** What the parts come to, asked of the server a moment after the last edit. An answer to earlier entries is never shown. */
export function usePartAmounts(v: IncomeValues): PartAmounts {
  const now = JSON.stringify(amountsInput(v) ?? null)
  const [asked, setAsked] = useState(now)
  useEffect(() => {
    const t = setTimeout(() => setAsked(now), 350)
    return () => clearTimeout(t)
  }, [now])
  const q = useSplitAmounts(asked === 'null' ? undefined : (JSON.parse(asked) as NonNullable<ReturnType<typeof amountsInput>>))
  if (now === 'null') return { working: false }
  if (asked !== now || q.isFetching) return { working: true }
  if (q.error) return { working: false, problem: q.error instanceof ApiError && q.error.status < 500 ? (q.error.errors[0]?.message ?? q.error.message) : 'Ledger could not work out the parts just now. It does when you save.' }
  return { amounts: q.data, working: false }
}

/** The 2 to 4 parts of a salary: when each comes and how much of the whole it is. The last one is always the rest. */
export function SplitFields({ v, set, errors, disabled }: { v: IncomeValues; set: (e: Partial<IncomeValues>) => void; errors: Problems; disabled: boolean }) {
  const id = useId()
  const { amounts, working, problem } = usePartAmounts(v)
  const list = useRef<HTMLDivElement>(null)
  const change = (key: string, e: Partial<PartValues>) => set({ parts: v.parts.map((p) => (p.key === key ? { ...p, ...e } : p)) })
  const add = () => {
    const part = newPart({ share: v.parts.at(-2)?.share ?? 'percent' })
    set({ parts: [...v.parts.slice(0, -1), part, v.parts.at(-1)!] })
    setTimeout(() => list.current?.querySelector<HTMLElement>(`[data-part="${part.key}"] select`)?.focus())
  }
  const remove = (key: string) => {
    set({ parts: v.parts.filter((p) => p.key !== key) })
    setTimeout(() => document.getElementById(id + '-add')?.focus())
  }
  return (
    <div className="space-y-3">
      <div ref={list} className="space-y-3" data-testid="split-parts">
        {v.parts.map((p, i) => {
          const rest = p.share === 'rest'
          const name = id + '-part-' + i
          const amount = amounts?.[i]
          const wrong = errors[`parts.${i}.figure`]
          return (
            <div key={p.key} data-part={p.key} role="group" aria-labelledby={name} className="@container rounded-xl border border-border bg-muted/40 p-3 sm:p-4">
              <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
                <h3 id={name} className="text-sm font-semibold">
                  {rest ? 'The rest' : 'Part ' + (i + 1)}
                </h3>
                <span data-testid="part-amount" className="ml-auto max-w-full text-right text-small">
                  {amount ? (
                    <>
                      {v.amount_kind === 'about' && <About />}
                      <Money amount={amount.amount} currency={amount.currency} fit alignEnd />
                    </>
                  ) : (
                    <span className="text-xs text-muted-foreground">{working ? 'Working it out…' : 'Not worked out yet'}</span>
                  )}
                </span>
                {!rest && v.parts.length > 2 && (
                  <Button type="button" variant="ghost" size="icon" disabled={disabled} aria-label={'Remove part ' + (i + 1)} onClick={() => remove(p.key)} className="-my-1 -mr-1.5">
                    <X aria-hidden className="size-4" />
                  </Button>
                )}
              </div>
              <div className="mt-2 grid grid-cols-1 items-start gap-x-5 gap-y-3 @min-[34rem]:grid-cols-2">
                <div className="flex min-w-0 flex-wrap items-start gap-3">
                  <Field label="Comes" name="comes" className="min-w-[min(9.5rem,100%)] flex-1">
                    {(f) => (
                      <Select {...f} value={p.kind} disabled={disabled} onChange={(e) => change(p.key, { kind: e.target.value as PartValues['kind'], weekend: 'before' })}>
                        <option value="day_of_month">On a day of the month</option>
                        <option value="last_working_day">On the last working day</option>
                      </Select>
                    )}
                  </Field>
                  {p.kind === 'day_of_month' ? (
                    <Field label="Day" name="part-day" error={errors[`parts.${i}.day`]} className="w-20 max-w-full">
                      {(f) => <Input {...f} inputMode="numeric" autoComplete="off" maxLength={2} value={p.day} disabled={disabled} onChange={(e) => change(p.key, { day: e.target.value })} />}
                    </Field>
                  ) : (
                    errors[`parts.${i}.day`] && (
                      <p role="alert" className="basis-full text-xs font-medium text-status-error">
                        {errors[`parts.${i}.day`]}
                      </p>
                    )
                  )}
                </div>
                {rest ? (
                  <p className="text-small text-muted-foreground @min-[34rem]:pt-7">What the other parts leave of the whole.</p>
                ) : (
                  <div className="flex min-w-0 flex-wrap items-start gap-3">
                    <div className="max-w-full min-w-0 space-y-1">
                      <p className="text-sm font-medium">How much</p>
                      <SegmentedControl
                        label={'Part ' + (i + 1) + ' is given as'}
                        segments={[
                          { key: 'percent', label: 'Percent' },
                          { key: 'amount', label: 'Amount' },
                        ]}
                        value={p.share as 'percent' | 'amount'}
                        disabled={disabled}
                        onChange={(share) => share !== p.share && change(p.key, { share, figure: '' })}
                      />
                    </div>
                    <Field label={p.share === 'percent' ? 'Percent' : 'Amount' + (v.currency ? ' in ' + v.currency : '')} name="part-figure" error={wrong} className="min-w-[min(7rem,100%)] flex-1">
                      {(f) =>
                        p.share === 'percent' ? (
                          <PercentInput {...f} value={p.figure} disabled={disabled} onChange={(e) => change(p.key, { figure: e.target.value })} />
                        ) : (
                          <AmountInput as={Input} {...f} autoComplete="off" value={p.figure} disabled={disabled} onChange={(e) => change(p.key, { figure: e.target.value })} />
                        )
                      }
                    </Field>
                  </div>
                )}
              </div>
              {p.kind === 'day_of_month' && <WeekendBox value={p.weekend} error={errors[`parts.${i}.weekend`]} disabled={disabled} onChange={(weekend) => change(p.key, { weekend })} className="mt-1 -mb-1.5" />}
            </div>
          )
        })}
      </div>
      {(problem || errors.parts) && (
        <p role="alert" className="text-small font-medium text-status-error">
          {errors.parts ?? problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button id={id + '-add'} type="button" variant="outline" size="sm" disabled={disabled || v.parts.length >= MOST_PARTS} onClick={add}>
          <Plus aria-hidden className="size-4" />
          Add a part
        </Button>
        <p className="text-xs text-muted-foreground">{v.parts.length >= MOST_PARTS ? 'Four parts are the most.' : 'Two to four parts. Together they are always the whole salary.'}</p>
      </div>
    </div>
  )
}
