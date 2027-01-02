import { AxeBuilder } from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectFocusRing } from './focus-ring'
import { expectAmountsInside, expectChipOutlines, expectNoAmountOverlap, expectRowMenuInReach, expectRowsInside, expectNoSideways, reflowSetUp } from './reflow'
import { COMMITMENTS_LEDGER_PORT, JOURNEY_PASSWORD, JOURNEY_USER, deferralDates, journeyDates, monthsBack } from './journey-data.mjs'

// The commitment forms (CM-UI): the real ledger binary with its embedded UI and a throwaway database (journey-server.mjs,
// commitments scenario). A commitment is created in the UI, its occurrence is read on the monthly view, the commitment is
// edited (the occurrence follows), ended with an Undo and deleted. Nothing is stubbed and nothing reaches a live bank.
// Next month is used so the occurrence is upcoming on any day of the year (days stay at or below 28).
test.use({ baseURL: `http://127.0.0.1:${COMMITMENTS_LEDGER_PORT}`, timezoneId: 'UTC' })
// One worker runs the file in order: the last test adds commitments of its own, which the first one's counts must not see.
test.describe.configure({ mode: 'default' })

// Read here, not from the run's start: these dates must lie after the server's current month, and no bank data shares them.
const d = deferralDates(new Date())

