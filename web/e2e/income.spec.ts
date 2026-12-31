import { AxeBuilder } from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { incomeDates, INCOME_LEDGER_PORT, JOURNEY_PASSWORD, JOURNEY_USER } from './journey-data.mjs'

// Expected income, the estimate and the salary that pays a commitment (ADR-0126, ADR-0127) against the real binary and a
// simulated bank (journey-server.mjs, scenario "income"). Nothing here adds amounts for the UI: the test does, to check
// that the lists the screens open add up to the totals the server gives. INCOME_SHOTS=<dir> also captures the screens at
// 1440x900 and 390x844 in both themes.
test.use({ baseURL: `http://127.0.0.1:${INCOME_LEDGER_PORT}`, timezoneId: 'UTC' })

const shots = process.env.INCOME_SHOTS
const d = incomeDates()
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const monthOf = (date: string) => date.slice(0, 7)
const dom = (date: string) => Number(date.slice(8))
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const short = (date: string) => dom(date) + ' ' + MONTHS[Number(date.slice(5, 7)) - 1]

async function send(page: Page, method: 'POST' | 'PUT', path: string, data?: unknown) {
  const session = await (await page.request.get('/api/v1/auth/session')).json()
  const res = await page.request.fetch(path, { method, data: data ?? {}, headers: { 'X-CSRF-Token': session.csrf_token } })
  expect(res.ok(), path + ': ' + (await res.text())).toBeTruthy()
  return res.status() === 204 ? undefined : res.json()
}

/** The shown figure in cents, so that whole numbers are added and compared. */
const cents = (text: string | null) => {
  const m = /([−-]?)([\d\s,]*\d)\.(\d{2})/.exec(text ?? '')
  if (!m) throw new Error('no amount in "' + text + '"')
  return Number(m[2]!.replace(/\D/g, '') + m[3]!) * (m[1] ? -1 : 1)
}
const figure = async (scope: Locator) => cents(await scope.locator('[data-amount="visual"]').first().textContent())

/**
 * Waits until no colour is on its way. After a theme switch the inherited colours pass from element to element, a frame at
 * a time (reduced motion shortens the transitions, it does not remove them), so axe could read the old text colour on the
 * new background.
 */
const settled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        let quiet = 0
        const look = () => {
          quiet = document.getAnimations().some((a) => a.playState === 'running') ? 0 : quiet + 1
          if (quiet > 5) done()
          else requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      }),
  )

const axe = async (page: Page, what: string) => {
  await settled(page)
  const found = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
  expect(found.violations.map((v) => v.id + ': ' + v.nodes[0]?.target.join(' ')), what).toEqual([])
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** Axe in both themes on both sizes, and no sideways scrolling, also at 320 px with text at twice the size. */
async function check(page: Page, what: string) {
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height })
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
      await axe(page, what + ', ' + width + ' ' + theme)
      if (shots) {
        await page.waitForTimeout(300)
        await page.screenshot({ path: `${shots}/${what}-${width}-${theme}.png` })
      }
    }
    expect(await sideways(page), what + ' at ' + width + ' px').toBeLessThanOrEqual(0)
  }
  await page.setViewportSize({ width: 320, height: 720 })
  const big = await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await expect.poll(() => sideways(page), { message: what + ' at 320 px, 200 % text' }).toBeLessThanOrEqual(0)
  await big.evaluate((e) => (e as Element).remove())
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1440, height: 900 })
}

const RENT = d.day(8)
const BROADBAND = d.day(12)
const until = monthOf(d.day(20))

