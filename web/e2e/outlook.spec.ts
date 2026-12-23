import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'
import { expectAmountsInside, expectChipOutlines, expectMoneyOrder, expectRowsInside } from './reflow'

// The outlook (FX3, FX3c; redesigned in S7, spec v2 6.6) in a real browser against the embedded UI, with the API stubbed
// in the browser: the caveat in the header, one card per currency with its three figures at equal weight (a computed-
// style check), the two same-scale bars, the balance date and the note about payments recorded after it, the stale
// notes, the overdue drill-down into the monthly view, the "Accounts counted" table with purposes and the reasons an
// account is not counted, the converted section only when it converts something, the action row at 390 px, reflow at
// 320 px and 200 % text, and axe in both themes. OUTLOOK_SHOTS_DIR, when set, receives the captures for the side-by-side.
const now = '2026-11-21T10:00:00Z'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const gbp = (amount: string) => ({ amount, currency: 'GBP' })
const fresh = { state: 'fresh', stale: false, last_success_at: '2026-11-21T08:00:00Z', last_attempt_at: '2026-11-21T08:00:00Z', last_error_kind: null, last_error_code: null, notice_code: null }
const staleF = { ...fresh, state: 'stale', stale: true, last_success_at: '2026-11-19T08:00:00Z', last_attempt_at: '2026-11-21T08:00:00Z' }
const booked = (amount: { amount: string; currency: string }, reference_date: string | null, obtained_at: string) => ({ type: 'booked', provider_type: 'CLBD', amount, reference_date, obtained_at })
const CAVEAT = 'Recorded commitments only. Not a forecast, and not money that is safe to spend.'
const gbpRate = { provider: 'frankfurter', source: 'ECB', base: 'GBP', quote: 'EUR', value: '1.1500', date: '2026-11-20', retrieved_at: '2026-11-20T16:00:00Z', confirmed_through: '2026-11-20' }

const outlook = {
  as_of: '2026-11-21',
  notice: 'Outlook against recorded commitments: bank balances compared with the commitments Ledger has recorded as still due. It covers recorded commitments only, is not a forecast and does not tell you how much money is safe to spend.',
  slice: null,
  window: { from: '2025-12', through: '2026-11', truncated: false, not_recorded_count: 2 },
  currencies: [
    { currency: 'EUR', still_due: eur('1335.00'), overdue: eur('335.00'), upcoming: eur('1000.00'), overdue_count: 3, unconverted_evidence_count: 0, balance: eur('3295.38'), balance_less_still_due: eur('1960.38'),
      account_count: 2, stale_account_count: 1, oldest_balance_obtained_at: '2026-11-19T08:00:00Z',
      overdue_months: [{ month: '2026-09', count: 1, amount: eur('100.00') }, { month: '2026-10', count: 2, amount: eur('235.00') }],
      balance_as_of: '2026-10-31', payments_after_balance: { count: 1, amount: eur('850.00') } },
    { currency: 'GBP', still_due: gbp('25.00'), overdue: gbp('0.00'), upcoming: gbp('25.00'), overdue_count: 0, unconverted_evidence_count: 0, balance: gbp('300.00'), balance_less_still_due: gbp('275.00'),
      account_count: 1, stale_account_count: 0, oldest_balance_obtained_at: '2026-11-21T08:00:00Z', overdue_months: [], balance_as_of: '2026-11-21', payments_after_balance: { count: 0, amount: gbp('0.00') } },
  ],
  balances: { shown: true, note: "Balances are the latest each bank reported; check each account's freshness before relying on them.", stale_after_seconds: 86400, counted_purposes: ['day_to_day'] },
  accounts: [
    { id: 'a1', connection_id: 'c1', name: 'Everyday', institution: 'Example Bank', currency: 'EUR', purpose: 'day_to_day', purpose_source: 'provider', provider_account_type: 'CACC', counted: true, not_counted_reason: null,
      balances: [booked(eur('2431.18'), '2026-10-31', '2026-11-19T08:00:00Z')], freshness: staleF },
    { id: 'a2', connection_id: 'c2', name: 'Bills', institution: 'North Bank', currency: 'EUR', purpose: 'day_to_day', purpose_source: 'provider', provider_account_type: 'CACC', counted: true, not_counted_reason: null,
      balances: [booked(eur('864.20'), '2026-11-21', '2026-11-21T08:00:00Z')], freshness: fresh },
    { id: 'a3', connection_id: 'c2', name: 'Pounds', institution: 'North Bank', currency: 'GBP', purpose: 'day_to_day', purpose_source: 'provider', provider_account_type: 'CACC', counted: true, not_counted_reason: null,
      balances: [booked(gbp('300.00'), '2026-11-21', '2026-11-21T08:00:00Z')], freshness: fresh },
    { id: 'a4', connection_id: 'c2', name: 'Rainy day', institution: 'North Bank', currency: 'EUR', purpose: 'emergency_fund', purpose_source: 'user', provider_account_type: 'SVGS', counted: false, not_counted_reason: 'purpose_not_counted',
      balances: [booked(eur('5000.00'), '2026-11-21', '2026-11-21T08:00:00Z')], freshness: fresh },
    { id: 'a5', connection_id: 'c1', name: 'Example card', institution: 'Example Bank', currency: 'EUR', purpose: 'credit_card', purpose_source: 'provider', provider_account_type: 'CARD', counted: false, not_counted_reason: 'owed',
      balances: [booked(eur('-412.37'), '2026-10-31', '2026-11-19T08:00:00Z')], freshness: staleF },
  ],
  converted: {
    currency: 'EUR', complete: true, still_due: eur('1363.75'), overdue: eur('335.00'), balance: eur('3640.38'), balance_less_still_due: eur('2276.63'), balance_account_count: 3, stale_balance_account_count: 1,
    included: [{ currency: 'EUR', rate: null, age_seconds: null, from_cache: false, refresh_failed: false }, { currency: 'GBP', rate: gbpRate, age_seconds: 64800, from_cache: true, refresh_failed: false }],
    excluded: [],
  },
  planned_outflows: { included: false, note: 'Planned outflows (deferral plans) are shown per currency when a plan exists; only recorded commitments are compared.' },
  freshness: { computed_at: now, occurrences_changed_at: now },
}
type Body = typeof outlook