test('create a commitment in the UI, see its occurrence, edit, end with undo and delete it', async ({ page }) => {
  test.setTimeout(120_000)
  const listRow = () => page.getByRole('table', { name: /^Commitments/ }).getByRole('row').filter({ has: page.getByRole('link', { name: 'Web hosting', exact: true }) })
  const csrf = async () => ((await (await page.request.get('/api/v1/auth/session')).json()) as { csrf_token: string }).csrf_token
  // The pills split exactly what GET /commitments returns, by the server's reporting today (end dates are inclusive).
  const expectCountsOfTheApi = async () => {
    const me = (await (await page.request.get('/api/v1/me')).json()) as { reporting: { today: string } }
    const items: { end_date: string | null }[] = []
    let cursor = ''
    do {
      const body = (await (await page.request.get('/api/v1/commitments' + (cursor ? '?cursor=' + cursor : ''))).json()) as { items: { end_date: string | null }[]; next_cursor: string | null }
      items.push(...body.items)
      cursor = body.next_cursor ?? ''
    } while (cursor)
    const ended = items.filter((c) => c.end_date !== null && c.end_date < me.reporting.today).length
    const pills = page.getByRole('group', { name: 'Show commitments' })
    await expect(pills.getByRole('button', { name: /^Active/ })).toHaveText('Active ' + (items.length - ended))
    await expect(pills.getByRole('button', { name: /^Ended/ })).toHaveText('Ended ' + ended)
    await expect(pills.getByRole('button', { name: /^All/ })).toHaveText('All ' + items.length)
  }
  const monthRow = () => page.getByRole('region', { name: 'Occurrences' }).getByRole('listitem').filter({ has: page.getByText('Web hosting', { exact: true }) })

  await test.step('sign in; the empty month view offers New commitment', async () => {
    await page.goto('/month')
    await page.getByLabel('Username').fill(JOURNEY_USER)
    await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/month/)
    await expect(page.getByRole('heading', { name: /No commitments fall due/ })).toBeVisible()
    await page.getByRole('link', { name: 'New commitment' }).click()
    await expect(page).toHaveURL(/\/commitments\/new$/)
  })

  await test.step('a form with a missing name and amount is refused before anything is sent', async () => {
    await page.getByRole('button', { name: 'Create commitment' }).click()
    await expect(page.getByText('Give the commitment a name.')).toBeVisible()
    await expect(page.getByText(/Enter an amount greater than zero/)).toBeVisible()
  })

  await test.step('create the commitment', async () => {
    await page.getByLabel('Name').fill('Web hosting')
    await page.getByLabel('Kind').selectOption('server')
    await page.getByLabel('Priority').selectOption('essential')
    await page.getByLabel('Amount per due date').fill('19.900')
    await page.getByLabel('Currency').fill('EUR')
    await page.getByLabel('Day of the month').fill('20')
    await page.getByLabel('Start date').fill(d.month + '-01')
    // A date that does not exist (day 32) is refused by the form's own check, next to its field.
    await page.getByLabel('Start date').fill(d.month + '-32')
    await page.getByRole('button', { name: 'Create commitment' }).click()
    await expect(page.getByText(/Enter the start date as YYYY-MM-DD/)).toBeVisible()
    await page.getByLabel('Start date').fill(d.month + '-01')
    // The Preview card holds the schedule sentence only: the dates as typed, no due date worked out in the browser.
    await expect(page.getByTestId('schedule-preview')).toHaveText('Monthly on the 20th, from ' + d.month + '-01, with no end date.')
    await page.getByRole('button', { name: 'Create commitment' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Web hosting' })).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'Commitment created.' })).toBeVisible()
    await expect(page.getByTestId('commitment-summary')).toContainText('Monthly on the 20th')
    // The exact text typed is what was kept.
    await expect(page.getByLabel('Amount per due date')).toHaveValue('19.900')
  })

  await test.step('the occurrence is on the monthly view with its amount', async () => {
    await page.getByRole('link', { name: 'monthly view', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: new RegExp(d.monthName) })).toBeVisible()
    await expect(monthRow()).toBeVisible()
    await expect(monthRow()).toContainText(/19\.900\s+EUR/)
    await expect(monthRow()).toContainText(d.month + '-20')
  })

  await test.step('the list shows amount, schedule, next due and the pill counts of GET /commitments; an edit moves the future occurrence', async () => {
    await page.goto('/commitments')
    const row = listRow()
    await expect(row).toContainText('Monthly on the 20th')
    // Next due is the server's occurrence; this month it has not started yet.
    await expect(row).toContainText(d.month + '-20')
    await expect(row).toContainText('Starts ' + d.month + '-01')
    await expectCountsOfTheApi()
    await expect(row).toContainText(/19\.900\s+EUR/)
    await row.getByRole('link', { name: 'Web hosting', exact: true }).click()
    await page.getByLabel('Day of the month').fill('25')
    await expect(page.getByTestId('occurrence-note')).toContainText('Occurrences already marked paid keep their amount')
    // The save does what the list shows: it is there before the press.
    await expect(page.getByTestId('edit-preview')).toBeVisible()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Changes saved.' })).toBeVisible()
    await page.goto('/month?month=' + d.month)
    await expect(monthRow()).toContainText(d.month + '-25')
  })

  await test.step('end the commitment, then undo', async () => {
    await page.goto('/commitments')
    await listRow().getByRole('link', { name: 'Web hosting', exact: true }).click()
    await page.getByRole('button', { name: 'End commitment' }).click()
    const dialog = page.getByRole('dialog', { name: 'End Web hosting' })
    await dialog.getByLabel('End date').fill(d.month + '-10')
    await dialog.getByRole('button', { name: 'End commitment' }).press('Enter')
    // The notice and its Undo appear where End was pressed (the Stop card), in view and focused.
    const notice = page.getByRole('region', { name: 'Stop this commitment' }).getByRole('status').filter({ hasText: /now ends on/ })
    await expect(notice).toBeVisible()
    await expect(notice).toBeInViewport()
    await expectFocusRing(page, notice, 'commitment-ended')
    // The occurrence on the 25th falls after the new end date, so the server removed it.
    const occurrences = async () => ((await (await page.request.get('/api/v1/occurrences?month=' + d.month)).json()) as { items: unknown[] }).items.length
    expect(await occurrences()).toBe(0)
    await page.getByRole('button', { name: /Undo/ }).press('Enter')
    const restored = page.getByRole('region', { name: 'Stop this commitment' }).getByRole('status').filter({ hasText: 'End date restored.' })
    await expect(restored).toBeInViewport()
    await expectFocusRing(page, restored, 'commitment-restored')
    expect(await occurrences()).toBe(1)
    await page.goto('/month?month=' + d.month)
    await expect(monthRow()).toBeVisible()
  })

  await test.step('an ended commitment moves to the Ended pill, and the counts still equal GET /commitments', async () => {
    const res = await page.request.post('/api/v1/commitments', {
      headers: { 'X-CSRF-Token': await csrf() },
      data: { name: 'Old gym', kind: 'subscription', amount: { amount: '34.00', currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 3 }, start_date: '2020-01-01', end_date: '2020-12-31' },
    })
    expect(res.status()).toBe(201)
    await page.goto('/commitments')
    await expect(listRow()).toBeVisible()
    await expectCountsOfTheApi()
    await expect(page.getByRole('table', { name: /^Commitments/ }).getByRole('link', { name: 'Old gym' })).toHaveCount(0)
    await page.getByRole('group', { name: 'Show commitments' }).getByRole('button', { name: /^Ended/ }).click()
    await expect(page).toHaveURL(/show=ended/)
    const gym = page.getByRole('table', { name: /^Commitments/ }).getByRole('row').filter({ has: page.getByRole('link', { name: 'Old gym', exact: true }) })
    await expect(gym).toContainText('Ended 2020-12-31')
    await expect(listRow()).toHaveCount(0)
  })

  await test.step('delete it after a confirmation', async () => {
    await page.goto('/commitments')
    await listRow().getByRole('link', { name: 'Web hosting', exact: true }).click()
    await page.getByRole('button', { name: 'Delete commitment' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete commitment' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Commitments' })).toBeVisible()
    await expect(page.getByText('No active commitments')).toBeVisible()
    await expectCountsOfTheApi()
  })
})

