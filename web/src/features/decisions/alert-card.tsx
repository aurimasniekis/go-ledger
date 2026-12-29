import { useEffect, useId, useRef, useState, Fragment } from 'react'
import { mayBeSaved, maybeSavedText } from '@/lib/saves'
import { TextWithAmounts } from '@/components/formatted'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Bell, BellOff, Bot, CalendarClock, CircleAlert, TrendingUp, type LucideIcon } from 'lucide-react'
import { IconBox } from '@/components/card'
import { RelativeTime } from '@/components/relative-time'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { SAVE_PENDING } from '@/components/held-height'
import { ApiError } from '@/lib/api'
import { formatInstantUtc } from '@/lib/format'
import { holds } from '@/lib/auth'
import { ACTION_ERRORS, decisionsKey, dismissAlert } from './api'
import { ObjectRef } from './suggestion-card'
import type { Alert, AlertKind } from './types'

export const KIND: Record<AlertKind, string> = {
  consent_expiring: 'Bank consent expiring',
  commitment_amount_changed: 'Commitment amount changed',
  unmatched_overdue: 'Overdue with no matched payment',
  commitment_due_soon: 'Due soon',
  bank_refresh_failing: 'Bank refresh fails',
  budget_near: 'Budget nearly used',
  budget_over: 'Budget over',
  unusual_payment: 'Unusually large payment',
  recurring_found: 'New recurring cost found',
  contract_ending: 'Contract ends soon',
  assistant_stopped: 'The assistant stopped',
  low_balance: 'Low balance',
  charged_twice: 'Charged twice',
  job_failing: 'A job keeps failing',
}

/** Facts that only point at records: the message and the title say what they are about. */
const HIDDEN_FACTS = new Set(['merchant_id', 'proposal_id', 'first_transaction_id', 'subject', 'job'])
/** Kinds whose message says every fact already. */
const SAID = new Set<AlertKind>(['budget_near', 'budget_over', 'recurring_found'])

/** Each kind's icon and tone (spec v2 6.8): the icon and the title say what it is, never the colour alone. */
const TONE: Record<AlertKind, { Icon: LucideIcon; tone: string }> = {
  consent_expiring: { Icon: CalendarClock, tone: 'bg-status-stale-bg text-status-stale' },
  commitment_amount_changed: { Icon: TrendingUp, tone: 'bg-status-upcoming-bg text-status-upcoming' },
  unmatched_overdue: { Icon: CircleAlert, tone: 'bg-status-overdue-bg text-status-overdue' },
  commitment_due_soon: { Icon: CalendarClock, tone: 'bg-status-upcoming-bg text-status-upcoming' },
  bank_refresh_failing: { Icon: CircleAlert, tone: 'bg-status-stale-bg text-status-stale' },
  budget_over: { Icon: TrendingUp, tone: 'bg-status-overdue-bg text-status-overdue' },
  job_failing: { Icon: CircleAlert, tone: 'bg-status-overdue-bg text-status-overdue' },
}

/** A fact as words: "days_left: 5" is "5 days left"; any other key is "its words: value". */
const days = (v: string) => (v === '1' ? '1 day' : v + ' days')
const factText = (k: string, v: string) => (k === 'days_left' ? days(v) + ' left' : k === 'days_overdue' ? days(v) + ' overdue' : k.replace(/_/g, ' ') + ': ' + v)

/**
 * One in-app alert. What its dismissal came to is said on the card, which keeps its place (ADR-0101, point 12). The message is Ledger's own wording of the facts; wording a model added is kept apart, labelled
 * with its provider and model, and never replaces it. Dismissing is sticky and needs decisions:write.
 */
