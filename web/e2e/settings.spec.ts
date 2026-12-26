import { boxesTogether } from './boxes'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectChipOutlines, expectControlsApart, expectFocusClearOfUnsavedBar, expectNoSideways, expectTextScales, reflowSetUp, reflowThemes, tabBarModes } from './reflow'
import { axe, expectWholeWords, expectWordsInside } from './settings-screens'

// The general settings screens (S11) in a real browser against the embedded UI, with the API stubbed in the browser:
// the index, a group page and the deployment view without sideways scrolling at 390 and 320 px, a keyboard-only
// reporting-zone change, secret set/replace/clear with focus return, a version conflict on Clear and Reset that
// recovers on retry, a pinned member, a failed apply state and a read-only grant. S10a (ADR-0108) adds the source chips,
// the unsaved-changes bar with Undo, Discard and Save, the leave guard, the one current page, the Sheet's footer, a chunk
// that cannot be fetched, axe, and reflow at 320 px with 200 % text. SETTINGS_SHOTS_DIR, when set, receives screenshots
// for reviewers. No real secret appears anywhere: SENTINEL stands in for one.
const now = '2026-11-21T10:00:00Z'
const SENTINEL = 'sk-e2e-sentinel-DO-NOT-SHOW-1234'
const ADMIN = ['settings:read', 'settings:write', 'integrations:read', 'integrations:write', 'commitments:read']

type G = Record<string, unknown>
const group = (over: G = {}): G => ({ version: 1, updated_at: null, sources: {}, pinned: [], apply_state: { state: 'applied' }, ...over })

interface Stub {
  groups: Record<string, G>
  calls: { method: string; group: string; ifMatch: string | undefined; body: unknown }[]
  /** Refuse the next write of this method with a version conflict and move the group on to this version. */
  conflict: { PATCH?: number; DELETE?: number }
  /** The last exchange-rate refresh failed. */
  ratesFailed: boolean
}

const initial = (): Record<string, G> => ({
  reporting: group({ timezone: 'Europe/Vilnius', currency: 'EUR', sources: { timezone: 'captured', currency: 'default' } }),
  banking: group({
    version: 3, updated_at: '2026-11-20T10:00:00Z',
    redirect_url: 'https://ledger.example/connections/callback', consent_ttl: '720h', stale_after: '24h', 'refresh.enabled': true,
    'refresh.interval': '6h', 'refresh.request_cooldown': '5m', 'refresh.max_backoff': '1h', 'enable_banking.base_url': 'https://api.example/',
    sources: { redirect_url: 'yaml', consent_ttl: 'default', stale_after: 'api', 'refresh.enabled': 'default', 'refresh.interval': 'default', 'refresh.request_cooldown': 'default', 'refresh.max_backoff': 'default', 'enable_banking.base_url': 'default' },
    pinned: ['redirect_url'],
  }),
  merchant_enrichment: group({
    version: 2, updated_at: '2026-11-20T10:00:00Z', enabled: false, url: '', api_key_set: true, api_key_set_at: '2026-11-20T10:00:00Z', api_key_source: 'api', api_key_state: 'ok',
    country: '', timeout: '5s', attribution: '', store_logo_ref: false, retention: '720h', sources: { enabled: 'default', url: 'default', api_key: 'api', timeout: 'api' },
  }),
})

async function stub(page: Page, grants = ADMIN, over: Record<string, G> = {}): Promise<Stub> {
  const s: Stub = { groups: { ...initial(), ...over }, calls: [], conflict: {}, ratesFailed: false }
  const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(json(200, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(json(200, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants, reporting: { zone: 'Europe/Vilnius', currency: 'EUR', today: '2026-12-21' } })))
  await page.route('**/api/v1/settings/deployment', (r) =>
    r.fulfill(json(200, { next_cursor: null, items: [
      { key: 'database.path', source: 'yaml', value: '/var/lib/ledger/a-rather-long-path-for-the-narrow-screens/ledger.db' },
      { key: 'kek.value', source: 'environment', set: true },
      { key: 'http.listen', source: 'default', value: '127.0.0.1:8080' },
      { key: 'http.management_listen', source: 'default', value: '127.0.0.1:9090' },
      { key: 'http.trusted_proxies', source: 'yaml', value: ['192.0.2.0/24'] },
      { key: 'http.max_body_bytes', source: 'default', value: 1048576 },
      { key: 'http.read_timeout', source: 'default', value: '30s' },
      { key: 'log.format', source: 'default', value: 'json' },
      { key: 'auth.oidc.client_secret_file', source: 'default', set: false },
      { key: 'banking.enable_banking.developer.private_key_file', source: 'environment', set: true },
    ] })))
  await page.route('**/api/v1/rates/status', (r) =>
    r.fulfill(json(200, { enabled: true, provider: 'frankfurter', source: 'ECB', reporting_currency: 'EUR', refresh_available: true, refresh_interval_seconds: 86400, refresh_after_seconds: 86400, stale_after_days: 5, as_of: now,
      last_run: { trigger: 'scheduled', started_at: now, finished_at: now, outcome: s.ratesFailed ? 'failed' : 'succeeded', currencies_refreshed: 2, error: null }, last_success_at: new Date(Date.now() - 3 * 3_600_000).toISOString() })))
  await page.route('**/api/v1/bank-account-purposes', (r) =>
    r.fulfill(json(200, { items: (['day_to_day', 'savings', 'emergency_fund', 'credit_card', 'loan', 'investment', 'other'] as const).map((purpose) => ({
      purpose, counts_toward_balance: purpose === 'day_to_day' || purpose === 'emergency_fund', owed: purpose === 'credit_card' || purpose === 'loan', default: purpose !== 'emergency_fund', set_at: null, version: purpose === 'emergency_fund' ? 1 : null,
    })) })))
  await page.route('**/api/v1/settings', (r) =>
    r.fulfill(json(200, { next_cursor: null, items: Object.entries(s.groups).map(([name, g]) => ({
      group: name, grant: name === 'merchant_enrichment' ? 'integrations' : 'settings', version: g.version, updated_at: g.updated_at, pinned: (g.pinned as string[]).length > 0, apply_state: g.apply_state,
    })) })))
  await page.route(/\/api\/v1\/settings\/[a-z_]+$/, async (r) => {
    const req = r.request()
    const name = new URL(req.url()).pathname.split('/').pop()!
    if (name === 'deployment') return r.fallback()
    const g = s.groups[name]
    if (!g) return r.fulfill(json(404, { code: 'not_found', message: 'no such group', request_id: 'r' }))
    const method = req.method()
    if (method === 'GET') return r.fulfill(json(200, g))
    const ifMatch = req.headers()['if-match']
    const body = req.postData() ? JSON.parse(req.postData()!) : undefined
    s.calls.push({ method, group: name, ifMatch, body })
    const moveTo = s.conflict[method as 'PATCH' | 'DELETE']
    if (moveTo !== undefined || ifMatch !== '"' + g.version + '"') {
      if (moveTo !== undefined) {
        g.version = moveTo
        delete s.conflict[method as 'PATCH' | 'DELETE']
      }
      return r.fulfill(json(409, { code: 'version_conflict', message: 'stale', request_id: 'r', reconciliation: { current_version: g.version } }))
    }
    g.version = (g.version as number) + 1
    if (method === 'DELETE') {
      g.sources = {}
      g.api_key_set = false
      g.api_key_source = undefined
    } else {
      for (const [k, v] of Object.entries(body as G)) {
        if (k === 'reclassify') continue
        if (k === 'api_key') {
          g.api_key_set = v !== null
          g.api_key_source = v !== null ? 'api' : undefined
          g.api_key_set_at = v !== null ? now : null
        } else if (v === null) (g.sources as G)[k] = 'default'
        else {
          g[k] = v
          ;(g.sources as G)[k] = 'api'
        }
      }
    }
    return r.fulfill(json(200, g))
  })
  return s
}

