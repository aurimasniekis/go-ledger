import { render, screen } from '@testing-library/react'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { describe, expect, it } from 'vitest'
import { account, connection } from '@/features/banking/fixtures'
import type { BankConnection } from '@/features/banking/types'
import { FreshnessPillView, oldestFetchOf, pillReading, type PillReading } from './freshness-pill'

// Spec v2 3.3 and the S2b done-when: one test per state, worst first, and a fresh fetch never says "Fresh" next to an
// old bank date. The clock is fixed; the bank dates are calendar dates compared in the reporting zone.
const now = Date.parse('2026-11-21T10:00:00Z')
const fetchedAt = '2026-11-21T08:00:00Z' // 2 h before now
const opts = { online: true, now, timeZone: 'UTC' }
const fresh = (over: Partial<BankConnection> = {}, bankDate = '2026-11-20') =>
  connection({ accounts: [account({ balances: [{ type: 'booked', amount: { amount: '1.00', currency: 'EUR' }, reference_date: bankDate, obtained_at: fetchedAt }] })], ...over })

function renderPill(reading: PillReading, compact = false) {
  const root = createRootRoute({ component: () => <FreshnessPillView reading={reading} compact={compact} /> })
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/'] }) })
  return render(<RouterProvider router={router} />)
}

// One clause of the pill: its dates are spans of their own (they never break), so it is found by its whole text.
const part = (text: string) => screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent?.trim() === text)

