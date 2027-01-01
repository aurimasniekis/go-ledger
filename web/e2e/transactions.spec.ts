import { boxesTogether } from './boxes'
import type { Locator, Page, Route } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'
import { presented } from './presented'
import { expectFocusClearOfTabBar, expectPageStays, expectPopoverInReach, inPopoverView, reflowSetUp, tabBarModes } from './reflow'

// Accounts and Transactions (spec v2 6.3, slice S5) against the real embedded UI with the API stubbed in the browser,
// using the invented data of the v2 renders (transactions-*): two banks, a day-to-day account in GBP, savings, a card, a
// pending card payment, a suggested match for the hosting invoice, an own transfer between two accounts and a confirmed
// rent payment. It checks the S5 done-when in a browser: the DetailPanel with the bank facts above your changes, ↑/↓
// and Enter, aria-sort, filters and order in the address, the own-transfer mark with Saving…, Toast, Undo and the
// server's confirmation, the phone feed (50 rows under 5 400 px, pills that never shrink) and the phone page, plus axe
// and no sideways scrolling at 320 px. TX_SHOTS_DIR, when set, receives the captures for the side-by-side.
const now = '2026-11-18T07:42:00Z'
const fetched = '2026-11-17T13:42:00Z'
const northFetched = '2026-11-15T07:42:00Z'
type M = { amount: string; currency: string }
const eur = (amount: string): M => ({ amount, currency: 'EUR' })
const gbp = (amount: string): M => ({ amount, currency: 'GBP' })
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']
const freshness = (at: string, state = 'fresh') => ({ state, stale: state === 'stale', last_success_at: at, last_attempt_at: at, last_error: null, notice_code: null })
const exampleBank = { id: 'i1', name: 'Example Bank', country: 'FI' }
const northBank = { id: 'i2', name: 'North Bank', country: 'GB' }
const acct = (id: string, name: string, hint: string, amount: M, over: Record<string, unknown> = {}) => ({
  id, name, product: 'Current account', currency: amount.currency, identifier_hint: hint, provider_account_type: 'CACC', purpose: 'day_to_day', purpose_source: 'provider',
  default_purpose: 'day_to_day', purpose_version: null, no_longer_reported: false, transactions_through: '2026-11-17', freshness: freshness(fetched),
  balances: [{ type: 'booked', amount, reference_date: '2026-11-17', obtained_at: fetched }],
  connection_id: 'k1', provider: 'enable_banking', connection_status: 'active', institution: exampleBank, first_seen_at: '2026-08-20T09:00:00Z', last_seen_at: fetched, as_of: now,
  ...over,
})
const savings = { product: 'Savings account', provider_account_type: 'SVGS', purpose: 'savings', default_purpose: 'savings' }
const accountsData = () => [
  acct('01JD3Y4C8V9M2Q7W5R6T0XZA01', 'Everyday account', '4821', eur('2431.18')),
  acct('01JD3Y4C8V9M2Q7W5R6T0XZA02', 'Bills account', '7310', eur('864.20')),
  acct('01JD3Y4C8V9M2Q7W5R6T0XZA03', 'UK current account', '2206', gbp('1284.90'), { connection_id: 'k2', institution: northBank, freshness: freshness(northFetched, 'stale'), transactions_through: '2026-11-14' }),
  acct('01JD3Y4C8V9M2Q7W5R6T0XZA04', 'Rainy-day savings', '0094', eur('12650.00'), savings),
  acct('01JD3Y4C8V9M2Q7W5R6T0XZA06', 'Emergency fund', '0388', eur('5000.00'), { ...savings, purpose: 'emergency_fund', purpose_source: 'user', purpose_version: 2 }),
  acct('01JD3Y4C8V9M2Q7W5R6T0XZA07', 'Example card', '1145', eur('-412.37'), { product: 'Credit card', provider_account_type: 'CARD', purpose: 'credit_card', default_purpose: 'credit_card' }),
]
const [EVERYDAY, BILLS, UK, RAINY, , CARD] = accountsData().map((a) => a.id)
const tx = (id: string, date: string, account: string, counterparty: string, description: string, amount: M, over: Record<string, unknown> = {}) => ({
  source: 'bank', id, account_id: account, connection_id: account === UK ? 'k2' : 'k1', booking_status: 'booked', provider_status: 'BOOK', amount, instructed_amount: null,
  date, booking_date: date, value_date: date, transaction_date: null, description, counterparty, bank_text_redacted: false, countable: true, superseded_by: null,
  provenance: { provider: 'enable_banking', connection_id: 'k1', account_id: account, key_kind: 'entry_reference', entry_reference: 'ref-' + id, provider_transaction_id: null, imported_at: fetched },
  freshness: { state: account === UK ? 'stale' : 'fresh', stale: account === UK, account_last_success_at: fetched, last_seen_at: fetched, reported: true, no_longer_reported_at: null },
  match_state: 'unmatched', matches: [], matches_redacted: false,
  transfer_mark: null as null | { mark: string; version: number; by: unknown; decided_at: string }, possible_own_transfer: false, category: null as null | { id: string; name: string }, category_redacted: false,
  links: { self: '/api/v1/transactions/' + id, payment_matches: '', merchant: '' },
  ...over,
})
const mark = (m: string, version = 1) => ({ mark: m, version, by: { kind: 'user', user_id: 'u1', via: 'session' }, decided_at: fetched })
const cat = (name: string) => ({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC' + name.slice(0, 2).toUpperCase().replace(/[^0-9A-HJKMNP-TV-Z]/g, '0'), name })
// The rows of the v2 render, newest first.
const renderRows = () => [
  tx('t01', '2026-11-18', CARD!, 'Corner Grocer', 'CARD 9917 CORNER GROCER', eur('-23.40'), { booking_status: 'pending', provider_status: 'PDNG', booking_date: null, countable: false }),
  tx('t02', '2026-11-17', BILLS!, 'Hosting Provider Ltd', 'HOSTING INVOICE 11/2026', eur('-20.00'), { category: cat('Software'), match_state: 'suggested', matches: [{ id: 'm1', occurrence_id: 'o1', state: 'suggested', amount: eur('20.00'), commitment_id: 'c1', commitment_name: 'Server hosting', due_date: '2026-11-12' }] }),
  tx('t03', '2026-11-17', EVERYDAY!, 'Rainy-day savings', 'OWN TRANSFER', eur('-250.00'), { transfer_mark: mark('own_transfer'), category: cat('Transfer') }),
  tx('t04', '2026-11-17', RAINY!, 'Everyday account', 'OWN TRANSFER', eur('250.00'), { transfer_mark: mark('own_transfer'), category: cat('Transfer') }),
  tx('t05', '2026-11-16', EVERYDAY!, 'Emergency fund', 'STANDING ORDER 0388', eur('-100.00'), { possible_own_transfer: true, category: cat('Transfer') }),
  tx('t06', '2026-11-15', EVERYDAY!, 'Acme Payroll', 'SALARY NOVEMBER', eur('3412.00'), { category: cat('Income') }),
  tx('t07', '2026-11-14', UK!, 'Coffee Roasters', 'CONTACTLESS COFFEE ROASTERS', gbp('-8.40'), { category: cat('Eating out') }),
  tx('t08', '2026-11-12', CARD!, 'Market Street Pharmacy', 'CARD 9917 MKT ST PHARMACY', eur('-16.85'), { category: cat('Health') }),
  tx('t09', '2026-11-10', CARD!, 'Bakery on Fifth', 'CARD 9917 BAKERY 5TH', eur('-6.20')),
  tx('t10', '2026-11-08', EVERYDAY!, 'Mobile Co', 'MOBILE CO 11/26', eur('-19.99')),
  tx('t11', '2026-11-05', UK!, 'Paper & Co', 'PAPER AND CO LONDON', gbp('-110.00')),
  tx('t12', '2026-11-04', CARD!, 'Fuel Station', 'CARD 9917 FUEL STN 22', eur('-54.10')),
  tx('t13', '2026-11-03', BILLS!, 'Riverside Lettings', 'RENT NOVEMBER', eur('-950.00'), { category: cat('Housing'), match_state: 'confirmed', matches: [{ id: 'm2', occurrence_id: 'o2', state: 'confirmed', amount: eur('950.00'), commitment_id: 'c2', commitment_name: 'Rent', due_date: '2026-11-01' }] }),
  tx('t14', '2026-11-02', EVERYDAY!, 'City Water', 'DIRECT DEBIT CITY WATER', eur('-42.75')),
]
// Fifty rows over the month for the phone height check.
const fifty = () => Array.from({ length: 50 }, (_, i) => {
  const r = renderRows()[i % 14]!
  const day = String(18 - Math.floor(i / 3)).padStart(2, '0')
  return { ...r, id: 'f' + String(i).padStart(2, '0'), date: '2026-11-' + day, booking_date: '2026-11-' + day }
})
const grantsAll = ['audit:read', 'commitments:read', 'commitments:write', 'connections:read', 'connections:write', 'banking:read', 'settings:read', 'users:read', 'tokens:read', 'merchants:read', 'organisation:read', 'organisation:write', 'rules:read', 'rates:read', 'decisions:read']
const suggestion = { id: 'm1', occurrence_id: 'o1', transaction_id: 't02', amount: eur('20.00'), origin: 'auto_rule', state: 'suggested', counts_as_evidence: false, needs_review: false, bank_text_redacted: false,
  created_by: { kind: 'system', user_id: null, via: 'system' }, decided_by: null, decided_at: null,
  reason: 'automatic match not confirmed: date_outside_window (5 days from the due date; at most 3); description similarity 72/100 (a hint only)', transaction: null, history: [], version: 1, created_at: fetched, updated_at: fetched }

interface Opts { grants?: string[]; txs?: unknown[]; txStatus?: number; markDelay?: number; next?: boolean; pageSize?: number; pageFails?: () => boolean }
async function stub(page: Page, o: Opts = {}) {
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  const state = { marks: new Map<string, { mark: string; version: number }>(), txs: (o.txs ?? renderRows()) as ReturnType<typeof tx>[] }
  // The cash flow's pairing suggestion, as the server computes it for an unmarked row: a mark hides it, removing the mark brings it back.
  const possible = new Map(state.txs.map((t) => [t.id, t.possible_own_transfer]))
  const requests: string[] = []
  const writes: { method: string; url: string; body: unknown; ifMatch?: string }[] = []
  await page.clock.setFixedTime(new Date(now))
  await page.route('**/api/v1/auth/session', (r) =>
    json(r, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } }))
  await page.route('**/api/v1/me', (r) => json(r, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: o.grants ?? grantsAll, username: 'alice', display_name: 'Alice Lindqvist', reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-18' } }))
  await page.route('**/api/v1/attention', (r) => json(r, { as_of: '2026-11-18', matches: { suggested: 4, needs_review: 0, to_review: 4 }, suggestions_pending: 0, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null }))
  await page.route(/\/api\/v1\/bank-accounts(\?.*)?$/, (r) => json(r, { items: accountsData(), next_cursor: null }))
  // Two banks, North Bank stale (as in the render): the shell's pill says "1 of 2 banks stale".
  const conn = (id: string, institution: typeof exampleBank, fresh: string, at: string) => ({
    id, provider: 'enable_banking', application: 'app', mode: 'app', environment: 'production', account_access: 'all', institution, status: 'active', needs_reconnect: false, freshness: fresh,
    consent_granted_at: '2026-09-03T10:00:00Z', consent_valid_until: '2027-03-01T10:00:00Z', consent_expires_soon: false, last_error: null,
    accounts: accountsData().filter((a) => a.connection_id === id), last_refresh_run: { id: 'r-' + id, started_at: at, finished_at: at, outcome: 'succeeded', error: null, accounts_failed: 0, transactions_inserted: 0, transactions_rejected: 0 },
    refresh_running: false, refresh_available_at: null, schedule: null, as_of: now, version: 1, created_at: '2026-09-03T10:00:00Z', updated_at: at,
  })
  await page.route('**/api/v1/bank-connections*', (r) => json(r, { items: [conn('k1', exampleBank, 'fresh', fetched), conn('k2', northBank, 'stale', northFetched)], next_cursor: null }))
  await page.route('**/api/v1/bank-account-purposes', (r) => json(r, { items: [] }))
  await page.route('**/api/v1/outlook*', (r) => json(r, { as_of: '2026-11-18', notice: '', slice: null, window: { from: null, through: '2026-11', truncated: false, not_recorded_count: 0 }, currencies: [], balances: { shown: true, note: '', stale_after_seconds: null }, accounts: [], converted: null, planned_outflows: { included: false, note: '' }, freshness: { computed_at: now, occurrences_changed_at: null } }))
  await page.route(/\/api\/v1\/bank-accounts\/[^/]+\/balances/, (r) => json(r, { items: [], next_cursor: null }))
  await page.route('**/api/v1/cash-flow*', (r) => json(r, {}))
  // The list and its counts apply the same filters, as the server does (ADR-0099).
  const filtered = (q: URLSearchParams) => {
    let items = state.txs
    if (q.get('status')) items = items.filter((t) => t.booking_status === q.get('status'))
    if (q.get('match_state')) items = items.filter((t) => t.match_state === q.get('match_state'))
    if (q.get('direction') === 'out') items = items.filter((t) => t.amount.amount.startsWith('-'))
    if (q.get('direction') === 'in') items = items.filter((t) => !t.amount.amount.startsWith('-'))
    if (q.get('transfer') === 'left_out') items = items.filter((t) => t.transfer_mark?.mark === 'own_transfer')
    if (q.get('transfer') === 'possible') items = items.filter((t) => t.possible_own_transfer)
    if (q.get('category_id')) items = items.filter((t) => t.category?.id === q.get('category_id'))
    const text = q.get('q')?.toLowerCase()
    if (text) items = items.filter((t) => (t.description + ' ' + t.counterparty).toLowerCase().includes(text))
    return items
  }
  await page.route(/\/api\/v1\/transactions\/counts(\?.*)?$/, (r) => {
    const items = filtered(new URL(r.request().url()).searchParams)
    return json(r, { total: items.length, pending: items.filter((t) => t.booking_status === 'pending').length, suggested: items.filter((t) => t.match_state === 'suggested').length,
      unmatched: items.filter((t) => t.match_state === 'unmatched').length, matches_redacted: false, own_transfer: items.filter((t) => t.transfer_mark?.mark === 'own_transfer').length,
      own_transfer_left_out: items.filter((t) => t.transfer_mark?.mark === 'own_transfer').length,
      possible_own_transfer: items.filter((t) => t.possible_own_transfer).length })
  })
  await page.route(/\/api\/v1\/transactions(\?.*)?$/, (r) => {
    const url = new URL(r.request().url())
    requests.push(url.search)
    if (o.txStatus) return json(r, { code: 'internal', message: 'database is locked', request_id: 'r1' }, o.txStatus)
    let items = filtered(url.searchParams)
    const order = url.searchParams.get('order')
    if (order === 'oldest') items = [...items].reverse()
    // By currency, then the signed amount (the stub compares within one currency only, as the server does).
    if (order === 'amount_asc' || order === 'amount_desc') items = [...items].sort((a, b) => a.amount.currency.localeCompare(b.amount.currency) || (order === 'amount_asc' ? 1 : -1) * (Number(a.amount.amount) - Number(b.amount.amount)))
    if (!o.pageSize) return json(r, { items: items.map(presented), next_cursor: null })
    const from = Number(url.searchParams.get('cursor') ?? 0)
    if (from > 0 && o.pageFails?.()) return json(r, { code: 'validation_failed', message: 'not now', request_id: 'r1' }, 400)
    const to = from + o.pageSize
    return json(r, { items: items.slice(from, to).map(presented), next_cursor: to < items.length ? String(to) : null })
  })
  await page.route('**/api/v1/categories*', (r) => json(r, { items: [...new Map(state.txs.filter((t) => t.category).map((t) => [t.category!.id, { ...t.category!, kind: 'category', parent_id: null, archived: false, archived_at: null, version: 1, created_at: now, updated_at: now }])).values()], next_cursor: null }))
  // One transaction; /transactions/counts falls through to its own route above (the last route registered is tried first).
  await page.route(/\/api\/v1\/transactions\/[^/]+$/, (r) => {
    const id = new URL(r.request().url()).pathname.split('/').pop()
    return id === 'counts' ? r.fallback() : json(r, presented(state.txs.find((t) => t.id === id)!))
  })
  await page.route(/\/api\/v1\/transactions\/[^/]+\/transfer-mark(\?.*)?$/, async (r) => {
    const id = new URL(r.request().url()).pathname.split('/')[4]!
    const method = r.request().method()
    const row = state.txs.find((t) => t.id === id)!
    const current = state.marks.get(id) ?? (row.transfer_mark ? { mark: row.transfer_mark.mark, version: row.transfer_mark.version } : undefined)
    if (method === 'GET') return current ? json(r, { transaction_id: id, ...current, by: { kind: 'user', user_id: 'u1', via: 'session' }, decided_at: now }) : json(r, { code: 'not_found', message: 'no mark', request_id: 'r' }, 404)
    writes.push({ method, url: r.request().url(), body: method === 'PUT' ? r.request().postDataJSON() : undefined, ifMatch: await r.request().headerValue('if-match') ?? undefined })
    if (o.markDelay) await new Promise((res) => setTimeout(res, o.markDelay))
    if (method === 'DELETE') {
      state.marks.delete(id)
      row.transfer_mark = null
      row.possible_own_transfer = possible.get(id) ?? false
      return r.fulfill({ status: 204 })
    }
    const next = { mark: (r.request().postDataJSON() as { mark: string }).mark, version: (current?.version ?? 0) + 1 }
    state.marks.set(id, next)
    row.transfer_mark = mark(next.mark, next.version)
    row.possible_own_transfer = false
    return json(r, { transaction_id: id, ...next, by: { kind: 'user', user_id: 'u1', via: 'session' }, decided_at: now })
  })
  await page.route(/\/api\/v1\/organisation\/transaction\/[^/]+$/, (r) => {
    const id = new URL(r.request().url()).pathname.split('/').pop()!
    const cat = (name: string, origin: string, source: string | null) => ({ category: { id: 'c-' + name, kind: 'category', name, parent_id: null, archived: false, archived_at: null, version: 1, created_at: now, updated_at: now }, origin, source, by: { kind: origin === 'user' ? 'user' : 'system', user_id: null, via: null }, at: now, inherited: false })
    return json(r, { object_type: 'transaction', object_id: id, category: id === 't02' ? cat('Software', 'rule', 'Hosting') : id === 't08' ? cat('Health', 'user', null) : null, labels: [], removed_labels: [], buckets: [] })
  })
  await page.route('**/api/v1/payment-matches/m1', (r) => json(r, suggestion))
  await page.route('**/api/v1/payment-matches/m2', (r) => json(r, { ...suggestion, id: 'm2', occurrence_id: 'o2', state: 'confirmed', reason: null }))
  await page.route('**/api/v1/occurrences/o1', (r) => json(r, { id: 'o1', commitment_id: 'c1', month: '2026-11', due_date: '2026-11-12', amount: eur('20.00'), version: 3, cancelled_at: null }))
  await page.route('**/api/v1/occurrences/o2', (r) => json(r, { id: 'o2', commitment_id: 'c2', month: '2026-11', due_date: '2026-11-01', amount: eur('950.00'), version: 3, cancelled_at: null }))
  await page.route('**/api/v1/commitments/c1', (r) => json(r, { id: 'c1', name: 'Server hosting' }))
  await page.route('**/api/v1/commitments/c2', (r) => json(r, { id: 'c2', name: 'Rent' }))
  await page.route(/\/api\/v1\/transactions\/[^/]+\/merchant$/, (r) => json(r, { code: 'not_found', message: 'none', request_id: 'r' }, 404))
  return { requests, writes, state }
}

const noOverflow = async (page: Page) => {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  const wide = scroll <= client ? '' : await page.evaluate((w) => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > w).map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 50) + ' right=' + Math.round(e.getBoundingClientRect().right)).slice(0, 8).join('; '), client)
  expect(scroll, 'no horizontal scrolling, scroll=' + scroll + ' client=' + client + (wide ? ' (' + wide + ')' : '')).toBeLessThanOrEqual(client)
}
async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(results.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')), label + ': axe violations').toEqual([])
}
const shot = async (page: Page, name: string, fullPage = false) => {
  const dir = process.env.TX_SHOTS_DIR
  // Let colour transitions settle (the theme class lands after the first paint).
  if (dir) await page.waitForTimeout(300)
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png', fullPage })
}
const table = (page: Page) => page.getByRole('table', { name: /Bank transactions/ })
const row = (page: Page, id: string) => table(page).locator('tr[data-transaction-id="' + id + '"]')
// The status choices live in the bar's More; it stays open while its choices are used.
const show = async (page: Page) => {
  const field = page.getByRole('combobox', { name: 'Show' })
  if ((await field.count()) === 0) await page.getByRole('button', { name: /^More/ }).click()
  await expect(field).toBeVisible()
  return field
}
const item = (page: Page, name: RegExp) => page.getByTestId('tx-feed').getByRole('listitem').filter({ has: page.getByRole('link', { name }) })
const panel = (page: Page) => page.getByTestId('transaction-panel')
const settled = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
// The Own transfer row of Your changes on one line: the term and the mark share a centre line, and the row is one target tall.
const expectOneLine = async (page: Page) => {
  const mark = panel(page).getByTestId('transfer-mark')
  const term = panel(page).locator('dt', { hasText: 'Own transfer' })
  const [m, d] = [(await mark.boundingBox())!, (await term.boundingBox())!]
  expect(Math.abs(m.y + m.height / 2 - (d.y + d.height / 2)), 'the mark is on the term\'s line').toBeLessThanOrEqual(4)
  expect((await term.locator('..').boundingBox())!.height, 'the row is one line').toBeLessThanOrEqual(52)
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  for (const theme of ['light', 'dark'] as const) {
    test('the list with the DetailPanel of the hosting invoice, as in the render (' + theme + ')', async ({ page }) => {
      await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/transactions/t02')
      await expect(panel(page).getByRole('heading', { level: 2, name: 'Hosting Provider Ltd' })).toBeVisible()
      await expect(row(page, 't02')).toHaveAttribute('aria-selected', 'true')
      await expect(panel(page).getByTestId('match-block')).toContainText('Server hosting · due 2026-11-12')
      await expect(panel(page).getByText('Software')).toBeVisible()
      await expect(row(page, 't13')).toContainText('Rent')
      await expect(row(page, 't03')).toContainText('Own transfer')
      await expect(row(page, 't05')).toContainText('Possible own transfer?')
      await expect(row(page, 't02')).toContainText('Review: Server hosting?')
      await expect(page.getByTestId('tx-summary')).toHaveText('14 transactions, newest first')
      await shot(page, 'transactions-1440-' + theme)
      await axe(page, 'transactions with the panel, ' + theme)
    })
  }

  test('selecting a row fills the panel: your values above the bank facts; ↑/↓ move, Enter opens, Escape closes', async ({ page }) => {
    await stub(page)
    await page.goto('/transactions')
    await expect(panel(page)).toHaveCount(0)
    await row(page, 't06').click()
    await expect(page).toHaveURL(/\/transactions\/t06$/)
    await expect(row(page, 't06')).toHaveAttribute('aria-selected', 'true')
    const p = panel(page)
    await expect(p.getByRole('heading', { level: 2, name: 'Acme Payroll' })).toBeVisible()
    const [category, bank, more] = await boxesTogether(page, p.getByRole('button', { name: /^Category/ }), p.getByRole('region', { name: 'What the bank reported' }), p.getByRole('region', { name: 'More about it' }))
    expect(category.y).toBeLessThan(bank.y)
    expect(bank.y).toBeLessThan(more.y)
    await expect(p.getByRole('region', { name: 'What the bank reported' })).toContainText('SALARY NOVEMBER')
    // The keyboard: the selected row has focus; ↓ selects the next one, Enter moves into the panel, Escape returns.
    await expect(row(page, 't06')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(row(page, 't07')).toHaveAttribute('aria-selected', 'true')
    await expect(row(page, 't07')).toBeFocused()
    await expect(page).toHaveURL(/\/transactions\/t07$/)
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    await expect(row(page, 't05')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(p.getByRole('heading', { level: 2, name: 'Emergency fund' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(panel(page)).toHaveCount(0)
    await expect(row(page, 't05')).toBeFocused()
    await expect(page).toHaveURL(/\/transactions$/)
  })

  test('a row low in a long list: selecting it keeps the row where it is and fills the panel beside it; closing keeps it too', async ({ page }) => {
    await stub(page, { txs: fifty() })
    await page.goto('/transactions')
    await expect(row(page, 'f49')).toBeAttached()
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const bottom = await page.evaluate(() => window.scrollY)
    expect(bottom).toBeGreaterThan(0)
    // The date cell selects through the row's own handler; the payee link selects through its navigation. Both keep the row.
    for (const [id, cell] of [['f45', 'td'], ['f40', 'a']] as const) {
      const r = row(page, id)
      const at = (await r.boundingBox())!.y
      await r.locator(cell).first().click()
      await expect(page).toHaveURL(new RegExp('/transactions/' + id + '$'))
      await expect(row(page, id)).toHaveAttribute('aria-selected', 'true')
      await expect(panel(page)).toBeVisible()
      await settled(page)
      expect((await r.boundingBox())!.y, 'row ' + id + ' position').toBeCloseTo(at, 0)
    }
    const open = (await row(page, 'f40').boundingBox())!.y
    await panel(page).getByRole('button', { name: 'Close the transaction' }).click()
    await expect(panel(page)).toHaveCount(0)
    await settled(page)
    // Within a scroll step: the browser scrolls by whole pixels.
    expect(Math.abs((await row(page, 'f40').boundingBox())!.y - open), 'row f40 after closing the panel').toBeLessThanOrEqual(1.5)
  })

  test('sortable headers carry aria-sort; the order and the filters live in the address and survive a reload', async ({ page }) => {
    const { requests } = await stub(page)
    await page.goto('/transactions')
    const amount = table(page).getByRole('columnheader', { name: 'Amount' })
    await expect(amount).toHaveAttribute('aria-sort', 'none')
    await amount.getByRole('button').click()
    await expect(page).toHaveURL(/order=amount_desc/)
    await expect(amount).toHaveAttribute('aria-sort', 'descending')
    await (await show(page)).selectOption('unmatched')
    await expect(page).toHaveURL(/match=unmatched/)
    await page.getByRole('combobox', { name: 'Order' }).selectOption('oldest')
    await expect(page).toHaveURL(/order=oldest/)
    await expect(amount).toHaveAttribute('aria-sort', 'none')
    await page.keyboard.press('Escape')
    await page.getByRole('combobox', { name: 'Direction' }).selectOption('out')
    await expect(page).toHaveURL(/direction=out/)
    await expect.poll(() => requests.at(-1)).toContain('direction=out')
    await page.reload()
    await expect(await show(page)).toHaveValue('unmatched')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('combobox', { name: 'Direction' })).toHaveValue('out')
    expect(requests.at(-1)).toContain('match_state=unmatched')
    expect(requests.at(-1)).toContain('order=oldest')
    await page.getByRole('button', { name: 'Clear', exact: true }).click()
    await expect(page).toHaveURL(/\/transactions$/)
  })

  test('the transfer pills, the text search and the category filter go to the server and live in the address', async ({ page }) => {
    const { requests } = await stub(page)
    await page.goto('/transactions')
    await (await show(page)).selectOption({ label: 'Own transfers (2)' })
    await expect(page).toHaveURL(/transfer=left_out/)
    await expect(table(page).locator('tr[data-transaction-id]')).toHaveCount(2)
    await (await show(page)).selectOption('all')
    await page.keyboard.press('Escape')
    await page.getByRole('textbox', { name: 'Title, shop or bank text' }).fill('hosting')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/q=hosting/)
    await expect(table(page).locator('tr[data-transaction-id]')).toHaveCount(1)
    await page.getByRole('button', { name: 'Clear', exact: true }).click()
    await page.getByRole('combobox', { name: 'Category' }).selectOption({ label: 'Transfer' })
    await expect(page).toHaveURL(/category=/)
    await expect.poll(() => requests.at(-1)).toContain('category_id=')
    await expect(table(page).locator('tr[data-transaction-id]')).toHaveCount(3)
  })

  test('Mark as own transfer: Saving…, then the Toast after the server confirms; Undo removes the mark', async ({ page }) => {
    const { writes, requests } = await stub(page, { markDelay: 400 })
    await page.goto('/transactions/t05')
    const counts = async (own: number, possible: number) => {
      const field = await show(page)
      await expect(field).toContainText('Own transfers (' + own + ')')
      await expect(field).toContainText('Possible transfers (' + possible + ')')
      await page.keyboard.press('Escape')
      await expect(field).toHaveCount(0)
    }
    await counts(2, 1)
    const mark = panel(page).getByTestId('transfer-mark')
    await expect(mark).not.toContainText('Own transfer')
    const before = requests.length
    await mark.getByRole('button', { name: 'Mark as own transfer' }).click()
    await expect(mark).toContainText('Saving…')
    await expect(mark).toContainText('Not confirmed yet')
    const toast = page.locator('[data-toast]').filter({ hasText: 'Marked as own transfer' })
    await expect(toast).toBeVisible()
    await expect(mark).toContainText('Own transfer')
    await expect(mark).not.toContainText('Not confirmed yet')
    // The row's status follows.
    await expect(row(page, 't05')).toContainText('Own transfer')
    // The list (and with it the pill counts) was read again after the server confirmed.
    expect(requests.length).toBeGreaterThan(before)
    expect(writes[0]).toMatchObject({ method: 'PUT', body: { mark: 'own_transfer' } })
    await toast.getByRole('button', { name: /Undo/ }).click()
    await expect(mark).not.toContainText('Own transfer')
    await expect(mark.getByRole('button', { name: 'Mark as own transfer' })).toBeEnabled()
    expect(writes[1]).toMatchObject({ method: 'DELETE', ifMatch: '"1"' })
    // Unmarked again, the row is the cash flow's possible pair once more: its words and the counts come back.
    await expect(row(page, 't05')).toContainText('Possible own transfer?')
    await counts(2, 1)
    await expect(mark.getByRole('button', { name: 'Not a transfer' })).toBeVisible()
  })

  test('read-only: no mark, match or category actions, and bank facts stay', async ({ page }) => {
    await stub(page, { grants: ['connections:read', 'banking:read', 'commitments:read', 'organisation:read'] })
    await page.goto('/transactions/t02')
    await expect(panel(page).getByTestId('match-block')).toContainText('Server hosting')
    await expect(panel(page).getByTestId('transfer-mark')).toContainText('Not marked')
    await expect(panel(page).getByRole('button', { name: /Mark as own transfer|Not a transfer|Confirm|Reject/ })).toHaveCount(0)
    await expect(panel(page).getByRole('button', { name: /^Change/ })).toHaveCount(0)
    await axe(page, 'read-only panel')
  })

  test('offline disables saving; stale bank data does not', async ({ page, context }) => {
    await stub(page)
    await page.goto('/transactions/t07')
    // The UK account is stale: the mark is still offered.
    await expect(panel(page).getByRole('button', { name: 'Mark as own transfer' })).toBeEnabled()
    await context.setOffline(true)
    await expect(panel(page).getByRole('button', { name: 'Mark as own transfer' })).toBeDisabled()
    await expect(panel(page).getByTestId('transfer-mark').getByText('Not available offline')).toBeVisible()
    await context.setOffline(false)
  })

  test('without banking:read and commitments:read the bank text and match decisions say they are hidden', async ({ page }) => {
    const hidden = renderRows().map((t) => ({ ...t, description: null, counterparty: null, bank_text_redacted: true, match_state: null, matches: null, matches_redacted: true }))
    await stub(page, { grants: ['connections:read'], txs: hidden })
    await page.goto('/transactions')
    await expect(row(page, 't02')).toContainText('Bank text hidden')
    await expect(await show(page)).not.toContainText('To review')
    await page.keyboard.press('Escape')
    await axe(page, 'redacted transactions')
    await row(page, 't02').click()
    await expect(panel(page)).toContainText('Hidden: needs commitments:read')
  })

  test('a failed load and an empty list are visible states', async ({ page }) => {
    await stub(page, { txStatus: 400 })
    await page.goto('/transactions')
    await expect(page.getByText('Could not load transactions', { exact: true })).toBeVisible()
    await expect(page.getByText(/database is locked/)).toBeVisible()
    await axe(page, 'failed transactions')
  })
  test('an empty list says so', async ({ page }) => {
    await stub(page, { txs: [] })
    await page.goto('/transactions')
    await expect(page.getByRole('heading', { name: 'No transactions imported yet' })).toBeVisible()
    await axe(page, 'empty transactions')
  })

  test('accounts: each account with its bank, balance and freshness, and a stale account named above the transactions', async ({ page }) => {
    await stub(page)
    await page.goto('/transactions')
    const summary = page.getByTestId('freshness-summary')
    await expect(summary).toContainText('UK current account')
    await expect(summary).toContainText('Stale')
    await expect(table(page)).toBeVisible()
  })
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })

  for (const theme of ['light', 'dark'] as const) {
    test('the feed by day with chips and signed amounts (' + theme + ')', async ({ page }) => {
      await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/transactions')
      const feed = page.getByTestId('tx-feed')
      await expect(feed.getByRole('heading', { name: 'Today 2026-11-18' })).toBeVisible()
      await expect(item(page, /Hosting Provider Ltd/)).toContainText('Review: Server hosting?')
      await expect(item(page, /^Rainy-day savings/)).toContainText('Own transfer')
      await expect(item(page, /Corner Grocer/)).toContainText('Pending')
      await expect(page.getByRole('table')).toHaveCount(0)
      await shot(page, 'transactions-390-' + theme)
      await axe(page, 'phone feed, ' + theme)
    })
  }

  test('50 rows stay under 5 400 px and the pills never shrink below their text', async ({ page }) => {
    await stub(page, { txs: fifty() })
    await page.goto('/transactions')
    const feed = page.getByTestId('tx-feed')
    await expect(feed.getByRole('listitem')).toHaveCount(50)
    expect((await feed.boundingBox())!.height).toBeLessThan(5400)
    for (const b of await page.getByRole('group', { name: 'Filter transactions' }).locator('button, select').all()) {
      const fits = await b.evaluate((e) => e.scrollWidth <= e.clientWidth)
      expect(fits, (await b.textContent()) + ' is not cut').toBe(true)
    }
  })

  test('a phone: a tapped transaction opens as its own page, and Back returns to the list at the same place', async ({ page }) => {
    await stub(page, { txs: fifty() })
    await page.goto('/transactions')
    await expect(page.locator('li[data-transaction-id="f49"]')).toBeAttached()
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const tap = page.getByTestId('tx-feed').locator('li[data-transaction-id="f40"] a')
    // Bring the row into view before measuring, so the tap itself does not move the list.
    await tap.scrollIntoViewIfNeeded()
    await settled(page)
    const bottom = await page.evaluate(() => window.scrollY)
    expect(bottom).toBeGreaterThan(0)
    await tap.click()
    await expect(page).toHaveURL(/\/transactions\/f40$/)
    await expect(panel(page)).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/transactions(\?.*)?$/)
    await expect(page.getByTestId('tx-feed')).toBeVisible()
    await expect.poll(() => page.evaluate(() => window.scrollY), 'window scroll after Back').toBe(bottom)
  })

  test('a phone: a restored feed forgets its saved place, so leaving by the tab bar and going Back, or reloading, does not jump to the old one', async ({ page }) => {
    await stub(page, { txs: fifty() })
    await page.goto('/transactions')
    await expect(page.locator('li[data-transaction-id="f49"]')).toBeAttached()
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const tap = page.getByTestId('tx-feed').locator('li[data-transaction-id="f40"] a')
    await tap.scrollIntoViewIfNeeded()
    await settled(page)
    const bottom = await page.evaluate(() => window.scrollY)
    expect(bottom).toBeGreaterThan(0)
    await tap.click()
    await expect(page).toHaveURL(/\/transactions\/f40$/)
    await expect(panel(page)).toBeVisible()
    await page.goBack()
    await expect(page.getByTestId('tx-feed')).toBeVisible()
    await settled(page)
    expect(await page.evaluate(() => window.scrollY), 'the feed is restored where it was left').toBe(bottom)
    // Leave from the top by the tab bar, then come back with Back: the feed's latest place was the top, not the old one.
    await page.evaluate(() => window.scrollTo(0, 0))
    await settled(page)
    await page.locator('[data-shell="tabs"]').getByRole('link', { name: /Month/ }).click()
    await expect(page).toHaveURL(/\/month/)
    await page.goBack()
    await expect(page).toHaveURL(/\/transactions(\?.*)?$/)
    await expect(page.getByTestId('tx-feed')).toBeVisible()
    await settled(page)
    expect(await page.evaluate(() => window.scrollY), 'Back to the feed after leaving from the top').toBeLessThan(bottom)
    // A reload of the same entry does not jump to the old place either.
    await page.reload()
    await expect(page.getByTestId('tx-feed')).toBeVisible()
    await settled(page)
    expect(await page.evaluate(() => window.scrollY), 'reload of the feed').toBeLessThan(bottom)
  })

  test('a tap opens the transaction as a page; Filters open a sheet; the way back keeps the filters', async ({ page }) => {
    await stub(page)
    await page.goto('/transactions?direction=out')
    await page.getByRole('button', { name: 'Filters' }).click()
    const sheet = page.getByRole('dialog', { name: 'Filters' })
    await expect(sheet.getByLabel('Direction')).toHaveValue('out')
    // The sheet's selects draw the design system's chevron; its dates read YYYY-MM-DD.
    await expect(sheet.getByRole('textbox', { name: 'From date' })).toHaveAttribute('placeholder', 'YYYY-MM-DD')
    await shot(page, 'transactions-390-light-filters')
    await page.emulateMedia({ colorScheme: 'dark' })
    await shot(page, 'transactions-390-dark-filters')
    await page.emulateMedia({ colorScheme: 'light' })
    await page.keyboard.press('Escape')
    await page.getByTestId('tx-feed').getByRole('link', { name: /Hosting Provider Ltd/ }).click()
    await expect(page).toHaveURL(/\/transactions\/t02\?direction=out/)
    await expect(page.getByRole('heading', { level: 1, name: 'Hosting Provider Ltd' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'What the bank reported' })).toContainText('HOSTING INVOICE 11/2026')
    await shot(page, 'transactions-390-light-detail', true)
    await axe(page, 'phone transaction page')
    await page.getByRole('link', { name: 'Transactions', exact: true }).first().click()
    await expect(page).toHaveURL(/\/transactions\?direction=out$/)
  })
})

