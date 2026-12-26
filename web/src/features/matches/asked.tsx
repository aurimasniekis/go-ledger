import { useCallback, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Money } from '@/components/money'
import { StatusBadge } from '@/components/status-badge'
import { useSession } from '@/lib/auth'
import { lostAnswer, MAY_BE_SAVED } from '@/lib/saves'
import { matchQuery } from './api'
import { actorPhrase, wasUnmatched } from './explain'
import type { PaymentMatch } from './types'

// A Confirm, Reject or Reject both sent from the review queue, until the server says what became of it. A card can be
// built again while its request is out or after its answer was lost (the list was read again, the view was changed), and
// must not then say that nothing was done (ADR-0116, point 7).

export interface Asked {
  /** As it was when the request was sent. */
  match: PaymentMatch
  action: 'confirm' | 'reject'
  out: boolean
  /** A try got no answer that says what became of it. A later refusal says nothing about that one. */
  lost: boolean
  /** The person has dismissed what a card said about it. */
  read: boolean
}

/** Runs one decision request and remembers its matches. `quiet`: the sender says a lost answer itself. */
export type Send = <T>(matches: readonly PaymentMatch[], action: Asked['action'], request: () => Promise<T>, quiet?: boolean) => Promise<T>

export function useAsked() {
  const [asked, setAsked] = useState<ReadonlyMap<string, Asked>>(new Map())
  const send = useCallback<Send>(async (matches, action, request, quiet = false) => {
    const change = (to: (match: PaymentMatch, before?: Asked) => Asked | null) =>
      setAsked((s) => {
        const next = new Map(s)
        for (const m of matches) {
          const a = to(m, s.get(m.id))
          if (a) next.set(m.id, a)
          else next.delete(m.id)
        }
        return next
      })
    change((match, b) => ({ match, action, out: true, lost: !!b?.lost, read: false }))
    try {
      const answer = await request()
      change(() => null)
      return answer
    } catch (e) {
      change((match, b) => (b?.lost || lostAnswer(e) ? { match, action, out: false, lost: true, read: quiet } : null))
      throw e
    }
  }, [])
  const dismiss = useCallback((id: string) => setAsked((s) => (s.has(id) ? new Map(s).set(id, { ...s.get(id)!, read: true }) : s)), [])
  return { asked, send, dismiss }
}

/** The match as the server has it now; undefined until that has been read, and when it cannot be. */
export function useStands(id: string, enabled: boolean): PaymentMatch | undefined {
  const q = useQuery({ ...matchQuery(id), enabled })
  return enabled && q.isFetchedAfterMount && !q.isError ? q.data : undefined
}

/** What the server shows now, after a try whose answer was lost. */
export function standsText(action: Asked['action'], now: PaymentMatch | undefined, me?: string): string {
  if (!now) return MAY_BE_SAVED
  if (now.state === 'suggested') return 'The server still shows it as a suggestion. ' + MAY_BE_SAVED
  const state = wasUnmatched(now) ? 'unmatched' : now.state
  const by = actorPhrase(now.decided_by, me)
  // Only what this person decided the same way can have been this try.
  const own = by === 'you' && state === (action === 'confirm' ? 'confirmed' : 'rejected')
  return 'The match is ' + state + ' now, ' + (own ? 'perhaps by your try.' : 'decided by ' + by + '.')
}

/** One remembered try, in words. `named`: beside other transactions, so it says which one it is about. */
export function AskedLine({ a, named, onDismiss }: { a: Asked; named?: boolean; onDismiss?: () => void }) {
  const me = useSession().data?.user_id
  const now = useStands(a.match.id, !a.out)
  const t = a.match.transaction!
  const what = a.action === 'confirm' ? 'confirmation' : 'rejection'
  const words = a.match.bank_text_redacted ? null : t.counterparty || t.description
  return (
    <div role="status" data-asked={a.match.id} className="space-y-1 text-small text-foreground">
      <StatusBadge status={a.out ? 'pending' : 'save_failed'} label={a.out ? 'Not confirmed yet' : 'Not confirmed'} />
      <p className="break-words">
        Your {what}
        {named && (
          <>
            {' of '}
            {words ? words + ', ' : ''}
            <Money amount={t.amount.amount} currency={t.amount.currency} size="inline" />, id <span className="font-mono">…{t.id.slice(-8)}</span>,
          </>
        )}{' '}
        {a.out ? 'has no answer from the server yet.' : 'was not confirmed as saved. ' + standsText(a.action, now, me)}
      </p>
      {!a.out && onDismiss && <Button size="sm" variant="ghost" className="h-auto min-h-8 py-1" onClick={onDismiss}>Dismiss</Button>}
    </div>
  )
}
