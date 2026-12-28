import { useEffect, useId, useState } from 'react'
import { CheckRow } from '@/components/form-parts'
import { Button } from '@/components/ui/button'
import { DateInput } from '@/components/ui/date-input'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { QueryState } from '@/components/query-state'
import { useOptimisticSave } from '@/lib/optimistic-save'
import { ApiError } from '@/lib/api'
import { runKey, startRun, useRunPreview } from './api'
import { FixLink } from './fix-link'
import { count, reason, skippedWords, TASK_WORD } from './run-words'
import type { RunTaskPreview, SuggestionRun, SuggestionTask } from './types'

type Span = 'month' | 'quarter' | 'year' | 'all' | 'date'
const SPANS: [Span, string][] = [
  ['month', 'Last 30 days'],
  ['quarter', 'Last 3 months'],
  ['year', 'Last 12 months'],
  ['all', 'Everything'],
  ['date', 'From a date'],
]

/** The first day of a span that ends on today (the reporting zone's date, from GET /me). */
export function spanStart(span: Exclude<Span, 'all' | 'date'>, today: string): string {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number]
  if (span === 'month') return new Date(Date.UTC(y, m - 1, d - 29)).toISOString().slice(0, 10)
  const back = span === 'quarter' ? 3 : 12
  // The same day of the earlier month, or its last day when it is shorter.
  const last = new Date(Date.UTC(y, m - back, 0)).getUTCDate()
  return new Date(Date.UTC(y, m - 1 - back, Math.min(d, last))).toISOString().slice(0, 10)
}

const FIELD_WORD: Record<string, string> = {
  description: 'the description',
  amount: 'the amount',
  currency: 'the currency',
  booking_date: 'the booking date',
  merchant_name: 'the merchant name',
}
const list = (x: string[]) => (x.length < 2 ? x.join('') : x.slice(0, -1).join(', ') + ' and ' + x.at(-1))

/** Who gets what: one sentence for each provider of each chosen task. */
function sentTo(t: RunTaskPreview) {
  return t.routes.map((r, i) => {
    const fields = r.fields.filter((f) => f !== 'candidate_names').map((f) => FIELD_WORD[f] ?? f)
    if (r.fields.includes('candidate_names')) fields.push('the names of your ' + (t.task === 'categorisation' ? 'categories' : 'labels'))
    return (i === 0 ? TASK_WORD[t.task] + ': ' : 'If that provider fails: ') + list(fields) + ' go to ' + r.label + '.'
  })
}

