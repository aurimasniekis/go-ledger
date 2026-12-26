import { boxesTogether } from './boxes'
import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'
import { expectBreadcrumbClear, expectNoSideways, expectTextInCards, reflowSetUp, reflowThemes } from './reflow'

// Accounts and account detail (spec v2 6.1, 6.2 and the PurposeControl of 4.2, slice S4) against the real embedded UI with
// the API stubbed in the browser, using the invented data of the v2 renders (accounts-*, account-*): two banks, three
// day-to-day accounts in two currencies, two savings accounts, an emergency fund set by the person on a savings account,
// and a card. It checks the S4 done-when in a browser: server totals per group, the PurposeControl's Saving…, Toast and
// Undo, "Use bank default", the 409 notice, offline, read-only, the consent tone and the chart's Table view, plus axe and
// no sideways scrolling at 320 px. ACCOUNTS_SHOTS_DIR, when set, receives the captures for the side-by-side.
const now = '2026-11-18T07:42:00Z'
const fetched = '2026-11-17T13:42:00Z'
const northFetched = '2026-11-15T07:42:00Z'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const gbp = (amount: string) => ({ amount, currency: 'GBP' })
type M = { amount: string; currency: string }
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
const savingsType = { product: 'Savings account', provider_account_type: 'SVGS', purpose: 'savings', default_purpose: 'savings' }
const emergencyId = 'a6'
const accountsData = () => [
  acct('a1', 'Everyday account', '4821', eur('2431.18')),
  acct('a2', 'Bills account', '7310', eur('864.20')),
  acct('a3', 'UK current account', '2206', gbp('1284.90'), {
    connection_id: 'k2', institution: northBank, freshness: freshness(northFetched, 'stale'), transactions_through: '2026-11-14',
    balances: [{ type: 'booked', amount: gbp('1284.90'), reference_date: '2026-11-14', obtained_at: northFetched }],
  }),
  acct('a4', 'Rainy-day savings', '0094', eur('12650.00'), savingsType),
  acct('a5', 'Holiday savings', '5532', eur('1940.55'), savingsType),
  acct(emergencyId, 'Emergency fund', '0388', eur('5000.00'), {
    ...savingsType, purpose: 'emergency_fund', purpose_source: 'user', purpose_version: 2, purpose_set_at: '2026-11-02T18:20:00Z',
    balances: [{ type: 'booked', amount: eur('5000.00'), reference_date: '2026-11-17', obtained_at: fetched }, { type: 'available', amount: eur('5000.00'), reference_date: '2026-11-17', obtained_at: fetched }],
  }),
  acct('a7', 'Example card', '1145', eur('-412.37'), { product: 'Credit card', provider_account_type: 'CARD', purpose: 'credit_card', default_purpose: 'credit_card' }),
]
const group = (purpose: string, counts: boolean, total: M, n: number, asOf = '2026-11-17', at = fetched, owed = false) => ({
  purpose, counts_toward_balance: counts, owed, total, account_count: n, stale_account_count: at === fetched ? 0 : n, balance_as_of: asOf, oldest_balance_obtained_at: at,
})
const outlookAccount = (a: ReturnType<typeof acct>) => ({
  id: a.id, connection_id: a.connection_id, name: a.name, institution: a.institution.name, currency: a.currency, purpose: a.purpose, purpose_source: a.purpose_source,
  provider_account_type: a.provider_account_type, balances: a.balances.map((b) => ({ ...b, provider_type: 'CLBD' })),
  counted: a.purpose === 'day_to_day', not_counted_reason: a.purpose === 'day_to_day' ? null : a.purpose === 'credit_card' ? 'owed' : 'purpose_not_counted',
  freshness: { ...a.freshness, last_error_kind: null, last_error_code: null },
})
const zero = (c: string) => ({ amount: '0.00', currency: c })
const outlook = (savingsCounts = false) => ({
  as_of: '2026-11-18', notice: 'Outlook against recorded commitments.', slice: null, window: { from: '2026-11', through: '2026-11', truncated: false, not_recorded_count: 0 },
  currencies: [
    { currency: 'EUR', still_due: zero('EUR'), overdue: zero('EUR'), upcoming: zero('EUR'), overdue_count: 0, unconverted_evidence_count: 0,
      balance: eur(savingsCounts ? '17885.93' : '3295.38'), balance_less_still_due: eur(savingsCounts ? '17885.93' : '3295.38'), account_count: savingsCounts ? 4 : 2, stale_account_count: 0,
      oldest_balance_obtained_at: fetched, overdue_months: [], balance_as_of: '2026-11-17', payments_after_balance: { count: 0, amount: zero('EUR') },
      by_purpose: [group('day_to_day', true, eur('3295.38'), 2), group('savings', savingsCounts, eur('14590.55'), 2), group('emergency_fund', false, eur('5000.00'), 1), group('credit_card', false, eur('-412.37'), 1, '2026-11-17', fetched, true)] },
    { currency: 'GBP', still_due: zero('GBP'), overdue: zero('GBP'), upcoming: zero('GBP'), overdue_count: 0, unconverted_evidence_count: 0,
      balance: gbp('1284.90'), balance_less_still_due: gbp('1284.90'), account_count: 1, stale_account_count: 1, oldest_balance_obtained_at: northFetched, overdue_months: [],
      balance_as_of: '2026-11-14', payments_after_balance: { count: 0, amount: zero('GBP') }, by_purpose: [group('day_to_day', true, gbp('1284.90'), 1, '2026-11-14', northFetched)] },
  ],
  balances: { shown: true, note: '', stale_after_seconds: 86400, counted_purposes: savingsCounts ? ['day_to_day', 'savings'] : ['day_to_day'] },
  accounts: accountsData().map(outlookAccount), converted: null, planned_outflows: { included: false, note: '' }, freshness: { computed_at: now, occurrences_changed_at: null },
})
const settings = (savingsCounts = false) =>
  ['day_to_day', 'savings', 'emergency_fund', 'credit_card', 'loan', 'investment', 'other'].map((p) => ({
    purpose: p, counts_toward_balance: p === 'day_to_day' || (p === 'savings' && savingsCounts), owed: p === 'credit_card' || p === 'loan',
    default: !(p === 'savings' && savingsCounts), set_at: null, version: p === 'savings' && savingsCounts ? 1 : null,
  }))