test('the form fits a 390 px screen without sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await page.goto('/month')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/month/)
  await page.goto('/commitments/new')
  await expect(page.getByRole('heading', { level: 1, name: 'New commitment' })).toBeVisible()
  await page.getByLabel('Grace').selectOption('period')
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
})

// The phone feed's geometry (design review of S8, MUST 1 and 2): at 390 and 320 px, with 100 % and 200 % text, every
// row's name is visible with real width, and no text of the schedule / next due lines runs under the amount or the pill.
// overflowX alone passed while every name was 0 px wide, so the boxes are measured.
test('the phone feed keeps each name visible and its text clear of the amount and pill at 390 and 320 px, at 100 % and 200 % text', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/month')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/month/)
  const csrf = ((await (await page.request.get('/api/v1/auth/session')).json()) as { csrf_token: string }).csrf_token
  const today = ((await (await page.request.get('/api/v1/me')).json()) as { reporting: { today: string } }).reporting.today
  const [y, m] = today.split('-').map(Number) as [number, number]
  const monthOf = (off: number) => {
    const t = new Date(Date.UTC(y, m - 1 + off, 1))
    return t.getUTCFullYear() + '-' + String(t.getUTCMonth() + 1).padStart(2, '0')
  }
  const monthly = (day: number, interval = 1) => ({ version: 1, frequency: 'monthly', interval, day })
  const seed = [
    { name: 'Car insurance', kind: 'service', amount: { amount: '186.40', currency: 'EUR' }, schedule: monthly(15, 3), start_date: monthOf(-2) + '-15', end_date: null },
    // Yearly, months ahead: the server's next_due gives its real date (C-UI-S8-1).
    { name: 'Domain renewal', kind: 'domain', amount: { amount: '15.00', currency: 'EUR' }, schedule: { version: 1, frequency: 'annual', month: ((m + 5) % 12) + 1, day: 5 }, start_date: '2025-01-01', end_date: null },
    { name: 'Student loan', kind: 'debt_repayment', amount: { amount: '120.00', currency: 'EUR' }, schedule: monthly(28), start_date: monthOf(1) + '-01', end_date: null },
    { name: 'Professional liability insurance for the consulting business', kind: 'service', amount: { amount: '1250.00', currency: 'EUR' }, schedule: monthly(9), start_date: monthOf(-1) + '-01', end_date: null },
    { name: 'Streaming service', kind: 'subscription', amount: { amount: '12.99', currency: 'EUR' }, schedule: monthly(20), start_date: monthOf(-6) + '-01', end_date: monthOf(-2) + '-20' },
  ]
  for (const data of seed) {
    const res = await page.request.post('/api/v1/commitments', { headers: { 'X-CSRF-Token': csrf }, data })
    expect(res.status(), await res.text()).toBe(201)
  }
  for (const [width, height] of [
    [390, 844],
    [320, 720],
  ] as const) {
    for (const text of ['100%', '200%']) {
      const label = width + ' px, ' + text + ' text'
      await page.setViewportSize({ width, height })
      await page.goto('/commitments?show=all')
      const feed = page.getByTestId('commitments-feed')
      await expect(feed.getByRole('link', { name: 'Domain renewal' })).toBeVisible()
      // The month's statuses are in (no "…" left), so the lines have their final text; the yearly row shows the server's
      // next_due date, however far ahead it is.
      await expect(feed.locator('li[data-commitment]').filter({ hasText: 'Domain renewal' })).toContainText(/Next \d{4}-\d{2}-05/)
      await expect(feed.getByText('…')).toHaveCount(0)
      if (text === '200%') await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
      const rows = await feed.locator('li[data-commitment]').evaluateAll((lis) =>
        lis.map((li) => {
          const box = (e: Element) => e.getBoundingClientRect()
          const textRects = (e: Element) => {
            const r = document.createRange()
            r.selectNodeContents(e)
            return [...r.getClientRects()].filter((x) => x.width > 0 && x.height > 0)
          }
          const name = li.querySelector('a')!
          const meta = li.querySelector('[data-part="meta"]')!
          const figures = [li.querySelector('[data-part="amount"]'), li.querySelector('[data-part="status"]')].filter((e): e is Element => !!e).flatMap((e) => [...e.querySelectorAll('*')].concat(e)).map(box).filter((b) => b.width > 0)
          let overlap = 0
          for (const t of textRects(meta)) for (const f of figures) overlap = Math.max(overlap, Math.min(Math.min(t.right, f.right) - Math.max(t.left, f.left), Math.min(t.bottom, f.bottom) - Math.max(t.top, f.top)))
          const liBox = box(li)
          const n = box(name)
          return { name: name.textContent, nameWidth: Math.round(n.width), nameInside: n.left >= liBox.left - 1 && n.right <= liBox.right + 1, overlap: Math.round(overlap) }
        }),
      )
      expect(rows.length, label).toBeGreaterThanOrEqual(5)
      for (const r of rows) {
        expect.soft(r.nameWidth, label + ': ' + r.name + ' name width').toBeGreaterThanOrEqual(64)
        expect.soft(r.nameInside, label + ': ' + r.name + ' name inside its row').toBe(true)
        expect.soft(r.overlap, label + ': ' + r.name + ' text under the amount or pill').toBeLessThanOrEqual(0)
      }
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect.soft(sideways, label + ': sideways scroll').toBeLessThanOrEqual(0)
    }
  }
})

