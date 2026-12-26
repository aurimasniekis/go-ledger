import { boxesTogether } from './boxes'
import type { Page, Route } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectFocusRing } from './focus-ring'
import { expectNoSideways, reflowSetUp } from './reflow'
import { expectWholeWords, expectWordsInside } from './settings-screens'

// Bank connection UI end to end (B4): the real built UI in a real browser against a stateful fake of the bank
// connection API that behaves like the fake provider (internal/domain/banking/bankingtest): consent redirect with a
// single-use state, refresh, a withdrawn consent (reconnect required) and a bank outage (retryable). No live bank
// is involved, and no bank login exists anywhere in this test. The Go integration test TestBankConnectionJourney
// runs the same journey against the real handlers and store.

type Conn = Record<string, unknown>
const T0 = '2026-11-21T08:00:00Z'
const ID = '01JD3Y4C8V9M2Q7W5R6T0XZC01'
const USER = '01JD3Y4C8V9M2Q7W5R6T0XZBNA'

class FakeBank {
  conn: Conn | null = null
  pending = new Set<string>()
  outage = false
  revoked = false
  calls: string[] = []

  account(state: 'fresh' | 'reconnect_required' | 'failed', error: unknown = null) {
    return {
      id: '01JD3Y4C8V9M2Q7W5R6T0XZA01', name: 'Everyday', product: 'Current account', currency: 'EUR', identifier_hint: '0001', no_longer_reported: false, transactions_through: '2026-11-20',
      freshness: { state, stale: state !== 'fresh', last_success_at: T0, last_attempt_at: state === 'fresh' ? T0 : '2026-11-21T09:30:00Z', last_error: error, notice_code: null },
      balances: [{ type: 'booked', amount: { amount: '1250.40', currency: 'EUR' }, reference_date: '2026-11-20', obtained_at: T0 }],
    }
  }
  view(over: Conn = {}): Conn {
    return {
      id: ID, provider: 'fake', application: 'fake-app', mode: 'app', environment: 'sandbox', account_access: 'all', institution: { id: 'Fake Bank', name: 'Fake Bank', country: 'FI' },
      status: 'active', needs_reconnect: false, freshness: 'never_refreshed', consent_granted_at: T0, consent_valid_until: '2027-03-30T08:00:00Z', consent_expires_soon: false, last_error: null,
      accounts: [], last_refresh_run: null, refresh_running: false, schedule: null, as_of: T0, version: 2, created_at: T0, updated_at: T0, ...over,
    }
  }
}

test('when the pressed button leaves with its band, the bank name takes the focus and shows the ring', async ({ page }) => {
  const bank = new FakeBank()
  await fakeApi(page, bank)
  bank.conn = bank.view({
    freshness: 'failed', accounts: [bank.account('failed', { kind: 'retryable', code: 'TIMEOUT' })],
    last_refresh_run: { id: 'R', started_at: T0, finished_at: T0, outcome: 'failed', error: { kind: 'retryable', code: 'TIMEOUT' }, accounts_failed: 0, transactions_inserted: 0, transactions_rejected: 0 },
  })
  await page.goto('/connections')
  const card = page.getByRole('article', { name: 'Fake Bank' })
  await card.getByRole('button', { name: 'Try again' }).press('Enter')
  await expectFocusRing(page, card.getByRole('heading', { name: 'Fake Bank' }), 'bank-name-heading')
})