const shot = async (page: Page, name: string) => {
  const dir = process.env.SETTINGS_SHOTS_DIR
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png', fullPage: true })
}
const noSidewaysScroll = async (page: Page) => {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, 'no horizontal scrolling').toBeLessThanOrEqual(client)
}
/** Focus is on a visible element that is not the page body. */
const focusVisible = async (page: Page) => {
  const f = page.locator(':focus')
  await expect(f).toHaveCount(1)
  expect(await f.evaluate((el) => el.tagName)).not.toBe('BODY')
  await expect(f).toBeVisible()
  await expect(f).toBeEnabled()
}

for (const width of [390, 320]) {
  test(`the index, a group page and the deployment view do not scroll sideways at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await stub(page)
    await page.goto('/admin/settings')
    await expect(page.getByRole('region', { name: 'Money and banks' })).toBeVisible()
    await noSidewaysScroll(page)
    await shot(page, `index-${width}`)
    await page.goto('/admin/settings/banking')
    await expect(page.getByLabel('Consent lifetime')).toBeVisible()
    await noSidewaysScroll(page)
    await shot(page, `banking-${width}`)
    await page.goto('/admin/settings/merchant_enrichment')
    await expect(page.getByRole('group', { name: 'API key' })).toBeVisible()
    await noSidewaysScroll(page)
    await page.goto('/admin/settings/deployment')
    await expect(page.getByTestId('deployment-list')).toContainText('database.path')
    await noSidewaysScroll(page)
    await shot(page, `deployment-${width}`)
  })
}

test('a reporting-zone change by keyboard: Escape keeps the zone, confirming sends reclassify and focus stays visible', async ({ page }) => {
  const s = await stub(page)
  await page.goto('/admin/settings/reporting')
  const zone = page.getByLabel('Reporting time zone')
  await zone.focus()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('UTC')
  await page.keyboard.press('Enter')
  const dlg = page.getByRole('alertdialog', { name: 'Change the reporting zone?' })
  await expect(dlg).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dlg).toBeHidden()
  expect(s.calls).toHaveLength(0)
  await focusVisible(page)
  await page.keyboard.press('Enter')
  await expect(dlg).toBeVisible()
  await page.getByRole('button', { name: 'Change zone and reclassify' }).focus()
  await page.keyboard.press('Enter')
  await expect(dlg).toBeHidden()
  await expect.poll(() => s.calls.length).toBe(1)
  expect(s.calls[0]!.body).toEqual({ timezone: 'UTC', reclassify: true })
  expect(s.calls[0]!.ifMatch).toBe('"1"')
  await expect(page.locator('[data-toast]').filter({ hasText: 'Reporting settings saved' })).toBeVisible()
  await focusVisible(page)
})

test('a secret is set, replaced and cleared by keyboard, and focus returns each time', async ({ page }) => {
  const s = await stub(page, ADMIN, { merchant_enrichment: { ...initial().merchant_enrichment!, api_key_set: false, api_key_source: undefined, sources: { enabled: 'default' } } })
  await page.goto('/admin/settings/merchant_enrichment')
  const row = page.getByRole('group', { name: 'API key' })
  // Set
  await row.getByRole('button', { name: 'Add API key' }).focus()
  await page.keyboard.press('Enter')
  const dlg = page.getByRole('dialog', { name: 'Add API key' })
  await expect(dlg.getByLabel('API key')).toBeFocused()
  await page.keyboard.type(SENTINEL)
  await page.keyboard.press('Enter')
  await expect(dlg).toBeHidden()
  await expect(row.getByText('Set', { exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Replace API key' })).toBeFocused()
  // Replace, and Escape leaves it as it was
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Replace API key' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(row.getByRole('button', { name: 'Replace API key' })).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.type(SENTINEL + '-2')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(row.getByRole('button', { name: 'Replace API key' })).toBeFocused()
  // Clear
  await row.getByRole('button', { name: 'Clear API key' }).focus()
  await page.keyboard.press('Enter')
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: 'Clear secret' }).focus()
  await page.keyboard.press('Enter')
  await expect(confirm).toBeHidden()
  await expect(row.getByText('Not set')).toBeVisible()
  await expect(row.getByRole('button', { name: 'Add API key' })).toBeFocused()
  expect(s.calls.map((c) => Object.keys(c.body as object).join())).toEqual(['api_key', 'api_key', 'api_key'])
  expect(s.calls[2]!.body).toEqual({ api_key: null })
  expect(await page.content()).not.toContain(SENTINEL)
})

test('a version conflict on Clear secret and on Reset recovers on retry', async ({ page }) => {
  const s = await stub(page)
  await page.goto('/admin/settings/merchant_enrichment')
  const row = page.getByRole('group', { name: 'API key' })
  s.conflict.PATCH = 7
  await row.getByRole('button', { name: 'Clear API key' }).click()
  const dlg = page.getByRole('alertdialog')
  await dlg.getByRole('button', { name: 'Clear secret' }).click()
  await expect(dlg).toContainText('Not cleared: these settings changed since this page was read. The API key is still set.')
  await expect(page.locator('[data-version="7"]')).toBeVisible()
  await dlg.getByRole('button', { name: 'Clear secret' }).click()
  await expect(dlg).toBeHidden()
  expect(s.calls.map((c) => c.ifMatch)).toEqual(['"2"', '"7"'])
  await expect(row.getByText('Not set')).toBeVisible()

  s.conflict.DELETE = 11
  await page.getByRole('button', { name: 'Reset stored values' }).click()
  const reset = page.getByRole('alertdialog')
  await reset.getByRole('button', { name: 'Reset stored values' }).click()
  await expect(reset).toContainText('Not reset: these settings changed since this page was read. They still hold values stored here.')
  await expect(page.locator('[data-version="11"]')).toBeVisible()
  await reset.getByRole('button', { name: 'Reset stored values' }).click()
  await expect(reset).toBeHidden()
  expect(s.calls.filter((c) => c.method === 'DELETE').map((c) => c.ifMatch)).toEqual(['"8"', '"11"'])
  await focusVisible(page)
})

test('every value has one source chip, and a pinned member is text that says where to change it', async ({ page }) => {
  await stub(page)
  await page.goto('/admin/settings/banking')
  const redirect = page.getByRole('group', { name: 'Redirect URL' })
  await expect(redirect).toContainText('https://ledger.example/connections/callback')
  await expect(redirect).toContainText('Set outside Ledger as banking.redirect_url. Change it there and restart.')
  await expect(redirect.getByRole('textbox')).toHaveCount(0)
  const members = page.locator('[data-member]')
  await expect(members).toHaveCount(8)
  expect(await members.evaluateAll((els) => els.map((e) => [...e.querySelectorAll('[data-chip]')].map((c) => c.getAttribute('data-source')).join()))).toEqual(
    ['yaml', 'default', 'api', 'default', 'default', 'default', 'default', 'default'])
  await expect(redirect.locator('[data-chip]')).toHaveText('Pinned · YAML file')
  await expect(page.locator('[data-member="stale_after"] [data-chip]')).toHaveText('Stored here')
  await shot(page, 'banking-desktop')
})

test('a failed apply state shows one alert with the stable code', async ({ page }) => {
  await stub(page, ADMIN, { banking: { ...initial().banking!, apply_state: { state: 'failed', code: 'adapter_rebuild_failed', at: now } } })
  await page.goto('/admin/settings/banking')
  const alert = page.getByRole('alert')
  await expect(alert).toHaveCount(1)
  await expect(alert).toContainText('adapter_rebuild_failed')
  await expect(alert).toContainText('could not apply it')
})

test('a read-only grant shows the values and no controls', async ({ page }) => {
  await stub(page, ['settings:read', 'integrations:read'])
  await page.goto('/admin/settings/banking')
  await expect(page.getByText(/read these settings but not change them/)).toBeVisible()
  await expect(page.getByText('settings:write', { exact: true })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Consent lifetime' })).toContainText('720h')
  await expect(page.getByRole('main').locator('input, select, textarea, [role="switch"]')).toHaveCount(0)
  await expect(page.locator('[data-value-well]')).toHaveCount(8)
  await expect(page.getByRole('button', { name: /Save|Discard|Reset stored values/ })).toHaveCount(0)
  await expect(page.locator('[data-unsaved-bar]')).toHaveCount(0)
  await page.goto('/admin/settings/merchant_enrichment')
  const row = page.getByRole('group', { name: 'API key' })
  await expect(row).toBeVisible()
  await expect(row.getByRole('button')).toHaveCount(0)
})

// ---------- S10a (ADR-0108) ----------

const FULL = [...ADMIN, 'connections:read', 'rates:read', 'users:read', 'tokens:read']
/** Every group, with values like a real installation's, for the index, axe, reflow and the captures. */
const FULL_GROUPS: Record<string, G> = {
  reporting: group({ updated_at: '2026-11-30T09:12:00Z', timezone: 'Europe/Vilnius', currency: 'EUR', sources: { timezone: 'api', currency: 'api' } }),
  banking: group({
    version: 3, updated_at: '2026-12-14T09:12:00Z',
    redirect_url: 'https://ledger.example.com/connections/callback', consent_ttl: '1h', stale_after: '24h', 'refresh.enabled': true,
    'refresh.interval': '6h', 'refresh.request_cooldown': '5m', 'refresh.max_backoff': '6h', 'enable_banking.base_url': 'https://api.enablebanking.com',
    sources: { redirect_url: 'api', consent_ttl: 'default', stale_after: 'environment', 'refresh.enabled': 'default', 'refresh.interval': 'api', 'refresh.request_cooldown': 'default', 'refresh.max_backoff': 'default', 'enable_banking.base_url': 'default' },
    pinned: ['stale_after'],
  }),
  rates: group({ updated_at: '2026-12-02T09:12:00Z', enabled: true, base_url: 'https://api.frankfurter.dev', source: 'ECB', timeout: '15s', refresh_interval: '24h', stale_after: '120h', sources: { enabled: 'api', base_url: 'default', source: 'default', timeout: 'default', refresh_interval: 'default', stale_after: 'default' } }),
  auth: group({
    updated_at: '2026-12-09T09:12:00Z', 'password.enabled': true, 'password.min_length': 14, require_2fa: true, 'session.idle_timeout': '30m', 'session.absolute_timeout': '12h', 'session.reauth_window': '10m',
    'sign_in.account_max_failures': 10, 'sign_in.address_max_failures': 30, 'sign_in.window': '15m', 'sign_in.device_cookie_ttl': '2160h',
    sources: { 'password.enabled': 'default', 'password.min_length': 'api', require_2fa: 'api', 'session.idle_timeout': 'default', 'session.absolute_timeout': 'default', 'session.reauth_window': 'default', 'sign_in.account_max_failures': 'default', 'sign_in.address_max_failures': 'default', 'sign_in.window': 'default', 'sign_in.device_cookie_ttl': 'default' },
  }),
  oidc: group({
    updated_at: '2026-12-09T09:12:00Z', enabled: true, name: 'Example ID', issuer: 'https://id.example.com', clock_skew: '1m', client_id: 'ledger-web',
    client_secret_set: true, client_secret_set_at: '2026-12-09T08:14:00Z', client_secret_source: 'api', client_secret_state: 'ok', redirect_url: 'https://ledger.example.com/api/v1/auth/oidc/callback',
    scopes: ['openid', 'email', 'profile'], require_2fa: false, 'provisioning.enabled': false, 'provisioning.role': 'read-only', pinned: ['issuer'],
    sources: { enabled: 'api', name: 'api', issuer: 'yaml', clock_skew: 'default', client_id: 'api', client_secret: 'api', redirect_url: 'api', scopes: 'default', require_2fa: 'default', 'provisioning.enabled': 'default', 'provisioning.role': 'default' },
  }),
  merchant_enrichment: { ...initial().merchant_enrichment!, updated_at: null, api_key_set: false, api_key_set_at: null, api_key_source: undefined, sources: { enabled: 'default', url: 'default', api_key: 'default', country: 'default', timeout: 'default', attribution: 'default', store_logo_ref: 'default', retention: 'default' } },
  pulse: group({
    updated_at: '2026-12-18T09:12:00Z', enabled: true, source: 'ledger', name: 'ledger', url: 'tls://pulse.example.com:4222', creds_set: true, creds_set_at: '2026-12-09T08:14:00Z', creds_source: 'api', creds_state: 'ok', ca_pem: '',
    sources: { enabled: 'api', source: 'default', name: 'default', url: 'api', creds: 'api', ca_pem: 'default' },
  }),
  mcp: group({ enabled: true, requests_per_minute: 120, burst: 30, max_request_bytes: 262144, sources: { enabled: 'default', requests_per_minute: 'default', burst: 'default', max_request_bytes: 'default' } }),
  alerts: group({ updated_at: '2026-12-05T09:12:00Z', channels: ['pulse'], consent_horizon_days: 14, interval: '1h', sources: { channels: 'api', consent_horizon_days: 'default', interval: 'default' } }),
  logging: group({ level: 'info', sources: { level: 'default' } }),
}
const full = () => structuredClone(FULL_GROUPS)
const failedPulse = () => ({ ...full().pulse!, creds_state: 'unreadable', apply_state: { state: 'failed', code: 'secret_unreadable', at: now } })

/** Scrolled to the end, the last row of the last card ends above the unsaved bar, and the bar above the phone's tab bar. */
async function expectBarClear(page: Page, label: string) {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  const r = await page.evaluate(() => {
    const bar = document.querySelector('[data-unsaved-bar] [role="region"]')!.getBoundingClientRect()
    const last = [...document.querySelectorAll('[data-member]')].at(-1)!.getBoundingClientRect()
    const tabs = document.querySelector('[data-shell="tabs"]')
    const tabTop = tabs && tabs.getClientRects().length > 0 ? tabs.getBoundingClientRect().top : window.innerHeight
    return { bar: [bar.top, bar.bottom], last: last.bottom, tabTop }
  })
  expect(r.last, label + ': the last field is above the bar').toBeLessThanOrEqual(r.bar[0]!)
  expect(r.bar[1], label + ': the bar is on screen, above the tab bar').toBeLessThanOrEqual(r.tabTop + 0.5)
}
// The unsaved bar lies over the foot of every group page with an edit (WCAG 2.4.11). One walk for each page, the widths and
// text sizes shared out among them; single sign-on, where the bar once covered a summary, at the narrowest one.
const PAGES = ['oidc', 'reporting', 'banking', 'rates', 'merchant_enrichment', 'pulse', 'mcp', 'logging', 'auth', 'alerts']
const WALKS = [...tabBarModes].sort((a, b) => b.text - a.text || a.width - b.width)

/** One edit on the page, whatever its first control is, so that the bar is there. */
async function editSomething(page: Page) {
  const form = page.getByRole('main').locator('form')
  const text = form.locator('input:not([type="checkbox"]):not([disabled]):not([readonly])').first()
  const other = form.locator('select:not([disabled])').first()
  await expect(form.locator('[data-member]').first()).toBeVisible()
  if (await text.count()) await text.fill((await text.inputValue()) + '1')
  else if (await other.count()) await other.selectOption({ index: 0 })
  else await form.getByRole('switch').first().click()
  await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeVisible()
}
/** The next Tab starts at the top of the document. */
const tabFromTheTop = (page: Page) =>
  page.evaluate(() => {
    window.scrollTo(0, 0)
    document.body.tabIndex = -1
    document.body.focus()
    document.body.removeAttribute('tabindex')
  })
/** The scroll padding is as high as the bar is, plus the tab bar's 3.5rem under it (not the tab bar's own padding too). */
async function expectPaddingFollowsBar(page: Page, label: string) {
  await expect
    .poll(() => page.evaluate(() => {
      const root = getComputedStyle(document.documentElement)
      return parseFloat(root.scrollPaddingBottom) - document.querySelector<HTMLElement>('[data-unsaved-bar]')!.offsetHeight - 3.5 * parseFloat(root.fontSize)
    }), { message: label })
    .toBe(0)
}

for (const [i, name] of PAGES.entries()) {
  const { width, height, text } = WALKS[i % WALKS.length]!
  test(`keyboard focus stays above the unsaved bar on ${name} at ${width} px, ${text} % text`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    if (text !== 100) {
      await page.addInitScript((size) => {
        document.addEventListener('DOMContentLoaded', () => {
          const s = document.createElement('style')
          s.textContent = 'html { font-size: ' + size + '% }'
          document.head.append(s)
        })
      }, text)
    }
    await stub(page, FULL, full())
    await page.goto('/admin/settings/' + name)
    await editSomething(page)
    await expectPaddingFollowsBar(page, name)
    await tabFromTheTop(page)
    // Forwards and backwards; the floor only tells a walk from a page that was never tabbed through.
    expect(await expectFocusClearOfUnsavedBar(page, name)).toBeGreaterThan(5)
  })
}

test('a bar that appears over the focused switch, leaves it above, and the space follows the bar', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await stub(page, FULL, full())
  await page.goto('/admin/settings/pulse')
  const box = page.getByRole('switch', { name: 'Publish events' })
  await box.evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await box.focus()
  await page.keyboard.press('Space')
  const bar = page.getByRole('region', { name: 'Unsaved changes' })
  const clear = async () => (await box.boundingBox())!.y + (await box.boundingBox())!.height <= (await bar.boundingBox())!.y
  await expect.poll(clear, { message: 'as the bar appears' }).toBe(true)
  await expectPaddingFollowsBar(page, '100 %')
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await expectPaddingFollowsBar(page, '200 %')
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(bar).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--unsaved-bar-h'))).toBe('')
})

// A text area taller than the room above the bar is left to the browser, which keeps the caret in view. The certificate's
// lines are 64 characters, which wrap here; they have no place to break, so each wraps after a whole number of columns.
const PEM_LINES = ['-----BEGIN CERTIFICATE-----', ...Array.from({ length: 20 }, (_, i) => ('MIIBszCCAVmgAwIBAgIU' + String(i).padStart(2, '0')).padEnd(64, 'Q')), '-----END CERTIFICATE-----']
const LONG_PEM = PEM_LINES.join('\n')

/** Where the line with the caret is on the screen (counting wrapped lines), and where the bar starts. */
const caretAndBar = (area: Locator) =>
  area.evaluate((el: HTMLTextAreaElement) => {
    const s = getComputedStyle(el)
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.font = s.fontSize + ' ' + s.fontFamily
    const columns = Math.floor((el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)) / ctx.measureText('M').width)
    const rows = (line: string) => Math.max(1, Math.ceil(line.length / columns))
    const before = el.value.slice(0, el.selectionStart).split('\n')
    const column = before.pop()!.length
    const line = el.value.split('\n')[before.length]!
    const row = before.reduce((n, l) => n + rows(l), 0) + Math.min(Math.floor(column / columns), rows(line) - 1)
    const top = el.getBoundingClientRect().top + el.clientTop + parseFloat(s.paddingTop) + row * parseFloat(s.lineHeight) - el.scrollTop
    // The count of rows is the area's own, or the place above means nothing.
    const all = el.value.split('\n').reduce((n, l) => n + rows(l), 0)
    const off = Math.round((el.scrollHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom)) / parseFloat(s.lineHeight)) - all
    return { top, bottom: top + parseFloat(s.lineHeight), off, wraps: columns < 64, bar: document.querySelector('[data-unsaved-bar] [role="region"]')?.getBoundingClientRect().top }
  })

/** Focuses the text area with the caret at `at` (0 to 1 through the text) and its line `y` px down the screen. */
async function putCaret(area: Locator, at: number, y: number) {
  await area.evaluate((el: HTMLTextAreaElement, at) => {
    el.focus()
    const i = Math.round(el.value.length * at)
    el.setSelectionRange(i, i)
  }, at)
  // First the line in the middle of the area, then the page under it.
  const inArea = await area.evaluate((el) => el.getBoundingClientRect().top + el.clientHeight / 2)
  const line = (await caretAndBar(area)).top
  await area.evaluate((el, by) => (el.scrollTop += by), line - inArea)
  const { top, off, wraps } = await caretAndBar(area)
  expect({ off, wraps }, 'the lines wrap, and the test counts them as the area does').toEqual({ off: 0, wraps: true })
  await area.page().evaluate((by) => window.scrollBy(0, by), top - y)
}

async function expectCaretAboveBar(area: Locator, label: string) {
  await expect
    .poll(async () => {
      const r = await caretAndBar(area)
      return r.top >= 0 && r.bottom <= r.bar! ? 'in view' : `line ${Math.round(r.top)}..${Math.round(r.bottom)}, bar at ${Math.round(r.bar!)}`
    }, { message: label })
    .toBe('in view')
}

for (const [width, height] of [[667, 375], [844, 390]] as const) {
  test(`a text area taller than the room above the bar keeps the caret in view at ${width}x${height}, 200 % text`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await stub(page, FULL, { ...full(), pulse: { ...full().pulse!, ca_pem: LONG_PEM } })
    const area = page.getByRole('textbox', { name: 'Extra CA certificate (PEM)' })
    const bar = page.getByRole('region', { name: 'Unsaved changes' })
    for (const [where, at] of [['end', 1], ['middle', 0.5], ['start', 0]] as const) {
      // A line that is above the bar's place, and one where the bar appears.
      for (const y of [60, 250]) {
        const label = `caret at the ${where}, line at ${y}`
        await page.goto('/admin/settings/pulse')
        await page.addStyleTag({ content: 'html { font-size: 200% }' })
        await expect(area).toHaveValue(LONG_PEM)
        await putCaret(area, at, y)
        await page.keyboard.type('x')
        await expect(bar).toBeVisible()
        expect(await area.evaluate((el) => (el as HTMLTextAreaElement).offsetHeight), label + ': taller than the room').toBeGreaterThan((await bar.boundingBox())!.y)
        await expectCaretAboveBar(area, label)
        await page.keyboard.type('y')
        await expectCaretAboveBar(area, label + ', second letter')
      }
    }
  })
}

test('the unsaved bar does not move the page behind a sheet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stub(page, FULL, full())
  await page.goto('/admin/settings/pulse')
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await page.getByRole('switch', { name: 'Publish events' }).click()
  await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeVisible()
  await page.getByRole('button', { name: 'Replace Credentials (.creds content)' }).click()
  const field = page.getByRole('dialog').getByRole('textbox')
  await field.fill('typed-in-the-sheet')
  await expect(field).toBeFocused()
  const at = await page.evaluate(() => window.scrollY)
  const barHeight = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--unsaved-bar-h'))
  const before = await barHeight()
  await page.setViewportSize({ width: 844, height: 390 })
  // The bar has its new height, so it has been measured.
  await expect.poll(barHeight).not.toBe(before)
  expect(await page.evaluate(() => window.scrollY)).toBe(at)
})

/** After a refused Save the focused field and its message are above the bar, not behind it (WCAG 2.4.11). */
async function expectErrorClear(page: Page, label: string) {
  const r = await page.evaluate(() => {
    const field = document.activeElement!
    const error = document.getElementById(field.getAttribute('aria-describedby')!.split(' ').find((id) => id.endsWith('-error'))!)!
    // A switch has no aria-invalid: its message is in its description, which the line above found.
    return { invalid: field.getAttribute('role') === 'switch' ? 'true' : field.getAttribute('aria-invalid'), top: field.getBoundingClientRect().top, error: error.getBoundingClientRect(), bar: document.querySelector('[data-unsaved-bar] [role="region"]')!.getBoundingClientRect().top }
  })
  expect(r.invalid, label + ': focus is on the invalid field').toBe('true')
  expect(r.top, label + ': the field is on screen').toBeGreaterThanOrEqual(0)
  // A message taller than the room above the bar (the lock-out refusal at 320 px with 200 % text) starts there at least.
  const fits = r.error.bottom - r.top <= r.bar
  expect(fits ? r.error.bottom : r.error.top + 32, label + ': its message is above the bar').toBeLessThanOrEqual(r.bar)
}
/** Three edits on the Banking page, as in the approved mock. */
async function editBanking(page: Page) {
  await page.getByLabel('Consent lifetime', { exact: true }).fill('2h')
  await page.getByLabel('Refresh interval', { exact: true }).fill('4h')
  await page.getByLabel('Enable Banking API address', { exact: true }).fill('https://api.example.com')
}

test('the unsaved bar counts changes; Undo, Discard and Save do what they say and focus stays visible', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const s = await stub(page, FULL, full())
  await page.goto('/admin/settings/banking')
  const bar = page.getByRole('region', { name: 'Unsaved changes' })
  await expect(page.getByLabel('Consent lifetime', { exact: true })).toBeVisible()
  await expect(bar).toHaveCount(0)
  await editBanking(page)
  await expect(bar).toContainText('3 unsaved changes')
  await expect(page.locator('[data-changed]')).toHaveCount(3)
  await expect(page.locator('[data-member="consent_ttl"]')).toContainText('was 1h')
  await expectBarClear(page, '1440')
  await page.getByRole('button', { name: 'Undo the change to Consent lifetime' }).click()
  await expect(bar).toContainText('2 unsaved changes')
  await expect(page.getByLabel('Consent lifetime', { exact: true })).toHaveValue('1h')
  await expect(page.getByLabel('Consent lifetime', { exact: true })).toBeFocused()
  await bar.getByRole('button', { name: 'Discard' }).click()
  await expect(bar).toHaveCount(0)
  await expect(page.getByLabel('Refresh interval', { exact: true })).toHaveValue('6h')
  await focusVisible(page)
  expect(s.calls).toHaveLength(0)
  // Invalid: Save stays enabled, moves focus to the problem and sends nothing.
  await page.getByLabel('Refresh interval', { exact: true }).fill('4 hours')
  await bar.getByRole('button', { name: 'Save changes' }).click()
  await expect(bar).toContainText('1 value needs fixing before you can save')
  await expect(page.getByLabel('Refresh interval', { exact: true })).toBeFocused()
  expect(s.calls).toHaveLength(0)
  // Enter in the field saves; only the changed member is sent.
  await page.getByLabel('Refresh interval', { exact: true }).fill('4h')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-toast]').filter({ hasText: 'Banking settings saved' })).toBeVisible()
  await expect(bar).toHaveCount(0)
  expect(s.calls.map((c) => c.body)).toEqual([{ 'refresh.interval': '4h' }])
  expect(s.calls[0]!.ifMatch).toBe('"3"')
  await focusVisible(page)
})

test('leaving with unsaved changes asks first, in the app, on Back and on reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page, FULL, full())
  await page.goto('/admin/settings')
  await page.getByRole('link', { name: /^Logging/ }).click()
  await page.getByLabel('Log level', { exact: true }).selectOption('debug')
  const ask = page.getByRole('alertdialog', { name: 'Leave without saving?' })
  await page.getByRole('navigation', { name: 'Settings pages' }).getByRole('link', { name: 'Purposes' }).click()
  await expect(ask).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(ask).toBeHidden()
  await expect(page).toHaveURL(/\/admin\/settings\/logging$/)
  await expect(page.getByLabel('Log level', { exact: true })).toHaveValue('debug')
  await page.goBack()
  await expect(ask).toBeVisible()
  await ask.getByRole('button', { name: 'Stay' }).click()
  await expect(page.getByLabel('Log level', { exact: true })).toHaveValue('debug')
  // The browser's own prompt on reload; dismissing it keeps the page and the edit.
  const prompts: string[] = []
  page.on('dialog', (d) => {
    prompts.push(d.type())
    void d.dismiss()
  })
  await page.reload({ timeout: 2000 }).catch(() => {})
  expect(prompts).toEqual(['beforeunload'])
  await expect(page.getByLabel('Log level', { exact: true })).toHaveValue('debug')
  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Settings' }).click()
  await ask.getByRole('button', { name: 'Leave without saving' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeFocused()
  // Without a change nothing asks.
  await page.getByRole('link', { name: /^Logging/ }).click()
  await expect(page.getByLabel('Log level', { exact: true })).toHaveValue('info')
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  expect(prompts).toHaveLength(1)
})

/** Answers the next writes of one group by hand: a refusal, or nothing at all until `release`. */
const refuse = (page: Page, name: string, status: number, body: G) =>
  page.route('**/api/v1/settings/' + name, (r) => (r.request().method() === 'PATCH' ? r.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ request_id: 'r', ...body }) }) : r.fallback()))
async function hold(page: Page, name: string) {
  let release = () => {}
  const wait = new Promise<void>((res) => (release = res))
  await page.route('**/api/v1/settings/' + name, async (r) => {
    if (r.request().method() === 'PATCH') await wait
    await r.fallback()
  })
  return () => release()
}
const LOCK_OUT = { code: 'validation_failed', message: 'invalid', errors: [{ field: 'auth.password.enabled', message: 'can only be false while single sign-on is usable by you: from a session, the recent authentication must be a single sign-on: sign in with it, or re-authenticate with it, then repeat the write' }] }
/** Turns password sign-in off and confirms it; the server refuses and offers the re-authentication. */
async function refusedPasswordOff(page: Page) {
  await refuse(page, 'auth', 400, LOCK_OUT)
  await page.getByRole('switch', { name: 'Password sign-in' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off password sign-in' }).click()
  await expect(page.locator('[data-guard-help]')).toBeVisible()
}
/** An identity provider that answers with a page, or with nothing to show (204): then the browser stays. */
async function provider(page: Page, status: 200 | 204) {
  const asked = { count: 0 }
  await page.route('**/api/v1/auth/oidc/reauthenticate', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ authorization_url: '/idp/authorize?state=e2e' }) }))
  await page.route('**/idp/authorize**', (r) => {
    asked.count++
    return r.fulfill(status === 204 ? { status } : { status, contentType: 'text/html', body: '<h1>Identity provider (stub)</h1>' })
  })
  return asked
}
/** The browser's own "Leave site?" prompts, each answered with Stay. */
function browserPrompts(page: Page) {
  const seen: string[] = []
  page.on('dialog', (d) => {
    seen.push(d.type())
    void d.dismiss()
  })
  return seen
}

test('a running save cannot be undone, stays in the bar and is guarded; the next save is sent', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const s = await stub(page, FULL, full())
  const release = await hold(page, 'banking')
  await page.goto('/admin/settings/banking')
  const ttl = page.getByLabel('Consent lifetime', { exact: true })
  const bar = page.getByRole('region', { name: 'Unsaved changes' })
  await ttl.fill('48h')
  await bar.getByRole('button', { name: 'Save changes' }).click()
  await expect(bar).toContainText('Not confirmed yet')
  await expect(page.getByRole('button', { name: 'Undo the change to Consent lifetime' })).toBeDisabled()
  await page.getByRole('navigation', { name: 'Settings pages' }).getByRole('link', { name: 'Purposes' }).click()
  await page.getByRole('alertdialog', { name: 'Leave this page?' }).getByRole('button', { name: 'Stay' }).click()
  // Edited while the save runs: newer than what was sent, so it stays unsaved.
  await page.getByLabel('Refresh interval', { exact: true }).fill('4h')
  release()
  await expect(page.locator('[data-toast]').filter({ hasText: 'Banking settings saved' })).toBeVisible()
  await expect(ttl).toHaveValue('48h')
  await expect(bar).toContainText('1 unsaved change')
  await bar.getByRole('button', { name: 'Save changes' }).click()
  await expect(bar).toHaveCount(0)
  expect(s.calls.map((c) => [c.ifMatch, c.body])).toEqual([['"3"', { consent_ttl: '48h' }], ['"4"', { 'refresh.interval': '4h' }]])
})

test('with password sign-in off, continuing to the provider is not asked about a second time', async ({ page }) => {
  await stub(page, FULL, full())
  await page.route('**/api/v1/auth/methods', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ password: { enabled: false }, oidc: { enabled: true, name: 'Example ID', authorize_url: '/x' } }) }))
  await refuse(page, 'pulse', 403, { code: 'reauthentication_required', message: 'confirm it is you' })
  await provider(page, 200)
  const prompts = browserPrompts(page)
  await page.goto('/admin/settings/pulse')
  await page.getByLabel('Client name', { exact: true }).fill('ledger-2')
  await page.getByRole('button', { name: 'Save changes' }).click()
  const dlg = page.getByRole('dialog', { name: 'Confirm with your identity provider' })
  await expect(dlg).toContainText('you will be sent there and back')
  await dlg.getByRole('button', { name: 'Continue to your provider' }).click()
  await expect(page.getByRole('heading', { name: 'Identity provider (stub)' })).toBeVisible()
  expect(prompts).toEqual([])
})

for (const what of ['Reset stored values', 'saving a secret'] as const) {
  test(`with password sign-in off, ${what} does not drop other unsaved edits without the browser asking`, async ({ page }) => {
    await stub(page, FULL, full())
    await page.route('**/api/v1/auth/methods', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ password: { enabled: false }, oidc: { enabled: true, name: 'Example ID', authorize_url: '/x' } }) }))
    await page.route('**/api/v1/settings/pulse', (r) =>
      r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ request_id: 'r', code: 'reauthentication_required', message: 'confirm it is you' }) }))
    const asked = await provider(page, 200)
    const prompts = browserPrompts(page)
    await page.goto('/admin/settings/pulse')
    await page.getByLabel('Client name', { exact: true }).fill('ledger-2')
    if (what === 'Reset stored values') {
      await page.getByRole('button', { name: 'Reset stored values' }).click()
      await page.getByRole('alertdialog').getByRole('button', { name: 'Reset stored values' }).click()
    } else {
      await page.getByRole('button', { name: 'Replace Credentials' }).click()
      const sheet = page.getByRole('dialog', { name: 'Replace credentials' })
      await sheet.getByRole('textbox').fill(SENTINEL)
      await sheet.getByRole('button', { name: 'Save' }).click()
    }
    await page.getByRole('dialog', { name: 'Confirm with your identity provider' }).getByRole('button', { name: 'Continue to your provider' }).click()
    await expect.poll(() => prompts).toEqual(['beforeunload'])
    expect(asked.count).toBe(0)
    await expect(page.getByLabel('Client name', { exact: true })).toHaveValue('ledger-2')
  })
}

test('the re-authentication beside a refused save lifts the leave guard for that one departure only', async ({ page }) => {
  await stub(page, FULL, full())
  const asked = await provider(page, 204)
  const prompts = browserPrompts(page)
  await page.goto('/admin/settings/auth')
  await refusedPasswordOff(page)
  await page.getByRole('button', { name: 'Re-authenticate with single sign-on' }).click()
  await expect.poll(() => asked.count).toBe(1)
  expect(prompts).toEqual([])
  // The provider had nothing to show, so the page and the edit are still here: a link and a reload ask again.
  await expect(page.getByRole('region', { name: 'Unsaved changes' })).toContainText('1 unsaved change')
  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('alertdialog', { name: 'Leave without saving?' }).getByRole('button', { name: 'Stay' }).click()
  await page.reload({ timeout: 2000 }).catch(() => {})
  expect(prompts).toEqual(['beforeunload'])
  await expect(page.getByRole('switch', { name: 'Password sign-in' })).not.toBeChecked()
})

for (const [width, height] of [[390, 844], [1440, 600]] as const) {
  test(`a value the server refuses is brought into view with the focus at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await stub(page, FULL, full())
    await refuse(page, 'banking', 400, { code: 'validation_failed', message: 'invalid', errors: [{ field: 'banking.redirect_url', message: 'must be an https address' }] })
    await page.goto('/admin/settings/banking')
    await page.getByLabel('Redirect URL', { exact: true }).fill('http://ledger.example.com/callback')
    await page.getByLabel('Enable Banking API address', { exact: true }).fill('https://api.example.com')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('must be an https address')).toBeVisible()
    await expect(page.getByLabel('Redirect URL', { exact: true })).toBeFocused()
    await expectErrorClear(page, String(width))
  })
}

