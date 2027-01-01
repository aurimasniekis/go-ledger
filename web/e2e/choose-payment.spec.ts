import { AxeBuilder } from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { CHOOSE_LEDGER_PORT, JOURNEY_PASSWORD, JOURNEY_USER, journeyDates } from './journey-data.mjs'

// Choosing a payment by hand (C-HAND-1, C-HAND-2), also one that was rejected before, against the real binary and a
// simulated bank (journey-server.mjs, scenario "choose"): from the Monthly view by keyboard, from the Closed list on a
// phone with a lost answer, after an Unmatch, and from a transaction's page with a payment larger than what is due.
// CHOOSE_SHOTS=<dir> also captures each dialog at 1440x900 and 390x844 in both themes.
test.use({ baseURL: `http://127.0.0.1:${CHOOSE_LEDGER_PORT}`, timezoneId: 'UTC' })

const d = journeyDates()
const shots = process.env.CHOOSE_SHOTS
const desktop = { width: 1440, height: 900 }
const phone = { width: 390, height: 844 }

async function send(page: Page, path: string, data?: unknown) {
  const session = await (await page.request.get('/api/v1/auth/session')).json()
  const res = await page.request.post(path, { data: data ?? {}, headers: { 'X-CSRF-Token': session.csrf_token } })
  expect(res.ok(), path + ': ' + (await res.text())).toBeTruthy()
  return res.json()
}
const read = async (page: Page, path: string) => (await (await page.request.get(path)).json()).items as Record<string, never>[]

/** Nothing scrolls sideways, axe finds nothing, and the picture when one is asked for, at both sizes in both themes. */
async function look(page: Page, name: string, at: Locator, sizes = shots ? [desktop, phone] : [page.viewportSize()!]) {
  const was = page.viewportSize()!
  for (const size of sizes)
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize(size)
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await expect(at).toBeVisible()
      await at.scrollIntoViewIfNeeded()
      expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(size.width)
      // The sheet and the colours have stopped moving.
      await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))))
      expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id + ': ' + v.nodes[0]?.target.join(' ')), name + ' ' + theme).toEqual([])
      if (shots) await page.screenshot({ path: `${shots}/${name}-${size.width}-${theme}.png` })
    }
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
  await page.setViewportSize(was)
}

/** The dialog on the narrowest screen with text at twice the size: nothing is cut off at the side. */
async function fits(page: Page, dialog: Locator) {
  const was = page.viewportSize()!
  await page.setViewportSize({ width: 320, height: 844 })
  const big = await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await expect
    .poll(() => dialog.evaluate((e) => [e, ...e.querySelectorAll('li, dl, button, form, [data-testid="choose"]')].filter((x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).overflowX !== 'visible' || x.getBoundingClientRect().right > 320.5).map((x) => x.tagName + ' ' + x.textContent!.slice(0, 40))))
    .toEqual([])
  if (shots) await page.screenshot({ path: shots + '/320-' + (await dialog.getByTestId('choose').getAttribute('data-step')) + '.png' })
  await big.evaluate((e) => (e as Element).remove())
  await page.setViewportSize(was)
}