// The EUR balance below zero (staff finding: an e2e fixture for the case), and EUR on its own.
const below: Body = { ...outlook, currencies: outlook.currencies.map((l) => (l.currency === 'EUR' ? { ...l, balance: eur('-150.00'), balance_less_still_due: eur('-1485.00') } : l)) }
const one: Body = { ...outlook, currencies: [outlook.currencies[0]!], accounts: outlook.accounts.filter((a) => a.currency === 'EUR'), converted: { ...outlook.converted, included: [outlook.converted.included[0]!] } }

// Two bank connections for the shell's FreshnessPill, the Example Bank one stale (as its accounts above).
const bankAccount = (a: (typeof outlook.accounts)[number]) => ({
  id: a.id, name: a.name, product: 'Account', currency: a.currency, identifier_hint: null, provider_account_type: a.provider_account_type, purpose: a.purpose, purpose_source: a.purpose_source,
  no_longer_reported: false, freshness: { state: a.freshness.state, stale: a.freshness.stale, last_success_at: a.freshness.last_success_at, last_attempt_at: a.freshness.last_attempt_at, last_error: null, notice_code: null },
  balances: a.balances.map((b) => ({ type: b.type, amount: b.amount, reference_date: b.reference_date, obtained_at: b.obtained_at })),
})
const connection = (id: string, name: string, freshness: 'fresh' | 'stale') => ({
  id, provider: 'enable_banking', application: 'app', mode: 'app', environment: 'production', account_access: 'all', institution: { id: 'i-' + id, name, country: 'FI' }, status: 'active',
  needs_reconnect: false, freshness, consent_granted_at: '2026-09-03T10:00:00Z', consent_valid_until: '2027-03-02T10:00:00Z', consent_expires_soon: false, last_error: null,
  accounts: outlook.accounts.filter((a) => a.connection_id === id).map(bankAccount), last_refresh_run: null, refresh_running: false, refresh_available_at: null, schedule: null, as_of: now,
  version: 1, created_at: '2026-09-03T10:00:00Z', updated_at: now,
})

