import type { Page, Route } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'

// The /accounts and /transactions screens against the real embedded UI with the API stubbed in the browser (fake data, no database,
// no bank): states, redaction, a keyboard-only journey, axe, and reflow at 320 CSS px and at 200% zoom (WCAG 1.4.10).
const now = '2026-11-21T10:00:00Z'
const ACC1 = '01JD3Y4C8V9M2Q7W5R6T0XZA01'
const ACC2 = '01JD3Y4C8V9M2Q7W5R6T0XZA02'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']

const fresh = { state: 'fresh', stale: false, last_success_at: now, last_attempt_at: now, last_error: null, notice_code: null }
const account = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: 'Main account with a rather long product name', product: 'Current account', currency: 'EUR', identifier_hint: '4321', no_longer_reported: false, transactions_through: '2026-11-20',
  freshness: fresh, balances: [{ type: 'booked', amount: eur('1124.19'), reference_date: '2026-11-20', obtained_at: now }, { type: 'available', amount: eur('1000.00'), reference_date: null, obtained_at: now }],
  connection_id: 'conn-1', provider: 'enable_banking', connection_status: 'active', institution: { id: 'i1', name: 'Example Bank', country: 'FI' }, first_seen_at: now, last_seen_at: now, as_of: now,
  ...over,
})
const tx = (id: string, over: Record<string, unknown> = {}) => ({
  source: 'bank', id, account_id: ACC1, connection_id: 'conn-1', booking_status: 'booked', provider_status: 'BOOK', amount: eur('-1250.50'), instructed_amount: null,
  date: '2026-11-18', booking_date: '2026-11-18', value_date: null, transaction_date: null,
  description: 'SERVER HOSTING INVOICE 2026-11 WITH A LONG REFERENCE NUMBER 0000111122223333', counterparty: 'Hosting Provider Ltd', bank_text_redacted: false, countable: true, superseded_by: null,
  provenance: { provider: 'enable_banking', connection_id: 'conn-1', account_id: ACC1, key_kind: 'entry_reference', entry_reference: 'ref-' + id, provider_transaction_id: null, imported_at: now },
  freshness: { state: 'fresh', stale: false, account_last_success_at: now, last_seen_at: now, reported: true, no_longer_reported_at: null },
  match_state: 'unmatched', matches: [], matches_redacted: false,
  links: { self: '/api/v1/transactions/' + id, payment_matches: '', merchant: '' },
  ...over,
})

interface Opts { grants?: string[]; accounts?: unknown[]; txs?: unknown[]; txStatus?: number }
async function stub(page: Page, o: Opts = {}) {
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  const txs = o.txs ?? [
    tx('t1'),
    tx('t2', { booking_status: 'pending', provider_status: 'PDNG', amount: eur('-3.20'), match_state: 'suggested', description: 'COFFEE', counterparty: 'Cafe' }),
    tx('t3', { freshness: { state: 'fresh', stale: false, account_last_success_at: now, last_seen_at: now, reported: false, no_longer_reported_at: now }, match_state: 'confirmed', description: 'GONE', counterparty: null }),
  ]
  const requests: string[] = []
  await page.route('**/api/v1/auth/session', (r) =>
    json(r, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } }))
  await page.route('**/api/v1/me', (r) => json(r, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: o.grants ?? ['connections:read', 'banking:read', 'commitments:read', 'merchants:read'] }))
  await page.route(/\/api\/v1\/bank-accounts(\?.*)?$/, (r) => json(r, { items: o.accounts ?? [account(ACC1), account(ACC2, { name: 'Savings', balances: [{ type: 'booked', amount: { amount: '5000.00', currency: 'USD' }, reference_date: null, obtained_at: now }] })], next_cursor: null }))
  await page.route(/\/api\/v1\/bank-accounts\/[^/]+$/, (r) => json(r, account(ACC1)))
  // The Accounts screen's other cards (S4): banks, the counting settings and the totals.
  await page.route('**/api/v1/bank-connections*', (r) => json(r, { items: [], next_cursor: null }))
  await page.route('**/api/v1/bank-account-purposes', (r) => json(r, { items: [] }))
  await page.route('**/api/v1/outlook*', (r) => json(r, { as_of: '2026-11-21', notice: '', slice: null, window: { from: null, through: '2026-11', truncated: false, not_recorded_count: 0 }, currencies: [], balances: { shown: true, note: '', stale_after_seconds: null }, accounts: [], converted: null, planned_outflows: { included: false, note: '' }, freshness: { computed_at: now, occurrences_changed_at: null } }))
  await page.route(/\/api\/v1\/bank-accounts\/[^/]+\/balances/, (r) => json(r, { items: [{ id: 's1', account_id: ACC1, type: 'booked', provider_type: 'CLBD', amount: eur('1124.19'), reference_date: '2026-11-20', obtained_at: now }], next_cursor: null }))
  await page.route(/\/api\/v1\/transactions(\?.*)?$/, (r) => {
    requests.push(new URL(r.request().url()).search)
    if (o.txStatus) return json(r, { code: 'internal', message: 'database is locked', request_id: 'r1' }, o.txStatus)
    const cursor = new URL(r.request().url()).searchParams.get('cursor')
    return json(r, cursor ? { items: [tx('t4', { description: 'SECOND PAGE', counterparty: 'Later Ltd' })], next_cursor: null } : { items: txs, next_cursor: o.txs ? null : 'c1' })
  })
  await page.route(/\/api\/v1\/transactions\/t1$/, (r) => json(r, tx('t1')))
  return requests
}

