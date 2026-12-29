import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectTextScales } from './reflow'
import { checkScreens, type Screen } from './settings-screens'

// The exchange-rates screen (FX2c, S10b, ADR-0109) in a real browser against the embedded UI, with the API stubbed in the
// browser: exact rate values, ISO rate dates, retrieval time, the stale mark, the provider status, a failed last refresh, the
// provider off, the read-only state, axe, and reflow at 320 px with 200 % text. RATES_SHOTS_DIR, when set, receives
// screenshots for reviewers.
const now = '2026-11-21T10:00:00Z'

type G = Record<string, unknown>
const rate = (base: string, value: string, date: string, retrieved: string, stale: string | null): G => ({
  provider: 'frankfurter', source: 'ECB', base, quote: 'EUR', value, date, retrieved_at: retrieved, first_retrieved_at: retrieved,
  confirmed_through: date, stale: stale !== null, stale_reason: stale, previous: null,
})

const run = (over: G = {}): G => ({ trigger: 'scheduled', started_at: '2026-11-21T09:00:00Z', finished_at: '2026-11-21T09:00:15Z', outcome: 'succeeded', currencies_refreshed: 2, error: null, ...over })
const FAILED = run({ outcome: 'failed', currencies_refreshed: 0, error: { kind: 'unavailable', code: 'timeout' } })
const status = (over: G = {}): G => ({
  enabled: true, provider: 'frankfurter', source: 'ECB', reporting_currency: 'EUR', refresh_available: true, refresh_interval_seconds: 86400,
  refresh_after_seconds: 86400, stale_after_days: 5, as_of: now, last_success_at: '2026-11-20T09:00:00Z', last_run: FAILED, ...over,
})
const STALE = rate('GBP', '1.16210', '2026-11-13', '2026-11-14T09:00:00Z', 'not_retrieved_recently')
const CURRENT = rate('USD', '0.90992', '2026-11-20', '2026-11-21T09:00:00Z', null)
const ALL_STALE = [STALE, { ...rate('USD', '0.90871', '2026-11-13', '2026-11-14T09:00:00Z', 'not_retrieved_recently'), previous: { value: '0.90870', revised_at: '2026-11-14T09:00:00Z' } }, rate('USD', '0.90112', '2026-11-04', '2026-11-05T09:00:00Z', 'rate_date_too_old')]
const FRESH = [rate('CHF', '1.0712', '2026-11-20', '2026-11-21T09:00:00Z', null), { ...CURRENT, previous: { value: '0.90990', revised_at: '2026-11-21T09:00:00Z' } }]
const ADMIN = ['commitments:read', 'rates:read', 'rates:write']

async function stub(page: Page, { s = status(), rates = [STALE, CURRENT], next = null as string | null, grants = ADMIN } = {}) {
  const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) =>
    r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants })))
  await page.route('**/api/v1/rates/status', (r) => r.fulfill(body(s)))
  await page.route('**/api/v1/rates', (r) => r.fulfill(body({ items: rates, next_cursor: next })))
  await page.route('**/api/v1/occurrences/summary*', (r) =>
    r.fulfill(body({ month: '2026-11', as_of: '2026-11-21', items: [], totals: [], freshness: { computed_at: now, occurrences_changed_at: null, bank: { available: false, note: '' } } })))
}

test('the rates screen shows exact rates, ISO dates, retrieval time, staleness and a failed refresh', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await stub(page)
  await page.goto('/month')
  // Exchange rates is the only Settings page these grants allow, so Settings in the rail leads straight to it.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click()
  await expect(page).toHaveURL(/\/settings\/exchange-rates$/)
  const table = page.getByRole('table', { name: /Cached exchange rates/ })
  const gbp = table.getByRole('row', { name: /GBP\/EUR/ })
  await expect(gbp).toContainText('1.16210')
  await expect(gbp).toContainText('2026-11-13')
  await expect(gbp).toContainText('2026-11-14 09:00 UTC')
  await expect(gbp).toContainText('Stale')
  await expect(gbp).toContainText('Not retrieved recently')
  const usd = table.getByRole('row', { name: /USD\/EUR/ })
  await expect(usd).toContainText('0.90992')
  await expect(usd).toContainText('Current')
  const band = page.getByRole('note').filter({ hasText: 'The last refresh failed: the rate provider did not answer (timeout)' })
  await expect(band).toContainText('Tried 2026-11-21 09:00 UTC')
  // The tile keeps the last one that worked.
  await expect(page.getByRole('region', { name: 'Last refresh' })).toContainText('2026-11-20 09:00 UTC')
  await expect(page.getByRole('button', { name: 'Refresh now' })).toBeEnabled()
})

