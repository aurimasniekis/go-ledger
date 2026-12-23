import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

// The sign-in, single sign-on, alert and bank application screens (S12) in a real browser against the embedded UI, with the
// API stubbed in the browser: no sideways scrolling at 390 and 320 px, the password-off confirmation and the lock-out guard's
// refusal by keyboard (with the single-sign-on re-authentication it asks for), and bank applications added, refused and deleted
// by keyboard with focus kept visible. SIGNIN_SHOTS_DIR, when set, receives screenshots for reviewers. No real secret appears
// anywhere: SENTINEL stands in for a private key.
const now = '2026-11-21T10:00:00Z'
const SENTINEL = '-----BEGIN PRIVATE KEY-----e2e-sentinel-DO-NOT-SHOW-----END PRIVATE KEY-----'
const ADMIN = ['settings:read', 'settings:write', 'integrations:read', 'integrations:write', 'connections:read', 'commitments:read']

type G = Record<string, unknown>
const group = (over: G = {}): G => ({ version: 1, updated_at: null, sources: {}, pinned: [], apply_state: { state: 'applied' }, ...over })
const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })

interface Stub {
  groups: Record<string, G>
  apps: G[]
  writes: { method: string; url: string; ifMatch: string | undefined; body: unknown }[]
  /** Refuse the next write of the auth group with the lock-out guard's 400. */
  refuseLockOut: boolean
  refuseNameInUse: boolean
}

const app = (over: G = {}): G => ({
  id: '01JD3Y4C8V9M2Q7W5R6T0XZAP1', provider: 'enablebanking', name: 'personal', mode: 'app', environment: 'production', app_id: '11111111-2222-3333-4444-555555555555', base_url: null,
  enabled: true, source: 'api', private_key_set: true, private_key_set_at: now, private_key_state: 'ok', public_key_sha256: 'ab12'.repeat(16), account_access: 'all',
  capabilities: { balance_types: ['booked'], pending_transactions: true, max_consent_validity_days: 180, max_history_days: 90, background_fetches_per_day: 4 },
  apply_state: { state: 'applied' }, version: 2, created_at: now, updated_at: now, ...over,
})