const connection = (id: string, institution: typeof exampleBank, accounts: unknown[], over: Record<string, unknown> = {}) => ({
  id, provider: 'enable_banking', application: 'app', mode: 'app', environment: 'production', account_access: 'all', institution, status: 'active', needs_reconnect: false, freshness: 'fresh',
  consent_granted_at: '2026-09-03T10:00:00Z', consent_valid_until: '2026-12-02T10:00:00Z', consent_expires_soon: true, last_error: null, accounts, last_refresh_run: null, refresh_running: false,
  refresh_available_at: null, schedule: null, as_of: now, version: 1, created_at: '2026-09-03T10:00:00Z', updated_at: fetched, ...over,
})
// A deterministic booked-balance series: each step holds for a few days, like a bank's daily figures.
const DAY = 86_400_000
function series(id: string, steps: number[], days = 90) {
  const end = Date.parse(fetched)
  return steps.map((v, i) => {
    const at = new Date(end - Math.round(((steps.length - 1 - i) * days * DAY) / (steps.length - 1))).toISOString()
    return { id: id + '-' + i, account_id: id, type: 'booked', provider_type: 'CLBD', amount: { amount: v.toFixed(2), currency: id === 'a3' ? 'GBP' : 'EUR' }, reference_date: at.slice(0, 10), obtained_at: at }
  })
}
const SERIES: Record<string, number[]> = {
  a1: [2310, 2290, 2650, 2580, 2490, 2450, 2470, 2431.18],
  a2: [820, 820, 1400, 1400, 900, 864.2, 864.2, 864.2],
  a3: [1600, 1600, 1580, 1580, 1300, 1300, 1290, 1284.9],
  a4: [10500, 10500, 10500, 10500, 10500, 12650, 12650, 12650],
  a5: [1940.55, 1940.55, 1940.55, 1940.55, 1940.55, 1940.55],
  a6: [500, 500, 1500, 1500, 2500, 2500, 3500, 3500, 3500, 5000, 5000],
  a7: [-150, -210, -300, -380, -412.37],
}
const grantsAll = ['audit:read', 'commitments:read', 'commitments:write', 'connections:read', 'connections:write', 'banking:read', 'settings:read', 'settings:write', 'users:read', 'tokens:read', 'merchants:read', 'organisation:read', 'rules:read', 'rates:read', 'decisions:read']

