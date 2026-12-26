import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectNoSideways, reflowSetUp, reflowThemes } from './reflow'

// Home's carried-over row (an overdue occurrence of an earlier month, planned into this month, with a suggestion waiting)
// at 320 px and 200% text, and at 390 px and 1440 px, in both themes. The API is stubbed in the browser (ADR-0085). The row
// is a flex box: its sub-line ("From <month> · planned <date> · suggestion waiting") must wrap inside the row, and no
// text may run past the row's edge. HOME_ROW_SHOTS_DIR, when set, receives a screenshot of each size for reviewers.
const now = '2026-11-21T10:00:00Z'
const ROW_ID = 'occ-carried-1'
const eur = (amount: string) => ({ amount, currency: 'EUR' })

const payment = {
  status: 'overdue', derived_status: 'overdue', timing: 'overdue', paid_amount: eur('0.00'), outstanding_amount: eur('120.00'),
  overpaid_amount: eur('0.00'), shortfall_amount: eur('0.00'), unconverted_currencies: [], evidence_count: 0, manual_evidence_count: 0,
  bank_evidence_count: 0, grace_until: null, within_grace: false, leeway: null, override: null,
}

const carriedItem = {
  id: ROW_ID, commitment_id: 'com-1', commitment_name: 'Home insurance renewal', month: '2026-10', due_date: '2026-10-05',
  amount: eur('120.00'), version: 1, payment,
  deferral: {
    id: 'dp-1', occurrence_id: ROW_ID, commitment_id: 'com-1', plan_type: 'personal', state: 'active', planned_date: '2026-11-25',
    planned_month: '2026-11', reason: null, original_due_date: '2026-10-05', original_amount: eur('120.00'),
    outstanding_when_planned: eur('120.00'), occurrence_status: 'overdue', outstanding_amount: eur('120.00'), overdue_since: '2026-10-05',
    grace_until: null, within_grace: false, missed: false, missed_reason: null, adjustment_total: eur('0.00'),
    unpaid_adjustment_total: eur('0.00'), adjustments: [], version: 1, created_at: now, updated_at: now, undone_at: null,
  },
}

const totals = {
  currency: 'EUR', due: eur('0.00'), paid: eur('0.00'), outstanding: eur('0.00'), overdue: eur('0.00'), overpaid: eur('0.00'),
  occurrence_count: 0, overdue_count: 0, unconverted_evidence_count: 0, planned: eur('120.00'), deferred_out: eur('0.00'),
  carried_in: eur('120.00'), adjustments: eur('0.00'),
}

async function stub(page: Page) {
  const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator',
    grants: ['commitments:read', 'commitments:write', 'organisation:read'], reporting: { today: '2026-11-21', currency: 'EUR' } })))
  await page.route('**/api/v1/occurrences/summary*', (r) =>
    r.fulfill(body({ month: '2026-11', as_of: '2026-11-21', items: [], carried_in: [carriedItem], totals: [totals],
      freshness: { computed_at: now, occurrences_changed_at: now, bank: { available: true, connections: 1, state: 'fresh', last_success_at: now, note: '' } } })))
  await page.route(/\/api\/v1\/payment-matches(\?.*)?$/, (r) =>
    r.fulfill(body({ items: [{ id: 'm1', occurrence_id: ROW_ID, state: 'suggested', amount: eur('120.00') }], next_cursor: null })))
  await page.route(/\/api\/v1\/(commitments|categories|labels|buckets)(\?.*)?$/, (r) => r.fulfill(body({ items: [], next_cursor: null })))
}

/** Every box inside the row (its text and chips) lies within the row's box, on both edges and at the bottom. */
async function expectRowContained(row: Locator, label: string) {
  const outside = await row.evaluate((li) => {
    const r = li.getBoundingClientRect()
    return [...li.querySelectorAll('*')]
      .filter((k) => k.getClientRects().length > 0 && k.getBoundingClientRect().width > 0)
      .filter((k) => {
        const b = k.getBoundingClientRect()
        return b.right > r.right + 0.5 || b.left < r.left - 0.5 || b.bottom > r.bottom + 0.5
      })
      .slice(0, 5)
      .map((k) => (k.textContent ?? '').trim().slice(0, 40) + ' at ' + Math.round(k.getBoundingClientRect().left) + '-' + Math.round(k.getBoundingClientRect().right))
  })
  expect(outside, label + ': content that runs past the row').toEqual([])
}

