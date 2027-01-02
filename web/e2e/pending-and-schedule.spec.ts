import { AxeBuilder } from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { JOURNEY_PASSWORD, JOURNEY_USER, PENDING_LEDGER_PORT, journeyDates, monthsBack } from './journey-data.mjs'

// Against the real binary and a simulated bank (journey-server.mjs, scenario "pending"). First a payment the bank has not
// booked (ADR-0128): confirmed from Review and from the Month, said beside "Paid", taken off in the Outlook, then booked
// with another amount, dropped, and reported again after it was recorded by hand. Then a monthly commitment that became
// yearly (ADR-0027, amendment): what each due date does before the save, both payments still there, and the unpaid date the
// change left over removed from the overdue row in the Month.
// PENDING_SHOTS=<dir> also captures each screen at 1440x900 and 390x844 in both themes.
test.use({ baseURL: `http://127.0.0.1:${PENDING_LEDGER_PORT}`, timezoneId: 'UTC' })
test.describe.configure({ mode: 'serial' })

const d = journeyDates()
const m = monthsBack()
const shots = process.env.PENDING_SHOTS
const desktop = { width: 1440, height: 900 }
const phone = { width: 390, height: 844 }
const eur = (amount: string) => ({ amount, currency: 'EUR' })

async function signIn(page: Page, to: string) {
  await page.goto(to)
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByLabel('Username')).toHaveCount(0)
}
async function send(page: Page, path: string, data?: unknown) {
  const session = await (await page.request.get('/api/v1/auth/session')).json()
  const res = await page.request.post(path, { data: data ?? {}, headers: { 'X-CSRF-Token': session.csrf_token } })
  expect(res.ok(), path + ': ' + (await res.text())).toBeTruthy()
  return res.json()
}
const control = async (page: Page, what: string) => expect((await page.request.post(`http://127.0.0.1:${PENDING_LEDGER_PORT + 1}/__control/${what}`)).ok()).toBeTruthy()
/** Reads the bank again and waits until it is done. */
async function fetchBank(page: Page) {
  const at = async () => JSON.stringify((await (await page.request.get('/api/v1/bank-connections')).json()).items.map((c: { last_success_at: string }) => c.last_success_at))
  const before = await at()
  const { items } = await (await page.request.get('/api/v1/bank-connections')).json()
  await send(page, `/api/v1/bank-connections/${items[0].id}/refresh`)
  await expect.poll(at).not.toBe(before)
}

/** Nothing scrolls sideways, axe finds nothing, and the picture when one is asked for, at both sizes in both themes. */
async function look(page: Page, name: string, at: Locator, block: ScrollLogicalPosition = 'start', /** What another size closes is opened again. */ ready = async () => {}) {
  const was = page.viewportSize()!
  for (const size of shots ? [desktop, phone] : [was])
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize(size)
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await expect(at).toBeVisible()
      await ready()
      await at.evaluate((e, b) => e.scrollIntoView({ block: b, behavior: 'instant' }), block)
      expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(size.width)
      await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))))
      expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id + ': ' + v.nodes[0]?.target.join(' ')), name + ' ' + theme).toEqual([])
      if (shots) await page.screenshot({ path: `${shots}/${name}-${size.width}-${theme}.png` })
    }
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
  await page.setViewportSize(was)
}

/** Text at twice the size on the narrowest screen: the page does not scroll sideways. */
async function fits(page: Page) {
  const was = page.viewportSize()!
  await page.setViewportSize({ width: 320, height: 844 })
  const big = await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await big.evaluate((e) => (e as Element).remove())
  await page.setViewportSize(was)
}

const row = (page: Page, name: string) => page.getByTestId('occurrence-row').filter({ hasText: name })
/** The dates the left-over list names, each once and ascending: DateText puts each date in a <time dateTime>, and its buttons repeat it. */
const leftOverDates = (page: Page) =>
  page.getByTestId('left-over').locator('time').evaluateAll((times) => [...new Set(times.map((t) => t.getAttribute('datetime') ?? ''))].sort())