const noOverflow = async (page: Page) => {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  const wide = scroll <= client ? '' : await page.evaluate((w) => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > w).map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 50) + ' right=' + Math.round(e.getBoundingClientRect().right)).slice(0, 8).join('; '), client)
  const inner = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 40) + ' sw=' + e.scrollWidth + ' cw=' + e.clientWidth).slice(0, 30).join('; '))
  expect(scroll, 'no horizontal scrolling, scroll=' + scroll + ' client=' + client + ' inner: ' + inner + (wide ? ' (' + wide + ')' : '')).toBeLessThanOrEqual(client)
}
async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(results.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')), label + ': axe violations').toEqual([])
}

test('accounts: each account with its bank, balance and freshness, a link to its page with the balance history, no axe violations', async ({ page }) => {
  await stub(page)
  await page.goto('/accounts')
  const row = page.getByTestId('account-row').filter({ hasText: 'Main account' })
  await expect(row).toContainText('Example Bank')
  await expect(row.locator('[data-amount="visual"]').first()).toHaveText(/1.124\.19.EUR/)
  await expect(page.getByText(/not money that is safe to spend/).first()).toBeVisible()
  await axe(page, 'accounts')
  await row.getByRole('link', { name: /Main account/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: /Main account/ })).toBeVisible()
  await page.getByRole('button', { name: 'Table' }).click()
  await expect(page.getByRole('table', { name: /Booked balances/ })).toBeVisible()
  await axe(page, 'account detail')
})

test('a stale and a disconnected account are named on the accounts screen and above the transactions', async ({ page }) => {
  const f = (state: string) => ({ ...fresh, state, stale: state === 'stale', last_success_at: '2026-11-01T08:00:00Z' })
  await stub(page, { accounts: [account(ACC1, { freshness: f('stale') }), account(ACC2, { name: 'Savings', freshness: f('disconnected'), connection_status: 'disconnected' })] })
  await page.goto('/accounts')
  await expect(page.getByTestId('account-row').filter({ hasText: 'Main account' })).toContainText('Stale')
  await expect(page.getByTestId('account-row').filter({ hasText: 'Savings' })).toContainText('Disconnected')
  await axe(page, 'stale accounts')
  await page.goto('/transactions')
  const summary = page.getByTestId('freshness-summary')
  await expect(summary).toContainText('2026-11-01 08:00 UTC')
  await expect(page.getByRole('table', { name: /Bank transactions/ })).toBeVisible()
  await axe(page, 'transactions with a stale account')
})

