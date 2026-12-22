import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectTextScales } from './reflow'
import { checkScreens, type Screen } from './settings-screens'

// The bank applications screen (S7, S10b, ADR-0109) in a real browser against the embedded UI, with the API stubbed in the
// browser: the table and the details of a stored and a configured application, the ones that are not in use, the read-only
// state, the change sheet while connections use an application, axe, and reflow at 320 px with 200 % text.
// signin-integrations.spec.ts covers the writes. APPLICATION_SHOTS_DIR, when set, receives screenshots for reviewers.
const now = '2026-12-21T15:30:00Z'
type G = Record<string, unknown>
const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
const app = (over: G = {}): G => ({
  id: '01JD3Y4C8V9M2Q7W5R6T0XZAP1', provider: 'enablebanking', name: 'personal', mode: 'app', environment: 'production', app_id: '11111111-2222-3333-4444-555555555555', base_url: null,
  enabled: true, source: 'api', private_key_set: true, private_key_set_at: '2026-11-20T10:00:00Z', private_key_state: 'ok', public_key_sha256: 'ab12'.repeat(16), account_access: 'all',
  capabilities: { balance_types: ['booked'], pending_transactions: true, max_consent_validity_days: 180, max_history_days: 90, background_fetches_per_day: 4 },
  apply_state: { state: 'applied' }, version: 2, created_at: now, updated_at: now, ...over,
})
const configured = app({ id: null, name: 'developer', mode: 'developer', app_id: null, source: 'config', private_key_set_at: null, version: null, account_access: 'linked_only' })
const old = app({ id: '01JD3Y4C8V9M2Q7W5R6T0XZAP2', name: 'old-tests', environment: 'sandbox', enabled: false, private_key_set_at: '2026-09-02T17:41:00Z' })
const NORMAL = [configured, app(), old]
const EXCEPTIONS = [
  configured,
  app({ private_key_state: 'unreadable', apply_state: { state: 'failed', code: 'secret_unreadable', at: now } }),
  app({ id: '01JD3Y4C8V9M2Q7W5R6T0XZSH1', name: 'developer', apply_state: { state: 'failed', code: 'name_conflict' } }),
  app({ id: '01JD3Y4C8V9M2Q7W5R6T0XZAP3', name: 'shared-flat', apply_state: { state: 'failed', code: 'adoption_refused' } }),
]
const ADMIN = ['settings:read', 'settings:write', 'integrations:read', 'integrations:write', 'connections:read']
const READER = ['settings:read', 'integrations:read', 'connections:read']
const connection = (i: number, application: string): G => ({
  id: '01JD3Y4C8V9M2Q7W5R6T0XZC0' + i, application, provider: 'enablebanking', mode: 'app', environment: 'production', account_access: 'all',
  institution: { id: 'Bank ' + i, name: 'Bank ' + i, country: 'FI' }, status: 'active', needs_reconnect: false, freshness: 'fresh', consent_granted_at: now, consent_valid_until: '2027-03-30T08:00:00Z',
  consent_expires_soon: false, last_error: null, accounts: [], last_refresh_run: null, refresh_running: false, refresh_available_at: null, schedule: null, as_of: now, version: 1, created_at: now, updated_at: now,
})

