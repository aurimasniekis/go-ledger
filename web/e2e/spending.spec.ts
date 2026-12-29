import { AxeBuilder } from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { JOURNEY_PASSWORD, JOURNEY_USER, SPENDING_LEDGER_PORT } from './journey-data.mjs'

// Spending, budgets, recurring costs, proposals and contracts (ADR-0124) against the real binary and a simulated bank
// with a year of invented payments (journey-server.mjs, scenario "spending"). SPENDING_SHOTS=<dir> also captures the
// screens at 1440x900 and 390x844 in both themes, with Ghost mode off and on.
test.use({ baseURL: `http://127.0.0.1:${SPENDING_LEDGER_PORT}`, timezoneId: 'UTC' })

const shots = process.env.SPENDING_SHOTS

async function send(page: Page, method: 'POST' | 'PUT', path: string, data?: unknown) {
  const session = await (await page.request.get('/api/v1/auth/session')).json()
  const res = await page.request.fetch(path, { method, data: data ?? {}, headers: { 'X-CSRF-Token': session.csrf_token } })
  expect(res.ok(), path + ': ' + (await res.text())).toBeTruthy()
  return res.status() === 204 ? undefined : res.json()
}

async function capture(page: Page, name: string, path: string) {
  if (!shots) return
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const)
    for (const theme of ['light', 'dark'])
      for (const ghost of name === '2a-spending' ? ['off', 'on'] : ['off']) {
        await page.setViewportSize({ width, height })
        await page.evaluate(
          ([t, g]) => {
            localStorage.setItem('ledger.theme', t!)
            localStorage.setItem('ledger.ghost', g!)
          },
          [theme, ghost],
        )
        await page.goto(path)
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        await page.waitForLoadState('networkidle')
        expect(await page.evaluate(() => document.documentElement.scrollWidth), path + ' must not scroll sideways').toBeLessThanOrEqual(width)
        await page.screenshot({ path: `${shots}/${name}-${width}-${theme}${ghost === 'on' ? '-ghost' : ''}.png`, fullPage: true })
      }
  await page.evaluate(() => localStorage.clear())
  await page.setViewportSize({ width: 1280, height: 720 })
}

// No screen scrolls sideways on a phone.
async function fits(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth), { message: page.url() }).toBeLessThanOrEqual(390)
  // And the narrowest screen with text at twice the size.
  await page.setViewportSize({ width: 320, height: 844 })
  const big = await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth), { message: page.url() + ' at 320 px, 200% text' }).toBeLessThanOrEqual(320)
  await big.evaluate((e) => (e as Element).remove())
  await page.setViewportSize({ width: 1280, height: 720 })
}

const axe = async (page: Page) => expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id + ': ' + v.nodes[0]?.target.join(' '))).toEqual([])