test('a payment pending at the bank is confirmed, and what the bank then does is answered', async ({ page }) => {
  test.setTimeout(shots ? 600_000 : 180_000)
  await page.setViewportSize(desktop)
  const dialog = page.getByRole('dialog')
  const review = page.getByRole('list', { name: 'To review' }).getByRole('article')

  await test.step('sign in, import and record the commitments', async () => {
    await signIn(page, '/connections')
    await page.getByRole('button', { name: 'Connect a bank' }).first().click()
    await dialog.getByLabel('Country of the bank').selectOption('FI')
    await dialog.getByRole('button', { name: 'Find banks' }).click()
    await dialog.getByRole('radio', { name: /^Example Bank/ }).check()
    await dialog.getByRole('button', { name: 'Continue to your bank' }).click()
    await page.getByRole('button', { name: 'Fetch accounts' }).click()
    await expect(page.getByText('1 account was fetched.')).toBeVisible()
    const monthly = (name: string, kind: string, amount: string, day: number) =>
      send(page, '/api/v1/commitments', { name, kind, amount: eur(amount), schedule: { version: 1, frequency: 'monthly', interval: 1, day }, start_date: d.day(1), end_date: null })
    await monthly('Garden club', 'subscription', '22.40', 15)
    await monthly('Phone plan', 'service', '18.00', 20)
    await monthly('Book club', 'subscription', '9.90', 26)
    await page.request.get('/api/v1/occurrences/summary?month=' + d.prevMonth)
    await send(page, '/api/v1/payment-matching/runs')
  })

  await test.step('from Review: a pending suggestion can be confirmed, and says what that means', async () => {
    await page.goto('/matches')
    const card = review.filter({ hasText: 'Garden club' })
    await expect(card).toContainText('Pending at the bank')
    await expect(card.getByTestId('confirm-note')).toContainText('The bank has not booked this payment yet. Confirm it and it counts as paid')
    await look(page, '1-review-pending', card, 'center')
    await card.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(review.filter({ hasText: 'Confirmed: Garden club' })).toBeVisible()
    await review.filter({ hasText: 'Phone plan' }).getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(review.filter({ hasText: 'Confirmed: Phone plan' })).toBeVisible()
  })

  await test.step('from the Month, by keyboard: a pending payment is chosen by hand', async () => {
    await page.goto('/month?month=' + d.prevMonth)
    await expect(row(page, 'Garden club')).toContainText('Paid')
    await expect(row(page, 'Garden club').getByTestId('pending-at-bank')).toBeVisible()
    await row(page, 'Book club').getByRole('button', { name: /^Actions for Book club/ }).focus()
    await page.keyboard.press('Enter')
    await page.getByRole('menuitem', { name: 'Choose the payment…' }).press('Enter')
    const payment = dialog.getByRole('list', { name: 'Bank payments' }).getByRole('listitem').filter({ hasText: 'Paper Lantern Books' })
    await expect(payment.getByTestId('pending-at-bank')).toBeVisible()
    await look(page, '2-choose-pending', dialog.getByRole('searchbox', { name: 'Find a payment' }))
    await payment.getByRole('button').press('Enter')
    await expect(dialog.getByTestId('pending-note')).toContainText('The bank has not booked this payment yet')
    await look(page, '3-check-pending', dialog.getByRole('button', { name: 'Match this payment' }))
    await dialog.getByRole('button', { name: 'Match this payment' }).press('Enter')
    await expect(row(page, 'Book club').getByTestId('pending-at-bank')).toBeVisible()
    await expect(page.getByTestId('paid-pending')).toContainText('50.30')
    await look(page, '4-month-pending', row(page, 'Garden club'), 'center')
    await fits(page)
  })

  await test.step('the Outlook takes the pending payments off on a line of their own', async () => {
    await page.goto('/outlook')
    await expect(page.getByTestId('pending-payments')).toContainText('50.30')
    await expect(page.getByTestId('sum-pending')).toContainText('3 payments the balance does not have yet')
    const opens = page.getByTestId('sum-pending').getByRole('button')
    const payments = page.getByRole('list', { name: 'Payments taken off the balance' }).getByRole('listitem')
    await opens.press('Enter')
    await expect(payments).toHaveCount(3)
    await expect(page.getByTestId('pending-differs')).toHaveCount(0)
    await look(page, '5-outlook', page.getByTestId('sum-pending'), 'center', async () => {
      if ((await opens.getAttribute('aria-expanded')) === 'false') await opens.press('Enter')
      await expect(payments).toHaveCount(3)
    })
  })

  await test.step('the bank books another amount and drops a payment: both come back to Review', async () => {
    await control(page, 'another_amount')
    await control(page, 'dropped')
    await fetchBank(page)
    await page.goto('/matches')
    const changed = review.filter({ hasText: 'Garden club' })
    await expect(changed).toContainText('the bank booked another amount')
    await expect(changed).toContainText('23.10')
    const gone = review.filter({ hasText: 'Phone plan' })
    await expect(gone).toContainText('the bank dropped the pending payment')
    await look(page, '6-needs-review', changed)
    await changed.getByRole('button', { name: /^Keep 22\.40/ }).click()
    await expect(review.filter({ hasText: 'Confirmed: Garden club' })).toBeVisible()
    await expect(gone.getByTestId('keep-note')).toContainText('Your record then counts as the payment')
    await gone.getByRole('button', { name: 'Keep, it was paid' }).click()
    await expect(page.getByText('Payment recorded').first()).toBeVisible()
  })

  await test.step('the dropped payment comes back: it is the one that was recorded', async () => {
    await control(page, 'dropped?on=false')
    await fetchBank(page)
    await page.goto('/matches')
    const back = review.filter({ hasText: 'Phone plan' })
    await expect(back).toContainText('a dropped payment came back, and this is paid already')
    await expect(back.getByRole('button', { name: 'Both were paid' })).toBeVisible()
    await expect(back.getByRole('button', { name: 'Not for this…' })).toBeVisible()
    await look(page, '7-paid-already', back)
    await back.getByRole('button', { name: 'This is the payment I recorded' }).click()
    await back.getByRole('button', { name: 'Confirm and replace my record' }).click()
    await expect(review.filter({ hasText: 'Confirmed: Phone plan' })).toBeVisible()
    await page.goto('/month?month=' + d.prevMonth)
    await expect(row(page, 'Phone plan')).toContainText('Paid')
    await expect(row(page, 'Phone plan').getByTestId('pending-at-bank')).toBeVisible()
    await expect(row(page, 'Garden club').getByTestId('pending-at-bank')).toHaveCount(0)
    // What "Keep" named is what counts, not the 23.10 the bank booked.
    await expect(row(page, 'Garden club').getByTestId('row-amount')).toContainText('22.40')
    const { items } = await (await page.request.get('/api/v1/occurrences/summary?month=' + d.prevMonth)).json()
    expect((items as { commitment_name?: string; payment: { paid_amount: { amount: string } } }[]).map((i) => i.payment.paid_amount.amount).sort()).toEqual(['18.00', '22.40', '9.90'])
  })
})

