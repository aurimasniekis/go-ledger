import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectFocusRing, expectRingAboveTabBar } from './focus-ring'
import { reflowSetUp } from './reflow'
import { checkScreens } from './settings-screens'

// A settings group edited while somebody else changes it, against the embedded UI with the API stubbed in the browser:
// the save is refused, what changed is listed with the choice of whose value to take, and nothing of theirs is overwritten or put back unseen.
// SETTINGS_CONFLICT_SHOTS_DIR, when set, receives screenshots for reviewers.
const now = '2026-11-21T10:00:00Z'

type G = Record<string, unknown> & { version: number }

async function stub(page: Page, name: string, initial: Record<string, unknown>) {
  const s = { group: { version: 1, updated_at: now, sources: {}, pinned: [], apply_state: { state: 'applied' }, ...initial } as G, writes: [] as { ifMatch?: string; body: unknown }[], /** The next write's answer is lost. */ losing: undefined as 'stored' | 'dropped' | undefined }
  const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(json(200, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(json(200, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['settings:read', 'settings:write'], reporting: { zone: 'Europe/Vilnius', currency: 'EUR', today: '2026-12-21' } })))
  await page.route('**/api/v1/settings/auth', (r) => r.fulfill(json(200, { version: 1, sources: {}, pinned: [], apply_state: { state: 'applied' }, 'password.enabled': true })))
  await page.route('**/api/v1/settings/' + name, (r) => {
    const req = r.request()
    if (req.method() === 'GET') return r.fulfill(json(200, s.group))
    const ifMatch = req.headers()['if-match']
    const body = req.postDataJSON() as Record<string, unknown>
    s.writes.push({ ifMatch, body })
    const how = s.losing
    s.losing = undefined
    if (how === 'dropped') return r.abort()
    if (ifMatch !== '"' + s.group.version + '"') return r.fulfill(json(409, { code: 'version_conflict', message: 'stale', request_id: 'r', reconciliation: { current_version: s.group.version } }))
    s.group = { ...s.group, ...body, version: s.group.version + 1 }
    return how ? r.abort() : r.fulfill(json(200, s.group))
  })
  /** Somebody else's change, which the open page has not loaded. */
  const change = (over: Record<string, unknown>) => (s.group = { ...s.group, ...over, version: s.group.version + 1 })
  return Object.assign(s, { change })
}

const alerts = { channels: [], consent_horizon_days: 14, interval: '1h', sources: { channels: 'default', consent_horizon_days: 'api', interval: 'api' } }
const oidc = { enabled: true, name: 'Example ID', issuer: 'https://id.example', client_id: 'ledger', client_secret_set: true, client_secret_source: 'api', client_secret_state: 'ok', redirect_url: 'https://ledger.example/auth/oidc/callback', scopes: ['openid', 'email', 'profile'], require_2fa: false, clock_skew: '1m', 'provisioning.enabled': false, 'provisioning.role': 'read-only', sources: Object.fromEntries(['enabled', 'name', 'issuer', 'client_id', 'client_secret', 'redirect_url', 'scopes', 'require_2fa', 'clock_skew', 'provisioning.enabled', 'provisioning.role'].map((k) => [k, 'api'])) }

const note = (page: Page) => page.getByRole('region', { name: 'Changed elsewhere' })

/** The person edits the interval, somebody else changes it and the warning time, and the person saves. */
async function alertsConflict(page: Page) {
  const s = await stub(page, 'alerts', alerts)
  await page.goto('/admin/settings/alerts')
  await page.getByRole('textbox', { name: 'Check for alerts every' }).fill('2h')
  s.change({ interval: '6h', consent_horizon_days: 30 })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(note(page)).toBeVisible()
  return s
}

/** The person adds a scope while somebody else removes one. */
async function scopesConflict(page: Page) {
  const s = await stub(page, 'oidc', oidc)
  await page.goto('/admin/settings/oidc')
  // Open, the rotation steps' button has its place; closed, the reflow check would measure it over the next card.
  await page.locator('details > summary').click()
  await page.getByRole('textbox', { name: 'Scopes' }).fill('openid, email, profile, groups')
  s.change({ scopes: ['openid', 'email'] })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(note(page)).toBeVisible()
  return s
}