test('spending, budgets, proposals and a contract', async ({ page }) => {
  // Long on purpose: each step reads what the earlier ones left behind, and the captures load each screen many times.
  test.setTimeout(240_000)

  await test.step('sign in and import', async () => {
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
  })

  const month = new Date().toISOString().slice(0, 7)
  let groceries = ''

  await test.step('spending is not empty with transactions and nothing else', async () => {
    await page.goto('/spending')
    await expect(page.getByRole('heading', { name: /^Spent in / })).toBeVisible()
    await expect(page.getByRole('link', { name: 'No category' }).first()).toBeVisible()
    await capture(page, '0-spending-uncategorised', '/spending')
  })

  await test.step('categories, labels and a budget of the person', async () => {
    const make = async (kind: 'categories' | 'labels', name: string) => (await send(page, 'POST', '/api/v1/' + kind, { name })).id as string
    const ids: Record<string, string> = {}
    for (const name of ['Groceries', 'Home', 'Car', 'Eating out', 'Utilities']) ids[name] = await make('categories', name)
    groceries = ids.Groceries!
    const shared = await make('labels', 'shared with Bob')
    const by: Record<string, string> = { Greenbasket: 'Groceries', Cornerfield: 'Groceries', 'Maple Court Housing': 'Home', Northlease: 'Car', 'Noodle Yard': 'Eating out', Voltra: 'Utilities' }
    const list = await (await page.request.get('/api/v1/transactions?limit=200')).json()
    for (const t of list.items as { id: string; counterparty: string }[]) {
      const category = by[t.counterparty]
      if (category) await send(page, 'PUT', `/api/v1/organisation/transaction/${t.id}/category`, { category_id: ids[category] })
      if (t.counterparty === 'Noodle Yard' || t.counterparty === 'Voltra') await send(page, 'PUT', `/api/v1/organisation/transaction/${t.id}/labels/${shared}`)
    }
    for (const name of new Set(['Greenbasket', 'Cornerfield', 'Voltra', 'Noodle Yard'])) await send(page, 'POST', '/api/v1/merchants', { display_name: name })
    await send(page, 'POST', '/api/v1/budgets', { category_id: ids['Eating out'], from_month: month, amount: { amount: '25.00', currency: 'EUR' } })
    await send(page, 'POST', '/api/v1/budgets', { category_id: ids.Utilities, from_month: month, amount: { amount: '500.00', currency: 'EUR' } })
  })

  await test.step('the overview, and a line opens its payments, as many as it says', async () => {
    await page.goto('/spending')
    await expect(page.getByRole('heading', { name: 'By label' })).toBeVisible()
    await expect(page.getByText('A payment can carry several, so these do not add up.')).toBeVisible()
    await axe(page)
    await fits(page)
    await capture(page, '2a-spending', '/spending')
    await page.goto(`/spending/category/${groceries}?month=${month}`)
    const title = page.getByRole('heading', { name: /^The \d+ payments?$/ })
    await expect(title).toBeVisible()
    const n = Number((await title.textContent())!.match(/\d+/)![0])
    await expect(page.getByTestId('group-payments').getByRole('listitem')).toHaveCount(n)
    await axe(page)
    await fits(page)
    await capture(page, '2b-spending-category', `/spending/category/${groceries}?month=${month}`)
  })

  await test.step('budgets say used and left in words, and a new one is added', async () => {
    await page.goto('/spending/budgets')
    await expect(page.getByTestId('budgets').getByText(/^(Over by|Close:|\S.* left)/).first()).toBeVisible()
    await page.getByRole('button', { name: 'Add a budget' }).click()
    await page.getByLabel('For', { exact: true }).selectOption({ label: 'Groceries' })
    await page.getByLabel('Each month').fill('400.00')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByTestId('budgets').getByRole('listitem')).toHaveCount(3)
    await axe(page)
    await fits(page)
    await page.getByRole('button', { name: 'Change the budget for Groceries' }).click()
    await capture(page, '2c-budgets', page.url().replace(/^https?:\/\/[^/]+/, ''))
  })

  await test.step('a monthly series is proposed; dismissing keeps it away; accepting fills in the form', async () => {
    await page.goto('/spending/recurring')
    await expect(page.getByText('Found in your transactions').first()).toBeVisible()
    await page.goto('/commitments')
    await expect(page.getByRole('heading', { name: 'Seen in your transactions' })).toBeVisible()
    await capture(page, 'commitments-proposals', '/commitments')
    await page.goto('/spending/recurring')
    const more = page.getByRole('button', { name: /^Show \d+ more$/ })
    await expect(page.getByText('Found in your transactions').first()).toBeVisible()
    if (await more.isVisible()) await more.click()
    await page.getByRole('button', { name: 'No, do not propose Cinelo again' }).click()
    await expect(page.getByRole('heading', { name: /^Cinelo,/ })).toHaveCount(0)
    await page.getByRole('link', { name: 'It has an end: Northlease' }).click()
    await expect(page.getByLabel('Name')).toHaveValue('Northlease')
    await expect(page.getByRole('textbox', { name: /^Amount/ })).toHaveValue('312.40')
    await page.getByLabel(/^End date/).fill(`${Number(month.slice(0, 4)) + 3}-01-05`)
    await page.getByRole('button', { name: /^(Create|Save)/ }).click()
    await expect(page).toHaveURL(/\/commitments\/[^/]+\/contract$/)
    await page.getByLabel('Kind').selectOption('lease')
    await page.getByLabel('Paid at the start').fill('2400.00')
    await page.getByRole('button', { name: 'Save contract' }).click()
    await expect(page.getByRole('heading', { name: 'Still to pay' })).toBeVisible()
    await expect(page.getByText('% paid')).toBeVisible()
    await axe(page)
    await fits(page)
    const contract = page.url().replace(/^https?:\/\/[^/]+/, '')
    await capture(page, '3a-contract', contract)
    await page.goto('/spending/recurring')
    await expect(page.getByRole('heading', { name: /^Northlease,/ })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'The next twelve months' })).toBeVisible()
    await axe(page)
    await fits(page)
    await capture(page, '3b-recurring', '/spending/recurring')
  })

  await test.step('Ghost mode shows no amount, on the axes either', async () => {
    await page.evaluate(() => localStorage.setItem('ledger.ghost', 'on'))
    await page.goto('/spending')
    await expect(page.locator('[data-chart="columns"]')).toBeVisible()
    expect(await page.getByRole('main').innerText()).not.toMatch(/\d\.\d\d/)
    await page.evaluate(() => localStorage.clear())
  })
})