// The keyboard focus on a row: a ring of the focus colour, 2 px wide, drawn whole inside the row. The pixels are read
// from a screenshot, so a ring cut by the card's corners or painted over by the next row fails. Returns the lowest
// contrast of the ring against what is just inside and just outside it.
async function ringOnScreen(page: Page, target: Locator, label: string) {
  await target.evaluate((e) => e.scrollIntoView({ block: 'center' }))
  await page.mouse.move(0, 0)
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)))
  const look = await target.evaluate((e) => {
    // A feed row's ring is drawn on its link's ::after, which covers the row inside its border.
    const after = getComputedStyle(e, '::after')
    const li = after.outlineStyle === 'solid' ? e.closest('li') : null
    const s = li ? after : getComputedStyle(e)
    const r = (li ?? e).getBoundingClientRect()
    const b = li ? new DOMRect(r.x, r.y + li.clientTop, r.width, li.clientHeight) : r
    return { style: s.outlineStyle, width: parseFloat(s.outlineWidth), color: s.outlineColor, radius: [parseFloat(s.borderTopLeftRadius), parseFloat(s.borderBottomLeftRadius)], x: b.x, y: b.y, w: b.width, h: b.height }
  })
  expect(look.style, label + ': the ring is drawn').toBe('solid')
  expect(look.width, label + ': ring width').toBeGreaterThanOrEqual(2)
  const png = (await page.screenshot({ scale: 'css' })).toString('base64')
  const wrong = await page.evaluate(async ({ png, look }) => {
    const img = new Image()
    img.src = 'data:image/png;base64,' + png
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const g = c.getContext('2d')!
    g.drawImage(img, 0, 0)
    const rgb = (x: number, y: number) => [...g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3)]
    const lum = (p: number[]) => p.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0)
    const contrast = (a: number[], b: number[]) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)
    g.fillStyle = look.color
    g.fillRect(0, 0, 1, 1)
    const ring = rgb(0, 0)
    g.drawImage(img, 0, 0)
    const { x, y, w, h } = look
    const [top, bottom] = look.radius as [number, number]
    // The middle of the ring: along each side, and in each corner (on its arc where it is rounded).
    const points: [string, number, number][] = []
    // The sides are sampled on their straight part, between the corners.
    for (const f of [0.25, 0.5, 0.75]) {
      const down = y + top + (h - top - bottom) * f
      points.push(['top', x + w * f, y + 1], ['bottom', x + w * f, y + h - 1], ['left', x + 1, down], ['right', x + w - 1, down])
    }
    const arc = (r: number) => (r > 2 ? r - (r - 1) * Math.SQRT1_2 : 1)
    points.push(['top left', x + arc(top), y + arc(top)], ['top right', x + w - arc(top), y + arc(top)], ['bottom left', x + arc(bottom), y + h - arc(bottom)], ['bottom right', x + w - arc(bottom), y + h - arc(bottom)])
    const cut = points.filter(([, px, py]) => contrast(rgb(px, py), ring) > 1.25).map(([at, px, py]) => at + ' is ' + rgb(px, py).join(',') + ' not ' + ring.join(','))
    // Against the row inside the ring, clear of the text and of the selected row's bar, and against the card outside it.
    const around = [rgb(x + w - 4, y + h / 2), rgb(x + w / 2, y + 3), rgb(x + w + 1, y + h / 2)]
    return { cut, contrast: Math.min(...around.map((p) => contrast(p, ring))) }
  }, { png, look })
  expect(wrong.cut, label + ': the ring is whole').toEqual([])
  expect(wrong.contrast, label + ': ring contrast').toBeGreaterThanOrEqual(3)
}
// The width of the selected row's bar, and whether it runs down the whole row (a stacked row is several lines tall).
const bar = (r: Locator) =>
  r.evaluate((e) => {
    const drawnOn = [e, e.querySelector('td')!].filter((n) => getComputedStyle(n).boxShadow !== 'none')
    if (drawnOn.length !== 1) return { width: drawnOn.length, whole: false }
    const on = drawnOn[0]!
    return { width: parseFloat(/(-?[\d.]+)px 0px 0px 0px inset/.exec(getComputedStyle(on).boxShadow)?.[1] ?? '0'), whole: Math.abs(on.getBoundingClientRect().height - e.getBoundingClientRect().height) <= 1.5 }
  })