test('a refused save shows what changed, and the person decides', async ({ page }) => {
  const s = await alertsConflict(page)
  await expect(note(page)).toBeInViewport()
  await expect(page.getByRole('alert')).toBeFocused()
  await expect(note(page)).toContainText('Check for alerts every. Now 6h (was 1h). You had: 2h.')
  await expect(note(page)).toContainText('Warn about a consent ending within (days). Now 30 (was 14).')
  await expect(page.getByRole('textbox', { name: 'Check for alerts every' })).toHaveValue('6h')
  expect(s.writes).toEqual([{ ifMatch: '"1"', body: { interval: '2h' } }])

  await note(page).getByRole('button', { name: 'Use mine for Check for alerts every' }).click()
  await expect(page.getByRole('textbox', { name: 'Check for alerts every' })).toHaveValue('2h')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(note(page)).toBeHidden()
  expect(s.writes[1]).toEqual({ ifMatch: '"2"', body: { interval: '2h' } })
})

test('the person keeps the newer value: nothing is left to ask about, and the page follows again', async ({ page }) => {
  const s = await alertsConflict(page)
  const interval = page.getByRole('textbox', { name: 'Check for alerts every' })
  await note(page).getByRole('button', { name: 'Keep the newer value for Check for alerts every' }).click()
  await expect(interval).toHaveValue('6h')
  await expect(interval).toBeFocused()
  await expect(note(page).getByRole('button')).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Settings pages' }).getByRole('link', { name: 'Logging' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Logging' })).toBeVisible()
  expect(s.writes).toHaveLength(1)
})

test('saving again does not put back a scope somebody removed', async ({ page }) => {
  const s = await scopesConflict(page)
  await expect(page.getByRole('textbox', { name: 'Scopes' })).toHaveValue('openid, email, groups')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(note(page)).toBeHidden()
  expect(s.writes[1]).toEqual({ ifMatch: '"2"', body: { scopes: ['openid', 'email', 'groups'] } })
})

/** The person saves, the server stores it, and the answer never arrives. */
async function lostAnswer(page: Page, how: 'stored' | 'dropped') {
  const s = await stub(page, 'alerts', alerts)
  await page.goto('/admin/settings/alerts')
  await page.getByRole('textbox', { name: 'Check for alerts every' }).fill('3h')
  s.losing = how
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('alert')).toContainText('It may be saved: check before you try again.')
  return s
}
async function storedBefore(page: Page) {
  const s = await lostAnswer(page, 'stored')
  // The server writes the duration in its own way.
  s.group = { ...s.group, interval: '3h0m0s' }
  await page.getByRole('button', { name: 'Save changes' }).press('Enter')
  await expect(page.locator('[data-stored-note]')).toBeVisible()
  return s
}

test('at 390 px with 200 % text the stored note that takes the focus is above the tab bar', async ({ page }) => {
  await reflowSetUp(page, 'light')
  await page.setViewportSize({ width: 390, height: 844 })
  await storedBefore(page)
  await expectRingAboveTabBar(page, page.locator('[data-stored-note]'), 'stored-note')
})

test('a save whose answer was lost is not called a change made elsewhere', async ({ page }) => {
  const s = await storedBefore(page)
  await expect(page.locator('[data-stored-note]')).toHaveText(/Your earlier save was stored\. There is nothing left to save\./)
  await expectFocusRing(page, page.locator('[data-stored-note]'), 'stored-note')
  await expect(page.locator('main')).not.toContainText(/changed elsewhere|Not saved|Not confirmed/i)
  await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeHidden()
  await expect(page.getByRole('textbox', { name: 'Check for alerts every' })).toHaveValue('3h0m0s')
  expect(s.writes).toEqual([1, 2].map(() => ({ ifMatch: '"1"', body: { interval: '3h' } })))
})

test('after a lost answer somebody else’s value is still refused and listed', async ({ page }) => {
  const s = await lostAnswer(page, 'dropped')
  s.change({ interval: '6h' })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(note(page)).toContainText('Check for alerts every. Now 6h (was 1h). You had: 3h.')
  await expect(page.getByRole('alert')).toContainText('Not saved: these settings were changed elsewhere.')
  await expect(page.locator('[data-stored-note]')).toHaveCount(0)
})

checkScreens(
  [
    { name: 'conflict-choice', open: alertsConflict },
    { name: 'conflict-merged-list', open: scopesConflict },
    { name: 'earlier-save-stored', open: storedBefore },
  ],
  'SETTINGS_CONFLICT_SHOTS_DIR',
)
