import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectAmountsInside, expectChipOutlines, expectControlsApart, expectControlsInside, expectNoAmountOverlap, expectMoreBelowFollows, expectNoSideways, expectPageStays, expectPopoverInReach, endInPopoverView, expectRowMenuInReach, expectRowsInside, inPopoverView, reflowSetUp, reflowThemes } from './reflow'

// The Monthly view (spec v2 6.4, slice S3) against the real embedded UI with the API stubbed in the browser, using the data
// of the v2 render (month-1440-*, month-390-*): two overdue rows (one carried in from October with a plan, one with a
// waiting bank suggestion), three upcoming (one in GBP), one paid by a bank match and one recorded by hand. It checks the
// S3 done-when: "Still due" says how much is overdue, the pill counts equal the rows shown, the Sheet opens beside the row
// and gives focus back to the row's button, Undo works from the Toast, offline turns the actions off, and a phone row
// without a pointer is at most 72 px tall. MONTH_SHOTS_DIR, when set, receives the captures for the side-by-side.
const now = '2026-11-18T15:00:00Z'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const gbp = (amount: string) => ({ amount, currency: 'GBP' })
type M = { amount: string; currency: string }
const pay = (status: string, timing: string | null, amount: M, over: Record<string, unknown> = {}) => ({
  status, derived_status: status, timing, paid_amount: status === 'paid' ? amount : { ...amount, amount: '0.00' }, outstanding_amount: status === 'paid' ? { ...amount, amount: '0.00' } : amount,
  overpaid_amount: { ...amount, amount: '0.00' }, shortfall_amount: { ...amount, amount: '0.00' }, unconverted_currencies: [], evidence_count: 0, manual_evidence_count: 0, bank_evidence_count: 0,
  purged_evidence_count: 0, evidence_purged_at: null, grace_until: null, within_grace: false, leeway: null, override: null, ...over,
})
const occ = (id: string, name: string, due: string, amount: M, payment: ReturnType<typeof pay>, over: Record<string, unknown> = {}) => ({
  id, commitment_id: 'c-' + id, commitment_name: name, month: due.slice(0, 7), due_date: due, amount, version: 1, payment, deferral: null, ...over,
})
const plan = {
  id: 'p1', occurrence_id: 'ins', state: 'active', plan_type: 'personal', original_due_date: '2026-10-15', planned_date: '2026-11-25', planned_month: '2026-11', overdue_since: '2026-10-15',
  grace_until: null, within_grace: false, reason: null, missed: false, missed_reason: null, occurrence_status: 'overdue', outstanding_amount: eur('45.00'), adjustments: [], adjustment_total: eur('0.00'),
  unpaid_adjustment_total: eur('0.00'), version: 1,
}
const month = () => ({
  month: '2026-11', as_of: '2026-11-18',
  items: [
    occ('host', 'Server hosting', '2026-11-12', eur('20.00'), pay('overdue', 'overdue', eur('20.00')), { commitment_kind: 'server' }),
    // A partly paid loan whose total is over 1 000 (the widest amount) and a paid override over a part payment: the
    // two rows the phone allows up to 84 px (ADR-0095 7).
    occ('loan', 'Car loan', '2026-11-05', eur('2318.45'), pay('partially_paid', 'overdue', eur('2318.45'), { paid_amount: eur('1200.00'), outstanding_amount: eur('1118.45'), evidence_count: 1, manual_evidence_count: 1 }), { commitment_kind: 'debt_repayment' }),
    occ('net', 'Internet', '2026-11-10', eur('25.00'), pay('paid', null, eur('25.00'), { derived_status: 'partially_paid', paid_amount: eur('10.00'), evidence_count: 1, manual_evidence_count: 1,
      override: { status: 'paid', reason: 'Paid the rest in cash at the shop', set_at: now, applied: true } }), { commitment_kind: 'service', paid: { date: '2026-11-10', kind: 'manual_payment', evidence_id: 'mp-net', by_override: true } }),
    occ('elec', 'Electricity', '2026-11-22', eur('64.30'), pay('upcoming', 'upcoming', eur('64.30'))),
    occ('gym', 'Gym membership', '2026-11-24', gbp('34.00'), pay('upcoming', 'upcoming', gbp('34.00'))),
    occ('stream', 'Streaming service', '2026-11-27', eur('12.99'), pay('upcoming', 'upcoming', eur('12.99')), { commitment_kind: 'subscription' }),
    occ('dom', 'Domain renewal', '2026-11-29', eur('15.00'), pay('upcoming', 'upcoming', eur('15.00')), { commitment_kind: 'domain' }),
    occ('rent', 'Rent', '2026-11-01', eur('950.00'), pay('paid', null, eur('950.00'), { evidence_count: 1, bank_evidence_count: 1 }), {
      evidence: [{ kind: 'bank_transaction', id: 'm-rent', amount: eur('950.00'), date: '2026-11-03', counted: true,
        bank: { source: 'bank', transaction_id: 't-rent', booking_date: '2026-11-03', description: 'RENT NOVEMBER REF 2211', bank_text_redacted: false, purged_at: null } }],
      paid: { date: '2026-11-03', kind: 'bank_transaction', evidence_id: 'm-rent', by_override: false } }),
    occ('mob', 'Mobile plan', '2026-11-08', eur('19.99'), pay('paid', null, eur('19.99'), { evidence_count: 1, manual_evidence_count: 1 }), {
      evidence: [{ kind: 'manual_payment', id: 'mp-mob', amount: eur('19.99'), date: '2026-11-09', counted: true, bank: null }],
      paid: { date: '2026-11-09', kind: 'manual_payment', evidence_id: 'mp-mob', by_override: false } }),
  ],
  carried_in: [occ('ins', 'Home insurance', '2026-10-15', eur('45.00'), pay('overdue', 'overdue', eur('45.00')), { deferral: plan })],
  totals: [
    { currency: 'EUR', due: eur('3425.73'), paid: eur('2179.99'), outstanding: eur('1230.74'), overdue: eur('1138.45'), upcoming: eur('92.29'), upcoming_count: 3, overpaid: eur('0.00'), occurrence_count: 8, overdue_count: 2,
      unconverted_evidence_count: 0, planned: eur('1275.74'), deferred_out: eur('0.00'), carried_in: eur('45.00'), adjustments: eur('0.00') },
    { currency: 'GBP', due: gbp('34.00'), paid: gbp('0.00'), outstanding: gbp('34.00'), overdue: gbp('0.00'), upcoming: gbp('34.00'), upcoming_count: 1, overpaid: gbp('0.00'), occurrence_count: 1, overdue_count: 0,
      unconverted_evidence_count: 0, planned: gbp('34.00'), deferred_out: gbp('0.00'), carried_in: gbp('0.00'), adjustments: gbp('0.00') },
  ],
  filter: null,
  freshness: { computed_at: now, occurrences_changed_at: now, bank: { available: true, connections: 2, state: 'fresh', last_success_at: '2026-11-17T21:00:00Z', note: '' } },
})
const suggestion = {
  id: 'm1', occurrence_id: 'host', transaction_id: 't1', amount: eur('20.00'), origin: 'automatic', state: 'suggested', counts_as_evidence: false, needs_review: false, bank_text_redacted: false,
  transaction: { source: 'bank', id: 't1', account_id: 'a1', provider: 'enablebanking', booking_status: 'booked', amount: eur('-20.00'), date: '2026-11-13', booking_date: '2026-11-13', value_date: null,
    description: 'HOSTING INVOICE 11/2026', counterparty: null, no_longer_reported_at: null, superseded_by: null, countable: true },
  history: [], version: 1, created_at: now, updated_at: now, created_by: { kind: 'system' }, decided_by: null, decided_at: null, reason: null,
}
const grants = ['commitments:read', 'commitments:write', 'users:read', 'tokens:read', 'connections:read', 'merchants:read', 'organisation:read', 'organisation:write', 'decisions:read', 'rules:read', 'rates:read', 'settings:read']