for (const how of ['an internal error', 'no connection'] as const) {
  test(`the reason of a failed save (${how}) is above the bar at 320 px with 200 % text`, async ({ page }) => {
    await reflowSetUp(page, 'light')
    await stub(page, FULL, full())
    if (how === 'no connection') await page.route('**/api/v1/settings/banking', (r) => (r.request().method() === 'PATCH' ? r.abort('internetdisconnected') : r.fallback()))
    else await refuse(page, 'banking', 500, { code: 'internal_error', message: 'internal error' })
    await page.goto('/admin/settings/banking')
    await page.getByLabel('Enable Banking API address', { exact: true }).fill('https://api.example.com')
    await page.getByRole('button', { name: 'Save changes' }).click()
    const band = page.getByRole('main').getByRole('alert')
    await expect(band).toBeFocused()
    const [b, bar] = await boxesTogether(page, band, page.locator('[data-unsaved-bar] [role="region"]'))
    expect(b.y).toBeGreaterThanOrEqual(0)
    expect(b.y + b.height, 'the band ends above the bar').toBeLessThanOrEqual(bar.y)
    const dir = process.env.SETTINGS_SHOTS_DIR
    if (dir) await page.screenshot({ path: dir + '/failed-save-' + (how === 'no connection' ? 'offline' : '500') + '-320-200-light.png' })
  })
}