interface Opts { grants?: string[]; purposeReply?: (method: string, body: unknown) => { status: number; json: unknown } | undefined }
async function stub(page: Page, o: Opts = {}) {
  const body = (json: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(json) })
  const state = { accounts: accountsData(), savingsCounts: false }
  await page.clock.setFixedTime(new Date(now))
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) =>
    r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: o.grants ?? grantsAll, username: 'alice', display_name: 'Alice Lindqvist', reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-18' } })))
  await page.route('**/api/v1/attention', (r) =>
    r.fulfill(body({ as_of: '2026-11-18', matches: { suggested: 4, needs_review: 0, to_review: 4 }, suggestions_pending: 0, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null })))
  await page.route('**/api/v1/outlook*', (r) => r.fulfill(body(outlook(state.savingsCounts))))
  await page.route('**/api/v1/bank-connections*', (r) =>
    r.fulfill(body({ items: [connection('k1', exampleBank, state.accounts.filter((a) => a.connection_id === 'k1')), connection('k2', northBank, state.accounts.filter((a) => a.connection_id === 'k2'), { freshness: 'stale', consent_valid_until: '2027-03-01T10:00:00Z', consent_expires_soon: false })], next_cursor: null })))
  await page.route('**/api/v1/bank-account-purposes', (r) => r.fulfill(body({ items: settings(state.savingsCounts) })))
  await page.route('**/api/v1/bank-account-purposes/savings', (r) => {
    state.savingsCounts = (r.request().postDataJSON() as { counts_toward_balance: boolean }).counts_toward_balance
    return r.fulfill(body(settings(state.savingsCounts)[1]))
  })
  await page.route(/\/api\/v1\/bank-accounts(\?.*)?$/, (r) => r.fulfill(body({ items: state.accounts, next_cursor: null })))
  await page.route(/\/api\/v1\/bank-accounts\/[^/?]+$/, (r) => {
    const id = new URL(r.request().url()).pathname.split('/').pop()!
    return r.fulfill(body(state.accounts.find((a) => a.id === id)))
  })
  await page.route(/\/api\/v1\/bank-accounts\/[^/]+\/balances/, (r) => {
    const id = new URL(r.request().url()).pathname.split('/')[4]!
    const days = Date.parse(fetched) - Date.parse(new URL(r.request().url()).searchParams.get('obtained_at[gte]') ?? fetched) > 40 * DAY ? 90 : 30
    const steps = SERIES[id] ?? []
    return r.fulfill(body({ items: series(id, days === 90 ? steps : steps.slice(-5), days), next_cursor: null }))
  })
  await page.route(/\/api\/v1\/bank-accounts\/[^/]+\/purpose$/, (r) => {
    const id = new URL(r.request().url()).pathname.split('/')[4]!
    const a = state.accounts.find((x) => x.id === id)!
    const method = r.request().method()
    const custom = o.purposeReply?.(method, r.request().postDataJSON())
    if (custom) return r.fulfill(body(custom.json, custom.status))
    if (method === 'PUT') {
      const purpose = (r.request().postDataJSON() as { purpose: string }).purpose
      Object.assign(a, { purpose, purpose_source: 'user', purpose_version: (a.purpose_version ?? 0) + 1, purpose_set_at: '2026-11-17T09:00:00Z' })
    } else if (method === 'DELETE') {
      Object.assign(a, { purpose: a.default_purpose, purpose_source: 'provider', purpose_version: null, purpose_set_at: null })
    }
    return r.fulfill(body(a))
  })
  await page.route('**/api/v1/audit*', (r) =>
    r.fulfill(body({ items: [{ id: 'au1', action: 'bank_account.purpose_set', actor_kind: 'user', actor_user_id: 'u1', actor_token_id: null, target_type: 'bank_account', target_id: emergencyId,
      at: '2026-11-02T18:20:00Z', details: { purpose: 'emergency_fund', previous: 'savings', default_purpose: 'savings' } }], next_cursor: null })))
  await page.route(/\/api\/v1\/transactions(\?.*)?$/, (r) => {
    const tx = (id: string, date: string, amount: string) => ({
      source: 'bank', id, account_id: emergencyId, connection_id: 'k1', booking_status: 'booked', provider_status: 'BOOK', amount: eur(amount), instructed_amount: null, date, booking_date: date,
      value_date: null, transaction_date: null, description: 'STANDING ORDER 0388', counterparty: 'Everyday account', bank_text_redacted: false, countable: true, superseded_by: null,
      provenance: { provider: 'enable_banking', connection_id: 'k1', account_id: emergencyId, key_kind: 'entry_reference', entry_reference: 'r' + id, provider_transaction_id: null, imported_at: fetched },
      freshness: { state: 'fresh', stale: false, account_last_success_at: fetched, last_seen_at: fetched, reported: true, no_longer_reported_at: null },
      match_state: 'unmatched', matches: [], matches_redacted: false, links: { self: '', payment_matches: '', merchant: '' },
    })
    return r.fulfill(body({ items: [tx('t1', '2026-11-16', '100.00'), tx('t2', '2026-10-16', '500.00'), tx('t3', '2026-09-16', '500.00')], next_cursor: null }))
  })
  return state
}

