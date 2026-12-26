import { describe, expect, it } from 'vitest'
import { answer } from './answer'
import { accountState, byNeed, diagnose, readBank, accountSuperseded, connectionFreshness, refreshRunning, shownFreshness } from './diagnosis'
import { account, connection, outage, reconnectRequired, run } from './fixtures'
import type { BankConnection } from './types'
import { isSafeBankUrl } from './redirect'

describe('diagnose', () => {
  it('keeps reconnect and temporary failures apart', () => {
    expect(diagnose(reconnectRequired()).kind).toBe('reconnect')
    expect(diagnose(outage()).kind).toBe('temporary')
    const rate = connection({ last_refresh_run: run({ outcome: 'failed', error: { kind: 'rate_limited', code: 'RATE' } }) })
    expect(diagnose(rate)).toMatchObject({ kind: 'temporary', rateLimited: true })
    const perm = connection({ last_refresh_run: run({ outcome: 'failed', error: { kind: 'permanent', code: 'BAD' } }) })
    expect(diagnose(perm).kind).toBe('rejected')
  })
  it('reads the next automatic attempt only from a waiting schedule', () => {
    expect(diagnose(outage())).toMatchObject({ nextAttemptAt: '2026-11-21T11:00:00Z' })
    expect(diagnose(outage({ schedule: { state: 'waiting', next_attempt_at: '2026-11-21T15:00:00Z', consecutive_failures: 0 } }))).toMatchObject({ nextAttemptAt: null })
  })
  it('a reconnect error on an active connection still asks for a reconnect, never a retry', () => {
    const c = connection({ last_refresh_run: run({ outcome: 'failed', error: { kind: 'reconnect_required', code: 'X' } }) })
    expect(diagnose(c).kind).toBe('reconnect')
  })
  it('after a reconnect the old reconnect error no longer asks for a reconnect, and the data is not called fresh', () => {
    const stale = reconnectRequired()
    // Server state right after a successful reconnect: active again, consent newer than the failed run.
    const c = { ...stale, status: 'active' as const, needs_reconnect: false, consent_granted_at: '2026-11-21T10:00:00Z' }
    expect(diagnose(c)).toEqual({ kind: 'reconnected', lastRefreshedAt: '2026-11-21T08:00:00Z' })
    expect(accountState(c.accounts[0]!, true)).toBe('stale')
    expect(accountState(c.accounts[0]!)).toBe('reconnect')
    // A reconnect error from a run after the consent still asks for a reconnect.
    expect(diagnose({ ...c, consent_granted_at: '2026-11-21T07:00:00Z' }).kind).toBe('reconnect')
    // Once a refresh after the consent succeeds, it is plain ok.
    expect(diagnose({ ...c, last_refresh_run: run({ started_at: '2026-11-21T10:05:00Z' }) })).toEqual({ kind: 'ok', partial: false })
    // Never refreshed before the reconnect: says so.
    expect(diagnose({ ...c, accounts: [], last_success_at: null })).toEqual({ kind: 'reconnected', lastRefreshedAt: null })
  })
  it('maps statuses that are not active', () => {
    expect(diagnose(connection({ status: 'pending' })).kind).toBe('pending')
    expect(diagnose(connection({ status: 'failed' })).kind).toBe('consent_failed')
    expect(diagnose(connection({ status: 'disconnected' })).kind).toBe('disconnected')
  })
  it('a partial refresh is ok with a note, a succeeded one is plain ok', () => {
    expect(diagnose(connection({ last_refresh_run: run({ outcome: 'partial', accounts_failed: 1 }) }))).toEqual({ kind: 'ok', partial: true })
    expect(diagnose(connection())).toEqual({ kind: 'ok', partial: false })
  })
})