async function stub(page: Page, grants = ADMIN): Promise<Stub> {
  const s: Stub = {
    groups: {
      auth: group({
        'password.enabled': true, 'password.min_length': 12, 'session.idle_timeout': '30m', 'session.absolute_timeout': '12h', 'session.reauth_window': '5m',
        'sign_in.account_max_failures': 5, 'sign_in.address_max_failures': 20, 'sign_in.window': '15m', 'sign_in.device_cookie_ttl': '720h', require_2fa: false,
        sources: { 'password.enabled': 'default' },
      }),
      oidc: group({
        enabled: true, name: 'Example ID', issuer: 'https://id.example', client_id: 'ledger', client_secret_set: true, client_secret_set_at: now, client_secret_source: 'api', client_secret_state: 'ok',
        redirect_url: 'https://ledger.example/auth/oidc/callback', scopes: ['openid', 'email'], require_2fa: false, clock_skew: '1m', 'provisioning.enabled': false, 'provisioning.role': 'read-only',
        sources: { enabled: 'api', client_secret: 'api' },
      }),
      alerts: group({ channels: [], consent_horizon_days: 14, interval: '1h', sources: {} }),
    },
    apps: [
      app({ id: null, name: 'developer', mode: 'developer', environment: 'sandbox', app_id: null, source: 'config', private_key_set_at: null, version: null, account_access: 'linked_only' }),
      app(),
    ],
    writes: [],
    refuseLockOut: false,
    refuseNameInUse: false,
  }
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(json(200, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(json(200, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants })))
  await page.route('**/api/v1/auth/methods', (r) => r.fulfill(json(200, { password: { enabled: true }, oidc: { enabled: true, name: 'Example ID', authorize_url: '/x' } })))
  await page.route('**/api/v1/auth/oidc/reauthenticate', (r) => r.fulfill(json(200, { authorization_url: '/idp/authorize?state=e2e' })))
  await page.route('**/idp/authorize**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Identity provider (stub)</h1>' }))
  await page.route('**/api/v1/settings/deployment', (r) =>
    r.fulfill(json(200, { next_cursor: null, items: [{ key: 'banking.enable_banking.developer.app_id', source: 'yaml', set: true }] })))
  await page.route('**/api/v1/bank-connections**', (r) => r.fulfill(json(200, { next_cursor: null, items: [] })))
  await page.route('**/api/v1/settings', (r) =>
    r.fulfill(json(200, { next_cursor: null, items: Object.entries(s.groups).map(([name, g]) => ({ group: name, grant: 'settings', version: g.version, updated_at: g.updated_at, pinned: false, apply_state: g.apply_state })) })))
  await page.route(/\/api\/v1\/settings\/(auth|oidc|alerts)$/, async (r) => {
    const req = r.request()
    const name = new URL(req.url()).pathname.split('/').pop()!
    const g = s.groups[name]!
    if (req.method() === 'GET') return r.fulfill(json(200, g))
    const body = JSON.parse(req.postData() ?? '{}') as G
    s.writes.push({ method: req.method(), url: name, ifMatch: req.headers()['if-match'], body })
    if (name === 'auth' && s.refuseLockOut && body['password.enabled'] === false) {
      s.refuseLockOut = false
      return r.fulfill(json(400, { code: 'validation_failed', message: 'invalid', request_id: 'r', errors: [{ field: 'auth.password.enabled', message: 'can only be false while single sign-on is usable by you: otherwise this write could lock everyone out (ADR-0066 point 19a); from a session, the recent authentication must be a single sign-on: sign in with it, or re-authenticate with it, then repeat the write' }] }))
    }
    g.version = (g.version as number) + 1
    for (const [k, v] of Object.entries(body)) if (k !== 'client_secret') g[k] = v
    return r.fulfill(json(200, g))
  })
  await page.route(/\/api\/v1\/bank-applications(\/[a-z0-9_-]+)?$/, async (r) => {
    const req = r.request()
    const name = new URL(req.url()).pathname.split('/')[4]
    const method = req.method()
    if (method === 'GET') return r.fulfill(json(200, { items: s.apps }))
    const body = req.postData() ? (JSON.parse(req.postData()!) as G) : undefined
    s.writes.push({ method, url: name ?? '', ifMatch: req.headers()['if-match'], body })
    if (method === 'POST') {
      if (s.refuseNameInUse) return r.fulfill(json(409, { code: 'bank_application_name_in_use', message: 'name in use', request_id: 'r' }))
      const created = app({ id: '01JD3Y4C8V9M2Q7W5R6T0XZAP9', name: body!.name, mode: body!.mode, environment: body!.environment, app_id: body!.app_id, version: 1 })
      s.apps.push(created)
      return r.fulfill(json(201, created))
    }
    if (method === 'DELETE') {
      s.apps = s.apps.filter((a) => a.name !== name)
      return r.fulfill({ status: 204 })
    }
    const a = s.apps.find((x) => x.name === name)!
    Object.assign(a, Object.fromEntries(Object.entries(body!).filter(([k]) => k !== 'private_key')), { version: (a.version as number) + 1 })
    return r.fulfill(json(200, a))
  })
  return s
}

const shot = async (page: Page, name: string) => {
  const dir = process.env.SIGNIN_SHOTS_DIR
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png', fullPage: true })
}
const noSidewaysScroll = async (page: Page) => {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, 'no horizontal scrolling').toBeLessThanOrEqual(client)
}
const focusVisible = async (page: Page) => {
  const f = page.locator(':focus')
  await expect(f).toHaveCount(1)
  expect(await f.evaluate((el) => el.tagName)).not.toBe('BODY')
  await expect(f).toBeVisible()
  await expect(f).toBeEnabled()
}

/** An item of an application's ⋯ menu. */
const menu = async (page: Page, name: string, item: string) => {
  await page.getByRole('button', { name: new RegExp(name + ', stored here') }).click()
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}