const shot = async (page: Page, name: string) => {
  const dir = process.env.ACCOUNTS_SHOTS_DIR
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png' })
}
const noSideways = async (page: Page) => {
  const { scroll, client, wide } = await page.evaluate(() => {
    const client = document.documentElement.clientWidth
    const wide = [...document.querySelectorAll('main *')]
      .filter((e) => e.getBoundingClientRect().right > client + 0.5)
      .slice(0, 6)
      .map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 50) + '[' + (e.textContent ?? '').slice(0, 30) + ']')
    return { scroll: document.documentElement.scrollWidth, client, wide: wide.join('; ') }
  })
  expect(scroll, 'no horizontal scrolling: ' + wide).toBeLessThanOrEqual(client)
}
async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
  expect(results.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')), label + ': axe violations').toEqual([])
}
const openAccounts = async (page: Page, theme: 'light' | 'dark' = 'light') => {
  await page.emulateMedia({ colorScheme: theme })
  await page.goto('/accounts')
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible()
  await expect(page.getByTestId('group-totals-day_to_day')).toContainText('3 295.38')
  await expect(page.getByTestId('what-counts')).toBeVisible()
  await page.waitForLoadState('networkidle')
}
const openAccount = async (page: Page, theme: 'light' | 'dark' = 'light') => {
  await page.emulateMedia({ colorScheme: theme })
  await page.goto('/accounts/' + emergencyId)
  await expect(page.getByRole('heading', { level: 1, name: /Emergency fund/ })).toBeVisible()
  await expect(page.getByTestId('balance-chart')).toBeVisible()
  await page.waitForLoadState('networkidle')
}

