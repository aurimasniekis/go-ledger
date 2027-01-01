import { amountBetween, compareAmounts, scaled, unsigned } from '@/lib/amounts'
import { sentence } from '@/lib/format'
import { calendarDateIn } from '@/lib/zone'
import type { BankTransaction } from '@/features/bank-data/types'
import type { Money } from '@/features/month/types'
import { payee } from '@/features/bank-data/transactions-model'
import { actorPhrase, wasUnmatched } from './explain'
import type { MatchTransaction, OccurrenceLite, PaymentMatch } from './types'

// Choosing the payment by hand (C-HAND-1, C-HAND-2): what a list shows of a bank transaction, in which order, and why one
// cannot be chosen. The server decides; this only says beforehand what it would refuse.

/** A bank transaction as the dialog shows it, from the transactions list or from a match. */
export interface Payment {
  id: string
  accountId: string
  title: string
  /** The bank's own words under the title; empty when they say the same, or are hidden. */
  text: string
  date: string
  /** What was paid, without the sign. */
  amount: Money
  /** Why it can never pay anything now, in words. */
  unusable?: string
  /** The bank has not booked it yet (ADR-0128): it can be chosen, and its amount can still change. */
  pending?: boolean
}

/** A payment the bank reports and has not booked: a person can confirm it, automatic matching never does (ADR-0128). */
export const awaitsBooking = (t: { booking_status: string; superseded_by: string | null; no_longer_reported_at: string | null }) =>
  t.booking_status === 'pending' && !t.superseded_by && !t.no_longer_reported_at

const unusable = (t: { amount: Money; booking_status: string; countable: boolean }, gone: boolean, replaced: boolean) =>
  !t.amount.amount.startsWith('-')
    ? 'Money that came in, not a payment.'
    : replaced
      ? 'Replaced by its booked entry: choose that one.'
      : gone
        ? 'The bank no longer reports it.'
        : t.booking_status !== 'pending' && !t.countable
          ? 'The bank has not booked it.'
          : undefined

const words = (title: string, t: { counterparty: string | null; description: string | null }) => [t.counterparty, t.description].filter((x) => x && x !== title).join(' · ')

export function paymentOf(t: BankTransaction): Payment {
  const title = payee(t)
  return { id: t.id, accountId: t.account_id, title, text: words(title, t), date: t.date, amount: unsigned(t.amount), unusable: unusable(t, !t.freshness.reported, !!t.superseded_by), pending: t.booking_status === 'pending' }
}

export function paymentOfMatch(t: MatchTransaction, redacted: boolean): Payment {
  const title = payee({ ...t, bank_text_redacted: redacted })
  return { id: t.id, accountId: t.account_id, title, text: words(title, t), date: t.booking_date ?? t.value_date ?? t.date, amount: unsigned(t.amount), unusable: unusable(t, !!t.no_longer_reported_at, !!t.superseded_by), pending: t.booking_status === 'pending' }
}

/** Whether a match's own payment can still be chosen by hand: only then is that way promised. */
export const canChooseAgain = (t: MatchTransaction | null | undefined) => !!t && !paymentOfMatch(t, false).unusable

/** What is known of a match that stands for a transaction; the transactions list and the matches list both carry it. */
export interface Standing {
  occurrence_id: string
  state: string
  commitment_name?: string
  due_date?: string
}

/**
 * Why this transaction cannot be chosen for the occurrence, or for any when none is named; undefined when it can. The one
 * place that decides it: every list, button and dialog asks here.
 */
export function whyNot(p: Payment, matches: readonly Standing[], occurrenceId?: string): string | undefined {
  const paid = matches.find((m) => m.state === 'confirmed')
  if (paid && paid.occurrence_id === occurrenceId) return 'It pays this already.'
  if (paid) return 'Already assigned' + (paid.commitment_name ? ': it pays ' + paid.commitment_name + (paid.due_date ? ', due ' + paid.due_date : '') : ' to another payment due') + '.'
  if (p.unusable) return p.unusable
  if (matches.some((m) => m.state === 'suggested' && m.occurrence_id === occurrenceId)) return 'Ledger suggests it for this already: confirm the suggestion instead.'
  return undefined
}

/** "You rejected this on 2027-01-01.": the latest closed decision on the pair. */
export function decidedBefore(matches: readonly PaymentMatch[], me: string | undefined, zone: string): string | undefined {
  const last = matches.filter((m) => m.state === 'rejected' || m.state === 'reversed').sort((a, b) => (a.decided_at ?? '').localeCompare(b.decided_at ?? '')).at(-1)
  if (!last) return undefined
  const did = wasUnmatched(last) ? 'unmatched' : last.state
  return sentence(actorPhrase(last.decided_by, me)) + ' ' + did + ' this' + (last.decided_at ? ' on ' + calendarDateIn(Date.parse(last.decided_at), zone) : '') + '.'
}

const DAY = 86_400_000
const day = (iso: string) => Date.parse(iso + 'T00:00:00Z')
export const shiftDay = (iso: string, days: number) => new Date(day(iso) + days * DAY).toISOString().slice(0, 10)
export const daysApart = (a: string, b: string) => Math.abs(day(a) - day(b)) / DAY

/** 0: the same amount; 1: within a tenth of it (a price that changed); 2: another one. */
function amountRank(paid: Money, due: Money): number {
  if (compareAmounts(paid, due) === 0) return 0
  const between = amountBetween(paid, due)
  if (!between) return 3
  const [off, all] = scaled(between.amount, due.amount)
  return off * 10n <= all ? 1 : 2
}

/** Nearest first: the same amount, then nearly the same, then the rest, each by how far its date is from the due date. */
export const nearest = <T extends { amount: Money; date: string }>(list: readonly T[], due: Money, date: string): T[] =>
  [...list].sort((a, b) => amountRank(a.amount, due) - amountRank(b.amount, due) || daysApart(a.date, date) - daysApart(b.date, date))

/** Whether a payment can still be chosen for it: not paid, and not cancelled. */
export const canTakePayment = (o: OccurrenceLite | undefined) => !!o && !o.cancelled_at && !!o.payment && o.payment.status !== 'paid' && o.payment.status !== 'cancelled'

/** What is still due, or the whole amount from a server that does not say. */
export const stillDue = (o: OccurrenceLite): Money => o.payment?.outstanding_amount ?? o.amount
