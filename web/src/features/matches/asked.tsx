import { useCallback, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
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
  /** The same for every match of one request that named several. */
  group?: string
}

/** Runs one decision request and remembers its matches. */
export type Send = <T>(matches: readonly PaymentMatch[], action: Asked['action'], request: () => Promise<T>) => Promise<T>

export function useAsked() {
  const [asked, setAsked] = useState<ReadonlyMap<string, Asked>>(new Map())
  const send = useCallback<Send>(async (matches, action, request) => {
    const group = matches.length > 1 ? action + ' ' + matches.map((m) => m.id).join(' ') : undefined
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
    change((match, b) => ({ match, action, group, out: true, lost: !!b?.lost, read: false }))
    try {
      const answer = await request()
      change(() => null)
      return answer
    } catch (e) {
      change((match, b) => (b?.lost || lostAnswer(e) ? { match, action, group, out: false, lost: true, read: false } : null))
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

/** The server shows the match as a suggestion that has changed since the request was sent (an Undo, say). */
export const changedSinceSent = (a: Asked, now: PaymentMatch | undefined) => now?.state === 'suggested' && now.version > a.match.version

/** A later refusal may be of the person's own lost try: not when the server shows that somebody else, or a rule, decided otherwise. */
export const perhapsOwn = (now: PaymentMatch | undefined, action: Asked['action'], me?: string) =>
  !now || now.state === 'suggested' || (actorPhrase(now.decided_by, me) === 'you' && now.state === (action === 'confirm' ? 'confirmed' : 'rejected'))

export interface Said {
  status: 'pending' | 'stale' | 'save_failed'
  label: string
  /** The sentence, in the two halves between which the transaction or "both" can be named. */
  pre: string
  post: string
}

/**
 * What is said of a try whose answer is out or lost. The red chip stands only while the server still shows a suggestion:
 * once it shows a decision, or before it has been read, the chip says only that no answer came.
 */
export function said(a: Asked, now: PaymentMatch | undefined, me?: string, opts: { first?: boolean; many?: number } = {}): Said {
  const what = (opts.first ? 'first ' : '') + (a.action === 'confirm' ? 'confirmation' : 'rejection')
  if (a.out) return { status: 'pending', label: 'Not confirmed yet', pre: 'Your ' + what, post: ' has no answer from the server yet.' }
  const unconfirmed = { pre: 'Your ' + what, post: ' was not confirmed as saved. ' }
  if (!now) return { status: 'stale', label: 'No answer', pre: unconfirmed.pre, post: unconfirmed.post + MAY_BE_SAVED }
  const many = opts.many ?? 1
  const last = now.history.at(-1)
  // Only the undo of what was tried: an undone rejection says nothing of a confirmation.
  if (changedSinceSent(a, now) && last?.action === (a.action === 'confirm' ? 'unconfirmed' : 'unrejected') && actorPhrase(last?.by, me) === 'you')
    return { status: 'stale', label: 'No answer', pre: 'No answer to your ' + what, post: ' came back. You have undone it since: ' + (many > 1 ? 'the matches are suggestions now.' : 'the match is a suggestion now.') }
  if (now.state === 'suggested') {
    const shows = changedSinceSent(a, now)
      ? many > 1 ? 'The matches changed since: they are suggestions now. Check them before you decide.' : 'The match changed since: it is a suggestion now. Check it before you decide.'
      : (many > 1 ? 'The server still shows these as suggestions. ' : 'The server still shows it as a suggestion. ') + MAY_BE_SAVED
    return { status: 'save_failed', label: a.action === 'confirm' ? 'Not confirmed' : 'Not rejected', pre: unconfirmed.pre, post: unconfirmed.post + shows }
  }
  const state = wasUnmatched(now) ? 'unmatched' : now.state
  const by = actorPhrase(now.decided_by, me)
  // Only what this person decided the same way can have been this press.
  const own = by === 'you' && state === (a.action === 'confirm' ? 'confirmed' : 'rejected')
  const subject = many === 1 ? 'The match is ' : (many === 2 ? 'Both' : 'All ' + many) + ' matches are '
  return { status: 'stale', label: 'No answer', pre: 'No answer to your ' + what, post: ' came back. ' + subject + state + ' now, ' + (own ? 'perhaps by your press.' : 'decided by ' + by + '.') }
}

interface NotesProps {
  list: readonly Asked[]
  /** Beside other transactions, so a line says which one it is about. */
  named?: boolean
  /** A later try was refused: what is said here is about the first. */
  first?: boolean
  /** Inside an alert, which announces it already. */
  plain?: boolean
  onDismiss?: (id: string) => void
}

/** The remembered tries, in words. The matches of one request that all stand the same share a line. */
export function AskedNotes({ list, named, first, plain, onDismiss }: NotesProps) {
  const me = useSession().data?.user_id
  const reads = useQueries({ queries: list.map((a) => ({ ...matchQuery(a.match.id), enabled: !a.out })) })
  // The matches of one request count as read only once every read of them has ended, so their line is never split meanwhile.
  const reading = new Set(list.flatMap((a, i) => (a.group && !a.out && !reads[i]!.isFetchedAfterMount ? [a.group] : [])))
  const items = list.map((a, i) => {
    const r = reads[i]!
    const now = !a.out && !reading.has(a.group!) && r.isFetchedAfterMount && !r.isError ? r.data : undefined
    const one = said(a, now, me, { first })
    return { a, now, one, same: one.label + one.post }
  })
  const lines: (typeof items)[] = []
  for (const item of items) {
    const of = item.a.group ? items.filter((o) => o.a.group === item.a.group) : [item]
    if (of.length === 1 || of.some((o) => o.same !== item.same)) lines.push([item])
    else if (of[0] === item) lines.push(of)
  }
  return lines.map((line) => {
    const { a, now, one } = line[0]!
    const many = line.length
    const s = many > 1 ? said(a, now, me, { first, many }) : one
    const t = a.match.transaction!
    const words = a.match.bank_text_redacted ? null : t.counterparty || t.description
    return (
      <div key={a.match.id} role={plain ? undefined : 'status'} data-asked={line.map((l) => l.a.match.id).join(' ')} className="space-y-1 text-small text-foreground">
        <StatusBadge status={s.status} label={s.label} />
        <p className="break-words">
          {s.pre}
          {many > 1 ? (
            many === 2 ? ' of both' : ' of all ' + many
          ) : (
            named && (
              <>
                {' of '}
                {words ? words + ', ' : ''}
                <Money amount={t.amount.amount} currency={t.amount.currency} size="inline" />, id <span className="font-mono">…{t.id.slice(-8)}</span>,
              </>
            )
          )}
          {s.post}
        </p>
        {!a.out && onDismiss && <Button size="sm" variant="ghost" className="h-auto min-h-8 py-1" onClick={() => line.forEach((l) => onDismiss(l.a.match.id))}>Dismiss</Button>}
      </div>
    )
  })
}
