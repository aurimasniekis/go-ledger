import { useEffect, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight, CalendarPlus, CalendarX2, CircleCheck, Equal, PencilLine, Trash2, TriangleAlert, UserCheck, type LucideIcon } from 'lucide-react'
import { Amount, DateText } from '@/components/formatted'
import { Money } from '@/components/money'
import { Skeleton } from '@/components/skeleton'
import { FailedState } from '@/components/state-panels'
import { Button } from '@/components/ui/button'
import { isVersionConflict } from '@/lib/optimistic-save'
import { cn } from '@/lib/utils'
import { editPreviewQuery, paidState, useDueDates, useEditPreview, usePaymentsToReview, type DueAmount, type DueDateChange, type DueDateItem, type EditPreviewAnswer, type KeptAmount } from './due-dates'
import type { PaymentStatus } from '@/features/month/types'
import { changesOccurrences } from './form-model'
import type { Commitment } from './types'

/** How long the person has to pause before the server is asked. */
export const PAUSE = 700
/** How many dates stand open at first. */
const FIRST = 8

/** What is settled once `value` has not changed for a moment; compared as text, as the form makes a new one each time. */
export function useSettled<T>(value: T, ms: number): [T, () => void] {
  const text = JSON.stringify(value)
  const [settled, setSettled] = useState({ text, value })
  useEffect(() => {
    const t = setTimeout(() => setSettled({ text, value }), ms)
    return () => clearTimeout(t)
    // The value behind the same text is the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, ms])
  return [settled.value, () => setSettled({ text, value })]
}

export interface EditPreview {
  /** What the change in the form would do; undefined while nothing was asked, or the fields cannot be read. */
  answer?: EditPreviewAnswer
  /** The answer is for what was typed before: a new one is on its way or the person still types. */
  old: boolean
  loading: boolean
  error: Error | null
  retry: () => void
  /** The change touches due dates at all. */
  asked: boolean
  /** The answer for what is in the form now, without waiting for the pause; it is also what the list then shows. */
  check: () => Promise<EditPreviewAnswer>
}

/** Whether two answers say the same about every due date: what the person saw is what a save would do. */
export function sameEffect(a: EditPreviewAnswer, b: EditPreviewAnswer): boolean {
  const said = (p: EditPreviewAnswer) =>
    JSON.stringify([p.next_after_generated, p.occurrences.map((x) => [x.occurrence_id, x.month, x.outcome, x.before, x.after, x.left_over, x.left_over_from, x.kept_amount])])
  return said(a) === said(b)
}

/** The server's preview of the patch in the form, asked once the person pauses (C-SCHED-3). */
export function usePreviewOf(c: Commitment | undefined, patch: Record<string, unknown> | undefined): EditPreview {
  const body = c && patch && changesOccurrences(patch) ? patch : undefined
  const qc = useQueryClient()
  const [settled, settle] = useSettled(body, PAUSE)
  const same = JSON.stringify(settled) === JSON.stringify(body)
  const q = useEditPreview(c?.id ?? '', c?.version ?? 0, body && same ? settled : undefined)
  const answer = body ? q.data : undefined
  return {
    answer,
    old: !!answer && (!same || q.isPlaceholderData),
    loading: !!body && !answer && !q.isError,
    error: body && same && q.isError ? q.error : null,
    retry: () => void q.refetch(),
    asked: !!body,
    check: () => {
      settle()
      // Offline it fails at once: a save must not wait for the connection and then go on by itself.
      return qc.fetchQuery({ ...editPreviewQuery(c!.id, c!.version, body), networkMode: 'always' })
    },
  }
}

interface Words {
  icon: LucideIcon
  tone: string
  text: string
  note?: ReactNode
}

/** What happens to one due date, in words. "Paid" is only said of one the server says is paid. */
function wordsOf(x: DueDateChange, item: DueDateItem | undefined, toReview: ReadonlySet<string>): Words {
  // A status set by hand comes first: it is what the row reads as, whatever its payments say.
  const byHand = item?.payment.override?.applied ? item.payment.override.status : undefined
  if (byHand && (x.outcome === 'kept_paid' || x.outcome === 'kept_override'))
    return { icon: UserCheck, tone: 'text-muted-foreground', text: 'You set it to ' + byHand + ' by hand', note: 'It stays as it is.' }
  switch (x.outcome) {
    case 'kept_paid': {
      const state = paidState(item, toReview)
      if (state === 'paid') return { icon: CircleCheck, tone: 'text-status-paid', text: 'Stays paid' }
      if (state === 'part') return { icon: Equal, tone: 'text-muted-foreground', text: 'Stays as it is, partly paid' }
      if (state === 'unknown') return { icon: Equal, tone: 'text-muted-foreground', text: 'Stays as it is, with its payment' }
      return {
        icon: TriangleAlert,
        tone: 'text-status-error',
        text: 'Stays as it is',
        note: (
          <>
            Its payment needs review: the bank changed or dropped it.{' '}
            <Link to="/matches" search={{ occurrence: x.occurrence_id! }} className="font-medium text-link underline underline-offset-4">
              Review it
            </Link>
          </>
        ),
      }
    }
    case 'kept_override':
      return { icon: UserCheck, tone: 'text-muted-foreground', text: 'Stays: you set its status yourself' }
    case 'rewritten':
      return { icon: PencilLine, tone: 'text-status-upcoming', text: 'Changes' }
    case 'removed':
      return { icon: Trash2, tone: 'text-status-overdue', text: 'Goes: not in the new schedule' }
    case 'created':
      return { icon: CalendarPlus, tone: 'text-status-upcoming', text: 'New' }
    default:
      if (x.left_over) return { icon: CalendarX2, tone: 'text-status-overdue', text: 'Stays owed, but is not in the new schedule' }
      if (x.left_over_from)
        return {
          icon: CalendarX2,
          tone: 'text-status-overdue',
          text: 'Stays owed, but is not in the new schedule',
          note: (
            <>
              You can remove it from <DateText value={x.left_over_from} />, when the change takes effect.
            </>
          ),
        }
      return { icon: Equal, tone: 'text-muted-foreground', text: 'Stays as it is, unpaid' }
  }
}

const sameAmount = (a: DueAmount, b: DueAmount) => a.amount.amount === b.amount.amount && a.amount.currency === b.amount.currency

/** What the person ticked or unticked; a date they did not touch follows what its payments say. */
export type Choices = ReadonlyMap<string, boolean>

/**
 * The due dates that take the new amount with this save (ADR-0129, C-PRICE-2). Only a change of the amount offers it. A
 * date is ticked beforehand only when its payments come to exactly the new amount and nobody set its amount by itself.
 */
export function repricedOf(a: EditPreviewAnswer | undefined, choices: Choices, amountChanges: boolean): Set<string> {
  const out = new Set<string>()
  if (!a || !amountChanges) return out
  for (const x of a.occurrences) {
    const k = x.kept_amount
    if (k && x.occurrence_id && (choices.get(x.occurrence_id) ?? (k.paid_matches_new_amount && !k.this_date_only))) out.add(x.occurrence_id)
  }
  return out
}

/** What a date's status becomes with the new amount, in words. */
const becomes = (s: PaymentStatus) => (s === 'paid' ? 'paid' : s === 'partially_paid' ? 'partly paid' : 'not paid')

function Reprice({ due, kept: k, on, onChange, disabled }: { due: string; kept: KeptAmount; on: boolean; onChange: (on: boolean) => void; disabled: boolean }) {
  return (
    <div data-testid="reprice">
      <label className="mt-1 flex min-h-11 items-center gap-2 font-medium lg:min-h-8">
        <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span>
          Use <Amount amount={k.new_amount.amount} currency={k.new_amount.currency} /> here too<span className="sr-only">, for the due date {due}</span>
        </span>
      </label>
      <p className={cn(k.status_before === 'paid' && k.status_after !== 'paid' ? 'font-medium text-status-overdue' : 'text-muted-foreground')}>
        Paid <Amount amount={k.paid_amount.amount} currency={k.paid_amount.currency} />. With the new amount it {k.status_before === k.status_after ? 'stays ' : 'becomes '}
        {becomes(k.status_after)}.{k.this_date_only && ' You set its amount for this date only.'}
      </p>
    </div>
  )
}

function ChangeRow({ x, item, toReview, picked, onPick, reprice, disabled }: { x: DueDateChange; item?: DueDateItem; toReview: ReadonlySet<string>; picked: boolean; onPick: (on: boolean) => void; /** Undefined when this date is not offered the new amount. */ reprice?: { on: boolean; set: (on: boolean) => void }; disabled: boolean }) {
  const w = wordsOf(x, item, toReview)
  const goes = x.outcome === 'removed' || picked
  const first = x.before ?? x.after!
  const taken = !picked && reprice?.on ? x.kept_amount?.new_amount : undefined
  const next = x.before && x.after ? (taken ? { ...x.after, amount: taken } : x.after) : undefined
  const moved = next && next.due_date !== first.due_date
  const repriced = next && !sameAmount(first, next)
  return (
    <li data-testid="change" data-outcome={x.outcome} data-due={first.due_date} className="flex items-start gap-3 py-2.5">
      <w.icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', w.tone)} />
      <div className="@container flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-0.5 text-small">
        <div className="min-w-[min(11rem,100%)] flex-1">
          <p className="text-sm font-semibold">
            <DateText value={first.due_date} className={goes ? 'line-through' : undefined} />
            {moved && (
              <>
                {' '}
                <ArrowRight aria-label="becomes" className="inline size-3.5 align-[-2px] text-muted-foreground" /> <DateText value={next.due_date} />
              </>
            )}
          </p>
          <p className={cn('font-medium', w.tone)}>{picked ? 'Goes with this change' : taken ? 'Takes the new amount' : w.text}</p>
          {w.note && !taken && <p className="text-muted-foreground">{w.note}</p>}
          {!picked && reprice && x.kept_amount && <Reprice due={first.due_date} kept={x.kept_amount} on={reprice.on} onChange={reprice.set} disabled={disabled} />}
          {x.left_over && x.occurrence_id && (
            <label className="mt-1 flex min-h-11 items-center gap-2 lg:min-h-8">
              <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={picked} disabled={disabled} onChange={(e) => onPick(e.target.checked)} />
              <span>
                Remove <span className="sr-only">the due date {first.due_date}</span> when I save
              </span>
            </label>
          )}
          {x.left_over && !x.occurrence_id && <p className="text-muted-foreground">You can remove it once the change is saved.</p>}
        </div>
        <p className="ml-auto max-w-full text-right">
          <span className={cn((goes || repriced) && 'text-muted-foreground line-through')}>
            <Money amount={first.amount.amount} currency={first.amount.currency} size="inline" fit />
          </span>
          {repriced && (
            <span className="block font-semibold">
              <span className="sr-only">becomes </span>
              <Money amount={next.amount.amount} currency={next.amount.currency} size="inline" fit />
            </span>
          )}
        </p>
      </div>
    </li>
  )
}

/** "1 stays paid, 1 stays owed, 11 change": the counts, for the card beside the form. */
export function previewCounts(a: EditPreviewAnswer, picked: ReadonlySet<string>, repriced: ReadonlySet<string> = new Set()): string[] {
  const n = (f: (x: DueDateChange) => boolean) => a.occurrences.filter(f).length
  const gone = (x: DueDateChange) => x.outcome === 'removed' || (!!x.occurrence_id && picked.has(x.occurrence_id))
  const takes = (x: DueDateChange) => !!x.occurrence_id && repriced.has(x.occurrence_id)
  const out: [number, string, string][] = [
    [n(takes), 'takes the new amount', 'take the new amount'],
    [n((x) => !takes(x) && x.outcome === 'kept_paid'), 'with a payment stays', 'with a payment stay'],
    [n((x) => !gone(x) && (x.left_over || !!x.left_over_from)), 'is left over', 'are left over'],
    [n((x) => !gone(x) && !takes(x) && (x.outcome === 'kept_unpaid' || x.outcome === 'kept_override') && !x.left_over && !x.left_over_from), 'stays as it is', 'stay as they are'],
    [n((x) => x.outcome === 'rewritten'), 'changes', 'change'],
    [n((x) => x.outcome === 'created'), 'is new', 'are new'],
    [n(gone), 'goes', 'go'],
  ]
  return out.filter(([k]) => k > 0).map(([k, one, many]) => k + ' ' + (k === 1 ? one : many))
}

/**
 * What the change in the form does to each due date, before it is saved (C-SCHED-3): which stay paid, which change, go or are
 * new, and which unpaid ones the new schedule leaves over, each with a box to remove it in the same save.
 */
export function PreviewList({ commitment: c, preview: p, picked, ticked, onPick, repriced, onReprice, disabled, onReload }: { commitment: Commitment; preview: EditPreview; picked: ReadonlySet<string>; /** The dates that take the new amount; undefined when the change leaves the amount. */ repriced?: ReadonlySet<string>; onReprice?: (id: string, on: boolean) => void; /** Dates are ticked for removal, also while the answer is not there. */ ticked: boolean; onPick: (id: string, on: boolean) => void; disabled: boolean; onReload?: () => void }) {
  const history = useDueDates(c.id)
  const toReview = usePaymentsToReview(!!p.answer?.occurrences.some((x) => x.outcome === 'kept_paid'))
  const [all, setAll] = useState(false)
  const items = new Map(history.data?.pages.flatMap((x) => x.items).map((i) => [i.id, i]))
  if (p.error)
    return isVersionConflict(p.error) ? (
      <div role="status" className="space-y-2 rounded-xl bg-status-stale-bg p-3 text-small">
        <p>This commitment changed elsewhere, so what your change does cannot be shown yet. What you typed is kept.</p>
        {onReload && (
          <Button type="button" size="sm" variant="outline" className="bg-surface" onClick={onReload}>
            Load the latest version
          </Button>
        )}
      </div>
    ) : (
      <FailedState bare polite title="What this does to the due dates is not known" error={p.error} onRetry={p.retry}>
        {ticked
          ? 'The due dates you ticked cannot be checked, so the change cannot be saved until this is known.'
          : 'Which due dates it would change or remove is not known. If you save now, unpaid ones can change or go without having been shown.'}
      </FailedState>
    )
  if (!p.answer)
    return (
      <div role="status" className="space-y-2" data-testid="preview-loading">
        <span className="sr-only">Working out what happens to each due date…</span>
        {[0, 1, 2].map((n) => (
          <Skeleton key={n} className="h-11 w-full" />
        ))}
      </div>
    )
  const a = p.answer
  // A date that can take the new amount is never folded away: nothing ticked goes unseen.
  const shown = all ? a.occurrences : a.occurrences.filter((x, n) => n < FIRST || (!!repriced && !!x.kept_amount))
  const after = a.next_after_generated
  return (
    <div data-testid="edit-preview" aria-busy={p.old || undefined}>
      <p role="status" className="text-small text-muted-foreground">
        {p.old ? 'Working it out again…' : (
          <>
            The new terms apply from <DateText value={a.effective_from} />. Nothing is saved yet.
          </>
        )}
      </p>
      {a.occurrences.length === 0 ? (
        <p className="py-2 text-small">No due date made so far is touched.</p>
      ) : (
        <ul aria-label="What happens to each due date" className={cn('mt-1 divide-y divide-border', p.old && 'opacity-60')}>
          {shown.map((x) => (
            <ChangeRow
              key={(x.occurrence_id ?? 'new') + (x.before ?? x.after)!.due_date}
              x={x}
              item={x.occurrence_id ? items.get(x.occurrence_id) : undefined}
              toReview={toReview}
              picked={!!x.occurrence_id && picked.has(x.occurrence_id)}
              onPick={(on) => onPick(x.occurrence_id!, on)}
              reprice={repriced && x.kept_amount && x.occurrence_id ? { on: repriced.has(x.occurrence_id), set: (on) => onReprice?.(x.occurrence_id!, on) } : undefined}
              disabled={disabled}
            />
          ))}
        </ul>
      )}
      {a.occurrences.length > shown.length && (
        <Button type="button" variant="outline" size="sm" className="mt-1" onClick={() => setAll(true)}>
          Show all {a.occurrences.length} dates
        </Button>
      )}
      {after && (
        <p data-testid="next-after" className="mt-2 border-t border-border pt-2.5 text-small">
          After these, the next one is due <DateText value={after.due_date} className="font-semibold" />, <Money amount={after.amount.amount} currency={after.amount.currency} size="inline" fit />.
        </p>
      )}
    </div>
  )
}