async function stub(page: Page, calls: string[] = []) {
  const body = (json: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(json) })
  await page.clock.setFixedTime(new Date(now))
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) =>
    r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants, username: 'alice', display_name: 'Alice Example', reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-18' } })))
  await page.route('**/api/v1/attention', (r) =>
    r.fulfill(body({ as_of: '2026-11-18', matches: { suggested: 1, needs_review: 0, to_review: 1 }, suggestions_pending: 0, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null })))
  // One connection, fetched 18 h ago with yesterday's bank date: the shell's pill agrees with the month's description.
  const fetched = '2026-11-17T21:00:00Z'
  const account = { id: 'a1', name: 'Current account', product: 'Current', currency: 'EUR', identifier_hint: '1234', no_longer_reported: false, transactions_through: '2026-11-17',
    freshness: { state: 'fresh', stale: false, last_success_at: fetched, last_attempt_at: fetched, last_error: null, notice_code: null },
    balances: [{ type: 'booked', amount: eur('2140.55'), reference_date: '2026-11-17', obtained_at: fetched }] }
  const connection = { id: 'k1', provider: 'enablebanking', application: 'app', mode: 'app', environment: 'production', account_access: 'all',
    institution: { id: 'i1', name: 'Example Bank', country: 'FI' }, status: 'active', needs_reconnect: false, freshness: 'fresh', consent_granted_at: '2026-09-01T10:00:00Z',
    consent_valid_until: '2027-02-28T10:00:00Z', consent_expires_soon: false, last_error: null, accounts: [account], last_refresh_run: null, refresh_running: false,
    refresh_available_at: null, schedule: null, as_of: now, version: 1, created_at: '2026-09-01T10:00:00Z', updated_at: fetched }
  await page.route('**/api/v1/bank-connections*', (r) => r.fulfill(body({ items: [connection], next_cursor: null })))
  await page.route('**/api/v1/occurrences/summary*', (r) => r.fulfill(body(month())))
  await page.route('**/api/v1/payment-matches*', (r) => r.fulfill(body({ items: r.request().url().includes('state=suggested') ? [suggestion] : [], next_cursor: null })))
  await page.route('**/api/v1/occurrences/*/manual-payments**', (r) => {
    calls.push(r.request().method() + ' ' + new URL(r.request().url()).pathname)
    if (r.request().method() === 'POST') return r.fulfill(body({ id: 'mp1', occurrence_id: 'elec', amount: eur('64.30'), paid_on: '2026-11-18', version: 1 }, 201))
    if (r.request().method() === 'DELETE') return r.fulfill({ status: 204 })
    return r.fulfill(body({ items: [], next_cursor: null }))
  })
}

