import { consentDaysLeft } from '@/features/bank-data/accounts-model'
import type { Bank, DataState, Need } from './diagnosis'
import type { BankConnection } from './types'

// The first card of Bank connections: is my bank data current, and if not, what do I have to do? "Current" is about
// fetching and bank dates. It never says anything about money that is safe to spend.

export type AnswerKind = 'off' | 'needs-you' | 'refused' | 'behind' | 'old-bank-date' | 'bank-date-unknown' | 'running' | 'renew' | 'no-accounts' | 'ok'
export interface Answer {
  kind: AnswerKind
  title: string
  /** One line per bank that is not in order. */
  lines: string[]
}

export const plural = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many)

/** "in 5 days", "today", or "ran out" once the moment has passed: never "in 0 days". */
export function accessLeft(c: Pick<BankConnection, 'consent_valid_until'>, now: number): string | undefined {
  if (!c.consent_valid_until) return undefined
  if (Date.parse(c.consent_valid_until) <= now) return 'ran out'
  const days = consentDaysLeft(c, now) ?? 0
  return days === 0 ? 'today' : 'in ' + plural(days, 'day')
}

/** What is not in order with a bank's data, in one line; undefined when it is current. */
function dataLine(b: Bank, canWrite: boolean): string | undefined {
  switch (b.data) {
    case 'running':
      return 'being refreshed now.'
    case 'refused':
      return 'the provider refused the last request.'
    case 'old-bank-date':
      return 'fetched, but the bank’s own date is old.'
    case 'bank-date-unknown':
      return 'fetched, but the bank gave no date for a balance.'
    case 'no-accounts':
      return 'the bank reported no accounts.'
    case 'behind': {
      if (!canWrite && (b.d.kind === 'reconnected' || (b.d.kind === 'ok' && !b.d.partial))) return b.need === 'first-fetch' || (b.d.kind === 'reconnected' && !b.d.lastRefreshedAt) ? 'nothing was fetched yet.' : 'no new data was fetched lately.'
      if (b.d.kind === 'ok' && !b.d.partial) return b.need === 'first-fetch' ? 'fetch its accounts for the first time.' : 'refresh to fetch new data.'
      if (b.d.kind === 'reconnected') return 'refresh to fetch new data.'
      const auto = b.d.kind === 'temporary' ? b.d.nextAttemptAt !== null : b.planned
      return (b.d.kind === 'ok' ? 'some accounts were not fetched.' : 'could not be fetched.') + (auto ? ' Ledger tries again by itself.' : canWrite ? ' Try again later.' : '')
    }
    default:
      return undefined
  }
}

function linesOf(b: Bank, now: number, canWrite: boolean): string[] {
  const of = (...texts: (string | undefined)[]) => texts.filter((t) => t !== undefined).map((t) => b.c.institution.name + ': ' + t)
  if (b.need === 'reconnect') return of(canWrite ? 'approve access again at your bank.' : 'access has ended.')
  if (b.need === 'application') return of('access ended, and its bank application is turned off.')
  if (b.need === 'unfinished') return of('never finished connecting.')
  if (b.need === 'renew' || b.renewDue) return of(renewWords(b.c, now, canWrite), dataLine(b, canWrite))
  return of(dataLine(b, canWrite))
}

/** The line about access that ends soon or has ended. */
function renewWords(c: BankConnection, now: number, canWrite: boolean): string {
  const left = accessLeft(c, now)
  if (!canWrite) return left === 'ran out' ? 'access has run out.' : 'access ends ' + left + '.'
  return left === 'ran out' ? 'renew access: it has run out.' : left === 'today' ? 'renew access today, before it ends.' : 'renew access within ' + left?.replace('in ', '') + ', before it ends.'
}

const ACT: Need[] = ['reconnect', 'application', 'renew', 'refresh-after-renewal', 'refresh', 'first-fetch', 'unfinished']

/**
 * `banks` in the page's order (byNeed). `more`: the list has a page that is not loaded, so nothing is said about all banks.
 * `canWrite`: without it the card says what is so, and asks for nothing the person has no button for.
 */
export function answer(banks: Bank[], { now, more = false, canWrite = true }: { now: number; more?: boolean; canWrite?: boolean }): Answer {
  const on = banks.filter((b) => b.need !== 'off')
  const connected = on.filter((b) => b.need !== 'unfinished')
  const kept = banks.filter((b) => b.need === 'off' && b.c.accounts.length > 0)
  const turnedOff = kept.filter((b) => b.onlyAppOff).length
  const lines = on.flatMap((b) => linesOf(b, now, canWrite))
  const disconnected = kept.length - turnedOff
  // Turned off comes first: it still counts, and it can be repaired.
  if (turnedOff) lines.push(turnedOff === 1 ? '1 bank is off: its application is turned off.' : turnedOff + ' banks are off: their applications are turned off.')
  if (disconnected) lines.push(plural(disconnected, 'bank') + ' no longer connected: stored data stays, nothing new comes in.')
  if (more) lines.push('More banks are not loaded yet.')
  const has = (...s: DataState[]) => connected.filter((b) => s.includes(b.data)).length

  if (connected.length === 0) return { kind: 'off', title: 'No bank is being fetched', lines }
  const ended = on.filter((b) => b.need === 'reconnect' || b.need === 'application').length
  if (ended && !canWrite) return { kind: 'needs-you', title: ended === 1 ? '1 bank needs reconnecting' : ended + ' banks need reconnecting', lines }
  if (ended) {
    const n = on.filter((b) => b.renewDue || ACT.includes(b.need)).length
    return { kind: 'needs-you', title: n === 1 ? '1 bank needs you' : n + ' banks need you', lines }
  }
  const behind = has('behind', 'refused')
  if (behind) return { kind: has('refused') ? 'refused' : 'behind', title: behind === connected.length && !more ? 'Your bank data is not current' : 'Not all bank data is current', lines }
  if (has('old-bank-date')) return { kind: 'old-bank-date', title: 'Fetched, but a bank date is old', lines }
  if (has('bank-date-unknown')) return { kind: 'bank-date-unknown', title: 'Fetched, but a bank date is not known', lines }
  if (has('running')) return { kind: 'running', title: 'Getting new bank data', lines }
  if (connected.some((b) => b.need === 'renew')) return { kind: 'renew', title: 'Current, but access ends soon', lines }
  if (has('no-accounts') === connected.length) return { kind: 'no-accounts', title: connected.length === 1 ? 'The bank reported no accounts' : 'The banks reported no accounts', lines }
  const title = more ? 'The banks shown are current' : kept.length || on.length > connected.length ? 'Your connected banks are current' : 'Your bank data is current'
  return { kind: 'ok', title, lines: lines.length ? lines : [on.length === 1 ? 'Nothing for you to do.' : 'All ' + on.length + ' banks were fetched. Nothing for you to do.'] }
}