for (const width of [390, 320]) {
  test(`sign-in, single sign-on, alerts and bank applications do not scroll sideways at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await stub(page)
    await page.goto('/admin/settings')
    await expect(page.getByRole('region', { name: 'People and access' })).toBeVisible()
    await noSidewaysScroll(page)
    await shot(page, `index-${width}`)
    for (const [path, label] of [['auth', 'Password sign-in'], ['oidc', 'Client ID'], ['alerts', 'Also send new alerts to']] as const) {
      await page.goto('/admin/settings/' + path)
      await expect(page.getByLabel(label)).toBeVisible()
      await noSidewaysScroll(page)
      await shot(page, `${path}-${width}`)
    }
    await page.goto('/admin/bank-applications')
    await expect(page.getByRole('button', { name: 'personal', exact: true })).toBeVisible()
    await noSidewaysScroll(page)
    await shot(page, `applications-${width}`)
    await page.getByRole('button', { name: 'Add application' }).click()
    await expect(page.getByRole('dialog', { name: 'Add a bank application' })).toBeVisible()
    await noSidewaysScroll(page)
    await shot(page, `application-dialog-${width}`)
  })
}

test('turning password sign-in off: Escape keeps it, the guard refusal explains itself and offers single sign-on, a retry sends the same change', async ({ page }) => {
  const s = await stub(page)
  s.refuseLockOut = true
  await page.goto('/admin/settings/auth')
  const box = page.getByRole('switch', { name: 'Password sign-in' })
  await box.focus()
  await page.keyboard.press('Space')
  await page.getByRole('button', { name: 'Save changes' }).focus()
  await page.keyboard.press('Enter')
  const dlg = page.getByRole('alertdialog', { name: 'Turn off password sign-in?' })
  await expect(dlg).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dlg).toBeHidden()
  expect(s.writes).toHaveLength(0)
  await focusVisible(page)
  await page.getByRole('button', { name: 'Save changes' }).focus()
  await page.keyboard.press('Enter')
  await dlg.getByRole('button', { name: 'Turn off password sign-in' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText(/this write could lock everyone out\./)).toBeVisible()
  await shot(page, 'guard-refusal')
  expect(s.writes.map((w) => w.body)).toEqual([{ 'password.enabled': false }])
  // The refusal left the edit in place: the same save is asked again, and now the guard accepts it.
  await page.getByRole('button', { name: 'Save changes' }).focus()
  await page.keyboard.press('Enter')
  await dlg.getByRole('button', { name: 'Turn off password sign-in' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Sign-in and sessions settings saved').first()).toBeVisible()
  expect(s.writes.map((w) => w.ifMatch)).toEqual(['"1"', '"1"'])
  // And the way to the identity provider is offered from the refusal.
  s.refuseLockOut = true
  await box.check()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await box.uncheck()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off password sign-in' }).click()
  await page.getByRole('button', { name: 'Re-authenticate with single sign-on' }).click()
  await expect(page).toHaveURL(/\/idp\/authorize\?state=e2e$/)
})

test('the rotation steps are on the single sign-on page and the client secret never appears', async ({ page }) => {
  const s = await stub(page)
  await page.goto('/admin/settings/oidc')
  const steps = page.locator('[data-rotation]')
  await expect(steps.getByRole('listitem')).toHaveCount(0) // a closed disclosure
  await steps.getByText('Changing the client credentials, in four steps').click()
  await expect(steps.getByRole('listitem')).toHaveCount(4)
  const row = page.getByRole('group', { name: 'Client secret' })
  await row.getByRole('button', { name: 'Replace Client secret' }).focus()
  await page.keyboard.press('Enter')
  const dlg = page.getByRole('dialog', { name: 'Replace client secret' })
  await expect(dlg.getByLabel('New client secret')).toBeFocused()
  await page.keyboard.type(SENTINEL)
  await page.keyboard.press('Enter')
  await expect(dlg).toBeHidden()
  await expect(row.getByRole('button', { name: 'Replace Client secret' })).toBeFocused()
  expect(s.writes[0]!.body).toEqual({ client_secret: SENTINEL })
  expect(await page.content()).not.toContain(SENTINEL)
})

test('bank applications: add by keyboard, a refused name, change and delete, with focus kept and the key never shown', async ({ page }) => {
  const s = await stub(page)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/admin/bank-applications')
  const cfg = page.getByRole('row', { name: /^developer/ })
  await expect(cfg).toContainText('YAML file')
  // Its name opens the details; there is no menu.
  await expect(cfg.getByRole('button')).toHaveCount(1)
  await shot(page, 'applications-desktop')
  const add = page.getByRole('main').getByRole('button', { name: 'Add application' })
  await add.focus()
  await page.keyboard.press('Enter')
  const dlg = page.getByRole('dialog', { name: 'Add a bank application' })
  await expect(dlg.getByLabel('Name')).toBeFocused()
  await page.keyboard.type('second')
  await dlg.getByLabel('Application id').focus()
  await page.keyboard.type('22222222-2222-3333-4444-555555555555')
  await dlg.getByLabel('Private key').focus()
  await page.keyboard.type(SENTINEL)
  s.refuseNameInUse = true
  await dlg.getByRole('button', { name: 'Add application' }).click()
  await expect(dlg.getByText(/adopted only when the mode and environment match/)).toBeVisible()
  s.refuseNameInUse = false
  await dlg.getByRole('button', { name: 'Add application' }).click()
  await expect(dlg).toBeHidden()
  await expect(page.getByRole('row', { name: /^second/ })).toBeVisible()
  await expect(add).toBeFocused()
  expect(await page.content()).not.toContain(SENTINEL)
  expect(s.writes.filter((w) => w.method === 'POST')).toHaveLength(2)
  // Change: only the edited member is sent.
  await menu(page, 'second', 'Change')
  const edit = page.getByRole('dialog', { name: 'Change second' })
  await edit.getByLabel('API address (optional)').fill('https://api.example/')
  await edit.getByRole('button', { name: 'Save changes' }).click()
  await expect(edit).toBeHidden()
  await expect(page.getByRole('button', { name: /second, stored here/ })).toBeFocused()
  expect(s.writes.find((w) => w.method === 'PATCH')!.body).toEqual({ base_url: 'https://api.example/' })
  // Delete: confirmed, then focus lands on the heading, not the body.
  await menu(page, 'second', 'Delete')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete application' }).click()
  await expect(page.getByRole('row', { name: /^second/ })).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1, name: 'Bank applications' })).toBeFocused()
  expect(s.writes.find((w) => w.method === 'DELETE')!.ifMatch).toBe('"2"')
})

test('the Settings screen is the one way in to decision settings and bank applications', async ({ page }) => {
  await stub(page)
  await page.goto('/month')
  await page.getByRole('button', { name: 'Account menu' }).click()
  await expect(page.getByRole('link', { name: 'Decision settings' })).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click()
  // One link on the Settings screen itself and one in the row of Settings pages.
  await expect(page.getByRole('main').getByRole('link', { name: 'Bank applications' })).toHaveCount(2)
  await expect(page.getByRole('navigation', { name: 'Settings pages' }).getByRole('link', { name: 'Bank applications' })).toBeVisible()
  await expect(page.getByRole('main').getByRole('link', { name: 'Decision settings' })).toHaveCount(2)
  for (const l of await page.getByRole('main').getByRole('link', { name: 'Decision settings' }).all()) await expect(l).toHaveAttribute('href', '/settings/decisions')
})

test('a stored application shadowed by a configured one is disabled and deleted by its id', async ({ page }) => {
  const s = await stub(page)
  const ID = '01JD3Y4C8V9M2Q7W5R6T0XZSH1'
  s.apps = [
    app({ id: null, name: 'developer', mode: 'developer', environment: 'sandbox', app_id: null, source: 'config', private_key_set_at: null, version: null, account_access: 'linked_only' }),
    app({ id: ID, name: 'developer', apply_state: { state: 'failed', code: 'name_conflict' }, version: 2 }),
  ]
  // Registered after the stub's own route, so it answers first: the id is upper case, which the stub's name pattern does not match.
  await page.route(/\/api\/v1\/bank-applications\/01JD3Y4C8V9M2Q7W5R6T0XZSH1$/, async (r) => {
    const req = r.request()
    const body = req.postData() ? (JSON.parse(req.postData()!) as G) : undefined
    s.writes.push({ method: req.method(), url: ID, ifMatch: req.headers()['if-match'], body })
    if (req.method() === 'DELETE') {
      s.apps = s.apps.filter((a) => a.id !== ID)
      return r.fulfill({ status: 204 })
    }
    const row = s.apps.find((a) => a.id === ID)!
    Object.assign(row, body, { version: 3 })
    return r.fulfill(json(200, row))
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/admin/bank-applications')
  const row = page.getByRole('row', { name: /Name taken by the configured one/ })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('name_conflict')
  await page.getByRole('button', { name: /developer, stored here/ }).click()
  await expect(page.getByRole('menuitem', { name: 'Change' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Disable' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disable application' }).click()
  await expect.poll(() => s.writes.filter((w) => w.method === 'PATCH').length).toBe(1)
  const patch = s.writes.find((w) => w.method === 'PATCH')!
  expect(patch.body).toEqual({ enabled: false })
  expect(patch.url).toBe(ID)
  await expect(page.getByRole('alertdialog')).toBeHidden()
  await menu(page, 'developer', 'Delete')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete application' }).click()
  await expect(row).toHaveCount(0)
  const del = s.writes.find((w) => w.method === 'DELETE')!
  expect(del.url).toBe(ID)
  expect(del.ifMatch).toBe('"3"')
})