async function stub(page: Page, data: Body = outlook) {
  const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  await page.clock.setFixedTime(new Date(now))
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) =>
    r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['commitments:read', 'connections:read'], username: 'alice', reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-21' } })))
  await page.route('**/api/v1/bank-connections*', (r) => r.fulfill(body({ items: [connection('c1', 'Example Bank', 'stale'), connection('c2', 'North Bank', 'fresh')], next_cursor: null })))
  await page.route('**/api/v1/attention', (r) =>
    r.fulfill(body({ as_of: '2026-11-21', matches: { suggested: 0, needs_review: 0 }, suggestions_pending: 0, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null })))
  await page.route('**/api/v1/outlook*', (r) => r.fulfill(body(data)))
  await page.route('**/api/v1/occurrences/summary*', (r) =>
    r.fulfill(body({ month: '2026-10', as_of: '2026-11-21', items: [], totals: [], freshness: { computed_at: now, occurrences_changed_at: null, bank: { available: false, note: '' } } })))
}

const open = async (page: Page, theme: 'light' | 'dark' = 'light', path = '/outlook') => {
  await page.emulateMedia({ colorScheme: theme })
  await page.goto(path)
  await expect(page.getByRole('heading', { level: 1, name: 'Outlook' })).toBeVisible()
  await expect(page.getByTestId('outlook-EUR')).toBeVisible()
  await page.waitForLoadState('networkidle')
}