for (const size of [{ width: 1440, height: 900, text: 100 }, { width: 1440, height: 900, text: 200 }, { width: 1024, height: 768, text: 100 }, { width: 1024, height: 768, text: 200 }]) {
  for (const theme of ['light', 'dark'] as const) {
    const at = size.width + (size.text > 100 ? '-t200-' : '-') + theme
    test('the table row with the keyboard focus has a whole ring, told apart from the selected row, ' + at, async ({ page }) => {
      await page.setViewportSize(size)
      await page.emulateMedia({ colorScheme: theme })
      await stub(page)
      await page.goto('/transactions')
      if (size.text > 100) await page.addStyleTag({ content: 'html { font-size: 200% }' })
      const [first, second, last] = [row(page, 't01'), row(page, 't02'), row(page, 't14')]
      // Focus, not selected: the keyboard comes to the first row.
      await table(page).getByRole('columnheader', { name: 'Amount' }).getByRole('button').focus()
      await page.keyboard.press('Tab')
      await expect(first).toBeFocused()
      await expect(first).toHaveAttribute('aria-selected', 'false')
      await ringOnScreen(page, first, at + ', first row, not selected')
      await shot(page, 'row-focus-' + at)
      // Focused and selected.
      await page.keyboard.press('ArrowDown')
      await expect(second).toBeFocused()
      await expect(second).toHaveAttribute('aria-selected', 'true')
      await ringOnScreen(page, second, at + ', second row, selected')
      expect(await bar(second), at + ': the bar with the focus').toEqual({ width: 6, whole: true })
      await shot(page, 'row-focus-selected-' + at)
      await axe(page, 'transactions with a focused row, ' + at)
      // The last row lies in the card's rounded corners.
      await page.keyboard.press('End')
      await expect(last).toBeFocused()
      await ringOnScreen(page, last, at + ', last row')
      await shot(page, 'row-focus-last-' + at)
      // Selected, not focused: the bar and the tint, no ring.
      await last.evaluate((e: HTMLElement) => e.blur())
      expect(await bar(last), at + ': the bar without the focus').toEqual({ width: 4, whole: true })
      expect(await last.evaluate((e) => getComputedStyle(e).outlineStyle), at + ': no ring without the focus').toBe('none')
      await shot(page, 'row-selected-' + at)
      // A pointer selects without a ring.
      await second.locator('td').first().click()
      await expect(second).toHaveAttribute('aria-selected', 'true')
      expect(await second.evaluate((e) => getComputedStyle(e).outlineStyle), at + ': no ring after a click').toBe('none')
      // The arrow keys from there bring it.
      await page.keyboard.press('ArrowDown')
      await expect(row(page, 't03')).toBeFocused()
      expect(await row(page, 't03').evaluate((e) => getComputedStyle(e).outlineStyle), at + ': the ring with the arrow keys').toBe('solid')
    })
  }
}