/** "Ask for suggestions": how far back and what for, with the counts of the choice before anything is sent (ADR-0120). */
export function AskDialog({ today, grants, offline, onClose, onStarted }: { today: string; grants: readonly string[] | undefined; offline: boolean; onClose: () => void; onStarted: (r: SuggestionRun) => void }) {
  const [span, setSpan] = useState<Span>('quarter')
  const [date, setDate] = useState('')
  const [left, setLeft] = useState<SuggestionTask[]>([])
  const from = span === 'all' ? null : span === 'date' ? date : spanStart(span, today)
  const dated = span !== 'date' || date !== ''
  const preview = useRunPreview(from, dated)
  const save = useOptimisticSave<{ tasks: SuggestionTask[]; from: string | null; confirmed: Partial<Record<SuggestionTask, number>> }, SuggestionRun>({
    what: 'The start of asking for suggestions',
    queryKey: [...runKey, 'latest'],
    mutationFn: (v) => startRun(v.tasks, v.from, v.confirmed),
    onSaved: (r) => onStarted(r),
    messages: { saved: 'Asking for suggestions has started.', failed: () => '' },
  })
  const pending = save.phase === 'pending'
  const why = useId()
  const radios = useId()

  const data = dated ? preview.data : undefined
  const stale = preview.isPlaceholderData || preview.isFetching
  const chosen = data?.tasks.filter((t) => t.state === 'ready' && !left.includes(t.task)) ?? []
  const asking = chosen.filter((t) => t.will_ask > 0)
  const requests = asking.reduce((n, t) => n + t.will_ask, 0)
  // Both ask about the newest first, so one task's count is within the other's: the server's union, or the one chosen.
  const transactions = asking.length === 0 ? 0 : asking.length === 1 ? asking[0]!.will_ask : data!.transactions
  const blocked = offline
    ? 'You are offline.'
    : !dated
      ? 'Enter the date to start from.'
      : !data
        ? 'Counting…'
        : chosen.length === 0
          ? data.tasks.some((t) => t.state === 'ready')
            ? 'Choose what to ask for.'
            : 'Nothing can be asked: see the reasons above.'
          : asking.length === 0
            ? 'There is nothing to ask about in this time.'
            : stale
              ? 'Counting…'
              : ''
  const refused = save.phase === 'failed' ? save.error : null
  const running = refused instanceof ApiError && refused.code === 'suggestion_run_active'
  const { discard } = save
  useEffect(() => discard(), [span, date, left, discard])

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title="Ask for suggestions" description="Ask a model about transactions that are already in Ledger. Nothing is sent until you confirm.">
        <fieldset className="min-w-0">
          <legend className="mb-1 text-sm font-semibold">How far back</legend>
          {SPANS.map(([key, label]) => (
            <label key={key} className="flex min-h-9 items-center gap-2.5 text-sm max-lg:min-h-11">
              <input type="radio" name={radios} checked={span === key} onChange={() => setSpan(key)} className="size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
              <span className="min-w-0">{label}</span>
            </label>
          ))}
          {span === 'date' && <DateInput value={date} onChange={setDate} aria-label="From date" pickerLabel="Choose the From date" className="mt-1" />}
        </fieldset>

        {dated && (
          <QueryState query={preview} label="counts" stamp="none">
            {() => (
              <>
                <fieldset className="min-w-0">
                  <legend className="mb-1 text-sm font-semibold">What to ask for</legend>
                  {data?.tasks.map((t) => {
                    const ready = t.state === 'ready'
                    const why = ready ? undefined : reason(t.task, t.state as Exclude<RunTaskPreview['state'], 'ready'>)
                    const out = skippedWords(t.skipped)
                    return (
                      <div key={t.task}>
                        <CheckRow
                          label={TASK_WORD[t.task]}
                          checked={ready && !left.includes(t.task)}
                          disabled={!ready}
                          onChange={(on) => setLeft((cur) => (on ? cur.filter((x) => x !== t.task) : [...cur, t.task]))}
                          hint={
                            why
                              ? why.text
                              : count(t.eligible, 'transaction') + ' to ask about. ' + t.requests_left + ' of ' + t.requests_limit + ' requests left this month.' + (out ? ' Left out: ' + out + '.' : '')
                          }
                        />
                        {why?.fix && (
                          <p className="pl-6.5 text-xs empty:hidden">
                            <FixLink fix={why.fix} grants={grants} />
                          </p>
                        )}
                      </div>
                    )
                  })}
                </fieldset>
                <div role="status" className="space-y-1 text-sm" data-testid="ask-count">
                  {asking.length > 0 && (
                    <p className="font-medium">
                      {count(transactions, 'transaction')}, {count(requests, 'request')}.
                    </p>
                  )}
                  {chosen
                    .filter((t) => t.eligible > t.will_ask)
                    .map((t) => (
                      <p key={t.task}>
                        {TASK_WORD[t.task]}: there are {t.eligible} to ask about and {t.requests_left} requests left, so the newest {t.will_ask} are asked and the rest are not.
                      </p>
                    ))}
                </div>
                {asking.length > 0 && (
                  <div className="space-y-1 text-xs text-muted-foreground" data-testid="ask-sends">
                    {asking.flatMap(sentTo).map((s) => (
                      <p key={s}>{s}</p>
                    ))}
                    <p>The provider may charge for each request.</p>
                    {asking.some((t) => t.auto_apply) && <p>Categories the model is confident about are applied without your review. You can revert them.</p>}
                  </div>
                )}
              </>
            )}
          </QueryState>
        )}

        {refused && (
          <p role="alert" className="text-sm text-status-error">
            {running ? 'Ledger is already asking for suggestions. Nothing more was started.' : 'Not started, or not confirmed: ' + refused.message}
          </p>
        )}
        {blocked && (
          <p id={why} className="text-small text-muted-foreground">
            {blocked}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!!blocked || pending}
            aria-describedby={blocked ? why : undefined}
            onClick={() => save.save({ tasks: asking.map((t) => t.task), from, confirmed: Object.fromEntries(asking.map((t) => [t.task, t.will_ask])) })}
          >
            {pending ? 'Starting…' : transactions > 0 ? 'Ask about ' + count(transactions, 'transaction') : 'Ask'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