// A partly paid loan of 2 318.45 EUR (1 200.00 paid) on the table at 1440 px, 200 % text. It runs on every day: the occurrence is
// the current month's (due on the 1st or later, never skipped), and only its figures, pill and name are checked.
test('the table keeps a partly paid 2 318.45 EUR loan inside its row at 1440 px, 200 % text', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/month')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/month/)
  const session = (await (await page.request.get('/api/v1/auth/session')).json()) as { csrf_token: string }
  const headers = { 'X-CSRF-Token': session.csrf_token }
  const today = ((await (await page.request.get('/api/v1/me')).json()) as { reporting: { today: string } }).reporting.today
  const month = today.slice(0, 7)
  const res = await page.request.post('/api/v1/commitments', {
    headers,
    data: { name: 'Car loan', kind: 'service', amount: { amount: '2318.45', currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 1 }, start_date: month + '-01', end_date: null },
  })
  expect(res.status(), await res.text()).toBe(201)
  const id = ((await res.json()) as { id: string }).id
  const occ = (await (await page.request.get('/api/v1/occurrences?month=' + month + '&limit=200')).json()) as { items: { id: string; commitment_id: string }[] }
  const loan = occ.items.find((o) => o.commitment_id === id)!
  const paid = await page.request.post('/api/v1/occurrences/' + loan.id + '/manual-payments', { headers, data: { amount: { amount: '1200.00', currency: 'EUR' }, paid_on: today } })
  expect(paid.status()).toBe(201)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/commitments')
  const table = page.getByTestId('commitments-table')
  await expect(table.getByRole('row').filter({ hasText: 'Car loan' })).toBeVisible()
  await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
  await page.waitForTimeout(200)
  const label = 'Commitments at 1440 px, 200% text'
  await expectNoSideways(page, label)
  await expectRowsInside(page, label)
  await expectAmountsInside(page, label)
  await expectNoAmountOverlap(page, label)
  await expectChipOutlines(page, label)
  await expect(table.getByRole('row').filter({ hasText: 'Car loan' })).toContainText('Partly paid')
})