describe('accountSuperseded', () => {
  const reconnected = () => {
    const stale = reconnectRequired()
    return { ...stale, status: 'active' as const, needs_reconnect: false, consent_granted_at: '2026-11-21T10:00:00Z' }
  }
  const withAttempt = (at: string | null, over: Partial<ReturnType<typeof account>['freshness']> = {}) => {
    const c = reconnected()
    const a = account({ freshness: { ...c.accounts[0]!.freshness, last_attempt_at: at, ...over } })
    return { c: { ...c, accounts: [a] }, a }
  }
  it('is decided per account while a refresh is running, even with no failed run', () => {
    const { c, a } = withAttempt('2026-11-21T09:30:00Z')
    const running = { ...c, refresh_running: true, last_refresh_run: run({ outcome: 'running', finished_at: null, started_at: '2026-11-21T10:05:00Z' }) }
    expect(accountSuperseded(a, running)).toBe(true)
    expect(accountState(a, true)).toBe('stale')
  })
  // A run that began after the renewal refused the account: the refusal is about the new access.
  const refusedAnew = (c: ReturnType<typeof reconnected>) => ({ ...c, last_refresh_run: run({ outcome: 'failed', started_at: '2026-11-21T10:00:30Z', error: { kind: 'reconnect_required', code: 'EXPIRED_SESSION' } }) })
  it('an account being fetched right after a reconnect is superseded even when its attempt is newer than the consent', () => {
    const at = withAttempt('2026-11-21T10:01:00Z')
    const { a } = at
    const c = refusedAnew(at.c)
    expect(accountSuperseded(a, c)).toBe(false)
    expect(accountSuperseded(a, { ...c, refresh_running: true })).toBe(true)
    // Only for an active connection, and only for a reconnect error.
    expect(accountSuperseded(a, { ...c, refresh_running: true, status: 'reconnect_required' })).toBe(false)
    expect(accountSuperseded(withAttempt('2026-11-21T10:01:00Z', { state: 'failed', last_error: { kind: 'retryable', code: 'T' } }).a, { ...c, refresh_running: true })).toBe(false)
  })
  it('a superseded account that never succeeded reads Never refreshed, not Stale', () => {
    const { a } = withAttempt('2026-11-21T09:30:00Z', { last_success_at: null })
    expect(accountState(a, true)).toBe('never')
    expect(accountState(withAttempt('2026-11-21T09:30:00Z').a, true)).toBe('stale')
  })
  it('covers an account no longer reported that keeps its reconnect error', () => {
    const { c, a } = withAttempt('2026-11-21T09:30:00Z')
    const gone = { ...a, no_longer_reported: true }
    expect(accountSuperseded(gone, c)).toBe(true)
  })
  it('an attempt at exactly the consent time is not superseded', () => {
    const at = withAttempt('2026-11-21T10:00:00Z')
    const { a } = at
    const c = refusedAnew(at.c)
    expect(accountSuperseded(a, c)).toBe(false)
    expect(accountState(a, false)).toBe('reconnect')
  })
  it('needs an active connection and an attempt time', () => {
    const { c, a } = withAttempt('2026-11-21T09:30:00Z')
    expect(accountSuperseded(a, { ...c, status: 'reconnect_required' })).toBe(false)
    expect(accountSuperseded(withAttempt(null).a, c)).toBe(false)
  })
  it('supersedes another failure only where the bank reads as renewed', () => {
    const { c } = withAttempt('2026-11-21T09:30:00Z', { state: 'failed', last_error: { kind: 'retryable', code: 'T' } })
    expect(accountSuperseded(c.accounts[0]!, c)).toBe(true)
    // A run that began after the renewal: the failure is about the new access.
    const anew = { ...c, last_refresh_run: run({ outcome: 'failed', started_at: '2026-11-21T10:00:30Z', error: { kind: 'retryable', code: 'T' } }) }
    expect(accountSuperseded(c.accounts[0]!, anew)).toBe(false)
  })
  it('reads one run that met a temporary error, then the renewal, then a refusal as renewed, for the bank and its accounts', () => {
    // The run keeps its first error, the temporary one.
    const freshness = { state: 'failed' as const, stale: true, last_success_at: '2026-11-21T08:00:00Z', notice_code: null }
    const a = account({ freshness: { ...freshness, last_attempt_at: '2026-11-21T09:59:00Z', last_error: { kind: 'retryable', code: 'T' } } })
    const b = account({ id: 'b', freshness: { ...freshness, last_attempt_at: '2026-11-21T10:00:05Z', last_error: { kind: 'reconnect_required', code: 'EXPIRED_SESSION' } } })
    const c = connection({ freshness: 'failed', consent_granted_at: '2026-11-21T10:00:00Z', accounts: [a, b], last_refresh_run: run({ outcome: 'failed', started_at: '2026-11-21T09:58:00Z', error: { kind: 'retryable', code: 'T' } }) })
    expect(diagnose(c).kind).toBe('reconnected')
    expect(connectionFreshness(c)).toBe('stale')
    for (const x of [a, b]) expect(shownFreshness(x.freshness, x.freshness.last_error!.kind, c)).toBe('stale')
  })
})

