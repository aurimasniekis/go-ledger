import { screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeQueryClient } from '@/lib/query'
import { installApi, ok, renderApp, signedIn } from '@/test/fake-api'
import { purposeSettings } from '@/features/bank-data/fixtures'
import type { Outlook, OutlookConverted } from '@/features/outlook/types'
import { homeOutlook } from './fixtures'
import { balanceLines, convertedNote } from './home-model'

// The converted line under the Balance names what its figure holds, from the server's included and excluded only.

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {}
})
afterEach(() => vi.unstubAllGlobals())

const eur = (amount: string) => ({ amount, currency: 'EUR' })
const gbpRate = (date: string) => ({
  base: 'GBP', quote: 'EUR', value: '1.1500', date, provider: 'frankfurter', source: 'ECB', retrieved_at: '2026-11-18T06:00:00Z', confirmed_through: date,
})
const used = (currency: string, date?: string) => ({
  currency, rate: date ? gbpRate(date) : null, age_seconds: date ? 0 : null, from_cache: false, refresh_failed: false,
})
const converted = (over: Partial<OutlookConverted>): OutlookConverted => ({
  currency: 'EUR', complete: true, still_due: eur('196.39'), overdue: eur('65.00'), balance: eur('4772.02'), balance_less_still_due: eur('4575.63'),
  balance_account_count: 3, stale_balance_account_count: 0, included: [used('EUR'), used('GBP', '2026-11-18')], excluded: [], ...over,
})
const known = converted({})
const old = converted({ included: [used('EUR'), used('GBP', '2026-11-14')] })
const missing = converted({
  complete: false, balance: eur('3295.38'), balance_less_still_due: eur('3138.09'), balance_account_count: 2,
  included: [used('EUR')], excluded: [{ currency: 'GBP', status: 'missing', reason: 'no_provider', rate: null }],
})
const tooOld = converted({ ...missing, excluded: [{ currency: 'GBP', status: 'stale', reason: 'rate_date_too_old', rate: gbpRate('2026-10-20') }] })

const outlook = (c: OutlookConverted): Outlook => homeOutlook({ converted: c })
const note = (o: Outlook) => convertedNote(o, balanceLines(o, 'EUR'))