test('expected income, the estimate and the salary that pays', async ({ page }) => {
  // Long on purpose: each step reads what the earlier ones left behind.
  test.setTimeout(shots ? 900_000 : 480_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  const commitments: Record<string, string> = {}
  let account = ''

  await test.step('sign in, connect the bank and record commitments', async () => {
    await page.goto('/connections')
    await page.getByLabel('Username').fill(JOURNEY_USER)
    await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await page.getByRole('button', { name: 'Connect a bank' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Connect a bank' })
    await dialog.getByLabel('Country of the bank').selectOption('FI')
    await dialog.getByRole('button', { name: 'Find banks' }).click()
    await dialog.getByRole('radio', { name: /^Example Bank/ }).check()
    await dialog.getByRole('button', { name: 'Continue to your bank' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Example Bank is connected' })).toBeVisible()
    await page.getByRole('button', { name: 'Fetch accounts' }).click()
    await expect(page.getByText('1 account was fetched.')).toBeVisible()
    account = (await (await page.request.get('/api/v1/bank-accounts')).json()).items[0].id
    for (const [name, amount, first] of [['Electricity', '90.00', d.day(2)], ['Rent', '850.00', RENT], ['Broadband', '35.00', BROADBAND], ['Gym', '45.00', d.day(20)]] as const)
      commitments[name] = (await send(page, 'POST', '/api/v1/commitments', { name, kind: 'service', amount: eur(amount), schedule: { version: 1, frequency: 'monthly', interval: 1, day: dom(first) }, start_date: first })).id
  })

  await test.step('without an income the Outlook compares, and says how to see the days ahead', async () => {
    await page.goto('/outlook?through=' + until)
    await expect(page.getByTestId('sum-upcoming')).toBeVisible()
    await expect(page.getByTestId('sum-afterwards')).toHaveCount(0)
    await page.getByRole('link', { name: 'Add expected income' }).click()
    await expect(page).toHaveURL(/\/commitments\/income$/)
  })

  await test.step('Ledger offers the monthly payer; nothing is added before the person checks it', async () => {
    await expect(page.getByRole('heading', { name: /^Juniper Labs pays you/ })).toBeVisible()
    await expect(page.getByText('Nothing is added until you say so.')).toHaveCount(2)
    await check(page, 'income-offer')
    await page.getByRole('link', { name: 'Check and add Juniper Labs' }).click()
    await expect(page.getByLabel('Name')).toHaveValue('Juniper Labs')
    await page.getByLabel('Name').fill('Salary B')
    await check(page, 'income-new')
    await page.getByRole('button', { name: /^(Add|Save)/ }).click()
    await expect(page.getByRole('link', { name: 'Salary B' }).or(page.getByRole('heading', { level: 1, name: 'Salary B' })).first()).toBeVisible()
    const schedule = { kind: 'every_weeks', every: 2, day: null, weekend: 'same' }
    for (const [name, amount] of [['Salary A', '900.00'], ['Workshops', '700.00']] as const)
      await send(page, 'POST', '/api/v1/expected-incomes', { name, amount: eur(amount), amount_kind: 'exact', account_id: account, schedule, start_date: d.today, starts_stretch: name === 'Salary A' })
  })

  await test.step('every total opens by keyboard, at both sizes, and its items add up to it', async () => {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/outlook?through=' + until)
      const card = page.getByTestId('made-of-EUR')
      const totals: Record<string, number> = {}
      for (const id of ['sum-upcoming', 'sum-ahead-out', 'sum-income']) {
        const line = card.getByTestId(id)
        const head = line.getByRole('button').first()
        totals[id] = await figure(head)
        await head.focus()
        await page.keyboard.press('Enter')
        await expect(head).toHaveAttribute('aria-expanded', 'true')
        const rows = line.locator('[data-open-list] ul > li')
        await expect(rows.first()).toBeVisible()
        let sum = 0
        for (const row of await rows.all()) sum += await figure(row.locator('[data-row-figure]'))
        expect(sum, id + ' at ' + width + ' px').toBe(totals[id])
        expect(await figure(line.getByTestId('together'))).toBe(totals[id])
      }
      const now = await figure(card.getByTestId('sum-now'))
      const overdue = await figure(card.getByTestId('sum-overdue'))
      expect(now - overdue - totals['sum-upcoming']! - totals['sum-ahead-out']! + totals['sum-income']!, 'now, less what goes out and is booked ahead, and what comes in').toBe(await figure(card.getByTestId('sum-afterwards')))
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await check(page, 'outlook-open')
    await page.goto('/outlook?through=' + until)
    await expect(page.getByTestId('stretch').first()).toBeVisible()
    await check(page, 'outlook')
  })

  const row = (name: string) => page.getByTestId('sum-upcoming').getByRole('button', { name: new RegExp('^(Paid from|By its date).*\\(' + name + ', due ') })
  const openChoice = async (name: string) => {
    await page.goto('/outlook?through=' + until)
    await page.getByTestId('sum-upcoming').getByRole('button').first().click()
    await row(name).first().click()
    return page.getByRole('dialog', { name: 'Which salary pays this?' })
  }
  const later = d.day(14)

  await test.step('a later salary pays it once: the change is shown first, then saved, then taken back', async () => {
    const dialog = await openChoice('Broadband')
    await dialog.getByRole('radio', { name: 'Salary A, ' + short(later) }).check()
    await expect(dialog.getByTestId('salary-after-due')).toContainText('Only its group changes.')
    await expect(dialog.getByTestId('what-changes').locator('dl')).toBeVisible()
    await axe(page, 'which salary')
    if (shots) await page.screenshot({ path: shots + '/which-salary-1440-light.png' })
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toHaveCount(0)
    await page.getByRole('button', { name: /^Undo/ }).click()
    await expect(row('Broadband').first()).toHaveText(/^Paid from…/)
  })

  await test.step('every time: the choice stays on the commitment and can be taken back', async () => {
    let dialog = await openChoice('Broadband')
    await dialog.getByRole('radio', { name: 'Salary A, ' + short(later) }).check()
    await dialog.getByRole('button', { name: 'Every time' }).click()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toHaveCount(0)
    expect((await (await page.request.get(`/api/v1/commitments/${commitments.Broadband}/paid-from`)).json()).pick).toBe('after')
    dialog = await openChoice('Broadband')
    await expect(dialog.getByRole('button', { name: 'Every time' })).toHaveAttribute('aria-pressed', 'true')
    await dialog.getByRole('radio', { name: /^By its due date/ }).check()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toHaveCount(0)
    expect((await page.request.get(`/api/v1/commitments/${commitments.Broadband}/paid-from`)).status()).toBe(404)
  })

  await test.step('every time from the salary that has come: shown, taken back, and put back with Undo', async () => {
    const stored = async () => (await page.request.get(`/api/v1/commitments/${commitments.Rent}/paid-from`)).status()
    const came = 'Salary A, ' + short(d.today) + ' arrived ' + short(d.today)
    let dialog = await openChoice('Rent')
    await dialog.getByRole('radio', { name: came }).check()
    await dialog.getByRole('button', { name: 'Every time' }).click()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toHaveCount(0)
    expect(await stored()).toBe(200)
    const first = page.getByTestId('stretch').first()
    await expect(first.getByRole('heading')).toHaveText('From Salary A, ' + short(d.today))
    await expect(first).toContainText('until Salary B, ' + short(d.next))
    await first.getByRole('button', { name: /set by you/ }).click()
    await expect(first.getByRole('listitem').filter({ hasText: 'Rent' })).toContainText('Paid from Salary A, ' + short(d.today))
    dialog = await openChoice('Rent')
    await expect(dialog.getByRole('radio', { name: came })).toBeChecked()
    await expect(dialog.getByRole('button', { name: 'Every time' })).toHaveAttribute('aria-pressed', 'true')
    await check(page, 'which-salary-came')
    await dialog.getByRole('radio', { name: /^By its due date/ }).check()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toHaveCount(0)
    expect(await stored()).toBe(404)
    await page.getByRole('button', { name: /^Undo/ }).click()
    await expect.poll(stored).toBe(200)
  })

  await test.step('Home and the Outlook with the same last day read the same', async () => {
    await page.goto('/')
    const end = await figure(page.getByTestId('home-estimate-end'))
    const lowest = await figure(page.getByTestId('home-estimate-lowest'))
    const last = await page.getByRole('region', { name: /How it goes on/ }).getByRole('time').first().textContent()
    const e = await (await page.request.get('/api/v1/estimate?until=' + last)).json()
    const low = e.currencies.find((c: { currency: string }) => c.currency === 'EUR').standing.lowest
    if (low.date === e.as_of) await expect(page.getByTestId('home-estimate')).toContainText('Lowest, today')
    const stretches = await page.getByTestId('home-stretches').getByRole('listitem').locator('[data-amount="visual"]').allTextContents()
    await check(page, 'home')
    await page.getByRole('region', { name: /How it goes on/ }).getByRole('link', { name: 'Outlook' }).click()
    await expect(page).toHaveURL(/\/outlook/)
    expect(await figure(page.getByTestId('sum-afterwards'))).toBe(end)
    expect(await figure(page.getByTestId('sum-afterwards').locator('p').first())).toBe(lowest)
    const cards = page.getByTestId('stretch')
    await expect(cards).toHaveCount(stretches.length)
    for (const [n, text] of stretches.entries()) expect((await cards.nth(n).locator('[data-amount="visual"]').allTextContents()).map(cents)).toContain(cents(text))
  })

  await test.step('the monthly view keeps income apart and groups by salary or by status', async () => {
    await page.goto('/month?month=' + until)
    await expect(page.getByTestId('month-income')).toBeVisible()
    await expect(page.getByTestId('month-salaries')).toBeVisible()
    // The last day shown can lie in the next month, which begins in a later stretch.
    if (until === monthOf(d.today)) await expect(page.getByTestId('salary-group').filter({ hasText: 'From Salary A, ' + short(d.today) }).first()).toContainText('until Salary B')
    await check(page, 'month')
    await page.getByRole('button', { name: 'By status' }).click()
    await expect(page.getByTestId('month-salaries')).toHaveCount(0)
  })

  const incomes = async () => (await (await page.request.get('/api/v1/expected-incomes')).json()).items as { id: string; name: string }[]

  await test.step('a link Ledger made is undone, and the person links the payment again', async () => {
    const id = (await incomes()).find((i) => i.name === 'Salary A')!.id
    await page.goto('/commitments/income/' + id)
    const today = page.locator('[data-day="' + d.today + '"]')
    await expect(today).toContainText('Harbour College')
    await today.getByRole('button', { name: /^Undo the link/ }).click()
    await expect(today.getByRole('button', { name: /^Undo the link/ })).toHaveCount(0)
    await page.getByRole('button', { name: /^Undo/ }).click()
    await expect(today).toContainText('Harbour College')
    await check(page, 'income-detail')
  })

  await test.step('a salary in two parts: both are chosen and add up', async () => {
    const id = (await incomes()).find((i) => i.name === 'Workshops')!.id
    await page.goto('/commitments/income/' + id)
    const today = page.locator('[data-day="' + d.today + '"]')
    await today.getByRole('button', { name: /^Actions for/ }).click()
    await page.getByRole('menuitem', { name: 'Choose the payment…' }).click()
    const dialog = page.getByRole('dialog')
    for (const part of await dialog.getByRole('checkbox', { name: /Workshop Collective/ }).all()) await part.check()
    await check(page, 'income-which')
    await dialog.getByRole('button', { name: 'Link these payments' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(today).toContainText('Arrived')
    await expect(today.locator('[data-amount="visual"]').filter({ hasText: '700.00' }).first()).toBeVisible()
  })

  await test.step('two regular payments of one payer are offered as one salary, added in parts and changed as one', async () => {
    await page.goto('/commitments/income')
    await expect(page.getByRole('heading', { name: /^Meadow School pays you .* each month, in 2 parts$/ })).toBeVisible()
    await page.getByRole('link', { name: 'Check and add Meadow School' }).click()
    await page.getByLabel('Name').fill('Salary C')
    const whole = page.getByLabel('Whole salary of a month')
    await expect(whole).toHaveValue('2000.00')
    const one = page.getByRole('group', { name: 'Part 1', exact: true })
    const amounts = page.getByTestId('part-amount')
    const cut = async (percent: string, first: string, rest: string) => {
      await one.getByLabel('Percent').fill(percent)
      await expect(amounts.first()).toContainText(first)
      await expect(amounts.last()).toContainText(rest)
    }
    await one.getByLabel('Amount in EUR').fill('2000.00')
    await expect(page.getByTestId('split-parts').locator('xpath=following-sibling::p[@role="alert"]')).toBeVisible()
    await one.getByRole('button', { name: 'Percent' }).click()
    await cut('20', '400.00', '600.00')
    await check(page, 'split-new')
    await page.getByRole('button', { name: 'Save expected income' }).click()
    await expect(page).not.toHaveURL(/\/new/)
    await page.goto('/commitments/income')
    await expect(page.getByRole('link', { name: 'Salary C' })).toHaveCount(1)
    await page.getByRole('link', { name: 'Salary C' }).click()
    await expect(page.getByTestId('income-parts').getByRole('listitem')).toHaveCount(2)
    await check(page, 'split-detail')
    await page.getByRole('button', { name: 'Change', exact: true }).click()
    await cut('33.33', '666.60', '333.40')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByTestId('income-parts')).toContainText('666.60')
  })

  await test.step('both alerts of income are offered, and shown with the income', async () => {
    await page.goto('/commitments/income/' + (await incomes()).find((i) => i.name === 'Salary A')!.id)
    await expect(page.getByText('Salary is late')).toBeVisible()
    await expect(page.getByText('Income differs')).toBeVisible()
  })

  await test.step('a contract without an end: added, and what it cannot say is said', async () => {
    await page.goto('/commitments/' + commitments.Broadband)
    await page.getByTestId('commitment-contract').getByRole('link', { name: /Add a contract/ }).click()
    await expect(page.getByRole('button', { name: 'No end yet' })).toHaveAttribute('aria-pressed', 'true')
    await check(page, 'contract-new')
    await page.getByLabel('Kind').selectOption('lease')
    await page.getByRole('button', { name: 'Save contract' }).click()
    await expect(page.getByTestId('contract-no-end')).toBeVisible()
    await expect(page.getByText('Fixed term')).toHaveCount(0)
    await check(page, 'contract-no-end')
  })

  await test.step('a contract with an end: a second save that fails says what is saved, and only the contract is tried again', async () => {
    await page.goto(`/commitments/${commitments.Gym}/contract`)
    const contract = '**/api/v1/commitments/*/contract'
    await page.route(contract, (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 422, json: { code: 'validation_failed', message: 'Not accepted.', request_id: 'r' } }) : r.fallback()))
    await page.getByRole('button', { name: 'On a date' }).click()
    await page.getByLabel('Last day', { exact: true }).fill(d.day(400))
    await page.getByRole('button', { name: 'Save contract' }).click()
    await expect(page.getByTestId('contract-half-saved')).toBeVisible()
    expect((await (await page.request.get('/api/v1/commitments/' + commitments.Gym)).json()).end_date).toBe(d.day(400))
    await check(page, 'contract-half-saved')
    await page.unroute(contract)
    await page.getByRole('button', { name: 'Try the contract again' }).click()
    await expect(page.getByRole('heading', { name: 'Still to pay' })).toBeVisible()
  })

  await test.step('Ghost mode shows no amount', async () => {
    await page.evaluate(() => localStorage.setItem('ledger.ghost', 'on'))
    for (const path of ['/', '/outlook?through=' + until, '/month?month=' + until, '/commitments/income']) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await page.waitForLoadState('networkidle')
      expect(await page.evaluate(() => document.querySelector('main')!.innerText.match(/\d[.,]\d{2}(?!\d)/g)), path).toBeNull()
    }
  })
})