for (const text of [100, 200]) {
  for (const theme of ['light', 'dark'] as const) {
    const at = '390' + (text > 100 ? '-t200-' : '-') + theme
    test('the phone feed row with the keyboard focus has a whole ring, ' + at, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.emulateMedia({ colorScheme: theme })
      await stub(page)
      await page.goto('/transactions')
      if (text > 100) await page.addStyleTag({ content: 'html { font-size: 200% }' })
      const links = page.getByTestId('tx-feed').getByRole('link')
      await expect(links).toHaveCount(14)
      // Reached with Tab, from the row before it.
      await links.nth(0).focus()
      // The row's category comes between them.
      await page.keyboard.press('Tab')
      await page.keyboard.press('Tab')
      await expect(links.nth(1)).toBeFocused()
      await ringOnScreen(page, links.nth(1), at + ', second row')
      await shot(page, 'row-focus-' + at)
      await links.nth(12).focus()
      await page.keyboard.press('Tab')
      await page.keyboard.press('Tab')
      await expect(links.nth(13)).toBeFocused()
      await ringOnScreen(page, links.nth(13), at + ', last row')
      await shot(page, 'row-focus-last-' + at)
      await axe(page, 'phone feed with a focused row, ' + at)
    })
  }
}

// Forced colours (high contrast) drop the selected row's tint and shadow: a border in the system's highlight marks it.
for (const size of [{ width: 1440, height: 900, text: 100, stacked: false }, { width: 1024, height: 768, text: 200, stacked: true }]) {
  for (const theme of ['light', 'dark'] as const) {
    const at = size.width + (size.text > 100 ? '-t200-' : '-') + theme
    test('with forced colours the selected row without the focus has a bar, ' + at, async ({ page }) => {
      await page.setViewportSize(size)
      await page.emulateMedia({ colorScheme: theme, forcedColors: 'active' })
      await stub(page)
      await page.goto('/transactions')
      if (size.text > 100) await page.addStyleTag({ content: 'html { font-size: 200% }' })
      const [first, second] = [row(page, 't01'), row(page, 't02')]
      await second.locator('td').first().click()
      await expect(second).toHaveAttribute('aria-selected', 'true')
      await second.evaluate((e: HTMLElement) => e.blur())
      // The bar is on the row where it is stacked, else on its first cell.
      const bar = (r: Locator) =>
        r.evaluate((e, stacked) => {
          const on = stacked ? e : e.querySelector('td')!
          const s = getComputedStyle(on)
          return { display: getComputedStyle(e).display !== 'table-row', width: parseFloat(s.borderLeftWidth), style: s.borderLeftStyle, whole: Math.abs(on.getBoundingClientRect().height - e.getBoundingClientRect().height) <= 1.5 }
        }, size.stacked)
      expect(await bar(second), at + ': the selected row').toEqual({ display: size.stacked, width: 4, style: 'solid', whole: true })
      expect((await bar(first)).width, at + ': another row').toBe(0)
      await shot(page, 'row-selected-forced-' + at)
    })
  }
}