// An interrupted run is over, however young: the server does not report it as running, so it hides nothing. It says nothing
// about the new access either, so a renewed bank stays renewed until another run finishes, also past the 30 minutes.
describe('an interrupted run', () => {
  const old = account({ freshness: { state: 'failed', stale: true, last_success_at: '2026-11-21T06:00:00Z', last_attempt_at: '2026-11-21T07:00:00Z', last_error: { kind: 'retryable', code: 'T' }, notice_code: null } })
  const interrupted = (started: string, over: Partial<BankConnection> = {}) =>
    connection({ freshness: 'failed', consent_granted_at: '2026-11-21T08:00:00Z', accounts: [old], last_refresh_run: run({ outcome: 'interrupted', started_at: started, finished_at: started }), ...over })
  it.each([
    ['one minute old', '2026-11-21T09:29:00Z'],
    ['two hours old', '2026-11-21T07:30:00Z'],
  ])('%s does not run, and the renewed bank keeps reading renewed', (_, started) => {
    const c = interrupted(started)
    expect(refreshRunning(c)).toBe(false)
    expect(diagnose(c).kind).toBe('reconnected')
    expect(connectionFreshness(c)).toBe('stale')
  })
  it('leaves a failure that was not before a renewal as it is', () => {
    const c = interrupted('2026-11-21T09:29:00Z', { consent_granted_at: '2026-10-01T08:00:00Z' })
    expect(diagnose(c).kind).toBe('ok')
    expect(connectionFreshness(c)).toBe('failed')
  })
})

describe('accountState', () => {
  it('a failed account claims a reconnect only when its error says so', () => {
    const f = (kind: 'retryable' | 'permanent' | 'reconnect_required') =>
      accountState(account({ freshness: { ...account().freshness, state: 'failed', last_error: { kind, code: '' } } }))
    expect(f('retryable')).toBe('temporary')
    expect(f('permanent')).toBe('rejected')
    expect(f('reconnect_required')).toBe('reconnect')
  })
})

describe('isSafeBankUrl', () => {
  it('follows https and loopback http only', () => {
    expect(isSafeBankUrl('https://bank.example/authorize?state=x')).toBe(true)
    expect(isSafeBankUrl('http://127.0.0.1:9000/authorize')).toBe(true)
    expect(isSafeBankUrl('http://bank.example/authorize')).toBe(false)
    expect(isSafeBankUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeBankUrl('not a url')).toBe(false)
  })
})

const read = (over: Partial<BankConnection> = {}, opts: { appsOn?: string[]; refreshing?: boolean } = {}) => readBank(connection(over), { zone: 'UTC', ...opts })
const later = { state: 'due', next_attempt_at: '2026-11-21T14:00:00Z', consecutive_failures: 0 } as const

