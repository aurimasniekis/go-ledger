import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectNoSideways, reflowSetUp, reflowThemes } from './reflow'

// The decision settings screen (L7b) in a real browser against the embedded UI, with the API stubbed in the browser:
// sources and pins, a failed apply, consent with exact fields and recorded statements, a confirmed revoke, and no sideways
// scrolling at 390 px. DECISION_SHOTS_DIR, when set, receives screenshots for reviewers.
const now = '2026-11-21T10:00:00Z'
const applied = { state: 'applied' }
const consent = (state: string) => ({
  id: '01JD3Y4C8V9M2Q7W5R6T0XZC01', provider: 'openrouter', purpose: 'categorisation', terms: 'ledger-ui-consent-statement-1', fields: ['description', 'amount'],
  attestations: ['zdr_only'], state, granted_by: { kind: 'user', user_id: 'u1', via: 'session' }, granted_at: '2026-11-20T09:00:00Z',
  revoked_by: state === 'revoked' ? { kind: 'user', user_id: 'u1', via: 'session' } : null, revoked_at: state === 'revoked' ? now : null, version: 1,
})

const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })

// The decision-task settings the stub serves for every task; a test overrides some members.
const taskSettings = (over: Record<string, unknown> = {}) => ({
  version: 1, updated_at: null, sources: { enabled: 'api', provider: 'yaml' }, pinned: ['provider'], apply_state: applied, enabled: true,
  provider: 'openrouter', model: 'm-1', capability: '', timeout: '30s', monthly_requests: 500, retries: 1, auto_apply: false, auto_apply_min_confidence: '0.90',
  fields: ['description', 'amount', 'merchant_name'], fallback: [],
  effective_fields: ['description', 'amount', 'merchant_name'], effective_fields_by_route: [{ route: 'openrouter:m-1', fields: ['description', 'amount', 'merchant_name'] }],
  ...over,
})

async function stub(page: Page) {
  let revoked = false
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['commitments:read', 'integrations:read', 'integrations:write'] })))
  await page.route('**/api/v1/decision-providers/*', (r) => {
    const name = r.request().url().split('/').pop()
    const failed = name === 'anthropic'
    return r.fulfill(body({ version: 2, updated_at: now, sources: { api_key: 'api' }, pinned: name === 'openai' ? ['api_key'] : [], apply_state: failed ? { state: 'failed', code: 'secret_unreadable', at: now } : applied,
      api_key_set: true, api_key_set_at: now, api_key_source: 'api', api_key_state: failed ? 'unreadable' : 'ok', ...(name === 'openrouter' ? { allowed_upstreams: ['openai'] } : {}) }))
  })
  await page.route('**/api/v1/decision-tasks/*', (r) => r.fulfill(body(taskSettings())))
  await page.route('**/api/v1/decision-consents', (r) => r.fulfill(body({ items: [consent(revoked ? 'revoked' : 'active')], next_cursor: null })))
  await page.route('**/api/v1/decision-consents/*/revoke', (r) => {
    revoked = true
    return r.fulfill(body(consent('revoked')))
  })
  await page.route('**/api/v1/occurrences/summary*', (r) =>
    r.fulfill(body({ month: '2026-11', as_of: '2026-11-21', items: [], totals: [], freshness: { computed_at: now, occurrences_changed_at: null, bank: { available: false, note: '' } } })))
}

const shot = async (page: Page, name: string) => {
  const dir = process.env.DECISION_SHOTS_DIR
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png', fullPage: true })
}