const SIZES = [
  { width: 320, height: 640, text: 200 },
  { width: 390, height: 844, text: 200 },
  { width: 1440, height: 900, text: 200 },
  { width: 1440, height: 900, text: 100 },
  // A phone at normal text size: the sub-line must keep "planned <date>" and "suggestion waiting" on one line each.
  { width: 390, height: 844, text: 100 },
] as const

// The two places a carried-over row is listed: Home's commitments card and the Monthly view.
const PAGES = [
  {
    name: 'Home', path: '/', row: (p: Page) => p.getByTestId('row-' + ROW_ID),
    shows: (row: Locator) => [row.getByText('suggestion waiting'), row.getByText(/planned /)],
  },
  {
    name: 'Monthly view', path: '/month?month=2026-11', row: (p: Page) => p.locator('[data-occurrence="' + ROW_ID + '"]'),
    shows: (row: Locator) => [row.getByTestId('suggestion-waiting'), row.getByText(/planned for /)],
  },
] as const

for (const theme of reflowThemes) {
  for (const pg of PAGES) {
    test(pg.name + ': a carried-over row with a planned date and a suggestion waiting stays inside its row, in every size, ' + theme, async ({ page }) => {
      await reflowSetUp(page, theme)
      await stub(page)
      const shots = process.env.HOME_ROW_SHOTS_DIR
      if (shots) mkdirSync(shots, { recursive: true })
      for (const s of SIZES) {
        const label = pg.name + ', ' + s.width + ' px, ' + s.text + '% text, ' + theme
        await page.setViewportSize({ width: s.width, height: s.height })
        await page.goto(pg.path)
        const row = pg.row(page)
        await expect(row, label).toBeVisible()
        if (s.text === 200) {
          await expectNoSideways(page, label)
        } else {
          await page.addStyleTag({ content: 'html { font-size: 100% }' })
          const wide = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
          expect(wide, label + ': the page scrolls sideways').toBe(false)
        }
        for (const shown of pg.shows(row)) await expect(shown, label).toBeVisible()
        if (pg.name === 'Home' && s.width === 390 && s.text === 100) {
          for (const part of [row.locator('span').filter({ hasText: /^planned / }), row.locator('span').filter({ hasText: /^suggestion waiting$/ })]) {
            await expect(part, label).toHaveCount(1)
            // The tops of its boxes: one line means one top (a box split over two lines has two).
            const lines = await part.evaluate((el) => new Set([...el.getClientRects()].map((r) => Math.round(r.top))).size)
            expect(lines, label + ': "' + (await part.textContent()) + '" is on one line').toBe(1)
          }
        }
        await expectRowContained(row, label)
        if (shots) {
          await row.scrollIntoViewIfNeeded()
          await page.screenshot({ path: join(shots, pg.name.replace(/\s+/g, '-').toLowerCase() + '-' + s.width + 'x' + s.height + '-' + s.text + '-' + theme + '.png') })
        }
      }
    })
  }
}

// ---- Home's other small-screen overflows (320 px, 200 % text): an overdue-from row's amount, and a stale second balance ----

/** One currency of the outlook (the fields Home reads), with the given overrides. */
function outlookCurrency(over: Record<string, unknown>) {
  return {
    currency: 'EUR', still_due: eur('0.00'), overdue: eur('0.00'), upcoming: eur('0.00'), overdue_count: 0, unconverted_evidence_count: 0,
    balance: eur('1250.40'), balance_less_still_due: eur('1250.40'), account_count: 1, stale_account_count: 0, overdue_months: [],
    balance_as_of: '2026-11-20', oldest_balance_obtained_at: now, payments_after_balance: { count: 0, amount: eur('0.00') }, ...over,
  }
}