describe('readBank', () => {
  it('gives every bank one need', () => {
    expect(read().need).toBe('none')
    expect(readBank(reconnectRequired(), { zone: 'UTC' }).need).toBe('reconnect')
    expect(readBank(reconnectRequired(), { zone: 'UTC', appsOn: [] }).need).toBe('application')
    expect(readBank(outage(), { zone: 'UTC' }).need).toBe('waiting')
    expect(readBank(outage({ schedule: null }), { zone: 'UTC' }).need).toBe('refresh')
    expect(read({ last_refresh_run: run({ outcome: 'failed', error: { kind: 'permanent', code: 'BAD' } }) }).need).toBe('refused')
    expect(read({ consent_expires_soon: true })).toMatchObject({ need: 'renew', data: 'current' })
    expect(read({ freshness: 'stale' }).need).toBe('refresh')
    expect(read({ accounts: [], last_refresh_run: null, freshness: 'never_refreshed' }).need).toBe('first-fetch')
    expect(read({ accounts: [] }).need).toBe('no-accounts')
    expect(read({ status: 'pending' }).need).toBe('unfinished')
    expect(read({ status: 'disconnected' })).toMatchObject({ need: 'off', onlyAppOff: false })
    expect(read({ status: 'disconnected', schedule: { ...later, state: 'no_provider', next_attempt_at: null } })).toMatchObject({ need: 'off', appOff: true, onlyAppOff: true })
    expect(read({}, { refreshing: true }).need).toBe('running')
  })
  it('a fetched bank that reports no account reads no accounts, whatever the latest run is doing', () => {
    const gone = [account({ no_longer_reported: true })]
    const empty = { accounts: gone, freshness: 'never_refreshed' as const }
    for (const outcome of ['succeeded', 'partial', 'running', 'interrupted'] as const) {
      expect(read({ ...empty, last_refresh_run: run({ outcome }) })).toMatchObject({ need: 'no-accounts', data: 'no-accounts' })
    }
    // A failed refresh says so, on this page and in the reading of the bank, never "not fetched yet".
    const failed = connection({ ...empty, last_refresh_run: run({ outcome: 'failed', error: { kind: 'retryable', code: 'X' } }), schedule: null })
    expect(readBank(failed, { zone: 'UTC' }).need).toBe('refresh')
    expect(connectionFreshness(failed)).toBe('failed')
    // Nothing was ever fetched: still the first fetch.
    expect(read({ ...empty, accounts: [], last_refresh_run: run({ outcome: 'running', finished_at: null }) }).data).toBe('behind')
  })
  it('a bank date that is old or missing is never current', () => {
    const balance = (reference_date: string | null) => account({ balances: [{ type: 'booked', amount: { amount: '1.00', currency: 'EUR' }, reference_date, obtained_at: '2026-11-21T08:00:00Z' }] })
    expect(read({ accounts: [balance('2026-10-22')] })).toMatchObject({ need: 'old-bank-date', lagDays: 30 })
    expect(read({ accounts: [balance(null)] }).need).toBe('bank-date-unknown')
  })
})