// The tolerance is a number in one currency. Somebody else moves the commitment to another one; the person then types their
// own currency back by hand instead of choosing it from the list of changes. The newer tolerance must not come along.
test('a currency typed back after a conflict does not take the other currency’s match tolerance with it', async ({ page }) => {
  await page.goto('/month')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/month/)
  const headers = { 'X-CSRF-Token': ((await (await page.request.get('/api/v1/auth/session')).json()) as { csrf_token: string }).csrf_token }
  const eur = (amount: string) => ({ amount, currency: 'EUR' })
  const sek = (amount: string) => ({ amount, currency: 'SEK' })
  const created = await page.request.post('/api/v1/commitments', {
    headers,
    data: { name: 'Storage unit', kind: 'service', amount: eur('800.00'), match_tolerance: eur('1.00'), schedule: { version: 1, frequency: 'monthly', interval: 1, day: 2 }, start_date: d.month + '-01' },
  })
  expect(created.status(), await created.text()).toBe(201)
  const { id, version } = (await created.json()) as { id: string; version: number }
  const stored = async () => (await (await page.request.get('/api/v1/commitments/' + id)).json()) as { amount: unknown; match_tolerance: unknown }

  await page.goto('/commitments/' + id)
  await page.getByLabel('Amount per due date').fill('810.00')
  const elsewhere = await page.request.patch('/api/v1/commitments/' + id, {
    headers: { ...headers, 'Content-Type': 'application/merge-patch+json' },
    data: { version, amount: sek('9000.00'), match_tolerance: sek('10.00') },
  })
  expect(elsewhere.status(), await elsewhere.text()).toBe(200)
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('region', { name: 'Changed elsewhere' })).toBeVisible()

  await page.getByLabel('Amount per due date').fill('810.00')
  await page.getByLabel('Currency').fill('EUR')
  await expect(page.getByTestId('tolerance-removed')).toContainText('Match tolerance 10.00 SEK was removed because the currency changed.')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Changes saved.').first()).toBeVisible()
  expect(await stored()).toMatchObject({ amount: eur('810.00') })
  expect((await stored()).match_tolerance ?? null).toBeNull()
})

const eur = (amount: string) => ({ amount, currency: 'EUR' })
const sek = (amount: string) => ({ amount, currency: 'SEK' })

