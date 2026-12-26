import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

// The shell's line about a /me that cannot be read must be seen, on a desktop too, where the slot it sits in is hidden
// unless it holds something: jsdom applies no CSS, so only a browser can tell. The API is stubbed in the browser (ADR-0085).
const now = '2026-11-21T10:00:00Z'

async function stub(page: Page) {
  const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
  // Everything not named fails; the later routes win over this one.
  await page.route('**/api/v1/**', (r) => r.fulfill(json(500, { code: 'internal', message: 'The server could not answer', request_id: 'req-e2e' })))
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(json(200, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  // Month and Merchants have no pages row on every width, so nothing else holds their slot open.
  for (const path of ['/month', '/merchants']) {
    test(`${path} at ${width}: the line about the permissions is seen`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await stub(page)
      await page.goto(path)
      const line = page.locator('[data-me-unread]')
      await expect(line.getByText('Ledger could not read your permissions, so some pages and actions are missing.')).toBeVisible({ timeout: 15_000 })
      const button = line.getByRole('button', { name: 'Try again' })
      await expect(button).toBeVisible()
      // While a press is being answered the button says so, where it was.
      const before = await button.boundingBox()
      await page.route('**/api/v1/me', () => {})
      await button.click()
      const busy = line.getByRole('button', { name: 'Trying again…' })
      await expect(busy).toBeFocused()
      expect(await busy.boundingBox()).toEqual(before)
    })
  }
}