test('provider status, pins, what is sent, and a confirmed revoke', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await stub(page)
  await page.goto('/month')
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('region', { name: 'Automation and integrations' }).getByRole('link', { name: 'Decision settings' }).click()
  await expect(page).toHaveURL(/\/settings\/decisions$/)
  const anthropic = page.getByRole('region', { name: 'anthropic' })
  await expect(anthropic.getByTestId('apply-note')).toContainText('no decision task runs until this is fixed')
  await expect(page.getByRole('region', { name: 'openai' }).getByLabel('New API key')).toBeDisabled()
  const cat = page.getByRole('region', { name: 'categorisation' })
  await expect(cat.getByTestId('send-summary')).toContainText('does not cover merchant_name')
  await expect(cat.getByTestId('source-provider')).toContainText('configuration file · pinned')
  await expect(cat.getByLabel('Auto-apply minimum confidence')).toHaveValue('0.90')
  await expect(page.getByRole('region', { name: 'alerts' }).getByLabel('Auto-apply minimum confidence')).toHaveCount(0)
  await shot(page, 'decisions-desktop')
  const row = page.getByTestId('consent-01JD3Y4C8V9M2Q7W5R6T0XZC01')
  await expect(row).toContainText('Sends: description, amount')
  await row.getByRole('button', { name: /Revoke/ }).click()
  const dlg = page.getByRole('alertdialog')
  await expect(dlg).toContainText('cannot be reinstated')
  await dlg.getByRole('button', { name: 'Revoke consent' }).click()
  await expect(page.getByTestId('consent-01JD3Y4C8V9M2Q7W5R6T0XZC01')).toContainText('Revoked')
})

test('at 390 px nothing scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stub(page)
  await page.goto('/settings/decisions')
  await expect(page.getByRole('heading', { level: 1, name: 'Decision settings' })).toBeVisible()
  await expect(page.getByTestId('consent-01JD3Y4C8V9M2Q7W5R6T0XZC01')).toBeVisible()
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, 'no horizontal scrolling').toBeLessThanOrEqual(client)
  await shot(page, 'decisions-mobile')
})

test('fallback routes are listed with the fields each sends and whether a consent covers it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await stub(page)
  await page.route('**/api/v1/decision-tasks/categorisation', (r) =>
    r.fulfill(
      body(
        taskSettings({
          fallback: ['openai:gpt-x'],
          effective_fields_by_route: [
            { route: 'openrouter:m-1', fields: ['description', 'amount'] },
            { route: 'openai:gpt-x', fields: ['description', 'amount', 'merchant_name'] },
          ],
        }),
      ),
    ),
  )
  await page.goto('/settings/decisions')
  const cat = page.getByRole('region', { name: 'categorisation' })
  const fallbacks = cat.getByTestId('fallback-check')
  await expect(fallbacks).toContainText('openai:gpt-x sends description, amount, merchant_name')
  // The consent covers the main route's fields for openrouter only, so the fallback's provider has none.
  await expect(fallbacks).toContainText('no active consent, so nothing is sent')
  await expect(cat.getByTestId('effective-fields')).toContainText('description, amount')
})

test('an unknown state is announced when the server reports no effective fields', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await stub(page)
  await page.route('**/api/v1/decision-tasks/categorisation', (r) =>
    r.fulfill(body(taskSettings({ effective_fields: undefined, effective_fields_by_route: undefined }))),
  )
  await page.goto('/settings/decisions')
  const cat = page.getByRole('region', { name: 'categorisation' })
  const summary = cat.getByTestId('send-summary')
  await expect(summary).toContainText('Fields sent: unknown')
  await expect(summary).toHaveAttribute('role', 'status')
  await expect(cat.getByTestId('effective-fields')).toHaveCount(0)
})

// 320 px with 200% text, both themes: the setting rows (name, value, source) stack and wrap instead of scrolling.
for (const theme of reflowThemes) {
  test('at 320 px with 200% text nothing scrolls sideways, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stub(page)
    await page.goto('/settings/decisions')
    await expect(page.getByRole('heading', { level: 1, name: 'Decision settings' })).toBeVisible()
    await expect(page.getByTestId('consent-01JD3Y4C8V9M2Q7W5R6T0XZC01')).toBeVisible()
    await expectNoSideways(page, 'decision settings')
  })
}