// Design review round 1 (PR #302): the payee keeps its room beside the open panel, the payment match is in view at
// 1440x900 with the stale banner shown, and the Toast never covers the panel's change it confirms.
for (const vp of [{ width: 1024, height: 768 }, { width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
  test.describe('transactions at ' + vp.width + ' with the panel open', () => {
    test.use({ viewport: vp })
    test('the title column is 200 px or wider and shows the title whole', async ({ page }) => {
      await stub(page)
      await page.goto('/transactions/t02')
      await expect(panel(page).getByRole('heading', { level: 2, name: 'Hosting Provider Ltd' })).toBeVisible()
      const cell = row(page, 't02').locator('td').first()
      expect((await cell.boundingBox())!.width, 'title column at ' + vp.width).toBeGreaterThanOrEqual(200)
      // The title is whole on one line, not broken and not an ellipsis.
      const title = row(page, 't02').getByRole('link', { name: 'Hosting Provider Ltd' })
      await expect(title).toBeVisible()
      expect((await title.boundingBox())!.height).toBeLessThan(28)
      await expect(row(page, 't02')).toContainText('Review: Server hosting?')
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme })
        await shot(page, 'transactions-' + vp.width + '-' + theme)
      }
    })
  })
}

test.describe('the DetailPanel at 1440x900', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('with the stale banner shown, the Commitment heading, the commitment, the hint line and Confirm are in view', async ({ page }) => {
    await stub(page)
    await page.goto('/transactions/t02')
    await expect(page.getByTestId('freshness-summary')).toBeVisible()
    const p = panel(page)
    const block = p.getByTestId('match-block')
    await expect(block).toContainText('Server hosting · due 2026-11-12')
    const bottom = async (l: ReturnType<typeof page.locator>) => { const b = (await l.boundingBox())!; return b.y + b.height }
    expect(await bottom(p.getByRole('heading', { name: 'Commitment' }))).toBeLessThanOrEqual(900)
    expect(await bottom(block.getByText('Server hosting · due'))).toBeLessThanOrEqual(900)
    expect(await bottom(block.getByText(/hint, never proof/))).toBeLessThanOrEqual(900)
    // Not just in view: at least 24 px clear of the fold, so a longer name or reason still fits (design review r2).
    expect(await bottom(block.getByRole('button', { name: 'Confirm' })), 'Confirm ends 24 px above the fold').toBeLessThanOrEqual(876)
    expect(await bottom(block.getByRole('button', { name: 'Reject' }))).toBeLessThanOrEqual(876)
    // The stale banner is one line here; what it means is one click away.
    const banner = page.getByTestId('freshness-summary')
    expect((await banner.boundingBox())!.height).toBeLessThanOrEqual(46)
    await banner.getByRole('button', { name: /^Details/ }).click()
    await expect(banner).toContainText('may be out of date')
    // Your changes: one line per row, the action on the label's line.
    for (const term of ['Category', 'Merchant', 'Own transfer']) {
      const dt = p.locator('dt', { hasText: term }).first()
      const h = (await dt.locator('..').boundingBox())!.height
      expect(h, term + ' row height').toBeLessThanOrEqual(48)
    }
    await expect(p.getByRole('button', { name: 'How it was found' })).toBeVisible()
  })

  test('the Toast sits beside the panel, never over it; the count stays put when Clear appears; the payee link replaces the entry', async ({ page }) => {
    await stub(page, { markDelay: 200 })
    await page.goto('/transactions/t05')
    const summary = page.getByTestId('tx-summary')
    // Measured once it has its text: an empty line sits at the row's centre, 9 px lower.
    await expect(summary).toHaveText('14 transactions, newest first')
    const y0 = (await summary.boundingBox())!.y
    await panel(page).getByTestId('transfer-mark').getByRole('button', { name: 'Mark as own transfer' }).click()
    const toast = page.locator('[data-toast]').filter({ hasText: 'Marked as own transfer' })
    await expect(toast).toBeVisible()
    const [t, a] = await boxesTogether(page, toast, page.getByRole('complementary', { name: 'Transaction details' }))
    expect(t.x + t.width, 'the Toast ends left of the panel').toBeLessThanOrEqual(a.x)
    await shot(page, 'transactions-1440-light-toast')
    await toast.getByRole('button', { name: 'Dismiss notification' }).click()
    await page.getByRole('combobox', { name: 'Direction' }).selectOption('out')
    await expect(page.getByRole('button', { name: 'Clear', exact: true })).toBeVisible()
    expect((await summary.boundingBox())!.y).toBe(y0)
    const before = await page.evaluate(() => history.length)
    await row(page, 't07').getByRole('link').click()
    await expect(page).toHaveURL(/\/transactions\/t07\?/)
    expect(await page.evaluate(() => history.length)).toBe(before)
  })

  for (const theme of ['light', 'dark'] as const) {
    test('a marked own transfer is one line with one way back, Remove mark (' + theme + ')', async ({ page }) => {
      await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/transactions/t03')
      const mark = panel(page).getByTestId('transfer-mark')
      await expect(mark).toContainText('Own transfer')
      await expectOneLine(page)
      await expect(mark.getByRole('button')).toHaveCount(1)
      await expect(mark.getByRole('button', { name: 'Remove mark' })).toBeVisible()
      await expect(mark.getByRole('button', { name: 'Not a transfer' })).toHaveCount(0)
      await shot(page, 'transactions-1440-' + theme + '-marked')
    })
  }

  for (const theme of ['light', 'dark'] as const) {
    test('the filter bar: one chevron style, dates as YYYY-MM-DD with a calendar button (' + theme + ')', async ({ page }) => {
      await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/transactions')
      // Every select of the bar draws the design system's chevron, not the browser's arrow.
      await show(page)
      for (const name of ['Account', 'Category', 'Direction', 'Reporting']) {
        const look = await page.getByRole('combobox', { name }).evaluate((e) => { const s = getComputedStyle(e); return { appearance: s.appearance, image: s.backgroundImage.startsWith('url(') } })
        expect(look, name).toEqual({ appearance: 'none', image: true })
      }
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: /^Dates/ }).click()
      const from = page.getByRole('textbox', { name: 'From date' })
      await expect(from).toHaveAttribute('placeholder', 'YYYY-MM-DD')
      await expect(page.getByRole('button', { name: 'Choose the from date' })).toBeVisible()
      await from.fill('20261101')
      await expect(page).toHaveURL(/from=2026-11-01/)
      const to = page.getByRole('textbox', { name: 'To date' })
      await to.fill('2026-11')
      await expect(page.getByText('Not applied: write the date as YYYY-MM-DD.')).toBeVisible()
      await expect(page).not.toHaveURL(/to=/)
      await shot(page, 'transactions-1440-' + theme + '-dates')
      await to.fill('2026-11-10')
      await expect(page).toHaveURL(/to=2026-11-10/)
      await expect(page.getByRole('button', { name: /^Dates/ })).toContainText('2026-11-01 – 2026-11-10')
      await axe(page, 'dates popover, ' + theme)
    })
  }

  test('the amount order says what it does: high to low, per currency', async ({ page }) => {
    await stub(page)
    await page.goto('/transactions?order=amount_desc')
    await expect(page.getByTestId('tx-summary')).toHaveText('14 transactions, amount high to low (money in first), per currency')
    await expect(page.getByTestId('tx-summary')).not.toContainText('largest')
  })
})