const shot = async (page: Page, name: string) => {
  const dir = process.env.MONTH_SHOTS_DIR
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
// A status pill keeps its whole label on its line and its icon's width: a label clipped by its column or an icon squeezed
// to nothing fails here (the phone's amount column is narrow, so the longest pill label, "Partly paid, overdue", needs room).
const pillFits = async (page: Page, name: string) => {
  const pill = row(page, name).locator('[data-status="partially_paid"]')
  await expect(pill).toBeVisible()
  const { scroll, client, icon } = await pill.evaluate((el) => ({
    scroll: el.scrollWidth,
    client: el.clientWidth,
    icon: el.querySelector('svg')?.getBoundingClientRect().width ?? 0,
  }))
  expect(scroll, name + ' pill label is not clipped').toBeLessThanOrEqual(client)
  expect(icon, name + ' pill icon is visible').toBeGreaterThan(0)
}
const open = async (page: Page, theme: 'light' | 'dark' = 'light') => {
  await page.emulateMedia({ colorScheme: theme })
  await page.goto('/month?month=2026-11')
  await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
  await expect(page.getByTestId('suggestion-waiting')).toBeVisible()
}
const rows = (page: Page) => page.getByTestId('occurrence-row')
const row = (page: Page, name: string) => rows(page).filter({ has: page.getByRole('link', { name, exact: true }) })

for (const theme of ['light', 'dark'] as const) {
  test.describe('1440x900, ' + theme, () => {
    test.use({ viewport: { width: 1440, height: 900 } })
    test('figures, pills and rows as the render shows them', async ({ page }) => {
      await stub(page)
      await open(page, theme)
      await expect(page.getByTestId('still-due-overdue')).toContainText(/^includes 1\s138\.45/)
      await expect(page.getByRole('region', { name: 'Paid' })).toContainText('3 of 8')
      await expect(page.getByTestId('currency-GBP')).toContainText('upcoming · nothing paid yet')
      await expect(row(page, 'Rent').getByTestId('row-free-text')).toHaveText('RENT NOVEMBER REF 2211')
      await expect(row(page, 'Rent').getByTestId('row-key-facts')).toContainText('Paid 2026-11-03')
      await expect(page.getByRole('region', { name: 'Carried in' })).toContainText('1 from October, overdue')
      await expect(page.getByTestId('month-bank-line')).toContainText('bank data current, fetched 18 h ago')
      await expect(row(page, 'Rent').locator('[data-provenance="bank"]')).toContainText('Bank match')
      await expect(row(page, 'Mobile plan').locator('[data-provenance="manual"]')).toContainText('Recorded by you')
      await expect(row(page, 'Mobile plan')).toHaveClass(/border-dashed/)
      await expect(row(page, 'Rent')).not.toHaveClass(/border-dashed/)
      // A partly paid row whose remainder is overdue takes the overdue look, as on Home (C-UI-ST-1): its words, the overdue tone and the triangle icon.
      const carPill = row(page, 'Car loan').locator('[data-status="partially_paid"]')
      await expect(carPill).toContainText('Partly paid, overdue')
      await expect(carPill).toHaveClass(/text-status-overdue/)
      await expect(carPill.locator('svg.lucide-triangle-alert')).toHaveCount(1)
      await expect(page.getByTestId('suggestion-waiting')).toHaveAttribute('href', '/matches?occurrence=host')
      await expect(page.getByTestId('suggestion-waiting')).toContainText('HOSTING INVOICE 11/2026')
      // No figure in an amount cell runs under the row's button, even for a part payment of a total over 1 000.
      for (const r of await rows(page).all()) {
        const button = r.getByRole('button', { name: /^Record payment for / })
        if (!(await button.count())) continue
        const a = (await r.getByTestId('row-amount').boundingBox())!
        const b = (await button.boundingBox())!
        expect(a.x + a.width, (await r.getByRole('link').first().textContent()) + ' amount ends before its button').toBeLessThanOrEqual(b.x)
      }
      await noSideways(page)
      await shot(page, 'month-1440-' + theme)
      if (theme === 'light' && process.env.MONTH_SHOTS_DIR) await page.screenshot({ path: process.env.MONTH_SHOTS_DIR + '/month-1440-' + theme + '-full.png', fullPage: true })
    })
  })

  test.describe('390x844, ' + theme, () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
    test('the Car loan pill keeps its label and icon', async ({ page }) => {
      await stub(page)
      await open(page, theme)
      await pillFits(page, 'Car loan')
    })

    test('rows stay within 72 px without a pointer (84 px for a part payment or an override over one), and nothing scrolls sideways', async ({ page }) => {
      await stub(page)
      await open(page, theme)
      await noSideways(page)
      await shot(page, 'month-390-' + theme)
      const all = await rows(page).all()
      expect(all.length).toBe(10)
      for (const r of all) {
        const pointer = await r.getByTestId('suggestion-waiting').count()
        const box = (await r.boundingBox())!
        const pointerBox = pointer ? (await r.getByTestId('suggestion-waiting').boundingBox())! : null
        const height = pointerBox ? pointerBox.y - box.y : box.height
        const name = (await r.getByRole('link').first().textContent()) ?? ''
        // ADR-0095 7: a part payment, or a paid override over one, stacks its amount and may take up to 84 px.
        expect(height, name + ' row height').toBeLessThanOrEqual(name === 'Car loan' || name === 'Internet' ? 84 : 72)
      }
      if (process.env.MONTH_SHOTS_DIR) await page.screenshot({ path: process.env.MONTH_SHOTS_DIR + '/month-390-' + theme + '-full.png', fullPage: true })
    })
  })
}