describe('the converted line', () => {
  it('rate known: both currencies at the rate date', () => {
    expect(note(outlook(known))).toEqual({
      amount: eur('4772.02'), text: 'both currencies, converted for reference at 2026-11-18 rates · includes the stale GBP balance',
    })
  })
  it('rate old but usable: the figure keeps its rate date', () => {
    expect(note(outlook(old))!.text).toBe('both currencies, converted for reference at 2026-11-14 rates · includes the stale GBP balance')
  })
  const none = (text: string) => ({ amount: null, text })
  const out = (currency: string, reason = 'no_provider') => ({ currency, status: 'missing' as const, reason, rate: null })
  /** A further currency with a balance, or with commitments only. */
  const also = (o: Outlook, currency: string, over: Partial<Outlook['currencies'][number]> = {}) => {
    o.currencies.push({ ...o.currencies[1]!, currency, stale_account_count: 0, ...over })
    return o
  }
  it.each([['no rate', missing], ['a rate too old to use', tooOld]])('%s: no figure, and only what is missing', (_, c) => {
    // The one currency left to show would repeat its own balance; no "includes the stale GBP balance" either.
    expect(note(outlook(c))).toEqual(none('No converted total in EUR: no usable rate for GBP'))
  })
  it('names every currency without a rate', () => {
    const o = also(outlook(converted({ ...missing, excluded: [out('GBP'), out('SEK', 'not_published')] })), 'SEK')
    expect(note(o)).toEqual(none('No converted total in EUR: no usable rate for GBP and SEK'))
  })
  it('says a failed conversion could not be converted', () => {
    const o = outlook(converted({ ...missing, excluded: [out('GBP', 'conversion_failed')] }))
    expect(note(o)).toEqual(none('No converted total in EUR: GBP could not be converted'))
  })
  it('mixed reasons: each currency with its own', () => {
    const excluded = [out('GBP'), out('SEK', 'conversion_failed')]
    expect(note(also(outlook(converted({ ...missing, excluded })), 'SEK'))).toEqual(none('No converted total in EUR: no usable rate for GBP; SEK could not be converted'))
    const some = also(also(outlook(converted({ complete: false, excluded: [out('SEK'), out('CHF', 'conversion_failed')] })), 'SEK'), 'CHF')
    expect(note(some)!.text).toBe(
      'from EUR and GBP, converted for reference at 2026-11-18 rates · leaves out SEK (no usable rate) and CHF (could not be converted) · includes the stale GBP balance',
    )
  })
  it('a reporting currency without a balance, and nothing converts', () => {
    const c = converted({ currency: 'SEK', complete: false, balance: null, balance_less_still_due: null, included: [], excluded: [out('EUR'), out('GBP')] })
    expect(note(outlook(c))).toEqual(none('No converted total in SEK: no usable rate for EUR and GBP'))
  })
  it('a rate for a currency with no balance does not count: no figure', () => {
    // GBP has a rate and only commitments due; USD has a balance and no rate.
    const c = converted({ ...missing, included: [used('EUR'), used('GBP', '2026-11-18')], excluded: [out('USD')] })
    const o = also(outlook(c), 'USD')
    o.currencies[1] = { ...o.currencies[1]!, balance: null }
    expect(note(o)).toEqual(none('No converted total in EUR: no usable rate for USD'))
  })
  it('a currency with a rate and no balance is neither held nor dates the figure', () => {
    const c = converted({ included: [used('EUR'), used('GBP', '2026-11-18'), used('CHF', '2026-11-01')] })
    expect(note(also(outlook(c), 'CHF', { balance: null }))!.text).toBe('both currencies, converted for reference at 2026-11-18 rates · includes the stale GBP balance')
  })
  it('rates of different dates name the oldest and the newest', () => {
    const c = converted({ included: [used('EUR'), used('GBP', '2026-12-23'), used('USD', '2026-11-18')] })
    expect(note(also(outlook(c), 'USD'))!.text).toBe('all 3 currencies, converted for reference at rates from 2026-11-18 to 2026-12-23 · includes the stale GBP and USD balance')
  })
  it('names several held currencies, and what is left out', () => {
    const o = also(outlook(converted({ complete: false, excluded: [out('SEK', 'not_published')] })), 'SEK')
    expect(note(o)!.text).toBe('from EUR and GBP, converted for reference at 2026-11-18 rates · leaves out SEK (no usable rate) · includes the stale GBP balance')
  })
  it('a figure converted from one foreign currency alone says so', () => {
    const o = outlook(converted({ currency: 'SEK', complete: false, included: [used('EUR', '2026-11-18')], excluded: missing.excluded }))
    expect(note(o)!.text).toBe('from EUR only, converted for reference at 2026-11-18 rates · leaves out GBP (no usable rate)')
  })
  it('does not name a currency that has no balance as left out of the balance', () => {
    const o = also(outlook(converted({ complete: false, excluded: [out('USD')] })), 'USD', { balance: null })
    expect(note(o)!.text).toBe('both currencies, converted for reference at 2026-11-18 rates · includes the stale GBP balance')
  })
})

const open = (path: string, c: OutlookConverted) => {
  installApi({
    ...signedIn(),
    'GET /api/v1/outlook': ok(outlook(c)),
    'GET /api/v1/bank-account-purposes': ok({ items: purposeSettings() }),
    'GET /api/v1/bank-connections': ok({ items: [], next_cursor: null }),
    'GET /api/v1/bank-accounts': ok({ items: [], next_cursor: null }),
  })
  renderApp(path, makeQueryClient())
}

describe.each(['/', '/accounts'])('the converted line at %s', (path) => {
  it.each([
    ['rate known', known, 'both currencies, converted for reference at 2026-11-18 rates'],
    ['rate old', old, 'both currencies, converted for reference at 2026-11-14 rates'],
  ])('%s', async (_, c, text) => {
    open(path, c)
    const line = await screen.findByTestId('balance-converted')
    expect(line).toHaveTextContent(text)
    expect(line).toHaveTextContent('≈')
  })
  it.each([['rate missing', missing], ['rate too old', tooOld]])('%s: the words alone, with no amount, "≈" or spoken "About"', async (_, c) => {
    open(path, c)
    expect((await screen.findByTestId('balance-converted')).textContent).toBe('No converted total in EUR: no usable rate for GBP')
  })
})

describe('the Outlook page without a usable rate', () => {
  it('shows no converted total and names the currency left out', async () => {
    open('/outlook', missing)
    const section = await screen.findByTestId('outlook-converted-none')
    expect(section).toHaveTextContent('No total in EUR is shown')
    expect(within(section).getByRole('listitem')).toHaveTextContent('GBP: no exchange-rate provider is configured.')
  })
})