/** Signs in, creates a commitment of 800.00 EUR, opens its page, and gives what the server stores for it and a change from elsewhere. */
async function ownCommitment(page: Page, name: string, tolerance?: string) {
  await page.goto('/month')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/month/)
  const headers = { 'X-CSRF-Token': ((await (await page.request.get('/api/v1/auth/session')).json()) as { csrf_token: string }).csrf_token }
  const created = await page.request.post('/api/v1/commitments', {
    headers,
    data: { name, kind: 'service', amount: eur('800.00'), match_tolerance: tolerance ? eur(tolerance) : undefined, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 2 }, start_date: d.month + '-01' },
  })
  expect(created.status(), await created.text()).toBe(201)
  const { id, version } = (await created.json()) as { id: string; version: number }
  await page.goto('/commitments/' + id)
  await expect(page.getByLabel('Name')).toBeEnabled()
  return {
    stored: async () => (await (await page.request.get('/api/v1/commitments/' + id)).json()) as { amount: unknown; match_tolerance: unknown },
    elsewhere: async () => {
      const res = await page.request.patch('/api/v1/commitments/' + id, {
        headers: { ...headers, 'Content-Type': 'application/merge-patch+json' },
        data: { version, amount: sek('9000.00'), match_tolerance: sek('10.00') },
      })
      expect(res.status(), await res.text()).toBe(200)
    },
    /** Holds the page's next save back until released. */
    holdSave: async () => {
      let release!: () => void
      const gate = new Promise<void>((r) => (release = r))
      await page.route('**/api/v1/commitments/' + id, async (route) => {
        if (route.request().method() === 'PATCH') await gate
        await route.continue()
      })
      return release
    },
  }
}

// The currency is half typed while the save that will be refused is still running.
test('a half-typed currency code does not move a match tolerance to the newer currency', async ({ page }) => {
  const c = await ownCommitment(page, 'Parking space')
  await page.getByLabel('Match tolerance (optional)').fill('2.00')
  await c.elsewhere()
  const release = await c.holdSave()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.getByLabel('Currency').fill('SE')
  release()
  const changed = page.getByRole('region', { name: 'Changed elsewhere' })
  await expect(changed).toContainText('You had: 800.00 EUR, match tolerance 2.00 EUR.')
  await changed.getByRole('button', { name: 'Use mine for Amount' }).click()
  await page.getByLabel('Currency').fill('SEK')
  await expect(page.getByTestId('tolerance-removed')).toContainText('Match tolerance 2.00 EUR was removed because the currency changed.')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Changes saved.').first()).toBeVisible()
  expect(await c.stored()).toMatchObject({ amount: sek('800.00') })
  expect((await c.stored()).match_tolerance ?? null).toBeNull()
})