describe('answer', () => {
  const now = Date.parse('2026-11-21T10:00:00Z')
  const say = (banks: ReturnType<typeof read>[], more = false) => answer(banks.sort(byNeed), { now, more })
  it('says current only when every bank Ledger fetches is', () => {
    expect(say([read()]).title).toBe('Your bank data is current')
    expect(say([read(), read({ status: 'disconnected' })]).title).toBe('Your connected banks are current')
    expect(say([read()], true).title).toBe('The banks shown are current')
    expect(say([read(), read({ freshness: 'stale' })]).title).toBe('Not all bank data is current')
    expect(say([read({ status: 'disconnected' })]).title).toBe('No bank is being fetched')
  })
  it('counts a bank whose access is due for renewal during an outage, and a refused one, among the banks that need you', () => {
    const renewDuringOutage = readBank(outage({ consent_expires_soon: true }), { zone: 'UTC' })
    expect(renewDuringOutage).toMatchObject({ need: 'waiting', renewDue: true })
    expect(say([readBank(reconnectRequired(), { zone: 'UTC' }), renewDuringOutage])).toMatchObject({ kind: 'needs-you', title: '2 banks need you' })
    const refused = read({ consent_expires_soon: true, last_refresh_run: run({ outcome: 'failed', error: { kind: 'permanent', code: 'BAD' } }) })
    expect(refused).toMatchObject({ need: 'refused', renewDue: true })
    expect(say([readBank(reconnectRequired(), { zone: 'UTC' }), refused])).toMatchObject({ kind: 'needs-you', title: '2 banks need you' })
  })
  it('says a bank whose application is only turned off is off, and keeps "no longer connected" for a disconnected one', () => {
    const appOff = () => read({ status: 'disconnected', schedule: { ...later, state: 'no_provider', next_attempt_at: null } })
    expect(say([appOff()]).lines).toEqual(['1 bank is off: its application is turned off.'])
    expect(say([appOff(), appOff()]).lines).toEqual(['2 banks are off: their applications are turned off.'])
    expect(say([read({ status: 'disconnected' })]).lines).toEqual(['1 bank no longer connected: stored data stays, nothing new comes in.'])
  })
  it('names the bank that is turned off before the disconnected one', () => {
    const appOff = read({ status: 'disconnected', schedule: { ...later, state: 'no_provider', next_attempt_at: null } })
    expect(say([read({ status: 'disconnected' }), appOff]).lines).toEqual(['1 bank is off: its application is turned off.', '1 bank no longer connected: stored data stays, nothing new comes in.'])
  })
  it('puts a bank that needs the person before everything else', () => {
    expect(say([read({ freshness: 'stale' }), readBank(reconnectRequired(), { zone: 'UTC' })])).toMatchObject({ kind: 'needs-you', title: '2 banks need you' })
  })
})

describe('a renewed bank while it is being refreshed', () => {
  const retry = { kind: 'retryable' as const, code: 'T' }
  const refusal = { kind: 'reconnect_required' as const, code: 'EXPIRED_SESSION' }
  const bank = (error: typeof retry | typeof refusal, attempt: string, started = '2026-11-21T10:05:00Z') => {
    const a = account({ freshness: { state: 'failed', stale: true, last_success_at: '2026-11-21T08:00:00Z', last_attempt_at: attempt, last_error: error, notice_code: null } })
    const c = connection({ freshness: 'failed', consent_granted_at: '2026-11-21T10:00:00Z', accounts: [a], refresh_running: true, as_of: '2026-11-21T10:06:00Z',
      last_refresh_run: run({ outcome: 'running', finished_at: null, started_at: started }) })
    return { a, c }
  }
  const same = ({ a, c }: ReturnType<typeof bank>) => [connectionFreshness(c), shownFreshness(a.freshness, a.freshness.last_error?.kind, c)]

  it.each([
    ['a temporary failure', retry, '2026-11-21T09:00:00Z'],
    ['a refusal', refusal, '2026-11-21T09:00:00Z'],
    // The account is being fetched: its attempt is new, its old error not yet cleared.
    ['a refusal, its account being fetched', refusal, '2026-11-21T10:05:30Z'],
    ['a temporary failure, its account being fetched', retry, '2026-11-21T10:05:30Z'],
  ])('reads stale for the bank and its account after %s', (_, error, attempt) => {
    expect(same(bank(error, attempt))).toEqual(['stale', 'stale'])
  })
  it('keeps reading renewed when the run died and no longer counts as running', () => {
    const dead = bank(refusal, '2026-11-21T09:00:00Z', '2026-11-21T09:00:00Z')
    expect(refreshRunning(dead.c)).toBe(false)
    expect(readBank(dead.c, { zone: 'UTC' }).need).toBe('refresh-after-renewal')
    expect(same(dead)).toEqual(['stale', 'stale'])
  })
  it('keeps "failed" while retrying a failure met with the current access', () => {
    const { a, c } = bank(retry, '2026-11-21T10:01:00Z')
    const fetched = { ...a, freshness: { ...a.freshness, last_success_at: '2026-11-21T10:00:30Z' } }
    expect(diagnose({ ...c, accounts: [fetched] }).kind).toBe('ok')
  })
})
