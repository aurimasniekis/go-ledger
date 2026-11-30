import { render, screen } from '@testing-library/react'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { describe, expect, it } from 'vitest'
import { account, connection } from '@/features/banking/fixtures'
import type { BankConnection } from '@/features/banking/types'
import { FreshnessPillView, pillReading, type PillReading } from './freshness-pill'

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

describe('FreshnessPill', () => {
  it('fresh: every fetch fresh and every bank date within 3 days', async () => {
    const r = pillReading([fresh()], opts)
    expect(r).toMatchObject({ state: 'fresh', tone: 'fresh', short: 'Bank data fetched 2 h ago' })
    renderPill(r)
    const link = await screen.findByRole('link', { name: 'Bank data fetched 2 hours ago. Open bank connections.' })
    expect(link).toHaveAttribute('href', '/connections')
  })

  it('stale: names how many banks and the oldest bank date', async () => {
    const r = pillReading([fresh({ freshness: 'stale' }, '2026-11-14'), fresh()], opts)
    expect(r).toMatchObject({ state: 'stale', tone: 'stale', short: '1 of 2 banks stale', detail: 'oldest bank date 2026-11-14' })
    renderPill(r)
    expect(await screen.findByText('1 of 2 banks stale')).toBeInTheDocument()
    expect(screen.getByText('· oldest bank date 2026-11-14')).toBeInTheDocument()
  })

  it('stale, compact on a phone: the first clause only, the whole sentence in the name', async () => {
    renderPill(pillReading([fresh({ freshness: 'stale' }, '2026-11-14'), fresh()], opts), true)
    const link = await screen.findByRole('link', { name: '1 of 2 banks stale. Oldest bank date 2026-11-14. Open bank connections.' })
    expect(link).toHaveTextContent(/^1 of 2 banks stale$/)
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

  it('disconnected: Reconnect needed, in the error tone', () => {
    expect(pillReading([fresh({ freshness: 'disconnected', status: 'disconnected' })], opts)).toMatchObject({ state: 'disconnected', tone: 'error', short: 'Reconnect needed' })
  })

  it('never: nothing fetched yet is neutral', () => {
    const never = connection({ freshness: 'never_refreshed', accounts: [] })
    expect(pillReading([never], opts)).toMatchObject({ state: 'never', tone: 'neutral', short: 'Not fetched yet' })
  })

  it('old bank date with a fresh fetch: the fetch time and the oldest bank date, never "Fresh"', async () => {
    // A fetch from today of a balance whose bank date is 30 days old (the S2b fixture).
    const r = pillReading([fresh({}, '2026-10-22')], opts)
    expect(r).toMatchObject({ state: 'old-bank-date', tone: 'stale', short: 'Fetched 2 h ago', detail: 'oldest bank date 2026-10-22' })
    const { container } = renderPill(r)
    expect(await screen.findByText('Fetched 2 h ago')).toBeInTheDocument()
    expect(container).not.toHaveTextContent(/fresh/i)
    expect(screen.getByRole('link')).not.toHaveAccessibleName(/fresh/i)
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