test('a rejected, an unmatched and a never suggested payment are matched by hand', async ({ page }) => {
  // Long on purpose: each step reads what the earlier ones decided.
  test.setTimeout(shots ? 600_000 : 180_000)
  await page.setViewportSize(desktop)
  const dialog = page.getByRole('dialog')
  const row = (name: string) => page.getByTestId('occurrence-row').filter({ hasText: name })
  const view = (name: RegExp) => page.getByRole('group', { name: 'Show' }).getByRole('button', { name }).click()
  const closed = page.getByTestId('closed-list')
  const save = dialog.getByRole('button', { name: 'Match this payment' })

  await test.step('sign in, import and record the commitments', async () => {
    await page.goto('/connections')
    await page.getByLabel('Username').fill(JOURNEY_USER)
    await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await page.getByRole('button', { name: 'Connect a bank' }).first().click()
    await dialog.getByLabel('Country of the bank').selectOption('FI')
    await dialog.getByRole('button', { name: 'Find banks' }).click()
    await dialog.getByRole('radio', { name: /^Example Bank/ }).check()
    await dialog.getByRole('button', { name: 'Continue to your bank' }).click()
    await page.getByRole('button', { name: 'Fetch accounts' }).click()
    await expect(page.getByText('1 account was fetched.')).toBeVisible()
    const monthly = (name: string, kind: string, amount: string, day: number) =>
      send(page, '/api/v1/commitments', { name, kind, amount: { amount, currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day }, start_date: d.day(1), end_date: d.day(28) })
    await monthly('Video service', 'subscription', '12.99', 14)
    await monthly('Server hosting', 'server', '20.00', 12)
    await monthly('Home cover', 'service', '50.00', 5)
    await send(page, '/api/v1/payment-matching/runs')
  })

  await test.step('reject the video payment by mistake, then both hosting payments: the first Undo is over', async () => {
    await page.goto('/matches')
    const card = (name: string) => page.getByRole('list', { name: 'To review' }).getByRole('article').filter({ hasText: name })
    await card('Video service').getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(card('Video service').getByRole('button', { name: 'Undo this rejection' })).toBeVisible()
    await card('Server hosting').getByRole('button', { name: 'Reject both…' }).click()
    await card('Server hosting').getByRole('button', { name: 'Reject both now' }).click()
    await expect(card('Server hosting').getByRole('button', { name: 'Undo both rejections' })).toBeVisible()
    await expect(card('Video service').getByRole('button', { name: 'Undo this rejection' })).toHaveCount(0)
  })

  await test.step('from the Monthly view, by keyboard: the rejected payment leads and says so', async () => {
    await page.goto('/month?month=' + d.prevMonth)
    await expect(row('Video service')).toContainText('Not recorded')
    await row('Video service').getByRole('button', { name: /^Actions for Video service/ }).focus()
    await page.keyboard.press('Enter')
    await page.getByRole('menuitem', { name: 'Details' }).press('Enter')
    await look(page, '1-details', dialog.getByRole('button', { name: 'Choose the payment…' }))
    await dialog.getByRole('button', { name: 'Choose the payment…' }).press('Enter')
    const list = dialog.getByRole('list', { name: 'Bank payments' })
    await expect(list.getByRole('listitem').first()).toContainText(/Cinelo.*You rejected this on \d{4}-\d\d-\d\d\./s)
    await expect(list.getByRole('listitem').first()).toContainText('Same amount')
    // A pending payment is there, says so, and can be chosen (ADR-0128).
    const waits = list.getByRole('listitem').filter({ has: page.getByTestId('pending-at-bank') })
    await expect(waits).toHaveCount(1)
    await expect(waits.getByRole('button')).toBeEnabled()
    await look(page, '2-choose', dialog.getByRole('searchbox', { name: 'Find a payment' }))
    await fits(page, dialog)
    const before = await list.getByRole('listitem').count()
    await list.getByRole('listitem').last().scrollIntoViewIfNeeded()
    await expect.poll(() => list.getByRole('listitem').count()).toBeGreaterThan(before)
    await dialog.getByRole('searchbox', { name: 'Find a payment' }).fill('cinelo')
    await expect(list.getByRole('listitem')).toHaveCount(1)
    await dialog.getByRole('searchbox', { name: 'Find a payment' }).press('ArrowDown')
    await expect(list.getByRole('button')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(dialog.getByTestId('meaning')).toContainText('The amounts are equal')
    await expect(dialog.getByTestId('before')).toContainText('You rejected this on')
    await look(page, '3-check', save)
    await fits(page, dialog)
    // Back keeps the search and the place in the list.
    await dialog.getByRole('button', { name: 'Back' }).press('Enter')
    await expect(list.getByRole('button')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(save).toBeEnabled()
    await save.press('Enter')
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('[data-toast]').filter({ hasText: 'Payment matched' })).toContainText('Video service')
    await expect(row('Video service')).toContainText('Paid')
    await expect(row('Video service')).toContainText('Bank match')
  })

  await test.step('a payment of "Reject both", from the Closed list on a phone, with the answer lost: one match', async () => {
    await page.setViewportSize(phone)
    await page.goto('/matches?view=closed')
    const again = closed.locator('[data-match-row]').filter({ hasText: 'Server hosting' }).first().getByRole('button', { name: 'Match it after all…' })
    await look(page, '4-closed', again)
    await again.click()
    await expect(dialog.getByTestId('before')).toContainText('You rejected this on')
    let sent = 0
    await page.route('**/api/v1/payment-matches', async (r) => {
      if (r.request().method() !== 'POST') return r.fallback()
      sent++
      if (sent > 1) await r.fetch()
      await r.abort('connectionreset')
    })
    // The first try never arrives: the dialog does not claim to know, and keeps everything.
    await save.click()
    await expect(dialog.getByRole('alert')).toContainText('Not confirmed')
    await look(page, '5-lost', dialog.getByRole('alert'))
    // The second is stored and only its answer is lost: Ledger looks it up and is done.
    await save.click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('[data-toast]').filter({ hasText: 'Payment matched' })).toContainText('Server hosting')
    expect(sent).toBe(2)
    await page.unroute('**/api/v1/payment-matches')
    const confirmed = await read(page, '/api/v1/payment-matches?state=confirmed')
    expect(confirmed).toHaveLength(2)
    await page.goto('/month?month=' + d.prevMonth)
    await expect(row('Server hosting')).toContainText('Paid')
    await page.setViewportSize(desktop)
  })

  await test.step('unmatched, and matched again: the history shows every decision', async () => {
    await page.goto('/matches?view=confirmed')
    const video = page.locator('[data-match-row]').filter({ hasText: 'Video service' })
    await video.getByRole('button', { name: 'Details' }).click()
    await page.getByRole('button', { name: 'Unmatch…' }).click()
    await page.getByRole('button', { name: 'Unmatch now' }).click()
    await expect(page.locator('[data-toast]').filter({ hasText: 'Unmatched: Video service' })).toContainText('You can still match it yourself')
    await view(/^Closed/)
    await closed.locator('[data-match-row]').filter({ hasText: 'Video service' }).first().getByRole('button', { name: 'Match it after all…' }).click()
    await expect(dialog.getByTestId('before')).toContainText('You unmatched this on')
    await save.click()
    await expect(dialog).toHaveCount(0)
    const all = (await read(page, '/api/v1/payment-matches?limit=100')) as unknown as { state: string; origin: string; amount: { amount: string } }[]
    expect(all.filter((m) => m.amount.amount === '12.99').map((m) => m.origin + ' ' + m.state)).toEqual(['auto_rule rejected', 'user rejected', 'user confirmed'])
    // The old rows stay, say what became of the pair, and offer nothing that would be refused.
    for (const r of await closed.locator('[data-match-row]').filter({ hasText: 'Video service' }).all()) await expect(r.getByTestId('again')).toHaveText('Matched again')
    await expect(closed.getByTestId('again').filter({ hasText: 'Already paid' })).toHaveCount(1) // the other hosting payment
    await expect(closed.getByRole('button', { name: 'Match it after all…' })).toHaveCount(0)
  })

  await test.step("from a transaction's page: the commitment, its due date, and a yes for more than is due", async () => {
    const [t] = (await read(page, '/api/v1/transactions?q=northlease')) as unknown as { id: string }[]
    // A phone and a computer have a page of their own here, so each walks it from the start.
    for (const size of shots ? [phone, desktop] : [desktop]) {
      await page.setViewportSize(size)
      await page.goto('/transactions/' + t!.id)
      await look(page, '6-transaction', page.getByRole('button', { name: 'Paid a commitment…' }), [size])
      await page.getByRole('button', { name: 'Paid a commitment…' }).click()
      await look(page, '7-commitment', dialog.getByRole('combobox', { name: 'Find a commitment' }), [size])
      await dialog.getByRole('combobox', { name: 'Find a commitment' }).fill('home')
      await page.keyboard.press('Enter')
      await look(page, '8-date', dialog.getByRole('list', { name: 'Due dates' }), [size])
      await dialog.getByRole('list', { name: 'Due dates' }).getByRole('button').first().click()
      await expect(dialog.getByTestId('meaning')).toContainText('4.50')
      await expect(dialog.getByTestId('meaning')).toContainText('more than what is still due')
      await save.click()
      await expect(dialog.getByRole('alert')).toContainText('Tick this first')
      await expect(dialog.getByRole('checkbox')).toBeFocused()
      await look(page, '9-more', dialog.getByRole('checkbox'), [size])
    }
    await dialog.getByRole('checkbox').check()
    await save.click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByTestId('match-block')).toContainText('Confirmed')
    await page.goto('/month?month=' + d.prevMonth)
    await expect(row('Home cover')).toContainText('Paid')
  })

  await test.step('an assigned payment cannot be chosen, and the Matches page offers the choice with nothing to review', async () => {
    const [o] = (await read(page, '/api/v1/occurrences?month=' + d.prevMonth)) as unknown as { id: string }[]
    expect(o).toBeTruthy()
    await send(page, '/api/v1/commitments', { name: 'Domain renewal', kind: 'domain', amount: { amount: '15.00', currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 15 }, start_date: d.day(1), end_date: d.day(28) })
    const domain = ((await read(page, '/api/v1/occurrences?month=' + d.prevMonth)) as unknown as { id: string; commitment_name: string }[]).find((x) => x.commitment_name === 'Domain renewal')!
    await page.goto('/matches?occurrence=' + domain.id)
    await expect(page.getByText('Nothing in this list for that occurrence.')).toBeVisible()
    await look(page, '10-matches', page.getByRole('button', { name: 'Choose the payment…' }))
    await page.getByRole('button', { name: 'Choose the payment…' }).click()
    await expect(dialog.getByRole('listitem').filter({ hasText: 'Cinelo' })).toContainText('Already assigned: it pays Video service')
    await expect(dialog.getByRole('listitem').filter({ hasText: 'Cinelo' }).getByRole('button')).toHaveCount(0)
  })

  await test.step('part already recorded by hand: it is named, both need a yes, and the record can be taken back', async () => {
    const domain = ((await read(page, '/api/v1/occurrences?month=' + d.prevMonth)) as unknown as { id: string; commitment_name: string }[]).find((x) => x.commitment_name === 'Domain renewal')!
    await send(page, '/api/v1/occurrences/' + domain.id + '/manual-payments', { amount: { amount: '5.00', currency: 'EUR' }, paid_on: d.day(15) })
    await page.goto('/matches?occurrence=' + domain.id)
    await page.getByRole('button', { name: 'Choose the payment…' }).click()
    await dialog.getByRole('list', { name: 'Bank payments' }).getByRole('button').first().click()
    await expect(dialog.getByTestId('meaning')).toContainText('it would count twice')
    const both = dialog.getByRole('checkbox', { name: /Count both/ })
    await save.click()
    await expect(both).toBeFocused()
    await look(page, '11-recorded', both)
    await fits(page, dialog)
    await dialog.getByRole('button', { name: /Take back the record of/ }).click()
    await look(page, '12-take-back', dialog.getByRole('button', { name: 'Take it back now' }))
    await dialog.getByRole('button', { name: 'Take it back now' }).click()
    await expect(dialog.getByTestId('take-back')).toHaveCount(0)
    await expect(dialog.getByTestId('meaning')).not.toContainText('by hand')
  })
})