async function stubOutlook(page: Page, currencies: unknown[], accounts: unknown[]) {
  await page.route('**/api/v1/outlook*', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      as_of: '2026-11-21', notice: '', slice: null, window: { from: null, through: '2026-11', truncated: false, not_recorded_count: 0 },
      currencies, balances: { shown: true, note: '', stale_after_seconds: null }, accounts, converted: null,
      planned_outflows: { included: false, note: '' }, freshness: { computed_at: now, occurrences_changed_at: now },
    }) }))
}

/** The sighted amount of each "overdue from" row: its font size and how far its text runs past the row's content box. */
async function overdueFigure(li: Locator) {
  return li.evaluate((item) => {
    const link = item.querySelector('a')!
    const style = getComputedStyle(link)
    const box = link.getBoundingClientRect()
    const left = box.left + parseFloat(style.paddingLeft)
    const right = box.right - parseFloat(style.paddingRight)
    const visual = item.querySelector('[data-amount="visual"]')!
    const range = document.createRange()
    range.selectNodeContents(visual)
    const rects = [...range.getClientRects()].filter((r) => r.width > 0)
    const groups = [...visual.querySelectorAll('[data-money-group]')].map((g) => g.getBoundingClientRect())
    const code = [...visual.querySelectorAll('span')].find((s) => s.textContent === 'EUR')!.getBoundingClientRect()
    const last = groups[groups.length - 1]!
    return {
      size: parseFloat(getComputedStyle(visual).fontSize),
      past: Math.max(0, ...rects.map((r) => Math.max(left - r.left, r.right - right))),
      lines: new Set(groups.map((g) => Math.round(g.top))).size,
      // Only a wrapped code has to end where the figure ends.
      codeOff: code.top >= last.bottom - 1 ? Math.abs(code.right - last.right) : 0,
    }
  })
}

const OVERDUE_MONTHS = [
  { month: '2026-07', count: 1, amount: eur('120.00') },
  { month: '2026-08', count: 2, amount: eur('1234567.89') },
  { month: '2026-09', count: 3, amount: eur('-12345678.90') },
]

