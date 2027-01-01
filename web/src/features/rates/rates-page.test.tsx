import { act, screen, within } from '@testing-library/react'
import { scrollToEnd } from '@/test/scroll'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findRail, fail, installApi, ok, renderApp, signedIn as session, type Handler, type Reply } from '@/test/fake-api'
import type { CachedRate, RatesStatus } from './types'

afterEach(() => vi.unstubAllGlobals())

// The page holds the provider's settings below the cache (ADR-0125), which a person with settings:read reads.
const providerGroup = { group: 'rates', version: 1, pinned: [], sources: {}, apply_state: { state: 'applied' }, enabled: true, base_url: 'https://rates.example.com', source: 'ECB', timeout: '10s', refresh_interval: '24h', stale_after: '120h' }
const signedIn = (...args: Parameters<typeof session>) => ({ ...session(...args), 'GET /api/v1/settings': ok({ items: [] }), 'GET /api/v1/settings/rates': ok(providerGroup) })

const rate = (over: Partial<CachedRate> = {}): CachedRate => ({
  provider: 'frankfurter', source: 'ECB', base: 'USD', quote: 'EUR', value: '0.90992', date: '2026-11-20',
  retrieved_at: '2026-11-21T09:00:00Z', first_retrieved_at: '2026-11-21T09:00:00Z', confirmed_through: '2026-11-21', stale: false, stale_reason: null, previous: null,
  ...over,
})

const status = (over: Partial<RatesStatus> = {}): RatesStatus => ({
  enabled: true, provider: 'frankfurter', source: 'ECB', reporting_currency: 'EUR', refresh_available: true, refresh_interval_seconds: 86400, refresh_after_seconds: 86400,
  stale_after_days: 5, last_run: null, last_success_at: null, as_of: '2026-11-21T09:30:00Z', ...over,
})

/** The tile with this label. */
const tile = (name: string) => screen.getByRole('region', { name })

// A 404 that is not Ledger's: a proxy with no route to it, or somebody else's error body.
const foreign = [
  ['without an error body', () => ({ status: 404, json: {} })],
  ['with another code', () => fail(404, 'route_not_found', 'no route')],
] as const

