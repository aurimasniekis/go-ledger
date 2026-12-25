import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

// The loading blocks (Skeleton, token `skeleton`) while a page waits for its data: they must be visible in both themes on
// the shared panel and on a page's own skeletons. The API is stubbed in the browser; the data requests of the page under test
// never get an answer, so the page stays in its loading state. LOADING_SHOTS_DIR, when set, receives the captures.
const now = '2026-11-18T15:00:00Z'
const grants = ['commitments:read', 'commitments:write', 'users:read', 'tokens:read', 'connections:read', 'merchants:read', 'organisation:read', 'organisation:write', 'decisions:read', 'rules:read', 'rates:read', 'settings:read']

async function stubSession(page: Page) {
  const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) =>
    r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants, username: 'alice', display_name: 'Alice Example', reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-18' } })))
  await page.route('**/api/v1/attention', (r) =>
    r.fulfill(body({ as_of: '2026-11-18', matches: { suggested: 0, needs_review: 0, to_review: 0 }, suggestions_pending: 0, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null })))
  await page.route('**/api/v1/bank-connections*', (r) => r.fulfill(body({ items: [], next_cursor: null })))
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(theme, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
    })

    test('the Monthly view shows visible loading blocks while its data loads @loading', async ({ page }) => {
      await stubSession(page)
      await page.route('**/api/v1/occurrences/summary*', () => {}) // never answered: the page stays loading
      await page.goto('/month')
      const blocks = page.locator('[data-state-panel] [data-skeleton], main [data-skeleton]')
      await expect(page.getByRole('status').filter({ hasText: 'Loading' }).first()).toBeVisible()
      await expect(blocks.first()).toBeVisible()
      await expectBlocksSeen(page, theme)
      if (process.env.LOADING_SHOTS_DIR) await page.screenshot({ path: process.env.LOADING_SHOTS_DIR + '/month-1440-' + theme + '-loading.png' })
    })

    test('Commitments shows visible loading blocks while its list loads @loading', async ({ page }) => {
      await stubSession(page)
      await page.route('**/api/v1/commitments*', () => {}) // never answered: the page stays loading
      await page.goto('/commitments')
      await expect(page.getByRole('status').filter({ hasText: 'Loading' }).first()).toBeVisible()
      await expect(page.locator('[data-skeleton]').first()).toBeVisible()
      await expectBlocksSeen(page, theme)
      if (process.env.LOADING_SHOTS_DIR) await page.screenshot({ path: process.env.LOADING_SHOTS_DIR + '/commitments-1440-' + theme + '-loading.png' })
    })
  })
}

// Every loading block on the page is drawn with the shared token, never with a fill of its own.
async function expectBlocksSeen(page: Page, theme: string) {
  const fills = await page.locator('[data-skeleton]').evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor))
  expect(fills.length, theme).toBeGreaterThan(0)
  for (const f of fills) expect(f, theme).not.toBe('rgba(0, 0, 0, 0)')
}