// A long feed under the fixed tab bar (WCAG 2.4.11): every row that gets the focus is brought above the bar.
for (const { width, height, text } of tabBarModes) {
  test.describe('the feed under the tab bar, ' + width + ' px, ' + text + ' % text', () => {
    test.use({ viewport: { width, height } })

    test('tabbing through never leaves a row behind the bar', async ({ page }) => {
      test.setTimeout(120_000)
      if (text !== 100) {
        await page.addInitScript((size) => {
          document.addEventListener('DOMContentLoaded', () => {
            const s = document.createElement('style')
            s.textContent = 'html { font-size: ' + size + '% }'
            document.head.append(s)
          })
        }, text)
      }
      await stub(page, { txs: fifty() })
      await page.goto('/transactions')
      await expect(page.getByTestId('tx-feed').getByRole('listitem').first()).toBeVisible()
      expect(await expectFocusClearOfTabBar(page, 'transactions')).toBeGreaterThan(50)
      // Focus moved by code, and what is scrolled to as an anchor link does, land above the bar too.
      const bar = (await page.locator('[data-shell="tabs"]').boundingBox())!
      const row = page.getByTestId('tx-feed').getByRole('listitem').nth(20).getByRole('link').first()
      for (const move of ['focus', 'scroll to'] as const) {
        const bottom = await row.evaluate((el: HTMLElement, how) => {
          ;(document.activeElement as HTMLElement | null)?.blur()
          window.scrollTo(0, 0)
          if (how === 'focus') el.focus()
          else el.scrollIntoView({ block: 'end' })
          return el.getBoundingClientRect().bottom
        }, move)
        expect(bottom, move + ': above the tab bar').toBeLessThanOrEqual(bar.y + 0.5)
      }
    })
  })
}

