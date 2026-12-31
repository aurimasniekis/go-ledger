import { boxesTogether } from './boxes'
import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'
import { expectAmountsInside, expectChipOutlines, expectMoneyOrder, expectRowsInside } from './reflow'

// The outlook (FX3, FX3c; redesigned in S7, spec v2 6.6) in a real browser against the embedded UI, with the API stubbed
// in the browser: the caveat in the header, one card per currency with its totals that open to the list
// behind them, the balance date and the note about payments recorded after it, the stale
// notes, the way from an overdue item to its month, the "Accounts counted" table with purposes and the reasons an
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

// The items behind the totals (GET /outlook/items).
const item = (id: string, name: string, due_date: string, state: string, amount: ReturnType<typeof eur>) => ({
  occurrence_id: id, commitment_id: 'c-' + id, name, kind: 'service', due_date, state, planned_date: null, plan_missed: false, planned_fees: { ...amount, amount: '0.00' },
  amount, paid: { ...amount, amount: '0.00' }, outstanding: amount, payments: [], last_payments: [], last_account: null,
})
const items = {
  as_of: '2026-11-21', through: '2026-11',
  totals: [{ currency: 'EUR', state: 'overdue', count: 3, amount: eur('335.00') }, { currency: 'EUR', state: 'upcoming', count: 1, amount: eur('1000.00') }, { currency: 'GBP', state: 'upcoming', count: 1, amount: gbp('25.00') }],
  items: [
    item('o1', 'Insurance', '2026-09-05', 'overdue', eur('100.00')), item('o2', 'Electricity', '2026-10-08', 'overdue', eur('135.00')), item('o3', 'Phone', '2026-10-20', 'overdue', eur('100.00')),
    item('o4', 'Rent', '2026-11-28', 'upcoming', eur('1000.00')), item('o5', 'Storage room', '2026-11-25', 'upcoming', gbp('25.00')),
  ],
}

// The EUR balance below zero (staff finding: an e2e fixture for the case), and EUR on its own.
const below: Body = { ...outlook, currencies: outlook.currencies.map((l) => (l.currency === 'EUR' ? { ...l, balance: eur('-150.00'), balance_less_still_due: eur('-1485.00') } : l)) }
const one: Body = { ...outlook, currencies: [outlook.currencies[0]!], accounts: outlook.accounts.filter((a) => a.currency === 'EUR'), converted: { ...outlook.converted, included: [outlook.converted.included[0]!] } }

// The figures each axe check and capture runs on: name, part of the capture's file name, part of the axe label.
const figureSets: [string, string, string, Body][] = [
  ['below zero', 'below-', 'below zero ', below],
  ['one currency', 'one-', 'one currency ', one],
  ['all currencies', '', '', outlook],
]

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
  await page.route('**/api/v1/outlook/items*', (r) => r.fulfill(body(items)))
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

/** The figure of one line of the sum. */
const figure = (scope: ReturnType<Page['getByTestId']>, id: string) => scope.getByTestId(id).locator('[data-amount="visual"]').first()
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
    await expect(figure(card, 'sum-now')).toHaveText(/^3\s295\.38\sEUR$/)
    await expect(card.getByTestId('outlook-balance-meta-EUR')).toContainText('2 accounts')
    await expect(card.getByTestId('outlook-balance-meta-EUR')).toContainText('oldest bank date 2026-10-31')
    await expect(figure(card, 'sum-overdue')).toHaveText(/^335\.00\sEUR$/)
    await expect(figure(card, 'sum-upcoming')).toHaveText(/^1\s000\.00\sEUR$/)
    await expect(value(card, 'Commitments still due').locator('[data-amount="visual"]')).toHaveText(/^1\s335\.00$/)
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
    await card.getByTestId('sum-overdue').getByRole('button').click()
    await expect(card.getByTestId('sum-overdue').getByTestId('together')).toContainText('3 items together')
    await card.getByRole('link', { name: 'See October 2026' }).first().click()
    await expect(page).toHaveURL(/\/month\?month=2026-10$/)
  })

  test('each total opens by keyboard to the list behind it, which ends in the same total', async ({ page }) => {
    await stub(page)
    await open(page)
    const card = page.getByTestId('outlook-EUR')
    for (const [id, words, names] of [['sum-overdue', '3 items together', ['Insurance', 'Electricity', 'Phone']], ['sum-upcoming', '1 item together', ['Rent']]] as const) {
      const line = card.getByTestId(id)
      const head = line.getByRole('button').first()
      const total = await figure(card, id).textContent()
      await head.focus()
      await page.keyboard.press('Enter')
      await expect(head).toHaveAttribute('aria-expanded', 'true')
      for (const name of names) await expect(line.getByRole('link', { name, exact: true })).toBeVisible()
      await expect(line.getByTestId('together')).toContainText(words)
      await expect(line.getByTestId('together').locator('[data-amount="visual"]')).toHaveText(total!)
    }
    await axe(page, '1440 open lists')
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

  test('a balance below zero keeps its sign in both places', async ({ page }) => {
    await stub(page, below)
    await open(page)
    const card = page.getByTestId('outlook-EUR')
    await expect(figure(card, 'sum-now')).toHaveText(/^−150\.00\sEUR$/)
    await expect(card.locator('dt[data-row="difference"] + dd [data-amount="visual"]')).toHaveText(/^−1\s485\.00\sEUR$/)
  })

  test('one currency: the card and the accounts it counts side by side', async ({ page }) => {
    await stub(page, one)
    await open(page)
    const [card, accounts] = await boxesTogether(page, page.getByTestId('outlook-EUR'), page.getByRole('region', { name: /^Accounts counted/ }))
    expect(accounts!.x, 'the accounts sit right of the card').toBeGreaterThan(card!.x + card!.width)
    expect(Math.abs(accounts!.y - card!.y)).toBeLessThan(2)
    await expect(page.getByRole('region', { name: 'Accounts counted 2' })).toBeVisible()
  })

  // A test for each set of figures: all three in one came close to the 30 s limit on a loaded machine.
  for (const theme of ['light', 'dark'] as const) {
    for (const [what, slug, label, data] of figureSets) {
      test('axe-clean and captured, ' + theme + ', ' + what, async ({ page }) => {
        await stub(page, data)
        await open(page, theme)
        await axe(page, '1440 ' + label + theme)
        await shot(page, 'outlook-' + slug + '1440-' + theme)
        if (data === outlook) await shot(page, 'outlook-1440-' + theme + '-full', true)
      })
    }
  }
})