for (const theme of reflowThemes) {
  test('Home at 320 px and 200 % text: an "overdue from" figure shrinks only when it does not fit its row, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stub(page)
    await stubOutlook(page, [outlookCurrency({ overdue_months: OVERDUE_MONTHS, overdue_count: 6 })], [])
    await page.goto('/')
    const label = 'Home, overdue-from rows, 320 px, 200% text, ' + theme
    for (const m of OVERDUE_MONTHS) {
      const li = page.getByTestId('overdue-month-' + m.month)
      await expect(li, label).toBeVisible()
      await expectRowContained(li, label)
      const f = await overdueFigure(li)
      expect(f.past, label + ', ' + m.amount.amount + ': past the content box').toBeLessThanOrEqual(0.5)
      expect(f.lines, label + ', ' + m.amount.amount + ': drawn on one line').toBe(1)
      expect(f.codeOff, label + ', ' + m.amount.amount + ': the code ends where the figure ends').toBeLessThanOrEqual(1)
      // 13 px at 200 % is 26 px: a short figure keeps it, a long one shrinks but never below the normal 13 px.
      if (m.amount.amount === '120.00') expect(f.size, label + ': a figure that fits keeps its size').toBe(26)
      else {
        expect(f.size, label + ': a long figure shrinks').toBeLessThan(26)
        expect(f.size, label + ': never below the normal size').toBeGreaterThanOrEqual(13)
      }
    }
    await expectNoSideways(page, label)
  })

  test('Home at normal text size: an "overdue from" row keeps its warning icon and its 13 px figure, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stub(page)
    await stubOutlook(page, [outlookCurrency({ overdue_months: OVERDUE_MONTHS, overdue_count: 6 })], [])
    // 430 px (a large phone) and 800 px: the list is wide enough for the icon, the row's own content box is not.
    for (const width of [430, 800]) {
      await page.setViewportSize({ width, height: 932 })
      await page.goto('/')
      await page.addStyleTag({ content: 'html { font-size: 100% }' })
      const label = 'Home, ' + width + ' px, 100% text, ' + theme
      const li = page.getByTestId('overdue-month-2026-09')
      await expect(li.locator('svg.lucide-triangle-alert'), label).toBeVisible()
      expect((await overdueFigure(li)).size, label).toBe(13)
      await expectRowContained(li, label)
    }
  })

  test('Home at 320 px and 200 % text: the "Transactions not loaded" heading stays inside its card\'s content, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stub(page)
    await page.route('**/api/v1/me', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator',
      grants: ['commitments:read', 'connections:read', 'transactions:read'], reporting: { today: '2026-11-21', currency: 'EUR' } }) }))
    await page.route('**/api/v1/transactions*', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }))
    await page.goto('/')
    const label = 'Home, transactions not loaded, 320 px, 200% text, ' + theme
    const title = page.getByText('Transactions not loaded')
    await expect(title, label).toBeVisible({ timeout: 15_000 })
    const past = await title.evaluate((el) => {
      const card = el.closest('.rounded-card')!
      const style = getComputedStyle(card)
      const right = card.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth)
      const range = document.createRange()
      range.selectNodeContents(el)
      return Math.max(0, ...[...range.getClientRects()].map((r) => r.right - right))
    })
    expect(past, label + ': past the content box').toBeLessThanOrEqual(0.5)
  })

  test('Home at 320 px and 200 % text: a stale second-currency balance keeps its chip inside its box, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stub(page)
    // The Balance tile needs connections:read (Home's canBank); the stub's user has no bank grant.
    await page.route('**/api/v1/me', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator',
      grants: ['commitments:read', 'commitments:write', 'organisation:read', 'connections:read'], reporting: { today: '2026-11-21', currency: 'EUR' } }) }))
    const sixDaysAgo = new Date(Date.now() - 6 * 864e5).toISOString()
    const usd = { amount: '800.00', currency: 'USD' }
    const fresh = { state: 'fresh', stale: false, last_success_at: now, last_attempt_at: now, last_error_kind: null, last_error_code: null, notice_code: null }
    const stale = { state: 'stale', stale: true, last_success_at: sixDaysAgo, last_attempt_at: sixDaysAgo, last_error_kind: null, last_error_code: null, notice_code: null }
    await stubOutlook(
      page,
      [
        outlookCurrency({ account_count: 1 }),
        outlookCurrency({ currency: 'USD', balance: usd, balance_less_still_due: usd, balance_as_of: '2026-11-15', oldest_balance_obtained_at: sixDaysAgo, stale_account_count: 1 }),
      ],
      [
        { id: 'a1', connection_id: 'c1', name: 'Everyday', institution: 'Fake Bank', currency: 'EUR', counted: true, not_counted_reason: null,
          balances: [{ type: 'booked', provider_type: 'CLBD', amount: eur('1250.40'), reference_date: '2026-11-20', obtained_at: now }], freshness: fresh },
        { id: 'a2', connection_id: 'c2', name: 'Dollars', institution: 'Fake Bank', currency: 'USD', counted: true, not_counted_reason: null,
          balances: [{ type: 'booked', provider_type: 'CLBD', amount: usd, reference_date: '2026-11-15', obtained_at: sixDaysAgo }], freshness: stale },
      ],
    )
    await page.goto('/')
    const label = 'Home, stale second balance, 320 px, 200% text, ' + theme
    const well = page.getByTestId('balance-USD')
    await expect(well, label).toBeVisible()
    await expect(well, label).toContainText('Stale')
    await expectNoSideways(page, label)
    await expectRowContained(well, label)
    // The chip's icon shares its first line with "Stale": it is never alone on a line above the words.
    const beside = await well.locator('[data-chip]').evaluate((chip) => {
      const icon = chip.querySelector('svg')!.getBoundingClientRect()
      const walker = document.createTreeWalker(chip, NodeFilter.SHOW_TEXT)
      let word: Node | null = null
      for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes('Stale')) word = n
      const first = document.createRange()
      first.selectNodeContents(word!)
      const line = first.getClientRects()[0]!
      return icon.top < line.bottom && icon.bottom > line.top
    })
    expect(beside, label + ': the icon sits beside "Stale"').toBe(true)
  })
}