test.describe('phone round 1 fixes', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  test('the Toast on the transaction page is at the top, off what it confirms; the stale banner is at most two lines', async ({ page }) => {
    await stub(page, { markDelay: 200 })
    await page.goto('/transactions')
    expect((await page.getByTestId('freshness-summary').boundingBox())!.height).toBeLessThanOrEqual(60)
    await page.goto('/transactions/t05')
    const mine = page.getByTestId('transaction-panel')
    await mine.getByTestId('transfer-mark').scrollIntoViewIfNeeded()
    await mine.getByRole('button', { name: 'Mark as own transfer' }).click()
    const toast = page.locator('[data-toast]').filter({ hasText: 'Marked as own transfer' })
    await expect(toast).toBeVisible()
    const [t, m] = await boxesTogether(page, toast, mine.getByTestId('transfer-mark'))
    expect(t.y + t.height <= m.y || t.y >= m.y + m.height, 'the Toast does not cover the Own transfer row').toBe(true)
    await shot(page, 'transactions-390-light-toast')
  })
})

// Design review round 2 (PR #302): on the phone page the Toast sits below the back link, and a marked own transfer is
// one line with one way back at 390, 360 and 320.
for (const vp of [{ width: 390, height: 844 }, { width: 360, height: 780 }, { width: 320, height: 640 }]) {
  test.describe('the transaction page at ' + vp.width, () => {
    test.use({ viewport: vp, deviceScaleFactor: 2 })
    for (const theme of vp.width === 390 ? (['light', 'dark'] as const) : (['dark'] as const)) {
      test('the marked row is one line; the Toast after Remove leaves the back link and the row in view (' + theme + ')', async ({ page }) => {
        await stub(page, { markDelay: 200 })
        await page.emulateMedia({ colorScheme: theme })
        await page.goto('/transactions/t03')
        const mark = page.getByTestId('transfer-mark')
        await expect(mark).toContainText('Own transfer')
        await mark.scrollIntoViewIfNeeded()
        // At 320 the chip and Remove wrap under the term (no room beside it); from 360 up they share its line.
        if (vp.width >= 360) await expectOneLine(page)
        await expect(mark.getByRole('button')).toHaveCount(1)
        await shot(page, 'transactions-' + vp.width + '-' + theme + '-marked')
        await mark.getByRole('button', { name: 'Remove mark' }).click()
        const toast = page.locator('[data-toast]').filter({ hasText: 'Transfer mark removed' })
        await expect(toast).toBeVisible()
        const [t, back, m] = await boxesTogether(page, toast, page.getByRole('link', { name: 'Transactions', exact: true }).first(), mark)
        expect(t.y, 'the Toast starts below the back link').toBeGreaterThanOrEqual(back.y + back.height)
        expect(t.y + t.height <= m.y || t.y >= m.y + m.height, 'the Toast does not cover the Own transfer row').toBe(true)
        await shot(page, 'transactions-' + vp.width + '-' + theme + '-toast')
        // Undo from the Toast puts the mark back (the Toast is reachable: nothing covers its button).
        await toast.getByRole('button', { name: /Undo/ }).click()
        await expect(mark.getByRole('button', { name: 'Remove mark' })).toBeVisible()
      })
    }
  })
}

// The Dates popover belongs to the desktop filter bar (from 1024 px; a phone has the Filters sheet): large text in a
// short window leaves it less room than it needs.
test.describe('the Dates popover', () => {
  test.use({ viewport: { width: 1024, height: 600 }, hasTouch: true })
  test('everything in it can be reached in a short window with large text', async ({ page }) => {
    await reflowSetUp(page, 'light')
    await page.setViewportSize({ width: 1024, height: 600 })
    await stub(page)
    await page.goto('/transactions?from=2026-11-01&to=2026-11-10')
    const trigger = page.getByRole('button', { name: /^Dates/ })
    await trigger.focus()
    await page.keyboard.press('Enter')
    const popover = page.getByRole('dialog', { name: 'Dates' })
    const first = popover.getByText('Dates', { exact: true })
    const last = popover.getByRole('button', { name: 'Any dates' })
    const from = popover.getByRole('textbox', { name: 'From date' })
    await expect(popover.getByRole('button').first()).toBeFocused()
    await expectPopoverInReach(page, popover, first, last, '1024x600')
    // By keyboard: Tab brings each control into view, and from a button the arrow keys scroll back to the start.
    await from.focus()
    for (const control of [
      popover.getByRole('button', { name: 'Choose the from date' }),
      popover.getByRole('textbox', { name: 'To date' }),
      popover.getByRole('button', { name: 'Choose the to date' }),
      last,
    ]) {
      await page.keyboard.press('Tab')
      await expect(control).toBeFocused()
      await expect.poll(() => inPopoverView(control)).toBe(true)
    }
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowUp')
    await expect.poll(() => inPopoverView(first), { message: 'the start by keyboard' }).toBe(true)
    await page.keyboard.press('Escape')
    await expect(popover).toHaveCount(0)
    await expect(trigger).toBeFocused()
  })

  // One test per window height, so that each stays well under the 30 s limit: one test with all four heights took about
  // 18 s in CI and timed out twice on a busy machine (PR 409 review).
  for (const height of [600, 500, 400, 320]) {
    test('what has the focus is in view on opening, and scrolling past an end leaves the page, ' + height + ' px high', async ({ page }) => {
      await reflowSetUp(page, 'light')
      await page.setViewportSize({ width: 1024, height: 600 })
      await stub(page)
      await page.goto('/transactions?from=2026-11-01&to=2026-11-10')
      const trigger = page.getByRole('button', { name: /^Dates/ })
      const popover = page.getByRole('dialog', { name: 'Dates' })
      const from = popover.getByRole('textbox', { name: 'From date' })
      for (const block of ['start', 'center', 'end'] as const) {
        const at = height + ' px high, button at the ' + block
        await page.setViewportSize({ width: 1024, height })
        await page.waitForTimeout(200)
        await trigger.evaluate((el, b) => el.scrollIntoView({ block: b }), block)
        await trigger.focus()
        await page.keyboard.press('Enter')
        const focused = popover.getByRole('button').first()
        await expect(focused, at).toBeFocused()
        await expect.poll(() => inPopoverView(focused), { message: at + ': what has the focus is in view' }).toBe(true)
        if (block === 'center') {
          // From a field, where the arrows, Home and End move the caret.
          await from.focus()
          const before = await page.evaluate(() => window.scrollY)
          for (let i = 0; i < 4; i++) {
            await page.keyboard.press('PageDown')
            await page.waitForTimeout(250)
          }
          expect(await page.evaluate(() => window.scrollY), at + ': PageDown in the field').toBe(before)
          await popover.focus()
          await expectPageStays(page, popover, at)
        }
        await page.keyboard.press('Escape')
        await expect(popover).toHaveCount(0)
      }
    })
  }
})