for (const theme of ['light', 'dark'] as const) {
  test.describe('1440x900, ' + theme, () => {
    test.use({ viewport: { width: 1440, height: 900 } })
    test('accounts: groups with server totals, bank type beside your purpose, banks and what counts', async ({ page }) => {
      await stub(page)
      await openAccounts(page, theme)
      await expect(page.getByTestId('group-totals-day_to_day')).toContainText('1 284.90')
      await expect(page.getByTestId('group-totals-savings')).toContainText('14 590.55')
      await expect(page.getByRole('region', { name: 'Balance · EUR' })).toContainText('3 295.38')
      const emergencyRow = page.getByTestId('account-row').filter({ hasText: 'Emergency fund' })
      await expect(emergencyRow).toContainText('bank type Savings (SVGS)')
      await expect(emergencyRow).toContainText('Set by you')
      await expect(page.getByTestId('bank-consent').first()).toHaveAttribute('data-soon', 'true')
      await noSideways(page)
      await shot(page, 'accounts-1440-' + theme)
      // The tile row stays near the render's 195 px (design review S4 S1): no tile grows past 200 px.
      const heights = await page.evaluate(() => [...document.querySelectorAll('[data-testid="accounts-tiles"] > section')].map((s) => Math.round(s.getBoundingClientRect().height)))
      expect(Math.max(...heights), 'tile row height ' + heights.join(', ')).toBeLessThanOrEqual(200)
      if (theme === 'light') await axe(page, 'accounts 1440')
    })

    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      test('no Refresh all while every bank needs reconnecting, ' + width, async ({ page }) => {
        await page.setViewportSize({ width, height })
        await stub(page)
        const ended = (id: string, bank: typeof exampleBank) => connection(id, bank, [], { status: 'reconnect_required', freshness: 'reconnect_required', needs_reconnect: true, consent_expires_soon: false })
        await page.route(/\/api\/v1\/bank-connections(\?.*)?$/, (r) => r.fulfill({ json: { items: [ended('k1', exampleBank), ended('k2', northBank)], next_cursor: null } }))
        await openAccounts(page, theme)
        const banks = page.getByRole('region', { name: 'Banks' })
        await expect(banks.getByRole('link', { name: /^Reconnect / })).toHaveCount(2)
        await expect(banks.getByRole('button', { name: 'Refresh all' })).toHaveCount(0)
        await banks.scrollIntoViewIfNeeded()
        await shot(page, 'accounts-all-reconnect-' + width + '-' + theme)
      })
    }
    test('account detail: tiles, chart and the purpose control', async ({ page }) => {
      await stub(page)
      await openAccount(page, theme)
      await expect(page.getByTestId('purpose-set-by-you')).toContainText('You set Emergency fund on 2026-11-02')
      await expect(page.getByTestId('purpose-provenance')).toContainText('Bank reports SVGS (savings account), so the default is Savings.')
      await noSideways(page)
      await shot(page, 'account-1440-' + theme)
      if (theme === 'light') await axe(page, 'account 1440')
    })
    test('a lone balance sits beside Bank data from sm up', async ({ page }) => {
      await stub(page)
      await page.goto('/accounts/a4')
      await expect(page.getByTestId('balance-booked')).toBeVisible()
      const [balance, bank] = await tileBoxes(page)
      expect(bank!.x, 'Bank data starts beside the balance').toBeGreaterThan(balance!.x + 50)
      expect(bank!.top, 'Bank data is on the balance row').toBeLessThan(balance!.bottom)
    })
    test('Settings › Purposes: switches drawn inside their tracks', async ({ page }) => {
      await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/admin/settings/purposes')
      await expect(page.getByRole('switch', { name: 'Savings' })).toBeVisible()
      expect(await switchGeometry(page, 'Savings')).toEqual({ inside: true, side: 'left' })
      await shot(page, 'purposes-1440-' + theme)
      if (theme === 'dark') await axe(page, 'purposes 1440 dark')
    })
  })
  test.describe('390x844, ' + theme, () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
    test('accounts and account detail on a phone', async ({ page }) => {
      await stub(page)
      await openAccounts(page, theme)
      await noSideways(page)
      await shot(page, 'accounts-390-' + theme)
      await openAccount(page, theme)
      await expect(page.getByTestId('purpose-summary')).toContainText('Emergency fund')
      await noSideways(page)
      await shot(page, 'account-390-' + theme)
      if (theme === 'dark') await axe(page, 'account 390 dark')
      await page.goto('/admin/settings/purposes')
      expect(await switchGeometry(page, 'Savings')).toEqual({ inside: true, side: 'left' })
      await noSideways(page)
      await shot(page, 'purposes-390-' + theme)
    })
    test('Booked and Available share a row above Bank data at 390 (' + theme + ')', async ({ page }) => {
      await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/accounts/' + emergencyId)
      await expect(page.getByTestId('balance-available')).toBeVisible()
      const [booked, available, bank] = await tileBoxes(page)
      expect(Math.abs(available!.top - booked!.top), 'Booked and Available share a row').toBeLessThan(1)
      expect(available!.x, 'Available sits beside Booked').toBeGreaterThan(booked!.x + 50)
      expect(bank!.top, 'Bank data sits below both balances').toBeGreaterThanOrEqual(Math.max(booked!.bottom, available!.bottom))
      await noSideways(page)
    })
    test('a lone balance stacks above Bank data at 390 (' + theme + ')', async ({ page }) => {
      await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/accounts/a4')
      await expect(page.getByTestId('balance-booked')).toBeVisible()
      const [balance, bank] = await tileBoxes(page)
      expect(Math.abs(bank!.x - balance!.x), 'the two tiles share a left edge').toBeLessThan(1)
      expect(bank!.top, 'Bank data sits below the balance').toBeGreaterThanOrEqual(balance!.bottom)
      await noSideways(page)
      await shot(page, 'account-lone-390-' + theme)
    })
  })
}

test.describe('320 px', () => {
  test.use({ viewport: { width: 320, height: 720 } })
  test('nothing scrolls sideways on either screen, and the purpose sheet opens', async ({ page }) => {
    await stub(page)
    await openAccounts(page)
    await noSideways(page)
    await shot(page, 'accounts-320-light')
    await openAccount(page)
    await noSideways(page)
    // "•• 0388" stays on one line after the name.
    const lines = await page.getByRole('heading', { level: 1 }).locator('.whitespace-nowrap').evaluate((e) => e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight))
    expect(lines, 'the masked suffix sits on one line').toBeLessThan(1.5)
    await shot(page, 'account-320-light')
    // "Change" shares the line with "Purpose" and the chip at 320 px, rather than wrapping onto a line of its own.
    const summary = page.getByTestId('purpose-summary')
    const [label, change] = await boxesTogether(page, summary.getByText('Purpose', { exact: true }), summary.getByRole('button', { name: 'Change purpose' }))
    const centre = (b: { y: number; height: number }) => b.y + b.height / 2
    expect(Math.abs(centre(change!) - centre(label!)), 'Change is on the line of Purpose').toBeLessThan(20)
    await summary.getByRole('button', { name: 'Change purpose' }).click()
    const sheet = page.getByRole('dialog', { name: 'Purpose' })
    await expect(sheet.getByRole('radio', { name: /^Emergency fund/ })).toBeChecked()
    await noSideways(page)
    await shot(page, 'account-320-sheet-light')
    await page.keyboard.press('Escape')
    await openAccounts(page, 'dark')
    await shot(page, 'accounts-320-dark')
    await openAccount(page, 'dark')
    await shot(page, 'account-320-dark')
  })
})