test('a monthly commitment becomes yearly: both payments stay, and the unpaid date goes when the person says so', async ({ page }) => {
  test.setTimeout(shots ? 600_000 : 180_000)
  await page.setViewportSize(desktop)
  await signIn(page, '/month')
  const due = (n: number) => m.back(n) + '-01'
  const c = await test.step('a storage plan, paid three and two months ago and not last month', async () => {
    const made = await send(page, '/api/v1/commitments', { name: 'Cloud storage', kind: 'service', amount: eur('12.00'), schedule: { version: 1, frequency: 'monthly', interval: 1, day: 1 }, start_date: due(3), end_date: null })
    await control(page, `backdate?id=${made.id}&at=${due(3)}`)
    const occurrence = async (n: number) => {
      const { items } = await (await page.request.get('/api/v1/occurrences/summary?month=' + m.back(n))).json()
      return (items as { id: string; commitment_id: string; version: number }[]).find((i) => i.commitment_id === made.id)!
    }
    await occurrence(3)
    const second = await occurrence(2)
    await occurrence(1)
    await occurrence(0)
    await send(page, '/api/v1/payment-matching/runs')
    await send(page, `/api/v1/occurrences/${second.id}/manual-payments`, { amount: eur('12.00'), paid_on: m.back(2) + '-03' })
    return made as { id: string }
  })
  const dates = page.getByRole('list', { name: 'Due dates' })
  const effect = page.getByRole('list', { name: 'What happens to each due date' }).getByRole('listitem')

  await test.step('its page says what paid each due date, the last paid first', async () => {
    await page.goto('/commitments/' + c.id)
    await expect(page.getByTestId('last-paid')).toContainText(due(2))
    await expect(page.getByTestId('last-paid')).toContainText('Recorded by hand, paid ' + m.back(2) + '-03')
    await expect(dates.getByRole('listitem').filter({ hasText: due(3) })).toContainText('STORAGE')
    await expect(page.getByTestId('left-over')).toHaveCount(0)
    await look(page, '10-commitment', page.getByRole('heading', { level: 1 }))
  })

  await test.step('before the save, each due date: what stays paid, and what the yearly schedule leaves over', async () => {
    await page.getByLabel('Repeats').selectOption('annual')
    await page.getByLabel('Month', { exact: true }).selectOption(String(m.number(3)))
    await page.getByLabel('Amount per due date').fill('120.00')
    await expect(page.getByTestId('edit-preview')).toBeVisible()
    await expect(effect.filter({ hasText: due(3) })).toContainText('Stays paid')
    await expect(effect.filter({ hasText: due(2) })).toContainText('Stays paid')
    await expect(effect.filter({ hasText: due(1) })).toContainText('Stays owed, but is not in the new schedule')
    await expect(page.getByTestId('preview-counts')).toContainText('2 with a payment stay')
    await look(page, '11-preview', page.getByTestId('edit-preview'), 'center')
    await fits(page)
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Changes saved.').first()).toBeVisible()
    await expect(page.getByTestId('last-paid')).toContainText(due(2))
    await expect(dates.getByRole('listitem').filter({ hasText: due(3) })).toContainText('Paid')
  })

  await test.step('later, from the overdue row in the Month: the left-over date is removed, and only it', async () => {
    await page.goto('/month?month=' + m.back(1))
    const pointer = row(page, 'Cloud storage').getByTestId('left-over-pointer')
    await expect(pointer).toContainText('No longer in the schedule of this commitment')
    await look(page, '12-month-left-over', row(page, 'Cloud storage'), 'center')
    // The ledger's clock is UTC (LEDGER_REPORTING_TIMEZONE). This month's due date is due today on the first day of the month:
    // the save removes it, as nothing is past yet. From the second day on it is past and unpaid, so it stays owed and is left
    // over beside the previous month's date (internal/domain/occurrences/edit.go, LeftOver).
    const current = due(0)
    const past = current < new Date().toISOString().slice(0, 10)
    const leftOver = past ? [due(1), current] : [due(1)]
    const leftAfter = past ? [current] : []
    await pointer.focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => leftOverDates(page)).toEqual(leftOver)
    await look(page, '13-left-over', page.getByRole('heading', { level: 1 }))
    await page.getByTestId('left-over').getByRole('button', { name: new RegExp('^Remove\\s*' + due(1)) }).press('Enter')
    const ask = page.getByRole('alertdialog')
    await expect(ask).toContainText('There is no Undo.')
    await look(page, '14-remove', ask)
    await ask.getByRole('button', { name: 'Remove it' }).press('Enter')
    await expect(ask).toHaveCount(0)
    await expect.poll(() => leftOverDates(page)).toEqual(leftAfter)
    await expect(dates.getByRole('listitem').filter({ hasText: due(1) })).toHaveCount(0)
    await expect(dates.getByRole('listitem').filter({ hasText: due(3) })).toContainText('Paid')
    await expect(dates.getByRole('listitem').filter({ hasText: due(2) })).toContainText('Paid')
    // Still owed from the second day of the month on; on the first the save had already removed it.
    await expect(dates.getByRole('listitem').filter({ hasText: current })).toHaveCount(past ? 1 : 0)
  })
})
