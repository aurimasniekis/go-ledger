import { useId, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { DateInput } from '@/components/ui/date-input'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { QueryState } from '@/components/query-state'
import { ApiError } from '@/lib/api'
import { useOnline } from '@/lib/connection'
import { mayBeSaved, maybeSavedText, useSave } from '@/lib/saves'
import { spanStart } from '@/features/decisions/ask-dialog'
import { refreshSorted, startRun, useRunCount } from '@/features/sorting/api'
import type { RunKind, SortingRun } from '@/features/sorting/types'
import type { Assistant } from './types'
import { plural, reasonWords } from './words'

type Span = 'month' | 'quarter' | 'year' | 'all' | 'date'
const SPANS: [Span, string][] = [
  ['month', 'Last 30 days'],
  ['quarter', 'Last 3 months'],
  ['year', 'Last 12 months'],
  ['all', 'Everything'],
  ['date', 'From a date'],
]

/** "Sort transactions": by whom and how far back, with the count before anything starts (as ADR-0120 asks). */
export function SortDialog({ assistant, today, onClose }: { assistant: Assistant; today: string; onClose: () => void }) {
  const qc = useQueryClient()
  const online = useOnline()
  const ready = assistant.reason === 'ready'
  const [kind, setKind] = useState<RunKind>(ready ? 'assistant' : 'rules')
  const [span, setSpan] = useState<Span>('month')
  const [date, setDate] = useState('')
  const kinds = useId()
  const spans = useId()
  const dated = span !== 'date' || date !== ''
  const from = span === 'all' ? undefined : span === 'date' ? date : spanStart(span, today)
  const scope = { kind, ...(from ? { from } : {}) }
  const count = useRunCount(scope, dated)
  const n = dated && !count.isPlaceholderData ? count.data : undefined
  const save = useSave<SortingRun, number>({
    what: 'The start of sorting',
    mutationFn: (confirmed) => startRun(scope, confirmed),
    onSuccess: async () => {
      await refreshSorted(qc)
      onClose()
    },
  })
  const { usage } = assistant
  const radio = (group: string, on: boolean, pick: () => void, label: string, hint?: string, disabled = false) => (
    <label key={label} className="flex min-h-9 items-start gap-2.5 py-1.5 text-sm max-lg:min-h-11">
      <input type="radio" name={group} checked={on} disabled={disabled} onChange={pick} className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
      <span className="min-w-0">
        {label}
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  )
  const running = save.error instanceof ApiError && save.error.code === 'sorting_run_active'
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent title="Sort transactions" description="Goes over transactions that are already in Ledger. What you set by hand always stays, and you can undo the run.">
        <fieldset className="min-w-0" disabled={save.isPending}>
          <legend className="mb-1 text-sm font-semibold">With</legend>
          {radio(kinds, kind === 'assistant', () => setKind('assistant'), 'The assistant', ready ? 'Reads what it has not read before, after your rules.' : reasonWords(assistant.reason).text, !ready)}
          {radio(kinds, kind === 'rules', () => setKind('rules'), 'Your rules only', 'Nothing leaves Ledger.')}
        </fieldset>
        <fieldset className="min-w-0" disabled={save.isPending}>
          <legend className="mb-1 text-sm font-semibold">How far back</legend>
          {SPANS.map(([key, label]) => radio(spans, span === key, () => setSpan(key), label))}
          {span === 'date' && <DateInput value={date} onChange={setDate} aria-label="From date" pickerLabel="Choose the From date" className="mt-1" />}
        </fieldset>
        {dated && (
          <QueryState query={count} label="the count" stamp="none">
            {() => (
              <div role="status" className="space-y-1 text-sm" data-testid="sort-count">
                <p className="font-medium">{!n ? 'Counting…' : n.transactions === 0 ? 'There is nothing to sort in this time.' : kind === 'rules' ? plural(n.transactions, 'transaction') + ' would change.' : plural(n.transactions, 'transaction') + ' to read.'}</p>
                {n && kind === 'assistant' && n.transactions > 0 && (
                  <>
                    {n.today < n.transactions && (
                      <p>
                        Today’s limit leaves {plural(n.today, 'transaction')}: the newest are read and the rest wait. Start again on another day, or raise the limit.
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      Their details go to Anthropic, as you agreed in{' '}
                      <Link to="/admin/settings/$group" params={{ group: 'assistant' }} className="font-medium text-link underline underline-offset-4">
                        Settings
                      </Link>
                      . {assistant.credential === 'api_key' ? `This may cost money: ${usage.monthly_cost} of at most ${usage.monthly_cost_limit} US dollars were used this month.` : 'It counts against the limits of your Claude account.'}
                    </p>
                  </>
                )}
              </div>
            )}
          </QueryState>
        )}
        {save.error && (
          <p role="alert" className="text-sm text-status-error">
            {running ? 'A run is going already. Nothing more was started.' : mayBeSaved(save.error) ? 'Not confirmed: ' + maybeSavedText(save.error.message) : 'Not started: ' + save.error.message}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button disabled={!online || !n || n.transactions === 0 || (kind === 'assistant' && n.today === 0) || save.isPending} onClick={() => save.mutate(n!.transactions)}>
            {save.isPending ? 'Starting…' : n?.transactions ? 'Sort ' + plural(kind === 'assistant' ? Math.min(n.today, n.transactions) : n.transactions, 'transaction') : 'Sort'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
