import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { mayBeSaved, maybeSavedText } from '@/lib/saves'
import { TextWithAmounts } from '@/components/formatted'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Banknote, Bell, BellOff, Bot, CalendarClock, CircleAlert, TrendingUp, type LucideIcon } from 'lucide-react'
import { IconBox } from '@/components/card'
import { CategoryMark, MerchantMark } from '@/components/marks'
import { RelativeTime } from '@/components/relative-time'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { SAVE_PENDING } from '@/components/held-height'
import { ApiError } from '@/lib/api'
import { formatInstantUtc } from '@/lib/format'
import { holds } from '@/lib/auth'
import { ACTION_ERRORS, decisionsKey, dismissAlert } from './api'
import type { Alert, AlertKind } from './types'

export const KIND: Record<AlertKind, string> = {
  consent_expiring: 'Bank consent expiring',
  commitment_amount_changed: 'Commitment amount changed',
  unmatched_overdue: 'Overdue with no matched payment',
  commitment_due_soon: 'Due soon',
  income_late: 'Income is late',
  income_different: 'Income differs',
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
  income_late: 'Salary is late',
  income_different: 'Income differs',
}

/** Each kind's icon and tone (spec v2 6.8): the icon and the title say what it is, never the colour alone. */
const TONE: Record<AlertKind, { Icon: LucideIcon; tone: string }> = {
  consent_expiring: { Icon: CalendarClock, tone: 'bg-status-stale-bg text-status-stale' },
  commitment_amount_changed: { Icon: TrendingUp, tone: 'bg-status-upcoming-bg text-status-upcoming' },
  unmatched_overdue: { Icon: CircleAlert, tone: 'bg-status-overdue-bg text-status-overdue' },
  commitment_due_soon: { Icon: CalendarClock, tone: 'bg-status-upcoming-bg text-status-upcoming' },
  bank_refresh_failing: { Icon: CircleAlert, tone: 'bg-status-stale-bg text-status-stale' },
  income_late: { Icon: CalendarClock, tone: 'bg-status-overdue-bg text-status-overdue' },
  income_different: { Icon: Banknote, tone: 'bg-status-stale-bg text-status-stale' },
  budget_over: { Icon: TrendingUp, tone: 'bg-status-overdue-bg text-status-overdue' },
  job_failing: { Icon: CircleAlert, tone: 'bg-status-overdue-bg text-status-overdue' },
  income_late: { Icon: CalendarClock, tone: 'bg-status-overdue-bg text-status-overdue' },
  income_different: { Icon: Banknote, tone: 'bg-status-upcoming-bg text-status-upcoming' },
}

/** A cost that became a commitment is still paid, so its alert does not say that it stopped being true. */
const RESOLVED = (kind: AlertKind) => (kind === 'recurring_found' ? 'Resolved' : 'Resolved: no longer true')

/** How often a proposed cost repeats, in words. */
const every = (n: number) => (n === 1 ? 'Every month' : n === 12 ? 'Every year' : `Every ${n} months`)

const LINK = 'rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const ACTION = 'inline-flex min-h-11 items-center rounded-sm text-small font-semibold text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:min-h-9'

/** Where the thing an alert is about is, and what can be done there; the words are the action's. */
function Target({ alert: a, className, children, action }: { alert: Alert; className: string; children?: ReactNode; action?: boolean }) {
  const id = a.object_id
  const commitment = a.subject?.commitment_id ?? (a.object_type === 'commitment' ? id : undefined)
  const props = { className }
  const words = (w: string) => children ?? w
  if (a.object_type === 'occurrence' && action && a.facts.due_date)
    return (
      <Link to="/month" search={{ month: a.facts.due_date.slice(0, 7) }} {...props}>
        {words('Record a payment')}
      </Link>
    )
  // The budgets page opens the one named for editing.
  if (a.object_type === 'budget')
    return (
      <a href={`/spending/budgets?edit=${encodeURIComponent(id)}`} {...props}>
        {words('Open the budget')}
      </a>
    )
  switch (a.object_type) {
    case 'occurrence':
    case 'commitment':
      return commitment ? (
        <Link to="/commitments/$id" params={{ id: commitment }} {...props}>
          {words('Open the commitment')}
        </Link>
      ) : null
    case 'expected_income':
      return (
        <Link to="/commitments/income/$id" params={{ id }} {...props}>
          {words('Open the income')}
        </Link>
      )
    case 'merchant':
    case 'commitment_proposal':
      if (!action && a.object_type === 'merchant')
        return (
          <Link to="/merchants/$id" params={{ id }} {...props}>
            {words('Open the shop')}
          </Link>
        )
      return (
        <Link to="/commitments/new" search={a.facts.proposal_id ? { proposal: a.facts.proposal_id } : {}} {...props}>
          {words('Make a commitment')}
        </Link>
      )
    case 'transaction':
      return (
        <Link to="/transactions/$id" params={{ id }} {...props}>
          {words('Open the payment')}
        </Link>
      )
    case 'bank_account':
      return (
        <Link to="/accounts/$id" params={{ id }} {...props}>
          {words('Open the account')}
        </Link>
      )
    case 'bank_connection':
      return (
        <Link to="/connections" {...props}>
          {words('Open bank connections')}
        </Link>
      )
    case 'job':
      return (
        <Link to="/settings/jobs" search={{ job: id.split(':')[0] }} {...props}>
          {words('Open the job')}
        </Link>
      )
  }
  return null
}