const shot = async (page: Page, name: string, fullPage = false) => {
  const dir = process.env.OUTLOOK_SHOTS_DIR
  if (!dir) return
  // Theme colours ease in; let them settle before the capture.
  await page.waitForTimeout(300)
  await page.screenshot({ path: dir + '/' + name + '.png', fullPage })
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

const value = (scope: ReturnType<Page['getByTestId']>, label: string) => scope.getByText(label, { exact: true }).locator('xpath=following-sibling::dd[1]')

test.describe('1440x900', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('the caveat is in the header, and each card shows its balance date, the payments after it, the stale notes and the overdue months', async ({ page }) => {
    await stub(page)
    await open(page)
    const header = page.getByRole('heading', { level: 1, name: 'Outlook' }).locator('xpath=ancestor::header[1]')
    await expect(header).toContainText(CAVEAT)
    await expect(header.getByTestId('outlook-window')).toHaveText('Everything still owed since your first commitment started (December 2025), through November 2026')
    const card = page.getByTestId('outlook-EUR')
    await expect(value(card, 'Bank balance, day-to-day accounts').locator('[data-amount="visual"]')).toHaveText(/^3\s295\.38\sEUR$/)
    await expect(card.getByTestId('outlook-balance-meta-EUR')).toContainText('2 accounts')
    await expect(card.getByTestId('outlook-balance-meta-EUR')).toContainText('oldest bank date 2026-10-31')
    await expect(value(card, 'Commitments still due through November 2026').locator('[data-amount="visual"]')).toHaveText(/^1\s335\.00\sEUR$/)
    await expect(value(card, 'Overdue (past original due date)').locator('[data-amount="visual"]')).toHaveText(/^335\.00\sEUR$/)
    await expect(value(card, 'Upcoming').locator('[data-amount="visual"]')).toHaveText(/^1\s000\.00\sEUR$/)
    await expect(card.locator('dt[data-row="difference"] + dd [data-amount="visual"]')).toHaveText(/^1\s960\.38\sEUR$/)
    await expect(page.getByTestId('outlook-after-EUR')).toHaveText(/^This difference may be too high\. 1 payment \(850\.00\sEUR.*\) recorded as paid after this balance's date is already off "still due" but may not be in the bank balance yet\. The balance is shown as the bank reported it\.$/)
    await expect(page.getByTestId('outlook-after-GBP')).toHaveCount(0)
    // "Stale" once per card: in the balance's freshness line; the note under the bars gives the count and the age.
    await expect(card.locator('h3')).toHaveText('EUR')
    await expect(card.getByText(/stale/i)).toHaveCount(1)
    // One clock in the note: the fetch ("not refreshed in 24 h"). The bank date is on the balance line above, not repeated here.
    await expect(page.getByTestId('outlook-stale-EUR')).toHaveText('1 of 2 balances not refreshed in 24 h.')
    // The heading counts the counted accounts only: 3 of the 5 listed.
    await expect(page.getByRole('region', { name: 'Accounts counted 3' })).toBeVisible()
    await expect(page.getByTestId('outlook-stale-GBP')).toHaveCount(0)
    await expect(page.getByTestId('outlook-not-recorded')).toContainText('2 occurrences were due before the commitments they belong to were created')
    await expect(page.getByTestId('outlook-notice')).toContainText('does not tell you how much money is safe to spend')
    await shot(page, 'outlook-desktop', true)
    await card.getByRole('link', { name: 'October 2026' }).click()
    await expect(page).toHaveURL(/\/month\?month=2026-10$/)
  })

  test('"Balance minus commitments still due" has the font size and weight of "Bank balance", and its figure the same size', async ({ page }) => {
    await stub(page)
    await open(page)
    const card = page.getByTestId('outlook-EUR')
    const style = (el: ReturnType<Page['locator']>) => el.evaluate((e) => ({ size: getComputedStyle(e).fontSize, weight: getComputedStyle(e).fontWeight }))
    const balance = card.getByText('Bank balance, day-to-day accounts', { exact: true })
    const stillDue = card.getByText('Commitments still due through November 2026', { exact: true })
    const difference = card.locator('dt[data-row="difference"]')
    await expect(difference).toContainText('Balance minus commitments still due')
    const [b, s, d] = await Promise.all([style(balance), style(stillDue), style(difference)])
    expect(d, 'the difference label has the weight of the balance label').toEqual(b)
    expect(s, 'the still-due label has the weight of the balance label').toEqual(b)
    const figure = (row: string) => style(card.locator('dt[data-row="' + row + '"] + dd span.tabular-nums').first())
    const [fb, fs, fd] = await Promise.all([figure('balance'), figure('still-due'), figure('difference')])
    expect(fd, 'the difference figure is the size and weight of the balance figure').toEqual(fb)
    expect(fs).toEqual(fb)
  })

  test('two bars on one scale, balance against still due, and no remainder bar', async ({ page }) => {
    await stub(page)
    await open(page)
    const chart = page.getByTestId('outlook-EUR').locator('[data-chart="same-scale"]')
    await expect(chart).toHaveAttribute('role', 'img')
    await expect(chart.locator('[data-bar]')).toHaveCount(2)
    const [balance, due] = (await Promise.all(['balance', 'still-due'].map((k) => chart.locator('[data-bar="' + k + '"]').evaluate((e) => e.getBoundingClientRect().width)))) as [number, number]
    const track = await chart.locator('[data-bar="balance"]').evaluate((e) => e.parentElement!.clientWidth)
    expect(balance).toBeCloseTo(track, 0)
    // No track behind the fills: the lane right of the shorter bar has no colour of its own (ADR-0100 point 5).
    for (const lane of await chart.locator('[data-lane]').all()) expect(await lane.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
    // Same scale: 1 335.00 against 3 295.38.
    expect(due / balance).toBeCloseTo(1335 / 3295.38, 2)
  })

  test('Accounts counted: purpose, your change beside the bank type, the two clocks and why an account is not counted', async ({ page }) => {
    await stub(page)
    await open(page)
    const table = page.getByRole('region', { name: /^Accounts counted/ })
    await expect(table.getByRole('columnheader')).toHaveText(['Account', 'Purpose', 'Bank data', 'Balance', 'In the balance above'])
    const everyday = table.getByTestId('account-a1')
    await expect(everyday).toContainText('Day-to-day')
    await expect(everyday).toContainText('bank type Current (CACC)')
    await expect(everyday).toContainText('Counted')
    await expect(everyday.getByText('Stale', { exact: true })).toBeVisible()
    const rainy = table.getByTestId('account-a4')
    await expect(rainy).toContainText('Emergency fund')
    await expect(rainy.getByText('Set by you')).toBeVisible()
    await expect(rainy).toContainText('bank type Savings (SVGS)')
    await expect(rainy).toContainText("Not counted: this account's purpose does not count toward the balance.")
    await expect(table.getByTestId('account-a5')).toContainText('Not counted: a credit card or loan is money owed and is never added to the balance.')
  })

  test('the converted section shows ≈ figures with the rate date when another currency converts', async ({ page }) => {
    await stub(page)
    await open(page)
    const converted = page.getByRole('region', { name: 'Converted to EUR (secondary)' })
    await expect(value(converted, 'Balance minus commitments still due')).toHaveText(/^≈\s*About 2\s276\.63\sEUR/)
    await expect(converted.getByRole('list', { name: 'Exchange rates used' })).toContainText('1 GBP = 1.1500 EUR, rate of 2026-11-20 from frankfurter (ECB)')
  })

  test('the converted section shows only its explanation when nothing besides EUR converts, and is absent with one currency', async ({ page }) => {
    await stub(page, { ...outlook, converted: { ...outlook.converted, complete: false, included: [outlook.converted.included[0]!], excluded: [{ currency: 'GBP', status: 'missing', reason: 'no_provider', rate: null }] } as never })
    await open(page)
    const converted = page.getByRole('region', { name: 'Converted to EUR (secondary)' })
    await expect(converted).toContainText('no other currency could be converted')
    await expect(converted.locator('dl')).toHaveCount(0)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await stub(page, { ...outlook, currencies: [outlook.currencies[0]!], accounts: outlook.accounts.filter((a) => a.currency === 'EUR'), converted: { ...outlook.converted, included: [outlook.converted.included[0]!] } })
    await open(page)
    await expect(page.getByRole('region', { name: /^Converted to/ })).toHaveCount(0)
    await expect(page.getByRole('combobox', { name: 'Convert to' })).toHaveCount(0)
  })

  test('a balance below zero draws no fill, says "below zero" in its empty track, and the label keeps to one line', async ({ page }) => {
    await stub(page, below)
    await open(page)
    const chart = page.getByTestId('outlook-EUR').locator('[data-chart="same-scale"]')
    await expect(chart.locator('[data-bar]')).toHaveCount(1)
    await expect(chart.locator('[data-bar="still-due"]')).toHaveCount(1)
    await expect(chart.locator('[data-empty="balance"]')).toHaveText('below zero')
    await expect(chart).toHaveAttribute('aria-label', /^Bank balance −150\.00 and commitments still due 1\s335\.00 EUR, drawn on one scale$/)
    for (const label of await chart.locator('span.whitespace-nowrap').all()) {
      const lines = await label.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getClientRects().length })
      expect(lines, 'the bar label is one line').toBe(1)
    }
    await expect(page.getByTestId('outlook-EUR').locator('dt[data-row="difference"] + dd [data-amount="visual"]')).toHaveText(/^−1\s485\.00\sEUR$/)
  })

  test('one currency: the card and the accounts it counts side by side', async ({ page }) => {
    await stub(page, one)
    await open(page)
    const card = await page.getByTestId('outlook-EUR').boundingBox()
    const accounts = await page.getByRole('region', { name: /^Accounts counted/ }).boundingBox()
    expect(accounts!.x, 'the accounts sit right of the card').toBeGreaterThan(card!.x + card!.width)
    expect(Math.abs(accounts!.y - card!.y)).toBeLessThan(2)
    await expect(page.getByRole('region', { name: 'Accounts counted 2' })).toBeVisible()
  })

  for (const theme of ['light', 'dark'] as const) {
    test('axe-clean and captured, ' + theme, async ({ page }) => {
      await stub(page, below)
      await open(page, theme)
      await axe(page, '1440 below zero ' + theme)
      await shot(page, 'outlook-below-1440-' + theme)
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await stub(page, one)
      await open(page, theme)
      await axe(page, '1440 one currency ' + theme)
      await shot(page, 'outlook-one-1440-' + theme)
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await stub(page)
      await open(page, theme)
      await axe(page, '1440 ' + theme)
      await shot(page, 'outlook-1440-' + theme)
      await shot(page, 'outlook-1440-' + theme + '-full', true)
    })
  }
})