async function fakeApi(page: Page, bank: FakeBank) {
  const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
  const err = (route: Route, status: number, code: string, message: string) => json(route, { code, message, request_id: 'req_e2e' }, status)
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname.replace('/api/v1', '')
    const key = `${req.method()} ${path}`
    bank.calls.push(key)
    const grants = ['commitments:read', 'commitments:write', 'connections:read', 'connections:write']
    switch (key) {
      case 'GET /auth/session':
        return json(route, { user_id: USER, session: { id: 'S', current: true, created_at: T0, last_seen_at: T0, authenticated_at: T0, idle_expires_at: T0, expires_at: T0, user_agent: 'e2e', address: '192.0.2.1' }, csrf_token: 'csrf', recent_auth_until: T0, two_factor: { enabled: false, required: false, enrollment_required: false } })
      case 'GET /me':
        return json(route, { kind: 'user', user_id: USER, token_id: null, role: 'administrator', grants })
      case 'GET /bank-applications':
        return json(route, { items: [{ provider: 'fake', name: 'fake-app', mode: 'app', environment: 'sandbox', account_access: 'all', capabilities: { balance_types: ['booked'], pending_transactions: true, max_consent_validity_days: 180, max_history_days: 730, background_fetches_per_day: 4 } }] })
      case 'GET /bank-applications/fake-app/institutions':
        return json(route, { items: [{ id: 'Fake Bank', name: 'Fake Bank', country: 'FI', max_consent_validity_days: 180 }] })
      case 'GET /bank-connections':
        return json(route, { items: bank.conn ? [bank.conn] : [], next_cursor: null })
      case 'POST /bank-connections': {
        const state = 'state-' + bank.calls.length
        bank.pending.add(state)
        bank.conn = bank.view({ status: 'pending', consent_granted_at: null, consent_valid_until: null })
        return json(route, { connection: bank.conn, authorization_url: `https://bank.example/authorize?state=${state}` }, 201)
      }
      case 'POST /bank-connections/complete': {
        const body = req.postDataJSON() as { state: string; code?: string }
        if (!bank.pending.delete(body.state)) return err(route, 409, 'consent_not_found', 'no consent is waiting for this redirect')
        bank.revoked = false
        // A reconnect keeps what was fetched before (including the failed run); only the consent is new.
        bank.conn = bank.conn?.last_refresh_run ? { ...bank.conn, status: 'active', needs_reconnect: false, consent_granted_at: '2026-11-21T10:00:00Z', last_error: null } : bank.view()
        return json(route, bank.conn)
      }
      case `POST /bank-connections/${ID}/refresh`: {
        if (bank.revoked) {
          bank.conn = bank.view({
            status: 'reconnect_required', needs_reconnect: true, freshness: 'reconnect_required', last_error: { kind: 'reconnect_required', code: 'EXPIRED_SESSION' },
            accounts: [bank.account('reconnect_required', { kind: 'reconnect_required', code: 'EXPIRED_SESSION' })],
            last_refresh_run: { id: 'R', started_at: T0, finished_at: T0, outcome: 'failed', error: { kind: 'reconnect_required', code: 'EXPIRED_SESSION' }, accounts_failed: 0, transactions_inserted: 0, transactions_rejected: 0 },
          })
        } else if (bank.outage) {
          bank.conn = bank.view({
            freshness: 'failed', accounts: [bank.account('failed', { kind: 'retryable', code: 'TIMEOUT' })],
            last_refresh_run: { id: 'R', started_at: T0, finished_at: T0, outcome: 'failed', error: { kind: 'retryable', code: 'TIMEOUT' }, accounts_failed: 0, transactions_inserted: 0, transactions_rejected: 0 },
          })
        } else {
          bank.conn = bank.view({
            freshness: 'fresh', accounts: [bank.account('fresh')],
            last_refresh_run: { id: 'R', started_at: T0, finished_at: T0, outcome: 'succeeded', error: null, accounts_failed: 0, transactions_inserted: 3, transactions_rejected: 0 },
          })
        }
        return json(route, bank.conn)
      }
      case `POST /bank-connections/${ID}/reconnect`: {
        const state = 'state-' + bank.calls.length
        bank.pending.add(state)
        return json(route, { connection: bank.conn, authorization_url: `https://bank.example/authorize?state=${state}` })
      }
    }
    return err(route, 404, 'not_found', 'no fake for ' + key)
  })
  // The bank's own page: approving sends the browser back to Ledger's callback with a code. Ledger shows no bank login form.
  await page.route('https://bank.example/**', (route) => {
    const state = new URL(route.request().url()).searchParams.get('state')
    return route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>Fake bank</title><h1>Fake bank</h1><a id="approve" href="http://127.0.0.1:18080/connections/callback?state=${state}&code=fake-code">Approve access</a>`,
    })
  })
}

test('connect, consent redirect, refresh; then a withdrawn consent and an outage look and act differently', async ({ page }) => {
  const bank = new FakeBank()
  await fakeApi(page, bank)

  // Connect: choose the bank in a dialog, by keyboard, and be sent to the bank.
  await page.goto('/connections')
  await expect(page.getByRole('heading', { name: 'No bank connected yet' })).toBeVisible()
  await page.getByRole('button', { name: 'Connect a bank' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Connect a bank' })
  await expect(dialog.getByText('Ledger never asks for or sees your bank login')).toBeVisible()
  await dialog.getByLabel('Country of the bank').selectOption('FI')
  await dialog.getByRole('button', { name: 'Find banks' }).click()
  await dialog.getByRole('radio', { name: /^Fake Bank/ }).check()
  await dialog.getByRole('button', { name: 'Continue to your bank' }).click()

  // At the bank, approve: back on the callback page, which finishes once and cleans the address.
  await expect(page.getByRole('heading', { name: 'Fake bank' })).toBeVisible()
  await page.getByRole('link', { name: 'Approve access' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Fake Bank is connected' })).toBeVisible()
  await expect(page).toHaveURL(/\/connections\/callback$/)
  expect(page.url()).not.toContain('fake-code')
  expect(bank.calls.filter((c) => c === 'POST /bank-connections/complete')).toHaveLength(1)

  // The first fetch shows accounts, balances and both times.
  await page.getByRole('button', { name: 'Fetch accounts' }).click()
  await expect(page.getByText('1 account was fetched.')).toBeVisible()
  await page.getByRole('link', { name: 'Go to bank connections' }).first().click()
  const card = page.getByRole('article', { name: 'Fake Bank' })
  await expect(page.getByRole('heading', { name: 'Your bank data is current' })).toBeVisible()
  await card.getByText(/^1 account/).click()
  await expect(card.locator('[data-amount="visual"]', { hasText: /1\s250\.40\s+EUR/ })).toBeVisible()
  await expect(card.getByText('Fresh', { exact: true })).toBeVisible()
  await expect(card.getByRole('term').filter({ hasText: /^Fetched$/ })).toBeVisible()

  // A bank outage is a temporary problem: retry, never reconnect.
  bank.outage = true
  await card.getByRole('button', { name: 'Refresh Fake Bank' }).click()
  await expect(card.getByText('Refresh failed').first()).toBeVisible()
  await expect(card.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(card.getByRole('button', { name: /Reconnect/ })).toHaveCount(0)
  await expect(card.locator('[data-amount="visual"]', { hasText: /1\s250\.40\s+EUR/ })).toBeVisible()

  // The consent is withdrawn at the bank: reconnect, never retry.
  bank.outage = false
  bank.revoked = true
  await card.getByRole('button', { name: 'Try again' }).click()
  await expect(card.getByText('Reconnect needed').first()).toBeVisible()
  await expect(card.getByRole('button', { name: 'Reconnect bank' })).toBeVisible()
  await expect(card.getByRole('button', { name: /Try again|Refresh/ })).toHaveCount(0)
  await expect(card.getByText('Trying again will not help')).toBeVisible()
  await expect(card.locator('[data-amount="visual"]', { hasText: /1\s250\.40\s+EUR/ })).toBeVisible()

  // Reconnect: back through the bank, and the connection is usable again.
  await card.getByRole('button', { name: 'Reconnect bank' }).click()
  await page.getByRole('link', { name: 'Approve access' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Access to Fake Bank is renewed' })).toBeVisible()

  // Back on the card: connected, last refresh time shown, a Refresh action, and no claim of fresh data yet.
  await page.getByRole('link', { name: 'Go to bank connections' }).first().click()
  await expect(card.getByText('Not fetched since renewal')).toBeVisible()
  await expect(card.getByText('Reconnect needed')).toHaveCount(0)
  await expect(card.getByText('Access is renewed, but nothing was fetched since')).toBeVisible()
  await expect(card.getByText('Fresh', { exact: true })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Refresh now' })).toBeVisible()
  await expect(card.getByRole('button', { name: /Reconnect/ })).toHaveCount(0)
  await card.getByRole('button', { name: 'Refresh now' }).click()
  await expect(card.getByText('Fresh', { exact: true })).toBeVisible()
  await expect(card.getByText('Not fetched since renewal')).toHaveCount(0)
})

test('the connections page fits a 320 px screen without sideways scrolling', async ({ page }) => {
  const bank = new FakeBank()
  bank.conn = bank.view({ freshness: 'fresh', accounts: [bank.account('fresh')], last_refresh_run: { id: 'R', started_at: T0, finished_at: T0, outcome: 'succeeded', error: null, accounts_failed: 0, transactions_inserted: 0, transactions_rejected: 0 } })
  await fakeApi(page, bank)
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/connections')
  await page.getByRole('article', { name: 'Fake Bank' }).getByText(/^1 account/).click()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
})

test('on a phone the message about a missing bank is in view, however long the list of banks is', async ({ page }) => {
  await fakeApi(page, new FakeBank())
  const items = Array.from({ length: 240 }, (_, i) => ({ id: 'Bank ' + i, name: 'Bank ' + i, country: 'FI', max_consent_validity_days: 180 }))
  await page.route('**/api/v1/bank-applications/fake-app/institutions*', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items }) }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/connections')
  await page.getByRole('button', { name: 'Connect a bank' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Connect a bank' })
  await dialog.getByLabel('Country of the bank').selectOption('FI')
  await dialog.getByRole('button', { name: 'Find banks' }).click()
  await dialog.getByRole('button', { name: 'Continue to your bank' }).click()
  await expect(dialog.getByLabel('Find your bank')).toBeFocused()
  const [message, bar] = await boxesTogether(page, dialog.getByText('Choose a bank.'), dialog.getByRole('button', { name: 'Continue to your bank' }))
  expect(message.y, 'below the top of the screen').toBeGreaterThan(0)
  expect(message.y + message.height, 'above the button bar').toBeLessThan(bar.y)
})

test('on a phone a reconnect that failed says so between the button and the facts', async ({ page }) => {
  const bank = new FakeBank()
  bank.conn = bank.view({ status: 'reconnect_required', needs_reconnect: true, freshness: 'reconnect_required', last_error: { kind: 'reconnect_required', code: 'EXPIRED_SESSION' }, accounts: [bank.account('reconnect_required')] })
  await fakeApi(page, bank)
  await page.route(`**/api/v1/bank-connections/${ID}/reconnect`, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'bank_unavailable', message: 'the provider is not available right now (ASPSP_ERROR); try again later', request_id: 'r' }) }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/connections')
  const card = page.getByRole('article', { name: 'Fake Bank' })
  await card.getByRole('button', { name: 'Reconnect bank' }).click()
  const [message, button, date] = await boxesTogether(page, card.getByText('Your bank could not be opened'), card.getByRole('button', { name: 'Reconnect bank' }), card.getByRole('term').filter({ hasText: /^Bank date$/ }).first())
  expect(message.y).toBeGreaterThan(button.y)
  expect(message.y + message.height).toBeLessThan(date.y)
})

test('on a phone the error of a reconnect opens above the tab bar, with an icon that stops growing with the text', async ({ page }) => {
  const bank = new FakeBank()
  bank.conn = bank.view({ status: 'reconnect_required', needs_reconnect: true, freshness: 'reconnect_required', last_error: { kind: 'reconnect_required', code: 'EXPIRED_SESSION' }, accounts: [bank.account('reconnect_required')] })
  await fakeApi(page, bank)
  await page.route(`**/api/v1/bank-connections/${ID}/reconnect`, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'bank_unavailable', message: 'the provider is not available right now (ASPSP_ERROR); try again later', request_id: 'r' }) }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/connections')
  const button = page.getByRole('article', { name: 'Fake Bank' }).getByRole('button', { name: 'Reconnect bank' })
  // A screen that ends just under the button, so the message opens where the tab bar is.
  const at = (await button.boundingBox())!
  await page.setViewportSize({ width: 390, height: Math.round(at.y + at.height) + 90 })
  await button.click()
  const alert = page.getByRole('alert').filter({ hasText: 'Your bank could not be opened' })
  await expect(alert).toBeFocused()
  // Whole and on top: its last line is the alert itself, not the fixed tab bar over it.
  const clear = () => alert.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 2))
  })
  expect(await clear()).toBe(true)

  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  const icon = (await alert.locator('svg').boundingBox())!
  expect(icon.width).toBeLessThanOrEqual(0.06 * 390 + 0.5)
})

test('long bank and account names stay inside their card at 320 px with 200 % text, however long the word', async ({ page }) => {
  const bank = new FakeBank()
  const name = 'Genossenschaftsbank Musterstadt'
  const older = { ...bank.account('fresh'), id: '01JD3Y4C8V9M2Q7W5R6T0XZA02', name: 'Gemeinschaftskonto', freshness: { ...bank.account('fresh').freshness, last_success_at: '2026-11-21T07:00:00Z' } }
  bank.conn = bank.view({ freshness: 'fresh', institution: { id: name, name, country: 'DE' }, accounts: [bank.account('fresh'), older], consent_valid_until: '2026-11-26T08:00:00Z', consent_expires_soon: true })
  await fakeApi(page, bank)
  await reflowSetUp(page, 'light')
  await page.goto('/connections')
  await page.getByRole('article', { name }).getByText(/^2 accounts/).click()
  await expect(page.getByRole('link', { name: /Gemeinschaftskonto/ })).toBeVisible()
  await expectNoSideways(page, 'long names')
  await expectWordsInside(page, 'long names')
})

test('at 320 px with 200 % text no ordinary word of the page breaks', async ({ page }) => {
  const bank = new FakeBank()
  bank.conn = bank.view({ freshness: 'fresh', accounts: [bank.account('fresh')], consent_valid_until: '2026-11-26T08:00:00Z', consent_expires_soon: true })
  await fakeApi(page, bank)
  await page.clock.setFixedTime(new Date(T0)) // access ends in 5 days
  await reflowSetUp(page, 'light')
  await page.goto('/connections')
  await page.getByRole('article', { name: 'Fake Bank' }).getByText(/^1 account/).click()
  await expectWholeWords(page, 'bank connections')
  await expectWordsInside(page, 'bank connections')
  // "Access ends <date>, in 5 days": the comma stays with the date, and the date inside its band.
  const at = await page.getByRole('note').filter({ hasText: 'Access ends' }).evaluate((band) => {
    const walker = document.createTreeWalker(band, NodeFilter.SHOW_TEXT)
    const chars: { c: string; r: DOMRect }[] = []
    for (let n = walker.nextNode(); n; n = walker.nextNode())
      for (let i = 0; i < n.textContent!.length; i++) {
        const range = document.createRange()
        range.setStart(n, i)
        range.setEnd(n, i + 1)
        chars.push({ c: n.textContent![i]!, r: range.getBoundingClientRect() })
      }
    const comma = chars.findIndex((x, i) => x.c === ',' && /\d/.test(chars[i - 1]?.c ?? ''))
    return { comma: chars[comma]!.r.top - chars[comma - 1]!.r.top, over: Math.max(...chars.map((x) => x.r.right)) - band.getBoundingClientRect().right }
  })
  expect(at.comma, 'the comma is on the line of its date').toBeCloseTo(0, 0)
  expect(at.over, 'the text ends inside the band').toBeLessThanOrEqual(0)
})

test('someone who can only read sees that a bank needs reconnecting, whole at 320 px with 200 % text', async ({ page }) => {
  const bank = new FakeBank()
  bank.conn = bank.view({ status: 'reconnect_required', needs_reconnect: true, freshness: 'reconnect_required', last_error: { kind: 'reconnect_required', code: 'EXPIRED_SESSION' }, accounts: [bank.account('reconnect_required')] })
  await fakeApi(page, bank)
  await page.route('**/api/v1/me', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ kind: 'user', user_id: USER, token_id: null, role: 'viewer', grants: ['connections:read'] }) }))
  await reflowSetUp(page, 'light')
  await page.goto('/connections')
  await expect(page.getByRole('heading', { name: '1 bank needs reconnecting' })).toBeVisible()
  await expectWholeWords(page, 'read only')
  await expectWordsInside(page, 'read only')
})