test.describe('320 px at 200 % text', () => {
  test.use({ viewport: { width: 320, height: 720 } })
  test('both screens reflow without sideways scrolling', async ({ page }) => {
    await stub(page)
    await openAccounts(page)
    await page.addStyleTag({ content: 'html { font-size: 200% }' })
    await noSideways(page)
    await shot(page, 'accounts-320-200pct')
    await openAccount(page)
    await page.addStyleTag({ content: 'html { font-size: 200% }' })
    await noSideways(page)
    await shot(page, 'account-320-200pct')
  })
})

// Account detail at 200 % text: the balance tiles' row is narrow beside the purpose column at 1440, and the purpose rows
// are narrow everywhere, so text must wrap rather than run out of its card or over other text. A long bank name too.
for (const [width, height] of [[1440, 900], [1280, 800], [1024, 768], [390, 844], [320, 720]] as const) {
  for (const theme of reflowThemes) {
    test.describe('account detail ' + width + ' px at 200 % text, ' + theme, () => {
      test('text stays in its card', async ({ page }) => {
        await reflowSetUp(page, theme)
        await page.setViewportSize({ width, height })
        const state = await stub(page)
        const account = state.accounts.find((a) => a.id === emergencyId)!
        account.institution = { ...account.institution, name: 'Cooperative Savings and Agricultural Credit Bank of the Northern Lakelands' }
        await openAccount(page, theme)
        const label = 'account detail ' + width + ' ' + theme
        await expectNoSideways(page, label)
        await expectTextInCards(page.locator('main'), label)
        await shot(page, 'account-' + width + '-200pct-' + theme)
        const dir = process.env.ACCOUNTS_SHOTS_DIR
        if (dir) await page.screenshot({ path: dir + '/account-' + width + '-200pct-' + theme + '-full.png', fullPage: true })
        if (width < 1024) {
          await page.getByRole('button', { name: 'Change purpose' }).click()
          const sheet = page.getByRole('dialog', { name: 'Purpose' })
          await expect(sheet.getByRole('radio', { name: /^Emergency fund/ })).toBeVisible()
          await expectTextInCards(sheet, label + ' sheet')
          await sheet.getByRole('radio', { name: /^Day-to-day/ }).scrollIntoViewIfNeeded()
          await shot(page, 'account-' + width + '-200pct-sheet-' + theme)
        }
      })
    })
  }
}

// "Saving…" in the purpose sheet: while a choice is saved, the row's saving line stays inside the row's box at 320 px and 200 %
// text, in both themes. It sits beside the purpose's name and hint, so a line that is too wide runs past the row's edge.
for (const theme of reflowThemes) {
  test('account detail 320 px at 200 % text, ' + theme + ': Saving… in the purpose sheet stays inside its row', async ({ page }) => {
    await reflowSetUp(page, theme)
    await page.setViewportSize({ width: 320, height: 640 })
    await stub(page)
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    await page.route(/\/api\/v1\/bank-accounts\/a6\/purpose$/, async (r) => {
      if (r.request().method() === 'PUT') await gate
      return r.fallback()
    })
    await openAccount(page, theme)
    await page.getByRole('button', { name: 'Change purpose' }).click()
    const sheet = page.getByRole('dialog', { name: 'Purpose' })
    await sheet.getByRole('radio', { name: /^Day-to-day/ }).click()
    await expect(sheet.getByText('Saving…')).toBeVisible()
    const label = 'account detail 320 200% ' + theme + ' Saving…'
    const outside = await sheet.evaluate((root) =>
      [...root.querySelectorAll('label[data-purpose]')].flatMap((row) => {
        const r = row.getBoundingClientRect()
        return [...row.querySelectorAll('*')]
          .filter((k) => k.getClientRects().length > 0 && k.getBoundingClientRect().width > 0 && (k.textContent ?? '').trim() !== '')
          .filter((k) => {
            const b = k.getBoundingClientRect()
            return b.right > r.right + 0.5 || b.left < r.left - 0.5
          })
          .slice(0, 3)
          .map((k) => row.getAttribute('data-purpose') + ': ' + (k.textContent ?? '').trim().slice(0, 30) + ' at ' + Math.round(k.getBoundingClientRect().left) + '-' + Math.round(k.getBoundingClientRect().right) + ' px, its row ' + Math.round(r.left) + '-' + Math.round(r.right) + ' px')
      }),
    )
    expect(outside, label + ': purpose rows that run past their box').toEqual([])
    await expectTextInCards(sheet, label)
    release()
    await expect(sheet.getByText('Saving…')).toHaveCount(0)
  })
}