test.describe('390x844', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the month choice stays on one row and nothing scrolls sideways', async ({ page }) => {
    await stub(page)
    await open(page)
    const group = page.getByRole('group', { name: 'Commitments counted through' })
    const boxes = await group.locator('button, select').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { mid: Math.round(r.top + r.height / 2), right: r.right } }))
    expect(boxes.length).toBe(3)
    expect(Math.max(...boxes.map((b) => b.mid)) - Math.min(...boxes.map((b) => b.mid)), '‹, the select and › share a row').toBeLessThanOrEqual(2)
    await expect(page.getByRole('combobox', { name: 'Through' })).toHaveValue('2026-11')
    await noSideways(page)
    // The accounts are a list of rows on a phone, each with its purpose and reason.
    await expect(page.getByTestId('account-a4')).toContainText("Not counted: this account's purpose does not count toward the balance.")
    await expect(page.getByRole('region', { name: /^Accounts counted/ }).getByRole('table')).toHaveCount(0)
  })

  test("the first card's three rows are visible above the tab bar at first view", async ({ page }) => {
    await stub(page)
    await open(page)
    const tabTop = await page.evaluate(() => {
      const bar = [...document.querySelectorAll('nav')].find((n) => getComputedStyle(n).position === 'fixed' && n.getBoundingClientRect().bottom >= window.innerHeight - 1)
      return bar ? bar.getBoundingClientRect().top : window.innerHeight
    })
    const row = await page.getByTestId('outlook-EUR').locator('dt[data-row="difference"] + dd').boundingBox()
    expect(row!.y + row!.height, 'the difference figure ends above the tab bar').toBeLessThanOrEqual(tabTop)
  })

  test('one currency: Refresh shares the month row', async ({ page }) => {
    await stub(page, one)
    await open(page)
    const mid = async (l: ReturnType<Page['locator']>) => { const b = (await l.boundingBox())!; return b.y + b.height / 2 }
    expect(Math.abs((await mid(page.getByRole('button', { name: 'Refresh' }))) - (await mid(page.getByRole('combobox', { name: 'Through' }))))).toBeLessThanOrEqual(2)
    await noSideways(page)
  })

  for (const theme of ['light', 'dark'] as const) {
    test('axe-clean and captured, ' + theme, async ({ page }) => {
      await stub(page, below)
      await open(page, theme)
      await axe(page, '390 below zero ' + theme)
      await shot(page, 'outlook-below-390-' + theme)
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await stub(page, one)
      await open(page, theme)
      await axe(page, '390 one currency ' + theme)
      await shot(page, 'outlook-one-390-' + theme)
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await stub(page)
      await open(page, theme)
      await axe(page, '390 ' + theme)
      await shot(page, 'outlook-390-' + theme)
      await shot(page, 'outlook-390-' + theme + '-full', true)
    })
  }
})