const open = (apps = NORMAL, grants = ADMIN, act?: (p: Page) => Promise<unknown>) => async (page: Page) => {
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants })))
  await page.route('**/api/v1/settings/deployment', (r) => r.fulfill(body({ next_cursor: null, items: [{ key: 'banking.enable_banking.developer.app_id', source: 'yaml', set: true }] })))
  await page.route('**/api/v1/bank-applications', (r) => r.fulfill(body({ items: apps })))
  await page.route('**/api/v1/bank-connections**', (r) => r.fulfill(body({ next_cursor: null, items: [connection(1, 'personal'), connection(2, 'personal'), connection(3, 'developer')] })))
  await page.goto('/admin/bank-applications')
  await expect(page.locator('[data-record]').first()).toBeVisible()
  await expect(page.getByText('Counting…')).toHaveCount(0)
  await act?.(page)
}
const detail = (name: string) => async (page: Page) => {
  await page.getByRole('button', { name, exact: true }).first().click()
  await expect(page.getByRole('dialog', { name })).toBeVisible()
}
const change = async (page: Page) => {
  await page.getByRole('button', { name: /personal, stored here/ }).click()
  await page.getByRole('menuitem', { name: 'Change' }).click()
  await expect(page.getByRole('dialog', { name: 'Change personal' })).toBeVisible()
}
const add = async (page: Page) => {
  await page.getByRole('button', { name: 'Add application' }).click()
  await expect(page.getByRole('dialog', { name: 'Add a bank application' })).toBeVisible()
}
const SCREENS: Screen[] = [
  { name: 'applications', open: open() },
  { name: 'applications-exceptions', open: open(EXCEPTIONS) },
  { name: 'applications-readonly', open: open(NORMAL, READER) },
  { name: 'sheet-application', sheet: true, open: open(NORMAL, ADMIN, detail('personal')) },
  { name: 'sheet-application-configured', sheet: true, open: open(NORMAL, ADMIN, detail('developer')) },
  { name: 'sheet-application-change', sheet: true, open: open(NORMAL, ADMIN, change) },
  { name: 'sheet-application-add', sheet: true, open: open(NORMAL, ADMIN, add) },
  { name: 'menu-application', over: 'menu', open: open(NORMAL, ADMIN, async (p) => {
    await p.getByRole('button', { name: /personal, stored here/ }).click()
    // By keyboard to the action that is off: the menu scrolls to it, and its whole reason is on the screen.
    await p.keyboard.press('End')
    const off = p.getByRole('menuitem', { name: /Delete/ })
    await expect(off).toBeFocused()
    await expect(off).toHaveAttribute('aria-disabled', 'true')
    await expect(off.getByText('Connections use it. Disable it instead.')).toBeInViewport({ ratio: 1 })
    await p.keyboard.press('Enter')
    await expect(p.getByRole('menu')).toBeVisible()
    await expect(p.getByRole('alertdialog')).toHaveCount(0)
  }) },
  { name: 'close-application-add', over: 'alertdialog', open: open(NORMAL, ADMIN, async (p) => {
    await add(p)
    await p.getByLabel('Name').fill('second')
    await p.keyboard.press('Escape')
    await expect(p.getByRole('alertdialog', { name: 'Close without saving?' })).toBeVisible()
  }) },
]
checkScreens(SCREENS, 'APPLICATION_SHOTS_DIR')

test('applications that are not in use say so, and never read as enabled', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await open(EXCEPTIONS)(page)
  await expect(page.getByRole('alert')).toHaveCount(3)
  await expect(page.getByRole('row', { name: /^personal/ })).toContainText('Cannot be used')
  await expect(page.getByRole('row', { name: /Name taken by the configured one/ })).toContainText('Not in use')
  await expect(page.getByRole('row', { name: /^shared-flat/ })).toContainText('Not in use')
  await expect(page.getByText('Enabled', { exact: true })).toHaveCount(1) // the configured one
})

test('a reader opens the details and finds nothing that writes', async ({ page }) => {
  await open(NORMAL, READER)(page)
  await expect(page.getByText('You can read these settings but not change them.')).toBeVisible()
  await expect(page.getByRole('button', { name: /stored here|Add application/ })).toHaveCount(0)
  await detail('personal')(page)
  const sheet = page.getByRole('dialog', { name: 'personal' })
  await expect(sheet).toContainText('It does not mean sandbox')
  await expect(sheet.getByRole('button', { name: /Change|Disable/ })).toHaveCount(0)
})

test('the text doubles with the browser\'s text size', async ({ page }) => {
  await open()(page)
  await expectTextScales(page, 'bank applications')
})