test('a tolerance typed for the new currency is kept in a conflict when it is the same number as the old one', async ({ page }) => {
  const c = await ownCommitment(page, 'Cloud backup', '1.00')
  await page.getByLabel('Amount per due date').fill('9100.00')
  await page.getByLabel('Currency').fill('SEK')
  await page.getByLabel('Match tolerance (optional)').fill('1.00')
  await c.elsewhere()
  await page.getByRole('button', { name: 'Save changes' }).click()
  const changed = page.getByRole('region', { name: 'Changed elsewhere' })
  await expect(changed).toContainText('You had: 9100.00 SEK, match tolerance 1.00 SEK.')
  await changed.getByRole('button', { name: 'Use mine for Amount' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Changes saved.').first()).toBeVisible()
  expect(await c.stored()).toMatchObject({ amount: sek('9100.00'), match_tolerance: sek('1.00') })
})

test.describe('row menu', () => {
  test.use({ hasTouch: true })
  test('every entry can be reached on a small screen with large text', async ({ page }) => {
    await reflowSetUp(page, 'light')
    await page.goto('/month')
    await page.getByLabel('Username').fill(JOURNEY_USER)
    await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/month/)
    const csrf = ((await (await page.request.get('/api/v1/auth/session')).json()) as { csrf_token: string }).csrf_token
    const data = { name: 'Menu check', kind: 'service', amount: { amount: '5.00', currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 9 }, start_date: journeyDates(new Date()).day(1), end_date: null }
    const res = await page.request.post('/api/v1/commitments', { headers: { 'X-CSRF-Token': csrf }, data })
    expect(res.status(), await res.text()).toBe(201)
    await page.goto('/commitments?show=all')
    // The list is a feed on a small screen and a table on a wide one: the button is found by its name in whichever is shown.
    await expectRowMenuInReach(page, page.getByRole('button', { name: 'Actions for Menu check' }).filter({ visible: true }), ['Edit', 'Monthly view', 'Organise'], 'Commitments')
  })
})

// "The price changed" (ADR-0129). The price of a monthly commitment went down after last month's payment was made, so that
// month still expects the old amount. Every date used is in a month that is over or is named by the step, so the journey
// reads the same on any day of the month. PRICE_SHOTS=<dir> also captures the screens at both sizes in both themes.
test('a changed price is applied to the due date that was already paid, from the edit and from the Month', async ({ page }) => {
  const shots = process.env.PRICE_SHOTS
  test.setTimeout(shots ? 420_000 : 120_000)
  const run = monthsBack(new Date())
  const last = run.back(1)
  const due = last + '-15'
  const desktop = { width: 1440, height: 900 }
  await page.setViewportSize(desktop)
  const eur = (amount: string) => ({ amount, currency: 'EUR' })

  /** Nothing scrolls sideways, axe finds nothing, and the picture when one is asked for, at both sizes in both themes. */
  async function look(name: string, at: Locator) {
    for (const size of shots ? [desktop, { width: 390, height: 844 }] : [desktop])
      for (const theme of ['light', 'dark']) {
        await page.setViewportSize(size)
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await at.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }))
        expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(size.width)
        await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))))
        expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id + ': ' + v.nodes[0]?.target.join(' ')), name + ' ' + theme).toEqual([])
        if (shots) await page.screenshot({ path: `${shots}/${name}-${size.width}-${theme}.png` })
      }
    await page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
    await page.setViewportSize(desktop)
  }

  await page.goto('/month?month=' + last)
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByLabel('Username')).toHaveCount(0)
  const session = await (await page.request.get('/api/v1/auth/session')).json()
  const headers = { 'X-CSRF-Token': session.csrf_token as string }
  const ids: Record<string, string> = {}
  /** A monthly commitment of 10.00 since two months back, with last month's date paid with the given amount. */
  async function paid(name: string, amount: string) {
    const res = await page.request.post('/api/v1/commitments', {
      headers,
      data: { name, kind: 'subscription', amount: eur('10.00'), schedule: { version: 1, frequency: 'monthly', interval: 1, day: 15 }, start_date: run.back(2) + '-01', end_date: null },
    })
    expect(res.ok(), await res.text()).toBeTruthy()
    ids[name] = ((await res.json()) as { id: string }).id
    const month = (await (await page.request.get('/api/v1/occurrences/summary?month=' + last)).json()) as { items: { id: string; commitment_id: string }[] }
    const occurrence = month.items.find((i) => i.commitment_id === ids[name])!
    const payment = await page.request.post('/api/v1/occurrences/' + occurrence.id + '/manual-payments', { headers, data: { amount: eur(amount), paid_on: due } })
    expect(payment.ok(), await payment.text()).toBeTruthy()
  }
  await paid('Climbing gym', '9.00')
  await paid('Music lessons', '9.00')
  await paid('Cloud storage', '11.00')
  const line = (name: string) => page.getByTestId('occurrence-row').filter({ hasText: name })
  const dialog = page.getByRole('dialog')
  const amount = () => page.getByLabel('Amount per due date')

  await test.step('editing the amount ticks the date that was paid with exactly that, and no other', async () => {
    await page.goto('/commitments/' + ids['Climbing gym'])
    await expect(amount()).toHaveValue('10.00')
    await amount().fill('9.00')
    const change = page.locator('[data-testid="change"][data-due="' + due + '"]')
    await expect(change.getByRole('checkbox')).toBeChecked()
    await expect(page.locator('[data-testid="change"][data-due="' + run.back(2) + '-15"]').getByRole('checkbox')).not.toBeChecked()
    await look('1-preview-tick', change)
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Changes saved.' })).toBeVisible()
    await page.goto('/month?month=' + last)
    await expect(line('Climbing gym')).toContainText('Paid')
    await expect(line('Climbing gym').getByTestId('row-amount')).toContainText('9.00')
    await expect(line('Climbing gym')).not.toContainText('Overdue')
  })

  await test.step('the price edited without the tick: two presses from the row make it paid, and Undo takes it back', async () => {
    await page.goto('/commitments/' + ids['Music lessons'])
    await expect(amount()).toHaveValue('10.00')
    await amount().fill('9.00')
    await page.locator('[data-testid="change"][data-due="' + due + '"]').getByRole('checkbox').uncheck()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Changes saved.' })).toBeVisible()
    await page.goto('/month?month=' + last)
    const row = line('Music lessons')
    await expect(row.getByTestId('price-line')).toContainText('this date still expects')
    await expect(row.getByTestId('row-amount-of')).toContainText('10.00')
    await look('2-month-row', row)
    await row.getByTestId('price-line').click()
    await expect(dialog.getByLabel('New amount (EUR)')).toHaveValue('9.00')
    await expect(dialog.getByTestId('price-effect')).toContainText('this date is Paid')
    await look('3-dialog', dialog)
    await dialog.getByRole('button', { name: 'Save amount' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(row).toContainText('Paid')
    await expect(row.getByTestId('price-line')).toHaveCount(0)
    await page.getByRole('button', { name: /^Undo/ }).click()
    await expect(row.getByTestId('price-line')).toBeVisible()
    await expect(row.getByTestId('row-amount-of')).toContainText('10.00')
  })

  await test.step('the price went up: this date and the following ones', async () => {
    const month = (await (await page.request.get('/api/v1/occurrences/summary?month=' + run.back(0))).json()) as { items: { commitment_id: string; amount: { amount: string } }[] }
    expect(month.items.find((i) => i.commitment_id === ids['Cloud storage'])!.amount.amount).toBe('10.00')
    await page.goto('/month?month=' + last)
    await line('Cloud storage').getByRole('button', { name: /^Actions for Cloud storage/ }).click()
    await page.getByRole('menuitem', { name: 'The price changed…' }).click()
    await expect(dialog.getByLabel('New amount (EUR)')).toHaveValue('11.00')
    await dialog.getByRole('radio', { name: /^This date and the following ones/ }).check()
    await dialog.getByRole('button', { name: 'Save amount' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(line('Cloud storage').getByTestId('row-amount')).toContainText('11.00')
    // Undo takes back the date and the commitment; the same change is then made again.
    await page.getByRole('button', { name: /^Undo/ }).click()
    await expect(line('Cloud storage').getByTestId('row-amount')).toContainText('10.00')
    await page.goto('/month?month=' + run.back(0))
    await expect(line('Cloud storage').getByTestId('row-amount')).toContainText('10.00')
    await page.goto('/month?month=' + last)
    await line('Cloud storage').getByRole('button', { name: /^Actions for Cloud storage/ }).click()
    await page.getByRole('menuitem', { name: 'The price changed…' }).click()
    await dialog.getByRole('radio', { name: /^This date and the following ones/ }).check()
    await dialog.getByRole('button', { name: 'Save amount' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(line('Cloud storage').getByTestId('row-amount')).toContainText('11.00')
    await page.goto('/month?month=' + run.back(0))
    await expect(line('Cloud storage').getByTestId('row-amount')).toContainText('11.00')
    await page.goto('/commitments/' + ids['Cloud storage'])
    await expect(amount()).toHaveValue('11.00')
    // The date before the one named keeps what it expected.
    await expect(page.getByRole('list', { name: 'Due dates' }).locator('[data-due="' + run.back(2) + '-15"]')).toContainText('10.00')
  })
})