test.describe('320 px', () => {
  test.use({ viewport: { width: 320, height: 720 } })
  for (const theme of ['light', 'dark'] as const) {
    test('nothing scrolls sideways, ' + theme, async ({ page }) => {
      await stub(page)
      await open(page, theme)
      await noSideways(page)
      await shot(page, 'outlook-320-' + theme, true)
    })
  }
  test('reflows at 200 % text without sideways scrolling', async ({ page }) => {
    await stub(page)
    await open(page)
    await page.addStyleTag({ content: 'html { font-size: 200% }' })
    await noSideways(page)
    await shot(page, 'outlook-320-200pct', true)
  })
})

// Tab order of the month group follows its visual order: the select, then ‹ and › (the DOM order is the focus order).
// The whole group is checked at 200 % text, where the select sits above the arrows on a phone, and at 100 % text.
for (const [width, height, zoom] of [[320, 720, 200], [390, 844, 200], [1440, 900, 200], [390, 844, 100]] as const) {
  test.describe('focus order of the month group, ' + width + ' px at ' + zoom + ' % text', () => {
    test.use({ viewport: { width, height } })
    test('Tab order matches the visual order, and Tab from the select reaches ›', async ({ page }) => {
      await stub(page)
      await open(page)
      if (zoom === 200) await page.addStyleTag({ content: 'html { font-size: 200% }' })
      const group = page.getByRole('group', { name: 'Commitments counted through' })
      const order = await group.evaluate((g) => {
        const els = [...g.querySelectorAll<HTMLElement>('select, button')]
        const visual = [...els].sort((a, b) => {
          const ra = a.getBoundingClientRect()
          const rb = b.getBoundingClientRect()
          return Math.abs(ra.top - rb.top) > 4 ? ra.top - rb.top : ra.left - rb.left
        })
        return { count: els.length, visual: visual.map((e) => els.indexOf(e)) }
      })
      expect(order.count).toBe(3)
      expect(order.visual, 'visual order of select, ‹, › by their DOM index').toEqual([0, 1, 2])
      // The previous arrow is disabled at the as-of month, so Tab from the select goes to the next-month arrow.
      await group.getByRole('combobox', { name: 'Through' }).focus()
      await page.keyboard.press('Tab')
      await expect(page.getByRole('button', { name: 'Count commitments through December 2026' })).toBeFocused()
    })
  })
}