test.describe('390x844', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('one choice of the last day, and nothing scrolls sideways', async ({ page }) => {
    await stub(page)
    await open(page)
    await expect(page.getByRole('group', { name: 'Until' })).toBeHidden()
    await expect(page.getByRole('combobox', { name: 'Until' })).toHaveValue('2026-11')
    await noSideways(page)
    // The accounts are a list of rows on a phone, each with its purpose and reason.
    await expect(page.getByTestId('account-a4')).toContainText("Not counted: this account's purpose does not count toward the balance.")
    await expect(page.getByRole('region', { name: /^Accounts counted/ }).getByRole('table')).toHaveCount(0)
  })

  test("the first card's balance and what goes out are visible above the tab bar at first view", async ({ page }) => {
    await stub(page)
    await open(page)
    const tabTop = await page.evaluate(() => {
      const bar = [...document.querySelectorAll('nav')].find((n) => getComputedStyle(n).position === 'fixed' && n.getBoundingClientRect().bottom >= window.innerHeight - 1)
      return bar ? bar.getBoundingClientRect().top : window.innerHeight
    })
    const row = await page.getByTestId('outlook-EUR').getByTestId('sum-overdue').boundingBox()
    expect(row!.y + row!.height, 'the overdue line ends above the tab bar').toBeLessThanOrEqual(tabTop)
  })

  test('one currency: Refresh shares the month row', async ({ page }) => {
    await stub(page, one)
    await open(page)
    const mid = async (l: ReturnType<Page['locator']>) => { const b = (await l.boundingBox())!; return b.y + b.height / 2 }
    expect(Math.abs((await mid(page.getByRole('button', { name: 'Refresh' }))) - (await mid(page.getByRole('combobox', { name: 'Until' }))))).toBeLessThanOrEqual(2)
    await noSideways(page)
  })

  // A test for each set of figures: all three in one came close to the 30 s limit on a loaded machine.
  for (const theme of ['light', 'dark'] as const) {
    for (const [what, slug, label, data] of figureSets) {
      test('axe-clean and captured, ' + theme + ', ' + what, async ({ page }) => {
        await stub(page, data)
        await open(page, theme)
        await axe(page, '390 ' + label + theme)
        await shot(page, 'outlook-' + slug + '390-' + theme)
        if (data === outlook) await shot(page, 'outlook-390-' + theme + '-full', true)
      })
    }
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

// Where there is room, the last days asked for most often stand beside the select, and Tab goes from it to the first.
for (const zoom of [100, 200]) {
  test('Tab goes from the last day to its short cuts, at ' + zoom + ' % text', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await stub(page)
    await open(page)
    if (zoom === 200) await page.addStyleTag({ content: 'html { font-size: 200% }' })
    await page.getByRole('combobox', { name: 'Until' }).focus()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'End of November' })).toBeFocused()
    await expect(page.getByRole('button', { name: 'End of November' })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'End of December' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/through=2026-12/)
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
  page.getByRole('combobox', { name: 'Until' }).evaluate((el: HTMLSelectElement) => {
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
    test('the select shows the whole date', async ({ page }) => {
      await stub(page)
      await open(page)
      await page.addStyleTag({ content: 'html { font-size: 200% }' })
      const room = await selectRoom(page)
      expect(room.text, 'selected day').toBe('2026-11-30')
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
    const [eur, gbp] = await boxesTogether(page, page.getByTestId('outlook-EUR'), page.getByTestId('outlook-GBP'))
    expect(eur && gbp).toBeTruthy()
    expect(gbp!.height, 'GBP card height ' + gbp!.height + ' vs EUR ' + eur!.height).toBeLessThan(eur!.height - 40)
  })
})