test('Refresh now shows success, then the retry time when rate limited', async ({ page }) => {
  await stub(page)
  let posts = 0
  await page.route('**/api/v1/rates/refreshes', (r) => {
    posts++
    if (posts === 1) {
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ trigger: 'manual', started_at: now, finished_at: now, outcome: 'succeeded', currencies_refreshed: 2, error: null }) })
    }
    return r.fulfill({ status: 429, contentType: 'application/json', headers: { 'Retry-After': '60' }, body: JSON.stringify({ code: 'rate_limited', message: 'slow down', request_id: 'r' }) })
  })
  await page.goto('/rates')
  const button = page.getByRole('button', { name: 'Refresh now' })
  await button.click()
  await expect(page.getByTestId('rates-refresh-result')).toContainText('Refreshed 2 currencies at')
  await button.click()
  await expect(page.getByRole('alert')).toContainText('You can try again at')
  await expect(button).toHaveAttribute('aria-disabled', 'true')
})

test('with every rate stale, each row says why in the server\'s terms', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await stub(page, { rates: ALL_STALE })
  await page.goto('/rates')
  const table = page.getByRole('table', { name: /Cached exchange rates/ })
  await expect(table.getByText('Stale', { exact: true })).toHaveCount(3)
  await expect(table.getByText('Current')).toHaveCount(0)
  await expect(table.getByText('Not retrieved recently')).toHaveCount(2)
  await expect(table.getByText('Rate date too old')).toHaveCount(1)
  await expect(page.getByText('A stale rate is never used in a converted total', { exact: true })).toBeVisible()
})

test('a reader has no Refresh now and no read-only band; with the provider off it cannot act but keeps focus', async ({ page }) => {
  await stub(page, { grants: ['commitments:read', 'rates:read'] })
  await page.goto('/rates')
  await expect(page.locator('[data-record]').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Refresh now' })).toHaveCount(0)
  await expect(page.getByText(/but not change them/)).toHaveCount(0)
  await stub(page, { s: OFF, grants: [...ADMIN, 'settings:read'] })
  await page.goto('/rates')
  await expect(page.getByRole('link', { name: 'Exchange-rate provider' })).toHaveAttribute('href', '#rate-provider')
  const button = page.getByRole('button', { name: 'Refresh now' })
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await button.focus()
  await expect(button).toBeFocused()
})

const OFF = status({ enabled: false, refresh_available: false, last_run: null, last_success_at: null })
const FINE = status({ last_run: run(), last_success_at: '2026-11-21T09:00:15Z' })
const FULL = [...ADMIN, 'settings:read', 'integrations:read', 'connections:read']
const open = (o: Parameters<typeof stub>[1]) => async (page: Page) => {
  await stub(page, o)
  await page.route('**/api/v1/bank-connections**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[],"next_cursor":null}' }))
  await page.goto('/rates')
  await expect(page.locator('[data-record]').first()).toBeVisible()
  await expect(page.getByRole('region', { name: 'Stale after' })).toBeVisible()
}
const SCREENS: Screen[] = [
  { name: 'rates', open: open({ s: FINE, rates: [...FRESH, STALE], next: 'more', grants: FULL }) },
  { name: 'rates-stale', open: open({ rates: ALL_STALE, grants: FULL }) },
  { name: 'rates-off', open: open({ s: OFF, rates: ALL_STALE, grants: FULL }) },
  { name: 'rates-readonly', open: open({ s: FINE, rates: FRESH, grants: FULL.filter((g) => g !== 'rates:write') }) },
  {
    name: 'rates-refused',
    open: async (page) => {
      await page.route('**/api/v1/rates/refreshes', (r) =>
        r.fulfill({ status: 429, contentType: 'application/json', headers: { 'Retry-After': '45' }, body: JSON.stringify({ code: 'rate_limited', message: 'slow down', request_id: 'r' }) }))
      await open({ s: FINE, rates: FRESH, grants: FULL })(page)
      await page.getByRole('button', { name: 'Refresh now' }).click()
      await expect(page.getByRole('alert').first()).toBeVisible()
    },
  },
]
checkScreens(SCREENS, 'RATES_SHOTS_DIR')

test('the text doubles with the browser\'s text size', async ({ page }) => {
  await open({ rates: ALL_STALE })(page)
  await expectTextScales(page, 'exchange rates')
})