test.describe('transactions at 320 (chip)', () => {
  test.use({ viewport: { width: 320, height: 640 } })
  test('the feed wraps the commitment name instead of cutting it', async ({ page }) => {
    await stub(page)
    await page.goto('/transactions')
    const chip = item(page, /Hosting Provider Ltd/).getByText('Review: Server hosting?')
    await expect(chip).toBeVisible()
    expect(await chip.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
  })
})

const sizes = [
  { name: '320 CSS px wide', viewport: { width: 320, height: 640 }, textScale: false },
  { name: '200% page zoom (640 CSS px)', viewport: { width: 640, height: 360 }, textScale: false },
  { name: '320 CSS px wide with 200% text size', viewport: { width: 320, height: 640 }, textScale: true },
  { name: '1024 CSS px wide', viewport: { width: 1024, height: 768 }, textScale: false },
]
for (const s of sizes) {
  test.describe('transactions at ' + s.name, () => {
    test.use({ viewport: s.viewport })
    test('nothing scrolls sideways or leaves the viewport, on the list and the transaction', async ({ page }) => {
      await stub(page)
      await page.goto('/transactions')
      if (s.textScale) await page.addStyleTag({ content: 'html { font-size: 200% }' })
      await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible()
      await expect(page.locator('[data-transaction-id="t02"]').first()).toBeVisible()
      await noOverflow(page)
      await axe(page, 'transactions at ' + s.name)
      if (s.name === '320 CSS px wide') {
        await shot(page, 'transactions-320-light', true)
        await page.emulateMedia({ colorScheme: 'dark' })
        await shot(page, 'transactions-320-dark', true)
        await page.emulateMedia({ colorScheme: 'light' })
      }
      await page.goto('/transactions/t02')
      if (s.textScale) await page.addStyleTag({ content: 'html { font-size: 200% }' })
      await expect(page.getByTestId('transaction-panel')).toBeVisible()
      await noOverflow(page)
    })
  })
}

// A refused id (resource.ValidID: a first character above 7) is taken out of the address before anything is sent or shown:
// no account is sent or listed as "not loaded", no category is sent, no chip and no Try again.
const REFUSED_ACCOUNT_ID = '9' + EVERYDAY!.slice(1)
const REFUSED_CATEGORY_ID = 'Z' + EVERYDAY!.slice(1)
test('an account and a category the server refuses are taken out of the address and never sent or shown', async ({ page }) => {
  const sent: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/transactions')) sent.push(r.url())
  })
  await stub(page)
  await page.goto('/transactions?account=' + REFUSED_ACCOUNT_ID + '&category=' + REFUSED_CATEGORY_ID + '&direction=out')
  await expect(page).toHaveURL(/\/transactions\?direction=out$/)
  await expect(row(page, 't01')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  await expect(page.getByText(REFUSED_ACCOUNT_ID)).toHaveCount(0)
  await expect(page.locator('option', { hasText: '(not loaded)' })).toHaveCount(0)
  expect(sent.length, 'the list asked the server').toBeGreaterThan(0)
  for (const u of sent) expect(u, u).not.toMatch(/account_id=|category_id=/)
})

// Screenshots for review (REFUSED_SHOTS_DIR, set by hand): the screen with refused ids in the address, both themes.
test('captures: Transactions with refused ids in the address, 1440 and 390 px and 320 px at 200% text, in both themes', async ({ page }) => {
  test.skip(!process.env.REFUSED_SHOTS_DIR, 'set REFUSED_SHOTS_DIR to capture the screens')
  const dir = process.env.REFUSED_SHOTS_DIR!
  const url = '/transactions?account=' + REFUSED_ACCOUNT_ID + '&category=' + REFUSED_CATEGORY_ID + '&direction=out'
  for (const theme of ['light', 'dark'] as const) {
    for (const c of [{ name: '1440-900', w: 1440, h: 900 }, { name: '390-844', w: 390, h: 844 }, { name: '320-200pct', w: 320, h: 640 }]) {
      const p = await page.context().newPage()
      await stub(p)
      if (c.name.startsWith('320')) await reflowSetUp(p, theme)
      else {
        await p.setViewportSize({ width: c.w, height: c.h })
        await p.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      }
      await p.goto(url)
      await expect(p.getByText('Corner Grocer').first()).toBeVisible()
      await p.waitForTimeout(300)
      await p.screenshot({ path: dir + '/transactions-refused-ids-' + c.name + '-' + theme + '.png' })
      await p.close()
    }
  }
})

// A rejection made in the panel: its notification is the only Undo here, so it says where the other one is. On the phone
// it is at the top of the page. With large text the page's header is tall there, so it may not start under the back
// link: its Undo would be behind the tab bar.
for (const size of [{ width: 1440, height: 900, text: 100 }, { width: 390, height: 844, text: 100 }, { width: 320, height: 640, text: 200 }]) {
  for (const theme of ['light', 'dark'] as const) {
    const at = size.width + (size.text > 100 ? '-t200-' : '-') + theme
    test('a rejection on the transaction page: Undo and Dismiss are on the screen and the other place is named, ' + at, async ({ page }) => {
      await page.setViewportSize(size)
      await page.emulateMedia({ colorScheme: theme })
      const { state } = await stub(page)
      await page.route('**/api/v1/payment-matches/m1/reject', (r) => {
        const row = state.txs.find((t) => t.id === 't02')!
        row.matches = []
        row.match_state = 'unmatched'
        return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...suggestion, state: 'rejected', version: 2, undo: 'unreject', undo_matches: null }) })
      })
      await page.goto('/transactions/t02')
      if (size.text > 100) await page.addStyleTag({ content: 'html { font-size: 200% }' })
      await panel(page).getByTestId('match-block').getByRole('button', { name: 'Reject' }).click()
      const toast = page.locator('[data-toast]').filter({ hasText: 'Rejected: Server hosting' })
      await expect(toast).toContainText('in Review under Recently decided')
      for (const name of ['Undo', 'Dismiss notification']) {
        const button = toast.getByRole('button', { name, exact: true })
        await expect(button, name).toBeInViewport({ ratio: 1 })
        expect(await button.evaluate((e) => {
          const b = e.getBoundingClientRect()
          return [b.top + 2, b.bottom - 2].every((y) => e.contains(document.elementFromPoint(b.x + b.width / 2, y)))
        }), name + ' is clear of the tab bar').toBe(true)
      }
      await noOverflow(page)
      await shot(page, 'undo-panel-rejected-' + at)
      await page.mouse.move(2, size.height / 2)
      await expect(toast).toHaveCount(0, { timeout: 15_000 })
      await shot(page, 'undo-panel-after-' + at)
    })
  }
}

// Lists load by themselves as their end comes near (ADR-0083): 150 rows in pages of 50.
// Newest first, as the server returns them: a further page only ever adds below.
const many = () => Array.from({ length: 150 }, (_, i) => {
  const date = new Date(Date.parse(now) - Math.floor(i / 3) * 864e5).toISOString().slice(0, 10)
  return { ...renderRows()[i % 14]!, id: 'p' + String(i).padStart(3, '0'), date, booking_date: date }
})
for (const vp of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }]) {
  test.describe('scrolling through the transactions, ' + vp.name, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } })

    test('the next page loads once as the end comes near, a failure waits for Try again, and Back returns to the place', async ({ page }) => {
      let down = true
      const { requests } = await stub(page, { txs: many(), pageSize: 50, pageFails: () => down })
      const pages = () => requests.map((q) => new URLSearchParams(q).get('cursor'))
      await page.goto('/transactions')
      const rows = vp.name === 'desktop' ? page.locator('tr[data-transaction-id]') : page.locator('li[data-transaction-id]')
      await expect(rows).toHaveCount(50)
      await settled(page)
      // The first page fills the screen: nothing more is asked for.
      expect(pages()).toEqual([null])

      const toEnd = () => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      await toEnd()
      await expect(page.getByRole('alert').filter({ hasText: 'Could not load more transactions' })).toBeVisible()
      // No automatic repeat, also when the person scrolls away and back.
      await page.evaluate(() => window.scrollTo(0, 0))
      await toEnd()
      await page.waitForTimeout(500)
      expect(pages()).toEqual([null, '50'])

      down = false
      const row = rows.nth(45)
      const top = (await row.boundingBox())!.y
      await page.getByRole('button', { name: 'Try again' }).click()
      await expect(rows).toHaveCount(100)      // What was being read did not move, and the page did not run on to the next one.
      expect(Math.abs((await row.boundingBox())!.y - top)).toBeLessThan(2)
      await settled(page)
      expect(pages()).toEqual([null, '50', '50'])
      await expect(page.getByText('100 loaded, more available')).toBeVisible()

      await toEnd()
      await expect(rows).toHaveCount(150)
      await expect(page.getByText('150 loaded, that is all of them')).toBeVisible()
      expect(pages()).toEqual([null, '50', '50', '100'])

      if (vp.name === 'phone') {
        const tap = rows.nth(120).locator('a')
        await tap.scrollIntoViewIfNeeded()
        await settled(page)
        const at = await page.evaluate(() => window.scrollY)
        await tap.click()
        await expect(panel(page)).toBeVisible()
        await page.goBack()
        await expect(rows).toHaveCount(150)
        await expect.poll(() => page.evaluate(() => window.scrollY), 'window scroll after Back').toBe(at)
      }
    })
  })
}