describe('rates page', () => {
  it('lists exact rates with provenance, ISO rate date and retrieval time, and marks a stale rate', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/rates/status': ok(status({ last_run: { trigger: 'scheduled', started_at: '2026-11-21T09:00:00Z', finished_at: '2026-11-21T09:00:02Z', outcome: 'succeeded', currencies_refreshed: 2, error: null }, last_success_at: '2026-11-21T09:00:02Z' })),
      'GET /api/v1/rates': ok({
        items: [
          rate({ base: 'GBP', value: '1.1500', date: '2026-11-09', retrieved_at: '2026-11-10T09:00:00Z', stale: true, stale_reason: 'not_retrieved_recently' }),
          rate({ previous: { value: '0.90500', revised_at: '2026-11-21T09:00:00Z' } }),
        ],
        next_cursor: null,
      }),
    })
    renderApp('/rates')
    const table = await screen.findByRole('table', { name: /Cached exchange rates/ })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(2)
    const gbp = within(rows[0]!)
    expect(rows[0]).toHaveTextContent('GBP/EUR')
    expect(gbp.getByText('1.1500')).toBeInTheDocument()
    expect(gbp.getByText('2026-11-09')).toBeInTheDocument()
    expect(gbp.getByText('2026-11-10 09:00 UTC')).toBeInTheDocument()
    expect(gbp.getByText('frankfurter / ECB')).toBeInTheDocument()
    expect(gbp.getByText('Stale')).toBeInTheDocument()
    expect(gbp.getByText('Not retrieved recently')).toBeInTheDocument()
    const usd = within(rows[1]!)
    expect(usd.getByText('0.90992')).toBeInTheDocument()
    expect(usd.getByText('Current')).toBeInTheDocument()
    expect(usd.getByText('was 0.90500')).toBeInTheDocument()
    expect(tile('Provider')).toHaveTextContent('frankfurterSource: ECB')
    expect(tile('Last refresh')).toHaveTextContent('2026-11-21 09:00 UTC09:00 UTCScheduled, 2 currencies')
    expect(tile('Reporting currency')).toHaveTextContent('EUR')
    expect(tile('Stale after')).toHaveTextContent('5 daysA stale rate is never used in a converted total')
    expect(screen.getByText(/A rate is stale when it was not retrieved for 5 days/)).toBeInTheDocument()
  })

  it('says a failed refresh failed, why, and when the last full success was', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/rates/status': ok(status({ last_run: { trigger: 'manual', started_at: '2026-11-21T10:00:00Z', finished_at: '2026-11-21T10:00:15Z', outcome: 'failed', currencies_refreshed: 0, error: { kind: 'unavailable', code: 'timeout' } }, last_success_at: '2026-11-20T09:00:00Z' })),
      'GET /api/v1/rates': ok({ items: [rate()], next_cursor: null }),
    })
    renderApp('/rates')
    const band = (await screen.findByText('The last refresh failed: the rate provider did not answer (timeout)')).closest('[role="note"]')
    expect(band).toHaveTextContent('Tried 2026-11-21 10:00 UTC (manual), 0 currencies refreshed')
    expect(tile('Last refresh')).toHaveTextContent('2026-11-20 09:00 UTC09:00 UTCThe last one that fully worked')
  })

  it('keeps the full time under a relative one, and only the time under a date', async () => {
    const recent = new Date(Date.now() - 3 * 3_600_000).toISOString()
    installApi({ ...signedIn(), 'GET /api/v1/rates/status': ok(status({ last_success_at: recent })), 'GET /api/v1/rates': ok({ items: [rate()], next_cursor: null }) })
    renderApp('/rates')
    const sub = (await screen.findByText('The last one that fully worked')).previousElementSibling
    expect(screen.getByText('3 h ago')).toBeInTheDocument()
    expect(sub).toHaveTextContent(recent.slice(0, 16).replace('T', ' ') + ' UTC')
  })

  it('claims no refresh when none has worked or finished since Ledger started', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/rates/status': ok(status({ last_run: { trigger: 'scheduled', started_at: '2026-11-21T10:00:00Z', finished_at: '2026-11-21T10:00:15Z', outcome: 'partial', currencies_refreshed: 1, error: { kind: 'unavailable', code: 'timeout' } } })),
      'GET /api/v1/rates': ok({ items: [rate()], next_cursor: null }),
    })
    renderApp('/rates')
    expect(await screen.findByText(/The last refresh partly succeeded/)).toBeInTheDocument()
    expect(tile('Last refresh')).toHaveTextContent('None yetNone has fully worked since Ledger started')
  })

  it('says the provider is off and what that means when nothing is cached', async () => {
    installApi({ ...signedIn(), 'GET /api/v1/rates/status': ok(status({ enabled: false, refresh_available: false })), 'GET /api/v1/rates': ok({ items: [], next_cursor: null }) })
    renderApp('/rates')
    expect(await screen.findByText('The rate provider is off')).toBeInTheDocument()
    expect(tile('Provider')).toHaveTextContent('Off')
    expect(screen.getByRole('link', { name: 'Exchange-rate provider' })).toHaveAttribute('href', '#rate-provider')
    expect(screen.getByRole('heading', { name: 'No exchange rates cached yet' })).toBeInTheDocument()
    expect(screen.getByText(/The rate provider is off, so nothing has been fetched/)).toBeInTheDocument()
    expect(tile('Last refresh')).toHaveTextContent('No refresh has finished since Ledger started')
  })

  it('loads more rates by itself with the cursor and keeps the page read-only', async () => {
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/rates/status': ok(status()),
      'GET /api/v1/rates': (r) => ok(r.query.get('cursor') ? { items: [rate({ base: 'SEK', value: '0.09100' })], next_cursor: null } : { items: [rate()], next_cursor: 'abc' }),
    })
    renderApp('/rates')
    await screen.findByRole('table')
    scrollToEnd()
    expect(await screen.findByText('SEK/EUR')).toBeInTheDocument()
    expect(calls.filter((c) => c.path === '/api/v1/rates').at(-1)!.query.get('cursor')).toBe('abc')
    expect(calls.every((c) => c.method === 'GET')).toBe(true)
  })

  it('shows a failure when the rates cannot be loaded', async () => {
    installApi({ ...signedIn(), 'GET /api/v1/rates/status': ok(status()), 'GET /api/v1/rates': fail(400, 'validation_failed', 'boom') })
    renderApp('/rates')
    expect(await screen.findByText(/Could not load exchange rates/)).toBeInTheDocument()
  })

  it('shows the standard not-permitted state, and calls no rates endpoint, without rates:read', async () => {
    const calls = installApi({ ...signedIn(undefined, ['commitments:read']) })
    renderApp('/rates')
    expect(await screen.findByRole('alert')).toHaveTextContent(/not permitted/)
    expect(screen.queryByRole('button', { name: /refresh/i })).toBeNull()
    expect(calls.some((c) => c.path.startsWith('/api/v1/rates'))).toBe(false)
  })

  it('offers the page under Settings only with rates:read', async () => {
    installApi({ ...signedIn(undefined, ['commitments:read']), 'GET /api/v1/rates/status': ok(status()), 'GET /api/v1/rates': ok({ items: [], next_cursor: null }) })
    renderApp('/month')
    const rail = await findRail()
    await within(rail).findByRole('link', { name: 'Outlook' })
    expect(within(rail).queryByRole('link', { name: 'Settings' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Account menu' }))
    expect(screen.queryByRole('link', { name: 'Exchange rates' })).toBeNull()
  })

  it('leads to the page when rates:read is the only Settings page the grants allow, and lists it among them otherwise', async () => {
    installApi({ ...signedIn(undefined, ['commitments:read', 'rates:read']), 'GET /api/v1/rates/status': ok(status()), 'GET /api/v1/rates': ok({ items: [rate()], next_cursor: null }) })
    renderApp('/month')
    await userEvent.click(await within(await findRail()).findByRole('link', { name: 'Settings' }))
    // A narrow screen (the test's) lists the settings pages; a wide one opens the first of them.
    const list = await screen.findByRole('region', { name: 'Money and banks' })
    await userEvent.click(within(list).getByRole('link', { name: /Exchange rates/ }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Exchange rates' })).toBeInTheDocument()
  })

  it('says when the status could not be loaded instead of showing nothing, while the rates still show', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/rates/status': fail(400, 'validation_failed', 'boom'),
      'GET /api/v1/rates': ok({ items: [rate()], next_cursor: null }),
    })
    renderApp('/rates')
    expect(await screen.findByText(/Could not load the rate provider status/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(await screen.findByRole('table', { name: /Cached exchange rates/ })).toBeInTheDocument()
  })

  it('shows a loading state for the status while it loads', async () => {
    installApi({ ...signedIn(), 'GET /api/v1/rates/status': () => new Promise(() => {}), 'GET /api/v1/rates': ok({ items: [rate()], next_cursor: null }) })
    renderApp('/rates')
    expect(await screen.findByText(/Loading the rate provider status/)).toBeInTheDocument()
  })

  describe('Refresh now', () => {
    const page = (extra: Record<string, Handler> = {}, st: Partial<RatesStatus> = {}) =>
      installApi({ ...signedIn(), 'GET /api/v1/rates/status': ok(status(st)), 'GET /api/v1/rates': ok({ items: [rate()], next_cursor: null }), ...extra })
    const run = { trigger: 'manual', started_at: '2026-11-21T10:00:00Z', finished_at: '2026-11-21T10:00:02Z', outcome: 'succeeded', currencies_refreshed: 2, error: null }

    it('is absent for a role without rates:write', async () => {
      installApi({ ...signedIn(undefined, ['rates:read']), 'GET /api/v1/rates/status': ok(status()), 'GET /api/v1/rates': ok({ items: [], next_cursor: null }) })
      renderApp('/rates')
      await screen.findByRole('heading', { name: 'Exchange rates' })
      expect(screen.queryByRole('button', { name: 'Refresh now' })).toBeNull()
    })

    it('shows pending, then success with the time and a reversible-feedback note', async () => {
      let release: (r: Reply) => void = () => {}
      const calls = page({ 'POST /api/v1/rates/refreshes': () => new Promise<Reply>((r) => (release = r)) })
      renderApp('/rates')
      await userEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
      const pending = await screen.findByRole('button', { name: 'Refreshing…' })
      expect(pending).toHaveAttribute('aria-disabled', 'true')
      expect(screen.getByTestId('rates-refresh-result')).toHaveTextContent('Asking the rate provider')
      release(ok(run))
      expect(await screen.findByText(/Refreshed 2 currencies at/)).toHaveTextContent('2026-11-21 10:00:02 UTC'.slice(0, 16))
      expect(screen.getByText(/nothing is deleted/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Refresh now' })).toBeEnabled()
      expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
    })

    it('says once that a refresh failed: as its result, not also as the last run', async () => {
      const failed = { ...run, outcome: 'failed', currencies_refreshed: 0, error: { kind: 'unavailable', code: 'timeout' } }
      let last: unknown = null
      page({
        'GET /api/v1/rates/status': () => ok(status({ last_run: last as RatesStatus['last_run'] })),
        'POST /api/v1/rates/refreshes': () => {
          last = failed
          return ok(failed)
        },
      })
      renderApp('/rates')
      await userEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
      expect(await screen.findByText('The refresh failed: the rate provider did not answer')).toBeInTheDocument()
      expect(await screen.findByText('None has fully worked since Ledger started')).toBeInTheDocument()
      expect(screen.queryByText(/The last refresh failed/)).toBeNull()
    })

    it('says when a rate-limited refresh can be retried and keeps the button off until then', async () => {
      page({ 'POST /api/v1/rates/refreshes': { ...fail(429, 'rate_limited', 'slow down'), headers: { 'Retry-After': '45' } } })
      renderApp('/rates')
      await userEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent(/Nothing changed/)
      expect(alert).toHaveTextContent(/try again at \d{4}-\d\d-\d\d \d\d:\d\d UTC/)
      const btn = screen.getByRole('button', { name: 'Refresh now' })
      expect(btn).toHaveAttribute('aria-disabled', 'true')
    })

    it('says a refresh is already running (409) and changes nothing', async () => {
      page({ 'POST /api/v1/rates/refreshes': fail(409, 'refresh_in_progress', 'busy') })
      renderApp('/rates')
      await userEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('A refresh is already runningNothing changed; wait a moment and check the list.')
    })

    it('keeps keyboard focus on the button while pending and ignores clicks', async () => {
      let release: (r: Reply) => void = () => {}
      const calls = page({ 'POST /api/v1/rates/refreshes': () => new Promise<Reply>((r) => (release = r)) })
      renderApp('/rates')
      const btn = await screen.findByRole('button', { name: 'Refresh now' })
      btn.focus()
      await userEvent.keyboard('{Enter}')
      const pending = await screen.findByRole('button', { name: 'Refreshing…' })
      expect(pending).toHaveAttribute('aria-disabled', 'true')
      expect(pending).not.toBeDisabled()
      expect(pending).toHaveFocus()
      await userEvent.keyboard('{Enter}')
      expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
      await act(async () => release(ok(run)))
      expect(await screen.findByText(/Refreshed 2 currencies at/)).toBeInTheDocument()
    })

    it('re-enables the button after the Retry-After wait, and keeps focus while it waits', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        const calls = page({ 'POST /api/v1/rates/refreshes': { ...fail(429, 'rate_limited', 'slow down'), headers: { 'Retry-After': '45' } } })
        renderApp('/rates')
        const btn = await screen.findByRole('button', { name: 'Refresh now' })
        btn.focus()
        await userEvent.keyboard('{Enter}')
        await screen.findByRole('alert')
        expect(btn).toHaveAttribute('aria-disabled', 'true')
        expect(btn).toHaveFocus()
        await userEvent.keyboard('{Enter}')
        expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
        await act(async () => { vi.advanceTimersByTime(44_000) })
        expect(screen.getByRole('button', { name: 'Refresh now' })).toHaveAttribute('aria-disabled', 'true')
        await act(async () => { vi.advanceTimersByTime(2_000) })
        expect(screen.getByRole('button', { name: 'Refresh now' })).not.toHaveAttribute('aria-disabled')
      } finally {
        vi.useRealTimers()
      }
    })

    it('clears the retry timer when the page unmounts', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        page({ 'POST /api/v1/rates/refreshes': { ...fail(429, 'rate_limited', 'slow down'), headers: { 'Retry-After': '45' } } })
        const view = renderApp('/rates')
        const waits: unknown[] = []
        const realSet = globalThis.setTimeout
        const setSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
          const id = (realSet as (...a: unknown[]) => unknown)(fn, ms, ...rest)
          if ((ms ?? 0) >= 45_000 && (ms ?? 0) <= 45_100) waits.push(id)
          return id
        }) as typeof setTimeout)
        const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
        await userEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
        await screen.findByRole('alert')
        expect(waits).toHaveLength(1)
        clearSpy.mockClear()
        view.unmount()
        expect(clearSpy).toHaveBeenCalledWith(waits[0])
        setSpy.mockRestore()
        clearSpy.mockRestore()
      } finally {
        vi.useRealTimers()
      }
    })

    it('says when refreshing is unavailable and changes nothing', async () => {
      page({ 'POST /api/v1/rates/refreshes': fail(409, 'rates_refresh_unavailable', 'off') })
      renderApp('/rates')
      await userEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
      expect(await screen.findByRole('alert')).toHaveTextContent(/cannot be refreshed right now.*Nothing changed/)
    })

    it('after a bare 503 says the refresh may have run', async () => {
      page({ 'POST /api/v1/rates/refreshes': fail(503, 'unavailable', 'try later') })
      renderApp('/rates')
      await userEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('The refresh is not confirmed')
      expect(screen.getByRole('alert')).not.toHaveTextContent('Nothing changed')
    })

    it.each(foreign)('after a 404 %s says the refresh may have run, not that nothing changed', async (_, reply) => {
      page({ 'POST /api/v1/rates/refreshes': reply })
      renderApp('/rates')
      await userEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('The refresh is not confirmed')
      expect(screen.getByRole('alert')).not.toHaveTextContent('Nothing changed')
    })

    it('after Ledger’s own 404 says it was not started', async () => {
      page({ 'POST /api/v1/rates/refreshes': fail(404, 'not_found', 'no such resource') })
      renderApp('/rates')
      await userEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
      expect(await screen.findByRole('alert')).toHaveTextContent(/could not be started.*Nothing changed/)
    })

    it('is disabled with the reason when no refresh can run', async () => {
      page({}, { enabled: false, refresh_available: false })
      renderApp('/rates')
      expect(await screen.findByText(/No refresh can run/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Refresh now' })).toHaveAttribute('aria-disabled', 'true')
    })
  })
})