// The stale balance line says the bank date's age as well as its state.
test('a stale balance line shows the bank date and its age', async ({ page }) => {
  await stub(page)
  await open(page)
  await expect(page.getByTestId('outlook-balance-meta-EUR')).toContainText('19 days old')
  await expect(page.getByTestId('outlook-balance-meta-EUR')).toContainText('Stale')
})

// The month select at 200 % text: the whole selected month shows (a select that shrinks truncates it to "N…"), and at
// 1440 each currency card is only as tall as its own rows.
const selectRoom = (page: Page) =>
  page.getByRole('group', { name: 'Commitments counted through' }).getByRole('combobox', { name: 'Through' }).evaluate((el: HTMLSelectElement) => {
    const s = getComputedStyle(el)
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.font = s.fontWeight + ' ' + s.fontSize + ' ' + s.fontFamily
    const text = el.options[el.selectedIndex]!.text
    const need = ctx.measureText(text).width + parseFloat(s.paddingLeft) + parseFloat(s.paddingRight)
    return { text, need, have: el.clientWidth }
  })

for (const [width, height] of [[320, 720], [390, 844], [1440, 900]] as const) {
  test.describe(width + ' px at 200 % text', () => {
    test.use({ viewport: { width, height } })
    test('the month select shows the whole month', async ({ page }) => {
      await stub(page)
      await open(page)
      await page.addStyleTag({ content: 'html { font-size: 200% }' })
      const room = await selectRoom(page)
      expect(room.text, 'selected month').toBe('November 2026')
      expect(room.have, 'select width for "' + room.text + '"').toBeGreaterThanOrEqual(Math.ceil(room.need))
      await shot(page, 'outlook-through-' + width + '-200pct')
    })
  })
}

// Fixed clock, so it runs on every day: 1440 px at 200 % text. The note about payments recorded after the balance's date is
// on the page before its guards run, so the guards cannot pass over a page that lacks it.
test.describe('1440x900 at 200 % text', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test('the payment note is shown, and the cards keep their figures inside them', async ({ page }) => {
    await stub(page)
    await open(page)
    await page.addStyleTag({ content: 'html { font-size: 200% }' })
    await expect(page.getByTestId('outlook-after-EUR')).toContainText('1 payment (850.00 EUR')
    await noSideways(page)
    await expectAmountsInside(page, 'Outlook at 1440 px, 200% text')
    await expectRowsInside(page, 'Outlook at 1440 px, 200% text')
    await expectChipOutlines(page, 'Outlook at 1440 px, 200% text')
    await expectMoneyOrder(page, 'Outlook at 1440 px, 200% text')
    await shot(page, 'outlook-1440-200pct', true)
  })
})

test.describe('1440x900 cards', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test('the GBP card is as tall as its own rows, not stretched to the EUR card', async ({ page }) => {
    await stub(page)
    await open(page)
    const eur = await page.getByTestId('outlook-EUR').boundingBox()
    const gbp = await page.getByTestId('outlook-GBP').boundingBox()
    expect(eur && gbp).toBeTruthy()
    expect(gbp!.height, 'GBP card height ' + gbp!.height + ' vs EUR ' + eur!.height).toBeLessThan(eur!.height - 40)
  })
})