for (const width of [1440, 390]) {
  test(`the unsaved bar and its Save button keep their size while a save runs at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await stub(page, FULL, full())
    await hold(page, 'banking')
    await page.goto('/admin/settings/banking')
    await editBanking(page)
    const save = page.locator('[data-unsaved-bar] button[type="submit"]')
    const status = page.locator('[data-unsaved-bar] [role="status"]')
    /** Lines the count takes: "3 unsaved changes" stays on one. */
    const count = () => status.evaluate((el) => {
      const range = document.createRange()
      range.setStartBefore(el.firstChild!)
      range.setEndAfter([...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).at(-1)!)
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size
    })
    const before = (await save.boundingBox())!
    expect(await count()).toBe(1)
    await save.click()
    await expect(status).toContainText('Not confirmed yet')
    await expect(save).toHaveAccessibleName('Saving…')
    const after = (await save.boundingBox())!
    expect(after.width).toBeCloseTo(before.width, 0)
    expect(after.x).toBeCloseTo(before.x, 0)
    expect(await count()).toBe(1)
  })
}

test('exactly one page of the Settings row is current on every settings screen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page, FULL, full())
  const nav = page.getByRole('navigation', { name: 'Settings pages' })
  for (const [path, current] of [
    ['/admin/settings', 'Runtime settings'], ['/admin/settings/banking', 'Runtime settings'], ['/admin/settings/deployment', 'Runtime settings'], ['/admin/settings/purposes', 'Purposes'],
    ['/admin/bank-applications', 'Bank applications'], ['/rates', 'Exchange rates'], ['/settings/decisions', 'Decision settings'], ['/admin/users', 'Users'], ['/admin/roles', 'Roles'], ['/admin/tokens', 'All API tokens'],
  ] as const) {
    await page.goto(path)
    await expect(nav.getByRole('link')).toHaveText(['Runtime settings', 'Purposes', 'Bank applications', 'Exchange rates', 'Decision settings', 'Users', 'Roles', 'All API tokens'])
    await expect(nav.locator('[aria-current]'), path).toHaveText([current])
  }
})

test('the secret sheet keeps its actions in view while its content scrolls', async ({ page }) => {
  await stub(page, FULL, full())
  for (const [width, height] of [[1440, 420], [390, 420]] as const) {
    await page.setViewportSize({ width, height })
    await page.goto('/admin/settings/oidc')
    await page.getByRole('button', { name: 'Replace Client secret' }).click()
    const sheet = page.getByRole('dialog', { name: 'Replace client secret' })
    await expect(sheet.getByLabel('New client secret')).toBeFocused()
    const at = () => sheet.evaluate((el) => {
      const box = (s: string) => el.querySelector(s)!.getBoundingClientRect()
      return { footer: box('[data-sheet-footer]').bottom, footerTop: box('[data-sheet-footer]').top, header: box('button[aria-label="Close"]').top, last: box('[data-sheet-body]').bottom, screen: window.innerHeight }
    })
    const before = await at()
    expect(before.footer, width + ': the footer is at the bottom').toBeCloseTo(height, 0)
    await sheet.evaluate((el) => [el, el.querySelector('[data-sheet-body]')!].forEach((e) => (e.scrollTop = e.scrollHeight)))
    const after = await at()
    expect(after.footer, width + ': and stays there').toBeCloseTo(height, 0)
    expect(after.last, width + ': the end of the body is clear of the footer').toBeLessThanOrEqual(after.footerTop + 0.5)
    if (width === 1440) expect(after.header, 'from lg the header stays').toBeCloseTo(before.header, 0)
    else expect(after.header, 'below lg the header scrolls away').toBeLessThan(before.header)
    await page.keyboard.press('Escape')
  }
})

test('Home loads no settings or admin code; a page whose code cannot be fetched says so and Try again opens it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page, FULL, full())
  const chunks: string[] = []
  page.on('request', (r) => {
    if (/\/assets\/.*\.js$/.test(r.url())) chunks.push(new URL(r.url()).pathname)
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(chunks.filter((c) => /settings|group-page|purposes-page|users|roles|admin-tokens|rates-page|rule-pages|rules-page|bank-applications/.test(c))).toEqual([])
  await page.route(/\/assets\/settings-pages.*\.js$/, (r) => r.abort())
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  const gap = () => page.evaluate(() => document.querySelector('main [role="alert"]')!.getBoundingClientRect().top - document.querySelector('nav[aria-label="Settings pages"]')!.getBoundingClientRect().bottom)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await gap(), width + ': the panel is clear of the pages row').toBeGreaterThanOrEqual(16)
    await viewShot(page, 'page-not-loaded-' + width)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  // Without reloading the document: the app and its data are still there.
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
  await page.unroute(/\/assets\/settings-pages.*\.js$/)
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
})

// Every state of the approved mock, as [name, address, groups, grants, what to do first].
type Screen = { name: string; path: string; over?: () => Record<string, G>; grants?: string[]; ready: (p: Page) => ReturnType<Page['locator']>; act?: (p: Page) => Promise<unknown>; ratesFailed?: boolean }
const READER = ['settings:read', 'integrations:read', 'connections:read', 'rates:read']
const member = (p: Page) => p.locator('[data-member]').first()
const SCREENS: Screen[] = [
  { name: 'index', path: '/admin/settings', ready: (p) => p.getByRole('region', { name: 'Money and banks' }) },
  { name: 'index-exceptions', path: '/admin/settings', over: () => ({ ...full(), pulse: failedPulse(), logging: { ...full().logging!, apply_state: { state: 'restart_required' } } }), ratesFailed: true, ready: (p) => p.getByText('Last refresh failed') },
  { name: 'group-banking', path: '/admin/settings/banking', ready: member },
  { name: 'group-banking-unsaved', path: '/admin/settings/banking', ready: member, act: editBanking },
  { name: 'group-banking-invalid', path: '/admin/settings/banking', ready: member, act: async (p) => {
    await p.getByLabel('Consent lifetime', { exact: true }).fill('2h')
    await p.getByLabel('Refresh interval', { exact: true }).fill('4 hours')
    await p.getByRole('button', { name: 'Save changes' }).click()
  } },
  { name: 'group-banking-saving', path: '/admin/settings/banking', ready: member, act: async (p) => {
    await hold(p, 'banking')
    await editBanking(p)
    await p.getByRole('button', { name: 'Save changes' }).click()
    await expect(p.getByText('Not confirmed yet')).toBeVisible()
  } },
  { name: 'group-banking-refused', path: '/admin/settings/banking', ready: member, act: async (p) => {
    await refuse(p, 'banking', 400, { code: 'validation_failed', message: 'invalid', errors: [{ field: 'banking.redirect_url', message: 'must be an https address' }] })
    await p.getByLabel('Redirect URL', { exact: true }).fill('http://ledger.example.com/callback')
    await p.getByLabel('Enable Banking API address', { exact: true }).fill('https://api.example.com')
    await p.getByRole('button', { name: 'Save changes' }).click()
    await expect(p.getByText('must be an https address')).toBeVisible()
  } },
  { name: 'group-auth-refused', path: '/admin/settings/auth', ready: member, act: refusedPasswordOff },
  { name: 'group-banking-readonly', path: '/admin/settings/banking', grants: READER, ready: member },
  { name: 'group-pulse-failed', path: '/admin/settings/pulse', over: () => ({ ...full(), pulse: failedPulse() }), ready: member },
  { name: 'group-auth', path: '/admin/settings/auth', ready: member },
  { name: 'group-oidc-steps', path: '/admin/settings/oidc', ready: member, act: (p) => p.getByText('Changing the client credentials, in four steps').click() },
  ...['reporting', 'rates', 'merchant_enrichment', 'mcp', 'alerts', 'logging'].map((g) => ({ name: 'group-' + g, path: '/admin/settings/' + g, ready: member })),
  { name: 'sheet-secret', path: '/admin/settings/oidc', ready: member, act: (p) => p.getByRole('button', { name: 'Replace Client secret' }).click() },
  { name: 'purposes', path: '/admin/settings/purposes', ready: (p) => p.getByTestId('counting-savings') },
  { name: 'purposes-readonly', path: '/admin/settings/purposes', grants: READER, ready: (p) => p.getByTestId('counting-savings') },
  { name: 'deployment', path: '/admin/settings/deployment', ready: (p) => p.getByText('database.path').filter({ visible: true }) },
]
/** The unsaved bar lies over the page in these, and in REFUSED focus is on a field that needs fixing. */
const WITH_BAR = ['group-banking-unsaved', 'group-banking-invalid', 'group-banking-saving', 'group-banking-refused', 'group-auth-refused']
const REFUSED = ['group-banking-invalid', 'group-banking-refused', 'group-auth-refused']
async function openScreen(page: Page, x: Screen) {
  const s = await stub(page, x.grants ?? FULL, (x.over ?? full)())
  s.ratesFailed = !!x.ratesFailed
  await page.goto(x.path)
  await expect(x.ready(page)).toBeVisible()
  await x.act?.(page)
}
const viewShot = async (page: Page, name: string) => {
  const dir = process.env.SETTINGS_SHOTS_DIR
  if (!dir) return
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.screenshot({ path: dir + '/' + name + '.png' })
}

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    for (const x of SCREENS) {
      test(`${x.name}, ${width}x${height}, ${theme}: axe clean, no sideways scrolling`, async ({ page }) => {
        await page.setViewportSize({ width, height })
        await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
        await page.emulateMedia({ reducedMotion: 'reduce' })
        await openScreen(page, x)
        if (REFUSED.includes(x.name)) await expectErrorClear(page, String(width))
        await noSidewaysScroll(page)
        await expectChipOutlines(page, x.name)
        await axe(page, x.name)
        await viewShot(page, [x.name, width, theme].join('-'))
        if (x.name === 'group-banking-unsaved') {
          await expectBarClear(page, String(width))
          await viewShot(page, [x.name, width, theme, 'end'].join('-'))
        }
        if (x.name !== 'sheet-secret') await shot(page, [x.name, width, theme, 'full'].join('-'))
      })
    }
  }

  for (const x of SCREENS) {
    test(`${x.name} at 320 px with 200 % text, ${theme}: reflows`, async ({ page }) => {
      expect(reflowThemes).toContain(theme)
      await reflowSetUp(page, theme)
      await openScreen(page, x)
      if (REFUSED.includes(x.name)) await expectErrorClear(page, '320 at 200 %')
      await expectNoSideways(page, x.name)
      await expectWholeWords(page, x.name)
      await expectWordsInside(page, x.name)
      if (x.name !== 'sheet-secret') {
        await expectChipOutlines(page, x.name)
        if (!WITH_BAR.includes(x.name)) await expectControlsApart(page, x.name)
      }
      await viewShot(page, [x.name, '320-200', theme].join('-'))
      if (x.name === 'group-banking-unsaved') {
        await expectBarClear(page, '320 at 200 %')
        await viewShot(page, [x.name, '320-200', theme, 'end'].join('-'))
      }
      if (x.name !== 'sheet-secret') await shot(page, [x.name, '320-200', theme, 'full'].join('-'))
    })
  }
}

test('text on the settings screens doubles with the browser\'s text size', async ({ page }) => {
  await stub(page, FULL, full())
  for (const path of ['/admin/settings', '/admin/settings/banking', '/admin/settings/purposes', '/admin/settings/deployment']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expectTextScales(page, path)
  }
})
