import AxeBuilder from '@axe-core/playwright'
import type { Page, Route } from '@playwright/test'
import { expect, test } from './fixtures'

// The browser's "no network" report (ADR-0116), against the embedded UI with the API stubbed in the browser: the question
// before a sign-out discards a waiting save, a sign-out that fails, a page with nothing to show and a session check being
// tried again. OFFLINE_SHOTS_DIR, when set, receives the captures.
const now = '2026-11-21T10:00:00Z'
const answer = (r: Route, status: number, body?: unknown) => r.fulfill({ status, contentType: 'application/json', body: body === undefined ? undefined : JSON.stringify(body) })

async function stub(page: Page) {
  const state = { signedOut: false, archived: 0 }
  await page.route('**/api/v1/**', (r) => answer(r, 200, { items: [], next_cursor: null }))
  await page.route('**/api/v1/auth/session', (r) =>
    state.signedOut
      ? answer(r, 401, { code: 'unauthenticated', message: 'sign in' })
      : answer(r, 200, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
          session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } }))
  await page.route('**/api/v1/me', (r) => answer(r, 200, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['organisation:read', 'organisation:write'], username: 'alice', display_name: 'Alice Example' }))
  await page.route('**/api/v1/auth/methods', (r) => answer(r, 200, { password: { enabled: true }, oidc: { enabled: false, name: null, authorize_url: null } }))
  await page.route(/\/api\/v1\/labels(\?.*)?$/, (r) =>
    answer(r, 200, { items: [{ id: 'l1', kind: 'label', name: 'Tax', parent_id: null, archived: false, archived_at: null, version: 1, created_at: now, updated_at: now, used_by: 2 }], next_cursor: null }))
  await page.route('**/api/v1/labels/l1/archive', (r) => {
    state.archived++
    return answer(r, 500, { code: 'internal', message: 'not needed' })
  })
  await page.route('**/api/v1/auth/sessions', (r) =>
    answer(r, 200, { items: [{ id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' }] }))
  await page.route('**/api/v1/auth/sign-out', (r) => {
    state.signedOut = true
    return answer(r, 204)
  })
  return state
}

/** The report alone: requests still get through, as to a Ledger on the same machine. */
const reportOffline = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    dispatchEvent(new Event('offline'))
  })

async function capture(page: Page, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === 1).map((a) => a.finished.catch(() => {}))))
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    expect.soft(violations.map((v) => v.id), name + ' ' + colorScheme + ': axe violations').toEqual([])
    const dir = process.env.OFFLINE_SHOTS_DIR
    if (dir) await page.screenshot({ path: dir + '/' + name + '-' + page.viewportSize()!.width + '-' + colorScheme + '.png' })
  }
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test.describe(width + ' x ' + height, () => {
    test.use({ viewport: { width, height } })

    test('signing out while a save waits asks first; the second press discards it', async ({ page }) => {
      const state = await stub(page)
      await page.goto('/organisation?kind=label')
      await expect(page.getByRole('button', { name: 'Actions for Tax' })).toBeVisible()
      await reportOffline(page)
      await page.getByRole('button', { name: 'Actions for Tax' }).click()
      await page.getByRole('menuitem', { name: 'Archive' }).click()
      await page.getByRole('button', { name: 'Account menu' }).click()
      await page.getByRole('button', { name: 'Sign out' }).click()
      const question = page.getByRole('alertdialog', { name: 'Sign out and discard what is not saved?' })
      await expect(question).toContainText('1 change is not saved yet')
      await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused()
      expect(state.signedOut).toBe(false)
      await capture(page, 'sign-out-question')
      await question.getByRole('button', { name: 'Sign out and discard' }).click()
      await expect(page.getByText('You signed out.')).toBeVisible()
      expect(state.archived).toBe(0)
    })

    test('the Sessions page asks the same question, and a failed sign-out is said in it', async ({ page }) => {
      const state = await stub(page)
      await page.route('**/api/v1/auth/sessions/s1', (r) => r.abort())
      await page.goto('/organisation?kind=label')
      await expect(page.getByRole('button', { name: 'Actions for Tax' })).toBeVisible()
      await reportOffline(page)
      await page.getByRole('button', { name: 'Actions for Tax' }).click()
      await page.getByRole('menuitem', { name: 'Archive' }).click()
      await page.getByRole('button', { name: 'Account menu' }).click()
      await page.getByRole('link', { name: 'Sessions' }).click()
      await page.getByRole('button', { name: 'Sign out of this session' }).click()
      const question = page.getByRole('alertdialog', { name: 'Sign out and discard what is not saved?' })
      await expect(question).toContainText('1 change is not saved yet')
      await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused()
      await capture(page, 'sessions-sign-out-question')
      await question.getByRole('button', { name: 'Sign out and discard' }).click()
      await expect(question.getByRole('alert')).toContainText('Sign-out failed: Cannot reach the server.')
      await expect(question).toContainText('1 change is not saved yet')
      await capture(page, 'sign-out-failed-in-question')
      expect(state.signedOut).toBe(false)
      expect(state.archived).toBe(0)
    })

    test('a sign-out that fails is shown in the menu', async ({ page }) => {
      await stub(page)
      await page.route('**/api/v1/auth/sign-out', (r) => r.abort())
      await page.goto('/organisation?kind=label')
      await expect(page.getByRole('button', { name: 'Actions for Tax' })).toBeVisible()
      await reportOffline(page)
      await page.getByRole('button', { name: 'Account menu' }).click()
      await page.getByRole('button', { name: 'Sign out' }).click()
      await expect(page.getByText('Sign-out failed: Cannot reach the server.')).toBeVisible()
      await capture(page, 'sign-out-failed')
    })

    test('a page says "Not available offline" once its request has failed', async ({ page }) => {
      await stub(page)
      await page.route(/\/api\/v1\/labels(\?.*)?$/, (r) => r.abort())
      await page.goto('/account/sessions')
      await expect(page.getByRole('heading', { level: 1, name: 'Sessions' })).toBeVisible()
      await reportOffline(page)
      await page.evaluate(() => {
        history.pushState({ __TSR_index: 1 }, '', '/organisation?kind=label')
        dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
      })
      await expect(page.getByRole('heading', { name: 'Not available offline' })).toBeVisible({ timeout: 10_000 })
      await capture(page, 'not-available-offline')
    })

    test('a failed session check keeps its card while it is tried again', async ({ page }) => {
      await stub(page)
      let held = false
      await page.route('**/api/v1/auth/session', (r) => (held ? undefined : answer(r, 503, { code: 'unavailable', message: 'x' })))
      await page.goto('/organisation')
      const again = page.getByRole('button', { name: 'Try again' })
      await expect(again).toBeVisible({ timeout: 10_000 })
      held = true
      await again.click()
      const trying = page.getByRole('button', { name: 'Trying again…' })
      await expect(trying).toBeFocused()
      await expect(page.getByRole('heading', { name: 'Could not check your session' })).toBeVisible()
      await capture(page, 'trying-again')
    })
  })
}
