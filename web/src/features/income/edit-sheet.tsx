import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { FormError } from '@/components/form-error'
import { Sheet, SheetContent } from '@/components/sheet'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { useOnline } from '@/lib/connection'
import { isVersionConflict } from '@/lib/optimistic-save'
import { useSave, type Sent } from '@/lib/saves'
import { useSheetForm, type FormMembers } from '@/lib/sheet-form'
import { Link } from '@tanstack/react-router'
import { incomeKey, patchIncome, patchSplit, splitKey, useInvalidateIncome } from './api'
import { IncomeFields } from './income-fields'
import { serverProblems } from './income-new-page'
import { check, isSplit, partDay, partsOf, patchOf, sameParts, splitPatchOf, stillWrong, valuesOf, WEEKEND_CHOICES, type IncomeValues, type Problems } from './model'
import type { IncomeDraft, IncomeEntry, SplitDraft } from './types'

const LINK = 'rounded-sm font-medium text-link underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const KIND = { day_of_month: 'on a day of the month', last_working_day: 'last working day', every_weeks: 'every few weeks' } as const
const MEMBERS: FormMembers<IncomeEntry, IncomeValues> = {
  name: { label: 'Name' },
  amount: { label: 'Usual amount' },
  currency: { label: 'Currency' },
  amount_kind: { label: 'The amount is' },
  account_id: { label: 'Account', show: (a) => (a ? 'another account' : 'no account') },
  kind: { label: 'Repeats', show: (k) => KIND[k] },
  day: { label: 'Day of the month' },
  every: { label: 'Every how many' },
  weekend: { label: 'When that is not a working day', show: (w) => WEEKEND_CHOICES[w].toLowerCase() },
  start_date: { label: 'First time' },
  end_date: { label: 'Last time', show: (d) => d || 'goes on' },
  starts_stretch: { label: 'Starts a new stretch' },
  notes: { label: 'Notes' },
  split: { label: 'How often' },
  // The days in words; what each part is of the whole is in the form.
  parts: { label: 'Parts', same: sameParts, show: (p) => partsOf({ parts: p, currency: '' }).map((x) => partDay(x.schedule)).join(', ') },
  // No member of the income: only which dates are typed in part.
  unread: { label: 'Dates' },
}

/** Changes an income. Days that are past keep what was expected of them; the change counts from now on. */
export function EditIncomeSheet({ income: latest, focusBack, onClose, onEnd }: { income: IncomeEntry; focusBack: () => boolean; onClose: () => void; /** Asks whether it no longer comes; absent once it has ended. */ onEnd?: () => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const refresh = useInvalidateIncome()
  const key = isSplit(latest) ? splitKey(latest.id) : incomeKey(latest.id)
  const [local, setLocal] = useState<Problems>({})
  const m = useSave<IncomeEntry, { on: IncomeEntry; body: Partial<IncomeDraft> | Partial<SplitDraft> }>({
    what: 'The expected income',
    sends: ({ on, body }): Sent => ({ version: on.version, values: body as Record<string, unknown> }),
    mutationFn: ({ on, body }): Promise<IncomeEntry> => (isSplit(on) ? patchSplit(on.id, on.version, body) : patchIncome(on.id, on.version, body)),
    onSuccess: async (i) => {
      qc.setQueryData(key, i)
      await refresh()
      f.saved(i.name + ' saved.')
      toast({ title: i.name + ' saved', description: 'Days that are past keep what was expected of them.' })
    },
    onError: (e) => {
      if (isVersionConflict(e)) void qc.invalidateQueries({ queryKey: key })
    },
  })
  const f = useSheetForm<IncomeEntry, IncomeValues>({ latest, draftOf: (i) => valuesOf(i), members: MEMBERS, error: m.error, pending: m.isPending, save: m.tracked, onClose })
  const on = f.s!
  const body = isSplit(on) ? splitPatchOf(on, f.v) : patchOf(on, f.v)
  const nothing = Object.keys(body).length === 0
  const server = serverProblems(m.error)
  const submit = () => {
    if (m.isPending || nothing) return
    const p = check(f.v)
    setLocal(p)
    if (Object.keys(p).length > 0) return f.refused()
    m.mutate({ on, body })
  }
  return (
    <Sheet open onOpenChange={f.onOpenChange}>
      {f.closeQuestion}
      <SheetContent
        title={'Change ' + on.name}
        description="The change counts from now on. Days that are past keep what was expected of them."
        focusInstead={focusBack}
        form={{
          ...f.form,
          onSubmit: (e) => {
            e.preventDefault()
            submit()
          },
        }}
        footer={
          <>
            <Button type="button" variant="outline" onClick={f.cancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={m.isPending || nothing || !online}>
              {m.isPending ? 'Saving…' : 'Save changes'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormError message={f.conflict ?? server.form} />
          {f.changedElsewhere}
          {!online && <p className="text-small text-status-stale">You are offline: this cannot be saved now.</p>}
          <IncomeFields
            bare
            kept
            note={
              !isSplit(on) &&
              on.schedule.kind !== 'every_weeks' && (
                <p className="text-xs text-muted-foreground">
                  A salary paid in parts is added as a new one, and this one is ended.{' '}
                  <Link to="/commitments/income/new" search={{ parts_of: on.id }} className={LINK}>
                    Add it in parts
                  </Link>
                  {onEnd && (
                    <>
                      {' · '}
                      <button type="button" onClick={onEnd} className={LINK}>
                        End this one…
                      </button>
                    </>
                  )}
                </p>
              )
            }
            v={f.v}
            set={(e) => {
              f.set(e)
              setLocal((l) => stillWrong(l, e))
            }}
            errors={{ ...server.fields, ...local }}
            disabled={m.isPending}
            account={on.account}
            payer={!!on.payer_key}
          />
        </div>
      </SheetContent>
    </Sheet>
  )
}