export function AlertCard({
  alert: a,
  grants,
  offline,
  onAnswered,
  gone: unlisted,
}: {
  alert: Alert
  grants: readonly string[] | undefined
  offline: boolean
  /** The server answered with the closed alert: the card keeps its place and shows it. */
  onAnswered: (saved: Alert) => void
  /** No longer in the list, and not because of a dismissal made on this card. */
  gone?: boolean
}) {
  const qc = useQueryClient()
  const titleId = useId()
  // `closed`: nothing can be done from this card any more.
  const [result, setResult] = useState<{ text: string; refused: boolean; closed: boolean } | null>(null)
  const resultBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (result) resultBox.current?.focus({ preventScroll: true })
  }, [result])
  const dismiss = useMutation({
    meta: { what: 'The dismissal of an alert' },
    mutationFn: () => dismissAlert(a.id),
    onMutate: () => setResult(null),
    onSuccess: (saved) => {
      onAnswered(saved)
      setResult({ text: `Dismissed: "${KIND[a.kind]}". It stays in the closed list.`, refused: false, closed: true })
    },
    onError: (e) => {
      const text = !(e instanceof ApiError)
        ? 'Could not reach the server, so this is not confirmed. It may be dismissed: check before you try again.'
        : mayBeSaved(e)
          ? 'Not confirmed: ' + maybeSavedText(e.message, 'It may be dismissed: check before you try again.')
          : (ACTION_ERRORS[e.code] ?? e.message)
      setResult({ text, refused: true, closed: e instanceof ApiError && e.code === 'alert_not_open' })
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: decisionsKey }),
  })
  const facts = SAID.has(a.kind) ? [] : Object.entries(a.facts).filter(([k]) => !HIDDEN_FACTS.has(k))
  // While the dismissal is out, the list may show it made already: nothing is said about it until the answer.
  const gone = unlisted && !dismiss.isPending
  const open = a.state === 'open' && !gone && !result?.closed
  return (
    <article tabIndex={-1} aria-labelledby={titleId} className="flex min-w-0 grow items-start gap-3 rounded-card border border-border bg-surface p-4 text-sm shadow-card outline-none focus-visible:ring-2 focus-visible:ring-primary sm:p-5">
      <IconBox icon={(TONE[a.kind] ?? { Icon: Bell }).Icon} size="md" className={cn('max-sm:hidden', TONE[a.kind]?.tone)} />
      <div className="min-w-0 flex-1 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id={titleId} className="min-w-0 text-heading font-semibold break-words">
          {KIND[a.kind] ?? a.kind}: <ObjectRef type={a.object_type} id={a.object_id} />
        </h2>
        {gone && a.state === 'open' ? (
          <StatusBadge status="stale" label="No longer open" />
        ) : (
          <span data-state={a.state} className="inline-flex items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-xs font-medium">
            {a.state === 'open' ? <Bell aria-hidden className="size-3.5" /> : <BellOff aria-hidden className="size-3.5" />}
            {a.state === 'open' ? 'Open' : a.state === 'dismissed' ? 'Dismissed' : 'Resolved: no longer true'}
          </span>
        )}
      </div>
      <p><TextWithAmounts text={a.message} /></p>
      {facts.length > 0 && (
        <p className="text-small text-muted-foreground" data-testid="alert-facts">
          {facts.map(([k, v], i) => (
            <Fragment key={k}>
              {i > 0 && ' · '}
              <TextWithAmounts text={factText(k, String(v))} every={!k.startsWith('days_') && !k.endsWith('_id')} />
            </Fragment>
          ))}
        </p>
      )}
      {a.model_text && (
        <blockquote className="space-y-1 border-l-2 border-border-control pl-3" data-testid="model-text">
          <p><TextWithAmounts text={a.model_text.text} every /></p>
          <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            <Bot aria-hidden className="size-3.5" />
            {a.model_text.provenance}. Extra wording from a model; the message above is Ledger's own.
          </p>
        </blockquote>
      )}
      <p className="text-small text-muted-foreground">
        Raised <RelativeTime value={a.created_at} />
        {a.closed_at && (
          <>
            {' '}· closed <time dateTime={a.closed_at}>{formatInstantUtc(a.closed_at)}</time>
          </>
        )}
      </p>
      {open && holds(grants, 'decisions:write') && (
        <Button size="sm" variant="outline" className="min-h-9" disabled={offline || dismiss.isPending} onClick={(e) => { if (e.detail <= 1) dismiss.mutate() }}>
          Dismiss
        </Button>
      )}
      {open && holds(grants, 'decisions:write') && <p className="text-xs text-muted-foreground">Dismissing is final: it cannot be undone from here. The alert stays in Closed alerts.</p>}
      {open && grants && !holds(grants, 'decisions:write') && <p className="text-xs text-muted-foreground">Dismissing needs the decisions write grant.</p>}
      {/* Below the button, so that it does not move while the save is out. */}
      {dismiss.isPending && (
        <div {...SAVE_PENDING}>
          <StatusBadge status="pending" label="Not confirmed yet" />
        </div>
      )}
      {result ? (
        <div ref={resultBox} tabIndex={-1} role={result.refused ? 'alert' : 'status'} className={cn('rounded-xl border bg-surface p-3', result.refused ? 'border-status-error/50' : 'border-border')}>
          {result.text}
        </div>
      ) : (
        gone && a.state === 'open' && <p role="status" className="text-small text-muted-foreground">It was closed elsewhere or is no longer true. Nothing was done from this card.</p>
      )}
      </div>
    </article>
  )
}