describe('FreshnessPill', () => {
  // C-UI-CONN-2: the balance of a switched-off bank still counts but no longer updates.
  const switchedOff = () => fresh({ status: 'disconnected', freshness: 'disconnected', schedule: { state: 'no_provider', next_attempt_at: null, consecutive_failures: 0 } })

  it('a bank application off: never fresh, in the stale tone, with how many banks', async () => {
    const r = pillReading([fresh(), switchedOff(), fresh({ freshness: 'stale' })], opts)
    expect(r).toMatchObject({ state: 'app-off', tone: 'stale', short: 'Application off', detail: '1 of 3 banks' })
    renderPill(r)
    expect(await screen.findByRole('link', { name: /Application off\s*· 1 of 3 banks/ })).toBeInTheDocument()
    expect(pillReading([switchedOff()], opts)).toMatchObject({ state: 'app-off', short: 'Application off', detail: undefined })
  })

  it('a bank that needs reconnecting or failed comes before one whose application is off', () => {
    const reconnect = fresh({ status: 'reconnect_required', freshness: 'reconnect_required', needs_reconnect: true })
    expect(pillReading([switchedOff(), reconnect], opts)).toMatchObject({ state: 'reconnect', detail: '1 of 2 banks' })
    const failed = fresh({ freshness: 'failed', last_error: { kind: 'retryable', code: 'X' } })
    expect(pillReading([switchedOff(), failed], opts)).toMatchObject({ state: 'failed', detail: '1 of 2 banks' })
  })

  it('fresh: every fetch fresh and every bank date within 3 days', async () => {
    const r = pillReading([fresh()], opts)
    expect(r).toMatchObject({ state: 'fresh', tone: 'fresh', short: 'Bank data fetched 2 h ago' })
    renderPill(r)
    const link = await screen.findByRole('link', { name: 'Bank data fetched 2 h ago' })
    expect(link).toHaveAttribute('href', '/connections')
  })

  it('stale: names how many banks and the oldest bank date', async () => {
    const r = pillReading([fresh({ freshness: 'stale' }, '2026-11-14'), fresh()], opts)
    expect(r).toMatchObject({ state: 'stale', tone: 'stale', short: '1 of 2 banks stale', detail: 'oldest bank date 2026-11-14' })
    renderPill(r)
    expect(await screen.findByText('1 of 2 banks stale')).toBeInTheDocument()
    expect(part('· oldest bank date 2026-11-14')).not.toHaveClass('sr-only')
  })

  it('stale, compact on a phone: the first clause only, the whole sentence in the name', async () => {
    renderPill(pillReading([fresh({ freshness: 'stale' }, '2026-11-14'), fresh()], opts), true)
    const link = await screen.findByRole('link', { name: /^1 of 2 banks stale\s*· oldest bank date 2026-11-14$/ })
    expect(link.querySelector('.sr-only')).toHaveTextContent('oldest bank date 2026-11-14')
  })

  it('failed: Bank refresh failed, in the error tone', () => {
    expect(pillReading([fresh({ freshness: 'failed', last_error: { kind: 'retryable', code: 'X' } }), fresh()], opts)).toMatchObject({
      state: 'failed',
      tone: 'error',
      short: 'Bank refresh failed',
      detail: '1 of 2 banks',
    })
  })

  it('reconnect: a required reconnect (or a failure that needs one) says Reconnect needed', () => {
    expect(pillReading([fresh({ freshness: 'reconnect_required', needs_reconnect: true })], opts)).toMatchObject({ state: 'reconnect', tone: 'error', short: 'Reconnect needed' })
    expect(pillReading([fresh({ freshness: 'failed', last_error: { kind: 'reconnect_required', code: 'X' } })], opts)).toMatchObject({ state: 'reconnect' })
  })

  // C-UI-CONN-1: what the person ended or never finished is not a fault of the bank data.
  it('disconnected: a neutral "No bank is being fetched", and no part of the reading beside another bank', () => {
    const off = [fresh({ freshness: 'disconnected', status: 'disconnected' }), fresh({ freshness: 'never_refreshed', status: 'pending', accounts: [] }), fresh({ freshness: 'never_refreshed', status: 'failed', accounts: [] })]
    expect(pillReading(off, opts)).toMatchObject({ state: 'disconnected', tone: 'neutral', short: 'No bank is being fetched' })
    expect(pillReading([fresh(), ...off], opts)).toMatchObject({ state: 'fresh', short: 'Bank data fetched 2 h ago' })
    expect(pillReading([fresh({ freshness: 'stale' }), fresh(), ...off], opts)).toMatchObject({ short: '1 of 2 banks stale' })
  })

  it('never: nothing fetched yet is neutral', () => {
    const never = connection({ freshness: 'never_refreshed', last_refresh_run: null, accounts: [] })
    expect(pillReading([never], opts)).toMatchObject({ state: 'never', tone: 'neutral', short: 'Not fetched yet' })
  })

  it('compact: the state wraps instead of truncating, so it reads at 200% text; as on a desktop', async () => {
    const r = pillReading([fresh({ freshness: 'stale' }, '2026-11-14'), fresh()], opts)
    renderPill(r, true)
    expect(await screen.findByRole('link', { name: /^1 of 2 banks stale/ })).toHaveClass('whitespace-normal')
    expect(screen.getByText('1 of 2 banks stale')).not.toHaveClass('truncate')
  })

  it('desktop: the state and its detail are never truncated, and both are in the link name', async () => {
    renderPill(pillReading([fresh({ freshness: 'stale' }, '2026-11-14'), fresh()], opts))
    const link = await screen.findByRole('link', { name: /^1 of 2 banks stale\s*· oldest bank date 2026-11-14$/ })
    expect(link).toHaveAttribute('data-freshness', 'stale')
    expect(link).not.toHaveClass('whitespace-nowrap')
    expect(screen.getByText('1 of 2 banks stale')).not.toHaveClass('truncate')
    expect(part('· oldest bank date 2026-11-14')).not.toHaveClass('truncate', 'sr-only')
  })

  it('old bank date with a fresh fetch: leads with the bank date, the fetch time after it, never "Fresh"', async () => {
    // A fetch from today of a balance whose bank date is 30 days old (the S2b fixture). C-UI-S2B-2: the short clause,
    // all a phone shows, is the warning; the fetch time moves to the detail.
    const r = pillReading([fresh({}, '2026-10-22')], opts)
    expect(r).toMatchObject({ state: 'old-bank-date', tone: 'stale', short: 'Bank date 2026-10-22', detail: 'fetched 2 h ago' })
    const { container } = renderPill(r)
    await screen.findByRole('link')
    expect(part('Bank date 2026-10-22')).toBeInTheDocument()
    expect(container).not.toHaveTextContent(/fresh/i)
    expect(screen.getByRole('link')).not.toHaveAccessibleName(/fresh/i)
  })

  it('old bank date, compact on a phone: the visible clause is the bank date, not the fetch', async () => {
    renderPill(pillReading([fresh({}, '2026-10-22')], opts), true)
    const link = await screen.findByRole('link', { name: /^Bank date 2026-10-22\s*· fetched 2 h ago$/ })
    expect(link.querySelector('.sr-only')).toHaveTextContent('fetched 2 h ago')
    expect(screen.getByText('Bank date 2026-10-22')).not.toHaveClass('sr-only')
  })

  it('old bank date with more than one account says "Oldest bank date"', () => {
    const two = connection({
      accounts: [
        account({ id: 'a1', balances: [{ type: 'booked', amount: { amount: '1.00', currency: 'EUR' }, reference_date: '2026-10-22', obtained_at: fetchedAt }] }),
        account({ id: 'a2', balances: [{ type: 'booked', amount: { amount: '1.00', currency: 'EUR' }, reference_date: '2026-11-20', obtained_at: fetchedAt }] }),
      ],
    })
    expect(pillReading([two], opts)).toMatchObject({ state: 'old-bank-date', short: 'Oldest bank date 2026-10-22' })
  })

  // C-UI-S2B-3: a bank date that cannot be read fails closed: "Bank date unknown" in the stale tone, never fresh.
  it.each([
    ['does not parse (2026-02-30)', [{ type: 'booked' as const, amount: { amount: '1.00', currency: 'EUR' }, reference_date: '2026-02-30', obtained_at: fetchedAt }]],
    ['is null', [{ type: 'booked' as const, amount: { amount: '1.00', currency: 'EUR' }, reference_date: null, obtained_at: fetchedAt }]],
    ['is missing (no balance at all)', []],
  ])('bank date unknown when it %s', async (_name, balances) => {
    const r = pillReading([connection({ accounts: [account({ balances })] })], opts)
    expect(r).toMatchObject({ state: 'bank-date-unknown', tone: 'stale', short: 'Bank date unknown', detail: 'fetched 2 h ago' })
    const { container } = renderPill(r)
    const link = await screen.findByRole('link', { name: /^Bank date unknown/ })
    expect(link).toHaveAttribute('data-freshness', 'bank-date-unknown')
    expect(link.querySelector('svg')).toHaveClass('text-status-stale')
    expect(container).not.toHaveTextContent(/fresh/i)
  })

  it('an unreadable date on one balance makes the account unknown even when another balance has a date', () => {
    const acc = account({
      balances: [
        { type: 'booked', amount: { amount: '1.00', currency: 'EUR' }, reference_date: '2026-11-20', obtained_at: fetchedAt },
        { type: 'available', amount: { amount: '1.00', currency: 'EUR' }, reference_date: '2026-13-01', obtained_at: fetchedAt },
      ],
    })
    expect(pillReading([connection({ accounts: [acc] })], opts).state).toBe('bank-date-unknown')
  })

  it('names how many accounts have no bank date when there are several', () => {
    const two = connection({ accounts: [account({ id: 'a1', balances: [] }), account({ id: 'a2' })] })
    expect(pillReading([two], opts)).toMatchObject({ state: 'bank-date-unknown', detail: '1 of 2 accounts · fetched 2 h ago' })
  })

  it('offline: says so, with the age of the data it has', () => {
    expect(pillReading([fresh()], { ...opts, online: false })).toMatchObject({ state: 'offline', tone: 'neutral', short: 'Offline', detail: 'data from 2 h ago' })
  })

  it('puts the worst state first', () => {
    const all = [fresh(), fresh({ freshness: 'stale' }), fresh({ freshness: 'failed' }), fresh({ freshness: 'reconnect_required' })]
    expect(pillReading(all, opts).state).toBe('reconnect')
    expect(pillReading(all.slice(0, 3), opts).state).toBe('failed')
    expect(pillReading(all.slice(0, 2), opts).state).toBe('stale')
  })

  it('compares the bank date with the fetch in the reporting time zone (from /me), not UTC', () => {
    // 23:30 UTC on 17 Nov is 18 Nov in Vilnius: a bank date of 14 Nov is 3 days behind in UTC but 4 there.
    const late = connection({
      accounts: [
        account({
          freshness: { state: 'fresh', stale: false, last_success_at: '2026-11-17T23:30:00Z', last_attempt_at: '2026-11-17T23:30:00Z', last_error: null, notice_code: null },
          balances: [{ type: 'booked', amount: { amount: '1.00', currency: 'EUR' }, reference_date: '2026-11-14', obtained_at: '2026-11-17T23:30:00Z' }],
        }),
      ],
    })
    const at = Date.parse('2026-11-18T00:00:00Z')
    expect(pillReading([late], { online: true, now: at, timeZone: 'UTC' }).state).toBe('fresh')
    expect(pillReading([late], { online: true, now: at, timeZone: 'Europe/Vilnius' }).state).toBe('old-bank-date')
  })

  it('leaves accounts the bank no longer reports out of the bank dates', () => {
    const c = connection({
      accounts: [
        account({ balances: [{ type: 'booked', amount: { amount: '1.00', currency: 'EUR' }, reference_date: '2026-11-20', obtained_at: fetchedAt }] }),
        account({ id: 'gone', no_longer_reported: true, balances: [{ type: 'booked', amount: { amount: '1.00', currency: 'EUR' }, reference_date: '2020-07-07', obtained_at: fetchedAt }] }),
      ],
    })
    expect(pillReading([c], opts).state).toBe('fresh')
  })

  it('without any connection says so', () => {
    expect(pillReading([], opts)).toMatchObject({ state: 'none', short: 'No bank connected' })
  })
})

describe('oldestFetchOf', () => {
  it('is the oldest successful fetch over every account of the banks that count', () => {
    const at = (last_success_at: string) => account({ freshness: { ...account().freshness, last_success_at } })
    const banks = [
      connection({ accounts: [at('2026-11-20T08:00:00Z'), at('2026-11-19T08:00:00Z')] }),
      connection({ accounts: [at('2026-11-21T08:00:00Z')] }),
      connection({ status: 'disconnected', accounts: [at('2026-11-01T08:00:00Z')] }),
    ]
    expect(oldestFetchOf(banks)).toBe('2026-11-19T08:00:00Z')
  })
})
