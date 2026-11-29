import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectNoSideways, reflowSetUp, reflowThemes } from './reflow'

// 320 px with 200% text, both themes, on the month view (its freshness lines) and the commitments list (its heading),
// with the API stubbed in the browser (ADR-0085).
const now = '2026-11-21T10:00:00Z'

async function stub(page: Page) {
  const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['commitments:read', 'commitments:write', 'organisation:read'] })))
  await page.route('**/api/v1/occurrences/summary*', (r) =>
    r.fulfill(body({ month: '2026-11', as_of: '2026-11-21', items: [], totals: [], freshness: { computed_at: now, occurrences_changed_at: now,
      bank: { available: true, connections: 1, state: 'fresh', last_success_at: now, note: '' } } })))
  await page.route(/\/api\/v1\/(commitments|categories|labels|buckets)(\?.*)?$/, (r) => r.fulfill(body({ items: [], next_cursor: null })))
}

for (const theme of reflowThemes) {
  test('the month view and the commitments list do not scroll sideways at 320 px with 200% text, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stub(page)
    await page.goto('/month?month=2026-11')
    await expect(page.getByTestId('month-bank-line')).toBeVisible()
    await expectNoSideways(page, '/month')
    await page.goto('/commitments')
    await expect(page.getByRole('heading', { level: 1, name: 'Commitments' })).toBeVisible()
    await expectNoSideways(page, '/commitments')
  })
}
