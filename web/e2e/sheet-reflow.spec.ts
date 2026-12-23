import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { reflowThemes } from './reflow'

// Review captures of the Record payment sheet (PaymentPanel, variant sheet) at 1440 x 900 and at 390 and 320 CSS px with
// 200% text, both themes, written to SHEET_SHOTS_DIR when it is set (the test is skipped otherwise). The reflow guards for
// these sheets are in sheet-dialogs-reflow.spec.ts. The API is stubbed in the browser (ADR-0085); one unpaid occurrence.
const now = '2026-11-18T15:00:00Z'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const pay = (amount: ReturnType<typeof eur>) => ({
  status: 'upcoming', derived_status: 'upcoming', timing: 'upcoming', paid_amount: { ...amount, amount: '0.00' }, outstanding_amount: amount,
  overpaid_amount: { ...amount, amount: '0.00' }, shortfall_amount: { ...amount, amount: '0.00' }, unconverted_currencies: [], evidence_count: 0, manual_evidence_count: 0,
  bank_evidence_count: 0, purged_evidence_count: 0, evidence_purged_at: null, grace_until: null, within_grace: false, leeway: null, override: null,
})
const month = () => ({
  month: '2026-11', as_of: '2026-11-18',
  items: [{ id: 'elec', commitment_id: 'c-elec', commitment_name: 'Electricity', month: '2026-11', due_date: '2026-11-22', amount: eur('64.30'), version: 1, payment: pay(eur('64.30')), deferral: null }],
  carried_in: [],
  totals: [{ currency: 'EUR', due: eur('64.30'), paid: eur('0.00'), outstanding: eur('64.30'), overdue: eur('0.00'), upcoming: eur('64.30'), upcoming_count: 1, overpaid: eur('0.00'), occurrence_count: 1, overdue_count: 0,
    unconverted_evidence_count: 0, planned: eur('0.00'), deferred_out: eur('0.00'), carried_in: eur('0.00'), adjustments: eur('0.00') }],
  filter: null,
  freshness: { computed_at: now, occurrences_changed_at: now, bank: { available: true, connections: 1, state: 'fresh', last_success_at: now, note: '' } },
})
const grants = ['commitments:read', 'commitments:write', 'organisation:read']

async function stub(page: Page) {
  const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants })))
  await page.route('**/api/v1/occurrences/summary*', (r) => r.fulfill(body(month())))
  await page.route('**/api/v1/occurrences/*/manual-payments**', (r) => r.fulfill(body({ items: [], next_cursor: null })))
  await page.route(/\/api\/v1\/(commitments|categories|labels|buckets|payment-matches|attention)(\?.*)?$/, (r) => r.fulfill(body({ items: [], next_cursor: null, matches: { suggested: 0, needs_review: 0, to_review: 0 }, suggestions_pending: 0, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null, as_of: '2026-11-18' })))
}

// Captures for the review (SHEET_SHOTS_DIR, when set): the Record payment sheet at 1440 x 900, 390 x 844 (100 % and 200 %) and
// 320 x 844 at 200 %, in both themes. The 100 % captures leave the text size alone.
const shots = process.env.SHEET_SHOTS_DIR
const captures = [
  { width: 1440, height: 900, zoom: 100 },
  { width: 390, height: 844, zoom: 100 },
  { width: 390, height: 844, zoom: 200 },
  { width: 320, height: 844, zoom: 200 },
] as const
for (const theme of reflowThemes) {
  for (const c of captures) {
    test('captures the Record payment sheet at ' + c.width + 'x' + c.height + ', ' + c.zoom + '% text, ' + theme, async ({ page }) => {
      test.skip(!shots, 'SHEET_SHOTS_DIR is not set')
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      if (c.zoom === 200) await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
        const s = document.createElement('style')
        s.textContent = 'html { font-size: 200% }'
        document.head.append(s)
      }))
      await page.setViewportSize({ width: c.width, height: c.height })
      await stub(page)
      await page.goto('/month?month=2026-11')
      await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
      const row = page.getByRole('button', { name: /^Record payment for Electricity/ })
      if (await row.isVisible()) await row.click()
      else {
        await page.getByRole('button', { name: /^Actions for Electricity/ }).click()
        await page.getByRole('menuitem', { name: 'Record payment' }).click()
      }
      await expect(page.getByRole('dialog', { name: 'Record a payment' })).toBeVisible()
      await expect(page.getByRole('dialog', { name: 'Record a payment' }).getByRole('button', { name: 'Save payment' })).toBeVisible()
      await page.screenshot({ path: shots + '/payment-sheet-' + c.width + 'x' + c.height + '-' + c.zoom + '-' + theme + '.png' })
    })
  }
}
