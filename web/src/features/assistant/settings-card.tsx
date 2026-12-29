import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Check, ChevronRight, CircleAlert, CircleCheck, X } from 'lucide-react'
import { cardLinkClass, Section } from '@/components/card'
import { DateText } from '@/components/formatted'
import { QueryState } from '@/components/query-state'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/toast'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { ApiError } from '@/lib/api'
import { mayBeSaved, maybeSavedText, useSave } from '@/lib/saves'
import { cn } from '@/lib/utils'
import { refreshSorted } from '@/features/sorting/api'
import { grantConsent, revokeConsent, useAssistant, useTerms } from './api'
import type { Assistant, AssistantTerms } from './types'
import { plural, reasonWords, SENT } from './words'

const PROGRAM: Record<string, string> = {
  missing: 'Claude Code is not on this server yet: Ledger fetches it when the assistant is switched on, and checks it before it starts it.',
  fetching: 'Claude Code is being fetched.',
  own: 'It runs the Claude Code that the server’s configuration names.',
}

/** Settings › Assistant, above the form (mock 5b): whether it reads and why not, and the agreement to what it sends. */
export function AssistantSettingsCard() {
  const me = useMe()
  const canWrite = holds(me.data?.grants, 'integrations:write')
  const state = useAssistant()
  const terms = useTerms()
  return (
    <div className="mb-4 grid gap-4">
      <QueryState query={state} label="the assistant" stamp="none">
        {(a) => <Status a={a} />}
      </QueryState>
      <QueryState query={terms} label="what it sends" stamp="none">
        {(t) => <Consent t={t} canWrite={canWrite} />}
      </QueryState>
    </div>
  )
}

function Status({ a }: { a: Assistant }) {
  const ready = a.reason === 'ready'
  const words = reasonWords(a.reason)
  const Icon = ready ? CircleCheck : CircleAlert
  const program = a.program.state === 'ready' ? 'Claude Code ' + (a.program.version ?? '') + ' is on this server.' : PROGRAM[a.program.state]
  return (
    <section aria-label="State of the assistant" className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-card border border-border bg-surface p-4 shadow-card sm:p-5" data-testid="assistant-state">
      <span aria-hidden className={cn('grid size-11 shrink-0 place-items-center rounded-xl', ready ? 'bg-status-paid-bg text-status-paid' : 'bg-status-stale-bg text-status-stale')}>
        <Icon className="size-6" />
      </span>
      <div className="min-w-0 flex-1 basis-56">
        <h2 className="text-heading font-semibold">{ready ? 'The assistant is on' : a.enabled ? 'The assistant is on, but does not read' : 'The assistant is off'}</h2>
        <p className="text-small text-muted-foreground">{words.text}</p>
        <p className="text-small text-muted-foreground">
          {a.token_set ? 'A Claude token is set on the server' + (a.credential === 'oauth_token' ? '.' : ', but the API key is chosen.') : a.credential === 'oauth_token' ? 'No Claude token is set on the server.' : ''} {program}
        </p>
        {a.usage.month > 0 && (
          <p className="text-small text-muted-foreground">
            This month: {plural(a.usage.month, 'transaction')} sent (repeats count), {a.usage.monthly_cost} of at most {a.usage.monthly_cost_limit} US dollars as Claude Code reports it; sessions without a report count as their maximum.
          </p>
        )}
      </div>
      <Link to="/assistant" className={cn(cardLinkClass, 'text-small')}>
        See what it did
        <ChevronRight aria-hidden className="size-3.5" />
      </Link>
    </section>
  )
}

function Consent({ t, canWrite }: { t: AssistantTerms; canWrite: boolean }) {
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const done = (title: string, description: string) => async () => {
    toast({ title, description })
    await refreshSorted(qc)
  }
  const grant = useSave<AssistantTerms, void>({ what: 'Your agreement', mutationFn: () => grantConsent(t), onSuccess: done('You agreed', 'It reads transactions that come in from now on. Older ones wait until you start a run.'), onError: () => void refreshSorted(qc) })
  const revoke = useSave<AssistantTerms, void>({ what: 'Taking the agreement back', mutationFn: () => revokeConsent(), onSuccess: done('Agreement taken back', 'Nothing more is sent. What was sorted stays.'), onError: () => void refreshSorted(qc) })
  const busy = grant.isPending || revoke.isPending
  const error = grant.error ?? revoke.error
  const agreed = !!t.consent && t.covers
  const before = new Set(t.consent?.fields ?? [])
  const item = (s: AssistantTerms['sends'][number]) => (
    <li key={s.id} className="flex items-start gap-2 text-sm">
      <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-link" />
      <span className="min-w-0">
        {SENT[s.id] ?? s.id}
        {t.consent && !before.has(s.id) && <b className="font-semibold"> (new)</b>}
      </span>
    </li>
  )
  const own = t.sends.filter((s) => s.by_program)
  return (
    <Section title="What leaves Ledger" bodyClassName="space-y-4">
      <p className="text-small text-muted-foreground">
        The assistant sends these to Anthropic for each transaction it reads, also when one of your rules sorts it already. Anthropic’s terms for your account decide what happens to them there.
      </p>
      <div className="grid gap-x-8 gap-y-4 lg:grid-cols-2">
        <ul className="space-y-2" aria-label="Sent by Ledger">
          {t.sends.filter((s) => !s.by_program).map(item)}
        </ul>
        <div className="space-y-4">
          {own.length > 0 && (
            <div>
              <h3 className="mb-2 text-small font-semibold">Added by Claude Code itself</h3>
              <ul className="space-y-2">{own.map(item)}</ul>
            </div>
          )}
          <ul className="space-y-2" aria-label="Never sent">
            {['Balances', 'Account numbers and card numbers in full', 'Your password, keys and other settings'].map((x) => (
              <li key={x} className="flex items-start gap-2 text-sm">
                <X aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span>
                  <b className="font-semibold">Never:</b> {x}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <p role="status" className="min-w-0 flex-1 basis-56 text-small">
          {agreed ? (
            <>
              You agreed on <DateText value={t.consent!.granted_at.slice(0, 10)} />.
            </>
          ) : t.consent ? (
            'This list is not the one you agreed to. Nothing is sent until you agree again.'
          ) : (
            'Nobody has agreed yet, so nothing is sent.'
          )}
        </p>
        {canWrite && !agreed && (
          <Button disabled={busy || !online} onClick={() => grant.mutate()}>
            {grant.isPending ? 'Saving…' : 'Agree to send this'}
          </Button>
        )}
        {canWrite && t.consent && (
          <Button variant="outline" disabled={busy || !online} onClick={() => revoke.mutate()}>
            {revoke.isPending ? 'Saving…' : 'Take it back'}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-small text-status-error">
          {error instanceof ApiError && error.code === 'assistant_consent_changed' ? 'The list has changed meanwhile: read it again.' : mayBeSaved(error) ? 'Not confirmed: ' + maybeSavedText(error.message) : 'Not saved: ' + error.message}
        </p>
      )}
    </Section>
  )
}