test.describe('the PurposeControl', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test('choosing saves at once with Saving…, then the Toast; Undo restores; Use bank default resets', async ({ page }) => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const seen: string[] = []
    page.on('request', (r) => {
      if (r.url().endsWith('/purpose')) seen.push(r.method() + ' ' + (r.headers()['if-match'] ?? '-'))
    })
    const state = await stub(page)
    await page.route(/\/api\/v1\/bank-accounts\/a4\/purpose$/, async (r) => {
      if (r.request().method() === 'PUT') await gate
      return r.fallback()
    })
    await page.goto('/accounts/a4')
    const control = page.getByTestId('purpose-control')
    await expect(control.getByRole('radio', { name: /^Savings/ })).toBeChecked()
    await control.getByRole('radio', { name: /^Emergency fund/ }).click()
    await expect(control.getByText('Saving…')).toBeVisible()
    release()
    const toast = page.locator('[data-toast]').filter({ hasText: 'Purpose set to Emergency fund' })
    await expect(toast).toBeVisible()
    await expect(control.getByText('Saving…')).toHaveCount(0)
    await expect(page.getByTestId('purpose-set-by-you')).toBeVisible()
    expect(state.accounts.find((a) => a.id === 'a4')!.purpose).toBe('emergency_fund')
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect(page.getByTestId('purpose-set-by-you')).toHaveCount(0)
    await expect(control.getByRole('radio', { name: /^Savings/ })).toBeChecked()
    expect(seen).toEqual(['PUT -', 'DELETE "1"'])
    // Use bank default on the person's emergency fund.
    await page.goto('/accounts/' + emergencyId)
    await page.getByRole('button', { name: 'Use bank default' }).click()
    await expect(page.locator('[data-toast]').filter({ hasText: 'Purpose back to the bank default, Savings' })).toBeVisible()
    await expect(page.getByTestId('purpose-set-by-you')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Use bank default' })).toHaveCount(0)
    expect(seen.slice(-1)).toEqual(['DELETE "2"'])
  })

  test('the chosen radio keeps keyboard focus through the save and after the Toast', async ({ page }) => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    await stub(page)
    await page.route(/\/api\/v1\/bank-accounts\/a4\/purpose$/, async (r) => {
      if (r.request().method() === 'PUT') await gate
      return r.fallback()
    })
    await page.goto('/accounts/a4')
    const control = page.getByTestId('purpose-control')
    const emergency = control.getByRole('radio', { name: /^Emergency fund/ })
    await emergency.focus()
    await page.keyboard.press('Space')
    await expect(control.getByText('Saving…')).toBeVisible()
    await expect(emergency).toBeFocused()
    await expect(emergency).toHaveAttribute('aria-disabled', 'true')
    release()
    await expect(page.locator('[data-toast]').filter({ hasText: 'Purpose set to Emergency fund' })).toBeVisible()
    await expect(control.getByText('Saving…')).toHaveCount(0)
    await expect(emergency).toBeFocused()
  })

  test('a version conflict reloads the account with the notice', async ({ page }) => {
    await stub(page, { purposeReply: (m) => (m === 'PUT' ? { status: 409, json: { code: 'version_conflict', message: 'stale', request_id: 'r1', reconciliation: { current_version: 5 } } } : undefined) })
    await openAccount(page)
    await page.getByTestId('purpose-control').getByRole('radio', { name: /^Investment/ }).click()
    await expect(page.getByTestId('purpose-conflict')).toHaveText("Someone changed this account's purpose; showing the latest.")
    await expect(page.getByTestId('purpose-control').getByRole('radio', { name: /^Emergency fund/ })).toBeChecked()
  })

  test('offline disables the radios and says so', async ({ page, context }) => {
    await stub(page)
    await openAccount(page)
    await context.setOffline(true)
    await expect(page.getByTestId('purpose-control').getByRole('radio').first()).toBeDisabled()
    await expect(page.getByTestId('purpose-control').locator('..').getByText('Not available offline')).toBeVisible()
    await context.setOffline(false)
  })

  test('without connections:write the purpose is text', async ({ page }) => {
    await stub(page, { grants: grantsAll.filter((g) => g !== 'connections:write') })
    await openAccount(page)
    await expect(page.getByTestId('purpose-read-only')).toContainText('Emergency fund')
    await expect(page.getByRole('radio')).toHaveCount(0)
  })

  test('the chart has a Table view with the same snapshots', async ({ page }) => {
    await stub(page)
    await openAccount(page)
    await page.getByRole('button', { name: 'Table' }).click()
    const rows = page.getByTestId('balance-table').locator('tbody tr')
    await expect(rows).toHaveCount(SERIES[emergencyId]!.length)
    await expect(rows.first()).toContainText('5 000.00')
  })
})