/** The thing's own mark where it has one (a shop's logo, a category's icon), else the kind's. */
function Mark({ alert: a }: { alert: Alert }) {
  const s = a.subject
  if (s?.logo_url) return <MerchantMark merchant={{ name: s.name, logo_url: s.logo_url }} />
  if (a.object_type === 'budget' && s) return <CategoryMark category={{ name: s.name, color: s.color, icon: s.icon }} />
  return <IconBox icon={(TONE[a.kind] ?? { Icon: Bell }).Icon} size="md" className={TONE[a.kind]?.tone} />
}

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
  grouped,
}: {
  alert: Alert
  grants: readonly string[] | undefined
  offline: boolean
  /** The server answered with the closed alert: the card keeps its place and shows it. */
  onAnswered: (saved: Alert) => void
  /** No longer in the list, and not because of a dismissal made on this card. */
  gone?: boolean
  /** Under a heading that says the kind already. */
  grouped?: boolean
}) {
  const qc = useQueryClient()
  const titleId = useId()
  const Title = grouped ? 'h3' : 'h2'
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
  // While the dismissal is out, the list may show it made already: nothing is said about it until the answer.
  const gone = unlisted && !dismiss.isPending
  const open = a.state === 'open' && !gone && !result?.closed
  const name = a.subject?.name
  return (
    <article tabIndex={-1} aria-labelledby={titleId} className="min-w-0 grow rounded-card border border-border bg-surface px-4 py-3 text-sm shadow-card outline-none focus-visible:ring-2 focus-visible:ring-primary">
      <div className="flex min-w-0 items-start gap-3">
        <span className="shrink-0 max-sm:hidden">
          <Mark alert={a} />
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <div className="min-w-[min(14rem,100%)] flex-1 space-y-0.5">
            <Title id={titleId} className="font-semibold break-words">
              <span className={cn(grouped && name && 'sr-only')}>
                {KIND[a.kind] ?? 'Alert'}
                {name && ': '}
              </span>
              {name && (
                <Target alert={a} className={LINK}>
                  {name}
                </Target>
              )}
            </Title>
            <p>
              {!!a.subject?.every_months && every(a.subject.every_months) + '. '}
              <TextWithAmounts text={a.message} />
            </p>
            <p className="text-xs text-muted-foreground">
              Raised <RelativeTime value={a.created_at} />
              {a.closed_at && (
                <>
                  {' '}
                  · closed <time dateTime={a.closed_at}>{formatInstantUtc(a.closed_at)}</time>
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {gone && a.state === 'open' ? (
              <StatusBadge status="stale" label="No longer open" />
            ) : (
              a.state !== 'open' && (
                <span data-state={a.state} className="inline-flex items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-xs font-medium">
                  <BellOff aria-hidden className="size-3.5" />
                  {a.state === 'dismissed' ? 'Dismissed' : RESOLVED(a.kind)}
                </span>
              )
            )}
            {open && <Target alert={a} className={ACTION} action />}
            {open && holds(grants, 'decisions:write') && (
              <Button size="sm" variant="outline" className="min-h-11 lg:min-h-9" disabled={offline || dismiss.isPending} onClick={(e) => { if (e.detail <= 1) dismiss.mutate() }}>
                Dismiss
              </Button>
            )}
          </div>
        </div>
      </div>
      {a.model_text && (
        <blockquote className="mt-2 space-y-1 border-l-2 border-border-control pl-3" data-testid="model-text">
          <p><TextWithAmounts text={a.model_text.text} every /></p>
          <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            <Bot aria-hidden className="size-3.5" />
            {a.model_text.provenance}. Extra wording from a model; the message above is Ledger's own.
          </p>
        </blockquote>
      )}
      {/* Below the button, so that it does not move while the save is out. */}
      {dismiss.isPending && (
        <div {...SAVE_PENDING} className="mt-2">
          <StatusBadge status="pending" label="Not confirmed yet" />
        </div>
      )}
      {result ? (
        <div ref={resultBox} tabIndex={-1} role={result.refused ? 'alert' : 'status'} className={cn('mt-2 rounded-xl border bg-surface p-3', result.refused ? 'border-status-error/50' : 'border-border')}>
          {result.text}
        </div>
      ) : (
        gone && a.state === 'open' && <p role="status" className="mt-2 text-small text-muted-foreground">It was closed elsewhere or {a.kind === 'recurring_found' ? 'the cost is no longer proposed' : 'is no longer true'}. Nothing was done from this card.</p>
      )}
    </article>
  )
}