test.describe('320 px', () => {
  test.use({ viewport: { width: 320, height: 700 } })
  for (const theme of ['light', 'dark'] as const) {
    test('reflows without sideways scrolling, ' + theme, async ({ page }) => {
      await stub(page)
      await open(page, theme)
      await noSideways(page)
      await pillFits(page, 'Car loan')
      await expectChipOutlines(page, 'Monthly view at 320 px ' + theme)
      await page.addStyleTag({ content: 'html { font-size: 200% }' })
      await expectChipOutlines(page, 'Monthly view at 320 px, 200% text ' + theme)
      if (process.env.MONTH_SHOTS_DIR) await page.screenshot({ path: process.env.MONTH_SHOTS_DIR + '/month-320-200-' + theme + '-full.png', fullPage: true })
      if (process.env.MONTH_SHOTS_DIR) await page.screenshot({ path: process.env.MONTH_SHOTS_DIR + '/month-320-' + theme + '-full.png', fullPage: true })
    })
  }
})

// WCAG 1.4.10 with 1.4.4: the render's rows (a plan carried in, a waiting suggestion, a part payment over 1 000, an
// override) at 320 and 390 px with 200% text. Every row keeps its name, figures, pill and ⋯ inside its box, nothing is
// drawn over an amount or another control, no chip's words leave its tint (a px line height let the lines of "Partly
// paid, overdue" run into each other), and the page does not scroll sideways.
for (const theme of reflowThemes) {
  test('rows reflow at 320 and 390 px with 200% text, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stub(page)
    await open(page, theme)
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
      await page.waitForTimeout(200)
      const label = 'Monthly at ' + width + ' px, 200% text, ' + theme
      await expectNoSideways(page, label)
      await expectRowsInside(page, label)
      await expectAmountsInside(page, label)
      await expectNoAmountOverlap(page, label)
      await expectControlsInside(page, label)
      await expectControlsApart(page, label)
      await expectChipOutlines(page, label)
      // A name has room for its words: none is broken one letter per line.
      const names = await rows(page).locator('a[href^="/commitments/"]').evaluateAll((links) =>
        links.flatMap((a) => (a.getBoundingClientRect().width < 4 * parseFloat(getComputedStyle(document.documentElement).fontSize) ? [(a.textContent ?? '') + ' is ' + Math.round(a.getBoundingClientRect().width) + ' px wide'] : [])))
      expect(names, label + ': names squeezed below 4rem').toEqual([])
      if (process.env.MONTH_SHOTS_DIR) await page.screenshot({ path: process.env.MONTH_SHOTS_DIR + '/month-rows-' + width + '-200-' + theme + '-full.png', fullPage: true })
    }
  })
}

