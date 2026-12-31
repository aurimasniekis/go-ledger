import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { DEFERRAL_LEDGER_PORT, JOURNEY_PASSWORD, JOURNEY_USER, deferralDates } from './journey-data.mjs'

// The deferral journey (DF3): the real ledger binary with its embedded UI and a simulated bank (journey-server.mjs, deferral
// scenario). One commitment of 50.00 EUR falls due on the 20th of next month. The journey defers it within the month, carries it
// to the month after, undoes that, plans it again, imports again and lets automatic matching pay it from a bank payment dated on
// the planned date during that import. Nothing is stubbed and nothing reaches a live bank. Statuses are read as words, never as colours.
// Next month is used because an occurrence is overdue-and-tracked only if it fell due after its commitment was created (ADR-0047),
// so a past one cannot be planned with a real clock; the deferral rules around overdue are covered by the Go and component tests.
test.use({ baseURL: `http://127.0.0.1:${DEFERRAL_LEDGER_PORT}`, timezoneId: 'UTC' })

const d = deferralDates()

async function post(page: Page, path: string, data?: Record<string, unknown>) {
  const session = await (await page.request.get('/api/v1/auth/session')).json()
  return page.request.post(path, { data, headers: { 'X-CSRF-Token': session.csrf_token } })
}

