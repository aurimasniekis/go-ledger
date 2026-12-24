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
        await expectRowContained(row, label)
        if (shots) {
          await row.scrollIntoViewIfNeeded()
          await page.screenshot({ path: join(shots, pg.name.replace(/\s+/g, '-').toLowerCase() + '-' + s.width + 'x' + s.height + '-' + s.text + '-' + theme + '.png') })
        }
      }
    })
  }
}