// Fixed clock, so these run on every day (no date skip): the 1440 px view at 200 % text, the three alignments that wrap or
// sit beside tall rows, and the names. The render's rows are the same as above; the long name is one row's only.
const longName = 'Professional liability insurance for the consulting business'
const withLongName = (data: ReturnType<typeof month>) => ({ ...data, items: data.items.map((i) => (i.commitment_name === 'Streaming service' ? { ...i, commitment_name: longName } : i)) })
for (const theme of reflowThemes) {
  // 1440 and 1280 px at 200 % text: both wrap the long name; the short-name check differs by width (see below).
  for (const width of [1440, 1280]) test('Monthly at ' + width + ' px, 200% text: the manual row lines up with the others, Record payment sits on the first line, a short name stays readable beside its amount, no name is cut, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await page.setViewportSize({ width, height: 900 })
    await stub(page)
    await page.route('**/api/v1/occurrences/summary*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(withLongName(month())) }))
    await open(page, theme)
    await page.waitForTimeout(200)
    const label = 'Monthly at ' + width + ' px, 200% text, ' + theme
    await expectNoSideways(page, label)
    await expectRowsInside(page, label)
    await expectAmountsInside(page, label)
    await expectControlsInside(page, label)
    await expectControlsApart(page, label)
    await expectChipOutlines(page, label)
    // The manual row's border is 2 px and its padding makes up the rest of the 1 rem column, so its name starts where the others' do.
    const x = async (name: string) => (await row(page, name).getByRole('link').boundingBox())!.x
    expect(await x('Mobile plan'), label + ': manual row name against the bank row name').toBeCloseTo(await x('Rent'), 0)
    // Record payment's centre is the first line's centre on a tall row (Car loan: its name is one line, its amount and pill stack under it).
    const centre = async (el: ReturnType<Page['locator']>) => {
      const b = (await el.boundingBox())!
      return b.y + b.height / 2
    }
    // At 1280 px the row has too little room for it (under 30rem): Record payment is in the ⋯ menu, as on a phone.
    const record = row(page, 'Car loan').getByRole('button', { name: /^Record payment for Car loan/ })
    if (width === 1280) await expect(record).toBeHidden()
    else expect(Math.abs((await centre(record)) - (await centre(row(page, 'Car loan').getByRole('link')))), label + ': Record payment against the name line').toBeLessThanOrEqual(3)
    // A short name keeps its amount on its line: at 200 % text the amount sits beside the name, not under it (a name basis that
    // leaves too little room beside it drops the amount below the name and makes the row about 40 % taller).
    const serverHosting = row(page, 'Server hosting')
    const name = (await serverHosting.getByRole('link', { name: 'Server hosting', exact: true }).boundingBox())!
    const amount = (await serverHosting.getByTestId('row-amount').boundingBox())!
    if (width === 1440) {
      expect(amount.y, label + ': Server hosting amount beside its name, not under it').toBeLessThan(name.y + name.height)
    } else {
      // The name keeps at least its basis width (6 rem), so its words stay whole.
      const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))
      expect(name.width, label + ': Server hosting name keeps its width').toBeGreaterThanOrEqual(6 * rem - 1)
    }
    // The long name is not cut: every name in the list shows all its letters (a truncated name has more text than box).
    const cut = await rows(page).locator('a[href^="/commitments/"]').evaluateAll((links) => links.filter((a) => a.scrollWidth > a.clientWidth + 1).map((a) => a.textContent ?? ''))
    expect(cut, label + ': names cut off').toEqual([])
    if (process.env.MONTH_SHOTS_DIR) await page.screenshot({ path: process.env.MONTH_SHOTS_DIR + '/month-' + width + '-200-' + theme + '.png', fullPage: true })
  })

  test('Monthly from 1024 to 1280 px, 200% text: names break only between words, and amount, status and actions share one edge, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stub(page)
    await open(page, theme)
    for (const width of [1024, 1040, 1100, 1160, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      await page.waitForTimeout(200)
      const label = 'Monthly at ' + width + ' px, 200% text, ' + theme
      if (process.env.MONTH_SHOTS_DIR) await page.screenshot({ path: process.env.MONTH_SHOTS_DIR + '/month-words-' + width + '-200-' + theme + '.png', fullPage: true })
      await expectNoSideways(page, label)
      await expectRowsInside(page, label)
      await expectAmountsInside(page, label)
      await expectNoAmountOverlap(page, label)
      await expectControlsInside(page, label)
      await expectControlsApart(page, label)
      await expectChipOutlines(page, label)
      const broken = await rows(page).locator('a[href^="/commitments/"]').evaluateAll((links) =>
        links.flatMap((a) => {
          const text = a.firstChild as Text
          const range = document.createRange()
          return [...text.data.matchAll(/\S+/g)].flatMap((m) => {
            range.setStart(text, m.index)
            range.setEnd(text, m.index + m[0].length)
            const lines = [...range.getClientRects()]
            // A word longer than the whole line may break.
            return lines.length > 1 && lines.reduce((sum, r) => sum + r.width, 0) <= a.clientWidth ? [m[0] + ' in ' + text.data] : []
          })
        }))
      expect(broken, label + ': words broken inside').toEqual([])
      const edges = await rows(page).evaluateAll((all) => {
        const right = (e: Element | null) => (e ? Math.round(e.getBoundingClientRect().right) : null)
        return all.map((r) => {
          const amount = r.querySelector('[data-testid="row-amount"]')!
          return { amount: right(amount), status: right(amount.parentElement!.querySelector('[data-status]')), menu: right(r.querySelector('button[aria-haspopup="menu"]')) }
        })
      })
      expect(new Set(edges.map((e) => e.menu)).size, label + ': one edge for the menus').toBe(1)
      for (const e of edges) expect(e.status, label + ': the status ends where its amount ends').toBe(e.amount)
      expect(new Set(edges.map((e) => e.amount)).size, label + ': one edge for the amounts').toBe(1)
    }
  })

  for (const width of [390, 320]) {
    test('Monthly at ' + width + ' px, 200% text: a wrapped pill ends at the right edge with its words, ' + theme, async ({ page }) => {
      await reflowSetUp(page, theme)
      await stub(page)
      await open(page, theme)
      await page.setViewportSize({ width, height: 844 })
      await page.waitForTimeout(200)
      // Each line of a wrapped pill's words ends at the same x: the words are right-aligned like a one-line pill's.
      const lines = await row(page, 'Car loan').locator('[data-status="partially_paid"]').evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        const rights = new Map<number, number>()
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const r = document.createRange()
          r.selectNodeContents(n)
          for (const rect of r.getClientRects()) if (rect.width > 0) rights.set(Math.round(rect.top), Math.max(rights.get(Math.round(rect.top)) ?? 0, rect.right))
        }
        return [...rights.values()]
      })
      expect(lines.length, 'the pill wraps onto two lines at ' + width + ' px, 200% text').toBeGreaterThanOrEqual(2)
      expect(Math.max(...lines) - Math.min(...lines), 'line ends of "' + (await row(page, 'Car loan').locator('[data-status="partially_paid"]').textContent()) + '"').toBeLessThanOrEqual(2)
      const pill = (await row(page, 'Car loan').locator('[data-status="partially_paid"]').boundingBox())!
      const amount = (await row(page, 'Car loan').getByTestId('row-amount').boundingBox())!
      expect(Math.abs(pill.x + pill.width - (amount.x + amount.width)), 'wrapped pill ends where the amount ends').toBeLessThanOrEqual(1)
      if (process.env.MONTH_SHOTS_DIR) await page.screenshot({ path: process.env.MONTH_SHOTS_DIR + '/month-' + width + '-200-' + theme + '.png', fullPage: true })
    })
  }
}

