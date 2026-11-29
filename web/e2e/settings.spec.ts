import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

// The general settings screens (S11) in a real browser against the embedded UI, with the API stubbed in the browser:
// the index, a group page and the deployment view without sideways scrolling at 390 and 320 px, a keyboard-only
// reporting-zone change, secret set/replace/clear with focus return, a version conflict on Clear and Reset that
// recovers on retry, a pinned member, a failed apply state and a read-only grant. SETTINGS_SHOTS_DIR, when set,
// receives screenshots for reviewers. No real secret appears anywhere: SENTINEL stands in for one.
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
  const s: Stub = { groups: { ...initial(), ...over }, calls: [], conflict: {} }
  const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(json(200, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(json(200, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants })))
  await page.route('**/api/v1/settings/deployment', (r) =>
    r.fulfill(json(200, { next_cursor: null, items: [
      { key: 'database.path', source: 'yaml', value: '/var/lib/ledger/a-rather-long-path-for-the-narrow-screens/ledger.db' },
      { key: 'kek.value', source: 'environment', set: true },
      { key: 'http.listen', source: 'default', value: '127.0.0.1:8080' },
    ] })))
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
    await expect(page.getByRole('list', { name: 'Settings groups' })).toBeVisible()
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
    await expect(page.getByRole('table', { name: /Deployment settings/ })).toBeVisible()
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
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible()
  await focusVisible(page)
})

test('a secret is set, replaced and cleared by keyboard, and focus returns each time', async ({ page }) => {
  const s = await stub(page, ADMIN, { merchant_enrichment: { ...initial().merchant_enrichment!, api_key_set: false, api_key_source: undefined, sources: { enabled: 'default' } } })
  await page.goto('/admin/settings/merchant_enrichment')
  const row = page.getByRole('group', { name: 'API key' })
  // Set
  await row.getByRole('button', { name: 'Set API key' }).focus()
  await page.keyboard.press('Enter')
  const dlg = page.getByRole('dialog', { name: 'Set API key' })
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
  await expect(row.getByRole('button', { name: 'Set API key' })).toBeFocused()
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
  await expect(dlg).toContainText('changed elsewhere. The latest values have been loaded')
  await expect(page.getByText(/Version 7\./)).toBeVisible()
  await dlg.getByRole('button', { name: 'Clear secret' }).click()
  await expect(dlg).toBeHidden()
  expect(s.calls.map((c) => c.ifMatch)).toEqual(['"2"', '"7"'])
  await expect(row.getByText('Not set')).toBeVisible()

  s.conflict.DELETE = 11
  await page.getByRole('button', { name: 'Reset stored values' }).click()
  const reset = page.getByRole('alertdialog')
  await reset.getByRole('button', { name: 'Reset stored values' }).click()
  await expect(reset).toContainText('The latest values have been loaded')
  await expect(page.getByText(/Version 11\./)).toBeVisible()
  await reset.getByRole('button', { name: 'Reset stored values' }).click()
  await expect(reset).toBeHidden()
  expect(s.calls.filter((c) => c.method === 'DELETE').map((c) => c.ifMatch)).toEqual(['"8"', '"11"'])
  await focusVisible(page)
})

test('a pinned member is disabled with its layer shown, and a member stored here says how to clear it', async ({ page }) => {
  await stub(page)
  await page.goto('/admin/settings/banking')
  const redirect = page.getByLabel('Redirect URL')
  await expect(redirect).toBeDisabled()
  await expect(page.getByText(/pinned: set by configuration/)).toBeVisible()
  await expect(page.getByText('YAML file')).toBeVisible()
  await expect(page.getByText('Stored here', { exact: true })).toBeVisible()
  await expect(page.getByText(/Clear to fall back to configuration or the default/)).toHaveCount(1)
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
  await expect(page.getByLabel('Consent lifetime')).toBeDisabled()
  await expect(page.getByRole('button', { name: /Save changes|Discard changes|Reset stored values/ })).toHaveCount(0)
  await page.goto('/admin/settings/merchant_enrichment')
  const row = page.getByRole('group', { name: 'API key' })
  await expect(row).toBeVisible()
  await expect(row.getByRole('button')).toHaveCount(0)
})
