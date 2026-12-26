import { useId } from 'react'
import { mayBeSaved, maybeSavedText } from '@/lib/saves'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Bell, BellOff, Bot, CalendarClock, CircleAlert, TrendingUp, type LucideIcon } from 'lucide-react'
import { IconBox } from '@/components/card'
import { RelativeTime } from '@/components/relative-time'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { ApiError } from '@/lib/api'
import { formatInstantUtc } from '@/lib/format'
import { holds } from '@/lib/auth'
import { ACTION_ERRORS, decisionsKey, dismissAlert } from './api'
import { ObjectRef } from './suggestion-card'
import type { Alert, AlertKind } from './types'

const KIND: Record<AlertKind, string> = {
  consent_expiring: 'Bank consent expiring',
  commitment_amount_changed: 'Commitment amount changed',
  unmatched_overdue: 'Overdue with no matched payment',
}

/** Each kind's icon and tone (spec v2 6.8): the icon and the title say what it is, never the colour alone. */
const TONE: Record<AlertKind, { Icon: LucideIcon; tone: string }> = {
  consent_expiring: { Icon: CalendarClock, tone: 'bg-status-stale-bg text-status-stale' },
  commitment_amount_changed: { Icon: TrendingUp, tone: 'bg-status-upcoming-bg text-status-upcoming' },
  unmatched_overdue: { Icon: CircleAlert, tone: 'bg-status-overdue-bg text-status-overdue' },
}

/** A fact as words: "days_left: 5" is "5 days left"; any other key is "its words: value". */
const days = (v: string) => (v === '1' ? '1 day' : v + ' days')
const factText = (k: string, v: string) => (k === 'days_left' ? days(v) + ' left' : k === 'days_overdue' ? days(v) + ' overdue' : k.replace(/_/g, ' ') + ': ' + v)

/**
 * One in-app alert. The message is Ledger's own wording of the facts; wording a model added is kept apart, labelled
 * with its provider and model, and never replaces it. Dismissing is sticky and needs decisions:write.
 */
export function AlertCard({ alert: a, grants, offline, onSaved, onFailed }: { alert: Alert; grants: readonly string[] | undefined; offline: boolean; onSaved: (m: string) => void; onFailed: (m: string) => void }) {
  const qc = useQueryClient()
  const titleId = useId()
  const dismiss = useMutation({
    meta: { what: 'The dismissal of an alert' },
    mutationFn: () => dismissAlert(a.id),
    onSuccess: () => onSaved(`Dismissed: "${KIND[a.kind]}". It stays in the closed list.`),
    // The page says why: a closed alert leaves the open list on the reload below, and this card with it.
    onError: (e) =>
      onFailed(
        !(e instanceof ApiError)
          ? 'Could not reach the server, so this is not confirmed. It may be dismissed: check before you try again.'
          : mayBeSaved(e)
            ? 'Not confirmed: ' + maybeSavedText(e.message, 'It may be dismissed: check before you try again.')
            : (ACTION_ERRORS[e.code] ?? e.message),
      ),
    onSettled: () => void qc.invalidateQueries({ queryKey: decisionsKey }),
  })
  const facts = Object.entries(a.facts)
  return (
    <article aria-labelledby={titleId} className="flex min-w-0 items-start gap-3 rounded-card border border-border bg-surface p-4 text-sm shadow-card sm:p-5">
      <IconBox icon={(TONE[a.kind] ?? { Icon: Bell }).Icon} size="md" className={cn('max-sm:hidden', TONE[a.kind]?.tone)} />
      <div className="min-w-0 flex-1 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id={titleId} className="min-w-0 text-heading font-semibold break-words">
          {KIND[a.kind] ?? a.kind}: <ObjectRef type={a.object_type} id={a.object_id} />
        </h2>
        <span data-state={a.state} className="inline-flex items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-xs font-medium">
          {a.state === 'open' ? <Bell aria-hidden className="size-3.5" /> : <BellOff aria-hidden className="size-3.5" />}
          {a.state === 'open' ? 'Open' : a.state === 'dismissed' ? 'Dismissed' : 'Resolved: no longer true'}
        </span>
      </div>
      <p>{a.message}</p>
      {facts.length > 0 && (
        <p className="text-small text-muted-foreground" data-testid="alert-facts">
          {facts.map(([k, v]) => factText(k, String(v))).join(' · ')}
        </p>
      )}
      {a.model_text && (
        <blockquote className="space-y-1 border-l-2 border-border-control pl-3" data-testid="model-text">
          <p>{a.model_text.text}</p>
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
      {dismiss.isPending && <StatusBadge status="pending" label="Not confirmed yet" />}
      {a.state === 'open' && holds(grants, 'decisions:write') && (
        <Button size="sm" variant="outline" className="min-h-9" disabled={offline || dismiss.isPending} onClick={() => dismiss.mutate()}>
          Dismiss
        </Button>
      )}
      {a.state === 'open' && holds(grants, 'decisions:write') && <p className="text-xs text-muted-foreground">Dismissing is final: it cannot be undone from here. The alert stays in Closed alerts.</p>}
      {a.state === 'open' && grants && !holds(grants, 'decisions:write') && <p className="text-xs text-muted-foreground">Dismissing needs the decisions write grant.</p>}
      </div>
    </article>
  )
}