test.describe('row menu', () => {
  test.use({ hasTouch: true })
  test('every entry can be reached on a small screen with large text', async ({ page }) => {
    await reflowSetUp(page, 'light')
    await stub(page)
    await open(page)
    const entries = ['Record payment', 'Choose the payment…', 'Plan a later date', 'Mark paid…', 'The price changed…', 'View matches', 'Organise', 'Details']
    await expectRowMenuInReach(page, row(page, 'Car loan').getByRole('button', { name: /^Actions for/ }), entries, 'Month')
  })

  test('the "more below" sign follows a resize and a change of entries while the menu is open', async ({ page }) => {
    await reflowSetUp(page, 'light')
    await stub(page)
    await open(page)
    await expectMoreBelowFollows(page, row(page, 'Car loan').getByRole('button', { name: /^Actions for/ }))
  })
})

test.describe('"Planned this month" popover', () => {
  test.use({ hasTouch: true })
  // One test for each size: both together came close to the 30 s limit on a loaded machine.
  for (const [width, height] of [[320, 640], [390, 844]] as const) {
    test('everything in it can be reached on a small screen with large text, ' + width + ' px', async ({ page }) => {
    await reflowSetUp(page, 'light')
    await stub(page)
    await open(page)
    const trigger = page.getByRole('button', { name: 'How Planned this month is worked out, EUR' })
    const popover = page.getByRole('dialog')
    const first = popover.getByText('Planned this month, EUR', { exact: true })
    const last = popover.getByText(/Each currency is totalled on its own/)
      const at = width + ' px'
      await page.setViewportSize({ width, height })
      await page.waitForTimeout(200)
      await trigger.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await trigger.focus()
      await page.keyboard.press('Enter')
      // It has no control of its own, so the panel takes the focus and the keys scroll it.
      await expect(popover, at).toBeFocused()
      await expectPopoverInReach(page, popover, first, last, at)
      await expect(popover, at).toBeFocused()
      await expectPageStays(page, popover, at)
      await expect(popover, at).toBeFocused()
      // Pressed again until there: a key that lands while the last scroll still glides is lost.
      for (const [key, part, inView] of [['End', last, endInPopoverView], ['Home', first, inPopoverView]] as const) {
        await expect(async () => {
          await page.keyboard.press(key)
          await expect.poll(() => inView(part), { timeout: 1000 }).toBe(true)
        }, at + ': by keyboard, ' + key).toPass()
      }
      await page.keyboard.press('Escape')
      await expect(popover).toHaveCount(0)
      await expect(trigger, at).toBeFocused()
    })
  }
})