test('transactions: keyboard-only journey through the filters, load more and a detail page, with axe', async ({ page }) => {
  const requests = await stub(page)
  await page.goto('/transactions')
  const table = page.getByRole('table', { name: /Bank transactions/ })
  await expect(table.getByRole('row')).toHaveCount(4)
  await expect(table).toContainText('Pending')
  await expect(table).toContainText('No longer reported')
  await expect(table).toContainText('Match suggested, not confirmed')
  await axe(page, 'transactions')
  // Filters: focus the Booking select and choose with the keyboard.
  const booking = page.getByLabel('Booking')
  await booking.focus()
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => requests.at(-1)).toContain('status=booked')
  await expect(page).toHaveURL(/status=booked/)
  await page.getByLabel('From date').fill('2026-11-01')
  await expect.poll(() => requests.at(-1)).toContain('date%5Bgte%5D=2026-11-01')
  // Load more is a button reached by Tab and pressed with Enter.
  const more = page.getByRole('button', { name: 'Load more transactions' })
  await more.focus()
  await expect(more).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(table).toContainText('SECOND PAGE')
  // Focus is not lost: it lands on the first new row's link (the button is gone with the last page).
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('tr')?.getAttribute('data-transaction-id'))).toBe('t4')
  await axe(page, 'transactions, second page')
  // The detail link is a real link: Enter opens it.
  await page.getByRole('link', { name: /Details of Hosting Provider Ltd/ }).first().focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: 'Transaction of 2026-11-18' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Transactions' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('region', { name: 'Where it came from' })).toContainText('enable_banking')
  await axe(page, 'transaction detail')
})

test('without banking:read and commitments:read the bank text and match decisions say they are hidden', async ({ page }) => {
  await stub(page, { grants: ['connections:read'], txs: [tx('t1', { description: null, counterparty: null, bank_text_redacted: true, match_state: null, matches: null, matches_redacted: true })] })
  await page.goto('/transactions')
  const row = page.getByRole('table', { name: /Bank transactions/ }).getByRole('row').nth(1)
  await expect(row).toContainText('Hidden: needs banking:read')
  await expect(row).toContainText('Hidden: needs commitments:read')
  await expect(page.getByLabel('Match state')).toHaveCount(0)
  await axe(page, 'redacted transactions')
})

test('a failed load and an empty list are visible states', async ({ page }) => {
  await stub(page, { txStatus: 400 })
  await page.goto('/transactions')
  await expect(page.getByText(/Could not load transactions: database is locked/)).toBeVisible()
  await axe(page, 'failed transactions')
  const empty = await page.context().newPage()
  await stub(empty, { txs: [] })
  await empty.goto('/transactions')
  await expect(empty.getByRole('heading', { name: 'No transactions imported yet' })).toBeVisible()
  await axe(empty, 'empty transactions')
})

const sizes = [
  { name: '320 CSS px wide', viewport: { width: 320, height: 640 }, textScale: false },
  { name: '200% page zoom (640 CSS px)', viewport: { width: 640, height: 360 }, textScale: false },
  { name: '320 CSS px wide with 200% text size', viewport: { width: 320, height: 640 }, textScale: true },
]
for (const s of sizes) {
  test.describe('transactions and accounts at ' + s.name, () => {
    test.use({ viewport: s.viewport })
    test('rows stack, filters wrap and nothing scrolls sideways or leaves the viewport', async ({ page }) => {
      await stub(page)
      await page.goto('/transactions')
      if (s.textScale) await page.addStyleTag({ content: 'html { font-size: 200% }' })
      await expect(page.getByRole('table', { name: /Bank transactions/ }).getByRole('row')).toHaveCount(4)
      await noOverflow(page)
      await axe(page, 'transactions at ' + s.name)
      for (const b of await page.getByRole('main').getByRole('button').all()) {
        const box = await b.boundingBox()
        if (!box) continue
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(s.viewport.width)
      }
      await page.goto('/accounts')
      if (s.textScale) await page.addStyleTag({ content: 'html { font-size: 200% }' })
      await expect(page.getByTestId('account-row').first()).toBeVisible()
      await noOverflow(page)
      await axe(page, 'accounts at ' + s.name)
    })
  })
}