test('defer within a month, carry to the next, undo, re-import and match', async ({ page }) => {
  test.setTimeout(120_000)
  // Since S3 carried-in rows share the list with the month's own rows, marked data-carried; the figures are the tiles and the
  // currency line; row actions are in the row's ⋯ menu and open a Sheet; saved changes are confirmed in a Toast.
  const row = () => page.locator('[data-testid="occurrence-row"]:not([data-carried])').filter({ has: page.getByText('Gym', { exact: true }) })
  const carried = () => page.locator('[data-testid="occurrence-row"][data-carried]').filter({ has: page.getByText('Gym', { exact: true }) })
  const value = (label: 'Planned this month' | 'Outstanding' | 'Scheduled this month') =>
    page.getByTestId(label === 'Planned this month' ? 'planned-EUR' : label === 'Outstanding' ? 'tile-outstanding' : 'tile-due')
  const toast = (text: string) => page.locator('[data-toast]').filter({ hasText: text })
  const menu = async (r: ReturnType<typeof row>, item: string) => {
    await r.getByRole('button', { name: /^Actions for Gym/ }).click()
    await page.getByRole('menuitem', { name: item }).click()
  }
  const details = async (r: ReturnType<typeof row>) => {
    await menu(r, 'Details')
    return page.getByRole('dialog', { name: 'Gym' })
  }
  const ownMonthName = d.monthName.split(' ')[0]!
  const monthView = async (month: string) => {
    await page.goto('/month?month=' + month)
    await expect(page.getByRole('heading', { level: 1, name: new RegExp(month === d.month ? d.monthName : d.laterMonthName) })).toBeVisible()
  }
  const plan = async (form: ReturnType<typeof page.getByRole>, date: string) => {
    const field = form.getByLabel(/Planned date/)
    await field.fill(date)
  }

  await test.step('sign in, connect the simulated bank and import its payment', async () => {
    await page.goto('/month')
    await page.getByLabel('Username').fill(JOURNEY_USER)
    await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/month/)
    await page.goto('/connections')
    await page.getByRole('button', { name: 'Connect a bank' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Connect a bank' })
    await dialog.getByLabel('Country of the bank').selectOption('FI')
    await dialog.getByRole('button', { name: 'Find banks' }).click()
    await dialog.getByRole('radio', { name: /^Example Bank/ }).check()
    await dialog.getByRole('button', { name: 'Continue to your bank' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Example Bank is connected' })).toBeVisible()
    await page.getByRole('button', { name: 'Fetch accounts' }).click()
    await expect(page.getByText('1 account was fetched.')).toBeVisible()
  })

  await test.step('record the commitment', async () => {
    const res = await post(page, '/api/v1/commitments', {
      name: 'Gym', kind: 'service', amount: { amount: '50.00', currency: 'EUR' },
      schedule: { version: 1, frequency: 'monthly', interval: 1, day: 20 }, start_date: d.month + '-01', end_date: null,
    })
    expect(res.status(), await res.text()).toBe(201)
    await monthView(d.month)
    await expect(row()).toContainText('Upcoming')
    await expect(row()).toContainText('Due ' + d.due)
    await expect(value('Planned this month')).toContainText('50.00 EUR')
  })

  await test.step('defer within the month: the plan is saved only when the server confirms, nothing is paid', async () => {
    await menu(row(), 'Plan a later date')
    const form = page.getByRole('form', { name: 'Plan a later payment date' })
    await expect(form).toContainText('does not mark anything paid')
    // A date that is not after the original due date is refused before anything is sent.
    await plan(form, d.due)
    await form.getByRole('button', { name: 'Save plan' }).click()
    await expect(form).toContainText('The planned date must be after the original due date, ' + d.due + '.')
    await plan(form, d.within)
    await expect(form.getByTestId('plan-effect')).toContainText('It stays planned in ' + d.monthName)
    await form.getByLabel(/Reason/).fill('paid on the 27th')
    await form.getByRole('button', { name: 'Save plan' }).click()
    const notice = toast('Plan saved')
    await expect(notice).toContainText('is planned for ' + d.within)
    await expect(notice).toContainText('Nothing is marked paid')
    // Original due date, status and planned catch-up date are three separate labelled facts (in the row's Details).
    await expect(row()).toContainText('Upcoming')
    await expect(row()).toContainText('planned for ' + d.within)
    const summary = (await details(row())).getByTestId('plan-summary')
    await expect(summary).toContainText('Original due date' + d.due)
    await expect(summary).toContainText('Planned catch-up date' + d.within)
    await page.keyboard.press('Escape')
    await expect(value('Planned this month')).toContainText('50.00 EUR')
    await expect(page.locator('[data-carried]')).toHaveCount(0)
  })

  await test.step('carry it to the next month: still owed here, planned there, listed apart', async () => {
    await menu(row(), 'Manage plan')
    await page.getByRole('button', { name: 'Change plan' }).click()
    const form = page.getByRole('form', { name: 'Change the plan' })
    await plan(form, d.carried)
    await expect(form.getByTestId('plan-effect')).toContainText('In ' + d.laterMonthName + ' it is planned')
    await form.getByRole('button', { name: 'Save changes' }).click()
    await expect(toast('Plan changed')).toBeVisible()
    await expect(value('Outstanding')).toContainText('50.00 EUR')
    await expect(value('Planned this month')).toContainText('0.00 EUR')
    await expect(page.getByTestId('plan-figures-EUR')).toContainText('deferred out 50.00')
    await expect(row()).toContainText('Upcoming')
    await monthView(d.laterMonth)
    // Two outstanding 50.00 occurrences: planned 100.00 here, nothing counted twice.
    await expect(carried()).toContainText('Carried in from ' + ownMonthName + ' · planned for ' + d.carried)
    await expect(await details(carried())).toContainText('Original due date ' + d.due + ', in ' + d.monthName + '; carried into ' + d.laterMonthName)
    await page.keyboard.press('Escape')
    await expect(value('Scheduled this month')).toContainText('50.00 EUR')
    await expect(value('Planned this month')).toContainText('100.00 EUR')
    await expect(page.getByTestId('plan-figures-EUR')).toContainText('carried in 50.00')
    await expect(row()).toHaveCount(1) // the month's own occurrence, never merged with the carried one
  })

  await test.step('the outlook shows what is still due and what is planned, with the deferred amount apart', async () => {
    await page.goto('/outlook?through=' + d.laterMonth)
    const card = page.getByTestId('outlook-EUR')
    await expect(card.getByText('Commitments still due', { exact: true }).locator('xpath=following-sibling::dd[1]')).toContainText('100.00')
    // The plan is said on the payment it moves, in the list behind the total.
    for (const id of ['sum-overdue', 'sum-upcoming']) if (await card.getByTestId(id).getByRole('button').count()) await card.getByTestId(id).getByRole('button').first().click()
    await expect(card.getByText('Planned for ' + d.carried)).toBeVisible()
    await expect(card.getByTestId('sum-later')).toHaveCount(0)
    await page.goto('/outlook?through=' + d.month)
    await expect(page.getByTestId('sum-later')).toContainText('Planned after ')
    await expect(page.getByTestId('sum-later')).toContainText('50.00 EUR')
  })

  await test.step('undo the plan from the carried-in row: the occurrence is planned in its own month again', async () => {
    await monthView(d.laterMonth)
    await menu(carried(), 'Manage plan')
    await page.getByRole('button', { name: 'Undo plan' }).click()
    const confirm = page.getByRole('group', { name: 'Undo this plan' })
    await expect(confirm).toContainText('Nothing is marked paid and the history of the plan is kept')
    await confirm.getByLabel('Reason (optional)').fill('changed my mind')
    await confirm.getByRole('button', { name: 'Undo plan' }).click()
    await expect(toast('Plan undone')).toBeVisible()
    await expect(page.locator('[data-carried]')).toHaveCount(0)
    await expect(value('Planned this month')).toContainText('50.00 EUR')
    await monthView(d.month)
    await expect(row()).not.toContainText('planned for')
    await expect(value('Planned this month')).toContainText('50.00 EUR')
  })

  await test.step('plan it again to the later month, import again and let matching pay it from the planned date', async () => {
    await menu(row(), 'Plan a later date')
    const form = page.getByRole('form', { name: 'Plan a later payment date' })
    await plan(form, d.carried)
    await form.getByRole('button', { name: 'Save plan' }).click()
    await expect(toast('Plan saved')).toBeVisible()
    // Import again: the plan reads and writes no bank facts, and the import changes nothing about it.
    await page.goto('/connections')
    const refreshed = page.waitForResponse((r) => /\/bank-connections\/[^/]+\/refresh$/.test(r.url()) && r.request().method() === 'POST')
    await page.getByRole('article', { name: 'Example Bank' }).getByRole('button', { name: 'Refresh Example Bank' }).click()
    expect((await refreshed).ok()).toBe(true)
    // The refresh imports the payment again (idempotently) and runs automatic matching. The payment is dated on the planned
    // date, far from the due date: the plan's date is what lets the engine confirm it.
    await monthView(d.month)
    await expect(row()).toContainText('Paid')
    await expect(row()).toContainText('Bank match')
    await expect(value('Outstanding')).toContainText('0.00 EUR')
    // The plan stays as history on the paid occurrence; it was never what paid it.
    await expect(row()).toContainText('planned for ' + d.carried)
    await row().getByRole('button', { name: /^Actions for Gym/ }).click()
    await expect(page.getByRole('menuitem', { name: 'Manage plan' })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.goto('/matches')
    await page.getByRole('button', { name: /^Confirmed( \d+)?$/ }).click()
    await page.locator('[data-match-row]').filter({ hasText: 'Gym' }).getByRole('button', { name: 'Details' }).click()
    await expect(page.getByRole('article').filter({ hasText: 'Gym' }).getByTestId('decision')).toContainText('Confirmed automatically by the matching engine')
  })

  await test.step('at 390 px the plan, its fees and the carried-in list reflow without sideways scrolling', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await monthView(d.month)
    await menu(row(), 'Manage plan')
    await page.getByRole('button', { name: 'Record a fee or interest' }).click()
    await expect(page.getByRole('group', { name: 'Record a fee or interest' })).toBeVisible()
    const fit = async () => {
      const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
      expect(scroll, 'no horizontal scrolling').toBeLessThanOrEqual(client)
    }
    await fit()
    if (process.env.DEFERRAL_SHOTS_DIR) await page.screenshot({ path: process.env.DEFERRAL_SHOTS_DIR + '/plan-390.png', fullPage: true })
    await monthView(d.laterMonth)
    await expect(carried()).toBeVisible()
    await fit()
    if (process.env.DEFERRAL_SHOTS_DIR) await page.screenshot({ path: process.env.DEFERRAL_SHOTS_DIR + '/carried-390.png', fullPage: true })
    await page.setViewportSize({ width: 1280, height: 900 })
  })

  await test.step('a reload shows the same plan and totals', async () => {
    await monthView(d.month)
    await page.reload()
    await expect(row()).toContainText('Paid')
    await expect((await details(row())).getByTestId('plan-summary')).toContainText('Planned catch-up date' + d.carried)
  })
})