test.describe('actions', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test('each pill count equals the rows it shows', async ({ page }) => {
    await stub(page)
    await open(page)
    const pills = page.getByRole('group', { name: 'Show occurrences' })
    for (const [label, n] of [['Overdue', 3], ['Upcoming', 4], ['Paid', 3], ['Not recorded', 0], ['All', 10]] as const) {
      const pill = pills.getByRole('button', { name: new RegExp('^' + label + ' \\d') })
      await expect(pill).toHaveText(label + ' ' + n)
      await pill.click()
      await expect(pill).toHaveAttribute('aria-pressed', 'true')
      await expect(rows(page)).toHaveCount(n)
    }
  })

  test('Record payment opens the Sheet beside the row, gives focus back to the row button, and Undo works from the Toast', async ({ page }) => {
    const calls: string[] = []
    await stub(page, calls)
    await open(page)
    const button = row(page, 'Electricity').getByRole('button', { name: /^Record payment for Electricity/ })
    await button.click()
    const sheet = page.getByRole('dialog', { name: 'Record a payment' })
    await expect(sheet).toBeVisible()
    const box = (await sheet.boundingBox())!
    expect(Math.round(box.x + box.width)).toBe(1440) // the right Sheet, 440 px wide, beside the list
    expect(Math.round(box.width)).toBe(440)
    await expect(sheet.getByTestId('panel-occurrence')).toContainText('Electricity')
    if (process.env.MONTH_SHOTS_DIR) await page.screenshot({ path: process.env.MONTH_SHOTS_DIR + '/month-1440-light-sheet.png' })
    await page.keyboard.press('Escape')
    await expect(button).toBeFocused()
    await button.click()
    await sheet.getByRole('button', { name: 'Save payment' }).click()
    const toast = page.locator('[data-toast]').filter({ hasText: 'Payment recorded for Electricity' })
    await expect(toast).toBeVisible()
    if (process.env.MONTH_SHOTS_DIR) await page.screenshot({ path: process.env.MONTH_SHOTS_DIR + '/month-1440-light-toast.png' })
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => calls.filter((c) => c.startsWith('DELETE')).length).toBe(1)
    expect(calls).toContain('POST /api/v1/occurrences/elec/manual-payments')
  })

  test('offline turns the actions off', async ({ page, context }) => {
    await stub(page)
    await open(page)
    await context.setOffline(true)
    await expect(page.getByRole('main').getByRole('region', { name: 'Data freshness' })).toContainText("Refresh, Record, Plan and Mark paid are off until you're back online.")
    await expect(page.getByRole('button', { name: 'Record a payment' })).toBeDisabled()
    for (const b of await page.getByRole('button', { name: /^Record payment for / }).all()) await expect(b).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Refresh' })).toBeDisabled()
    await context.setOffline(false)
    await expect(page.getByRole('button', { name: 'Record a payment' })).toBeEnabled()
  })
})