test.describe('the PurposeControl on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  for (const theme of ['light', 'dark'] as const) {
    test('choosing in the sheet closes it once saved, focus returns to Change, and Undo is reachable (' + theme + ')', async ({ page }) => {
      const state = await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/accounts/a4')
      const change = page.getByTestId('purpose-summary').getByRole('button', { name: 'Change purpose' })
      await change.click()
      const sheet = page.getByRole('dialog', { name: 'Purpose' })
      await sheet.getByRole('radio', { name: /^Emergency fund/ }).click()
      const toast = page.locator('[data-toast]').filter({ hasText: 'Purpose set to Emergency fund' })
      await expect(toast).toBeVisible()
      await expect(sheet).toHaveCount(0)
      await expect(change).toBeFocused()
      await shot(page, 'toast-390-' + theme)
      // The Toast is on top: what is under its Undo is the Undo itself (toBeVisible alone passes while covered).
      const undo = toast.getByRole('button', { name: 'Undo' })
      const hit = await undo.evaluate((b) => {
        const r = b.getBoundingClientRect()
        return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      })
      expect(hit, 'Undo is the element at its own centre').toBe(true)
      await undo.click()
      await expect(page.getByTestId('purpose-summary')).toContainText('Savings')
      await expect(page.getByTestId('purpose-summary')).toContainText('bank default')
      expect(state.accounts.find((a) => a.id === 'a4')!.purpose).toBe('savings')
    })
  }
})

/** The account tiles' boxes in order: the balance tiles, then Bank data. */
const tileBoxes = (page: Page) =>
  page.locator('[data-testid="account-tiles"] > *').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, top: r.top, bottom: r.bottom } }))

/** The switch's thumb lies inside its track, its centre in the left half when off and the right half when on. */
async function switchGeometry(page: Page, name: string) {
  const sw = page.getByRole('switch', { name })
  const [track, thumb] = await boxesTogether(page, sw.locator('[data-switch-track]'), sw.locator('[data-switch-thumb]'))
  expect(track && thumb, 'track and thumb are drawn').toBeTruthy()
  const mid = track!.x + track!.width / 2
  return {
    inside: thumb!.x >= track!.x - 0.5 && thumb!.x + thumb!.width <= track!.x + track!.width + 0.5 && thumb!.y >= track!.y - 0.5 && thumb!.y + thumb!.height <= track!.y + track!.height + 0.5,
    side: thumb!.x + thumb!.width / 2 < mid - 4 ? 'left' : thumb!.x + thumb!.width / 2 > mid + 4 ? 'right' : 'middle',
  }
}

test('account detail at 1440 px with 200% text: the breadcrumb does not run under the search field', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page)
  await page.goto('/accounts/' + emergencyId)
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await expectBreadcrumbClear(page, 'account detail')
})

test('Settings › Purposes: turning Savings on changes Balance once the server confirms', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page)
  await page.goto('/admin/settings/purposes')
  const sw = page.getByRole('switch', { name: 'Savings' })
  await expect(sw).toHaveAttribute('aria-checked', 'false')
  expect(await switchGeometry(page, 'Savings')).toEqual({ inside: true, side: 'left' })
  expect(await switchGeometry(page, 'Day-to-day')).toEqual({ inside: true, side: 'right' })
  await sw.click()
  await expect(page.locator('[data-toast]').filter({ hasText: 'Savings now counts in Balance' })).toBeVisible()
  await expect(sw).toHaveAttribute('aria-checked', 'true')
  await expect.poll(() => switchGeometry(page, 'Savings')).toEqual({ inside: true, side: 'right' })
  await page.goto('/accounts')
  await expect(page.getByRole('region', { name: 'Balance · EUR' })).toContainText('17 885.93')
  await expect(page.getByTestId('group-savings')).toContainText('Counts in Balance')
})
