import { AxeBuilder } from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { JOURNEY_PASSWORD, JOURNEY_USER, SPENDING_LEDGER_PORT } from './journey-data.mjs'
import { ICONS, LOGOS } from './readable-shops.mjs'

// Spending, budgets, recurring costs, proposals and contracts (ADR-0124) against the real binary and a simulated bank
// with a year of invented payments (journey-server.mjs, scenario "spending"). SPENDING_SHOTS=<dir> also captures the
// screens at 1440x900 and 390x844 in both themes, with Ghost mode off and on.
test.use({ baseURL: `http://127.0.0.1:${SPENDING_LEDGER_PORT}`, timezoneId: 'UTC' })

const shots = process.env.SPENDING_SHOTS

/**
 * Icons come from a public host and logos from a logo source; neither is asked here. The icons are answered in the
 * browser, and the invented shops get an invented logo address and picture, which the server would otherwise have stored.
 */
async function dress(page: Page) {
  await page.route('https://api.iconify.design/**', (r) => {
    const names = (new URL(r.request().url()).searchParams.get('icons') ?? '').split(',')
    return r.fulfill({ json: { prefix: 'lucide', width: 24, height: 24, icons: Object.fromEntries(names.filter((n) => ICONS[n]).map((n) => [n, { body: ICONS[n] }])), not_found: names.filter((n) => !ICONS[n]) } })
  })
  const shops = new Map<string, string>() // merchant ID to its logo's key
  const addLogos = (value: unknown): void => {
    if (!value || typeof value !== 'object') return
    for (const [key, v] of Object.entries(value)) {
      const m = v as { id?: string; name?: string; logo_url?: string } | null
      const logo = key === 'merchant' && m?.name ? m.name.toLowerCase().replace(/[^a-z]/g, '') : ''
      if (m?.id && LOGOS[logo]) {
        shops.set(m.id, logo)
        m.logo_url = `/api/v1/merchants/${m.id}/logo`
      } else addLogos(v)
    }
  }
  await page.route(/\/api\/v1\/(spending|transactions|commitment-proposals)(\?|$)/, async (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    const res = await r.fetch()
    const body = await res.json()
    addLogos(body)
    return r.fulfill({ response: res, json: body })
  })
  await page.route(/\/api\/v1\/merchants\/[^/]+\/logo(\?|$)/, (r) => {
    const logo = LOGOS[shops.get(new URL(r.request().url()).pathname.split('/')[4]!) ?? '']
    return logo ? r.fulfill({ contentType: 'image/svg+xml', body: logo }) : r.fulfill({ status: 404 })
  })
}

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
  test.setTimeout(shots ? 900_000 : 240_000)

  await dress(page)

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

  await test.step('categories, labels, merchants and budgets of the person', async () => {
    const make = async (kind: 'categories' | 'labels', name: string, color: string, icon: string) =>
      (await send(page, 'POST', '/api/v1/' + kind, { name, color, icon: 'lucide:' + icon })).id as string
    const ids: Record<string, string> = {}
    for (const [name, color, icon] of [
      ['Groceries', 'green', 'shopping-basket'],
      ['Home', 'blue', 'house'],
      ['Car', 'violet', 'car'],
      ['Eating out', 'pink', 'utensils'],
      ['Utilities', 'lime', 'plug-zap'],
      ['Transport', 'teal', 'tram-front'],
    ] as const)
      ids[name] = await make('categories', name, color, icon)
    groceries = ids.Groceries!
    const shared = await make('labels', 'shared with Bob', 'orange', 'users')
    const monthly = await make('labels', 'subscription', 'cyan', 'repeat')
    // Cinelo keeps no category, so that there is a "No category" line to open.
    const by: Record<string, string> = { Greenbasket: 'Groceries', Cornerfield: 'Groceries', 'Maple Court Housing': 'Home', Northlease: 'Car', 'Noodle Yard': 'Eating out', Voltra: 'Utilities', 'City Tram': 'Transport' }
    const list = await (await page.request.get('/api/v1/transactions?limit=200')).json()
    for (const t of list.items as { id: string; counterparty: string }[]) {
      const category = by[t.counterparty]
      if (category) await send(page, 'PUT', `/api/v1/organisation/transaction/${t.id}/category`, { category_id: ids[category] })
      if (t.counterparty === 'Noodle Yard' || t.counterparty === 'Voltra') await send(page, 'PUT', `/api/v1/organisation/transaction/${t.id}/labels/${shared}`)
      if (t.counterparty === 'Cinelo') await send(page, 'PUT', `/api/v1/organisation/transaction/${t.id}/labels/${monthly}`)
      await send(page, 'PUT', `/api/v1/transactions/${t.id}/merchant/review`, { decision: 'corrected', name: t.counterparty })
    }
    for (const [category, amount] of [
      ['Groceries', '400.00'],
      ['Eating out', '25.00'],
      ['Utilities', '500.00'],
      ['Transport', '30.00'],
    ] as const)
      await send(page, 'POST', '/api/v1/budgets', { category_id: ids[category], from_month: month, amount: { amount, currency: 'EUR' } })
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
    // "No category" and a label open exactly the payments their lines counted, and so does a merchant.
    for (const [section, line] of [
      ['By category', 'No category'],
      ['By label', 'subscription'],
      ['By merchant', 'Greenbasket'],
    ] as const) {
      await page.goto('/spending')
      await page.locator('section').filter({ has: page.getByRole('heading', { name: section }) }).getByRole('link', { name: line }).click()
      await expect(title).toBeVisible()
      const counted = Number((await title.textContent())!.match(/\d+/)![0])
      expect(counted, line).toBeGreaterThan(0)
      await expect(page.getByTestId('group-payments').getByRole('listitem'), line).toHaveCount(counted)
    }
    // A line beside a category opens what it counted, not the merchant's other payments.
    await page.goto(`/spending/category/${groceries}?month=${month}`)
    const where = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Where' }) })
    const beside = where.getByRole('listitem').filter({ hasText: 'Greenbasket' })
    const said = Number((await beside.textContent())!.match(/(\d+) payments?/)![1])
    const figure = await beside.locator('[data-amount="visual"]').textContent()
    await beside.getByRole('link', { name: 'Greenbasket' }).click()
    await expect(page.getByTestId('narrowed')).toContainText('in Groceries')
    await capture(page, '2d-spending-narrowed', page.url().replace(/^https?:\/\/[^/]+/, ''))
    await expect(title).toHaveText(said === 1 ? 'The 1 payment' : `The ${said} payments`)
    await expect(page.getByTestId('group-payments').getByRole('listitem')).toHaveCount(said)
    await expect(page.getByRole('heading', { name: /^Spent in / }).locator('xpath=..').locator('[data-amount="visual"]').first()).toHaveText(figure!)
    await axe(page)
    await fits(page)
    await page.goto('/organisation')
    await expect(page.getByTestId('spending-note').filter({ hasText: 'of 25.00' })).toBeVisible()
    await capture(page, 'organisation-spending', '/organisation')
  })

  await test.step('budgets say used and left in words, and a new one is added', async () => {
    await page.goto('/spending/budgets')
    await expect(page.getByTestId('budgets').getByText(/^(Over by|Close:|\S.* left)/).first()).toBeVisible()
    await page.getByRole('button', { name: 'Add a budget' }).click()
    await page.getByLabel('For', { exact: true }).selectOption({ label: 'Home' })
    await page.getByLabel('Each month').fill('800.00')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByTestId('budgets').getByRole('listitem')).toHaveCount(5)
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
    // A year of payments behind it already: the lease started with the first one the bank shows.
    const all = (await (await page.request.get('/api/v1/transactions?limit=200')).json()).items as { id: string; counterparty: string; date: string }[]
    const paid = all.filter((t) => t.counterparty === 'Northlease').sort((a, b) => a.date.localeCompare(b.date))
    await page.getByLabel('Start date').fill(paid[0]!.date.slice(0, 7) + '-05')
    await page.getByLabel(/^End date/).fill(`${Number(month.slice(0, 4)) + 3}-01-05`)
    await page.getByRole('button', { name: /^(Create|Save)/ }).click()
    await expect(page).toHaveURL(/\/commitments\/[^/]+\/contract$/)
    await page.getByLabel('Kind').selectOption('lease')
    await page.getByLabel('Paid at the start').fill('2400.00')
    await page.getByRole('button', { name: 'Save contract' }).click()
    await expect(page.getByRole('heading', { name: 'Still to pay' })).toBeVisible()
    await expect(page.getByText('% paid')).toBeVisible()
    // Each of those payments is recorded against its month, as a person would confirm it.
    const commitment = page.url().match(/commitments\/([^/]+)\/contract/)![1]!
    const due = (await (await page.request.get(`/api/v1/occurrences?commitment_id=${commitment}&due_date[gte]=${paid[0]!.date.slice(0, 7)}-01&due_date[lte]=${month}-28&limit=100`)).json()).items as { id: string; due_date: string }[]
    for (const t of paid) {
      const o = due.find((x) => x.due_date.slice(0, 7) === t.date.slice(0, 7))
      if (o) await send(page, 'POST', '/api/v1/payment-matches', { transaction_id: t.id, occurrence_id: o.id, amount: { amount: '312.40', currency: 'EUR' } })
    }
    await page.reload()
    await expect(page.getByTestId('contract-payments').getByRole('listitem')).toHaveCount(3)
    await page.goto('/transactions/' + paid[paid.length - 1]!.id)
    await expect(page.getByTestId('contract-note')).toContainText('left to pay')
    await capture(page, 'transaction-contract', '/transactions/' + paid[paid.length - 1]!.id)
    await page.goto(`/commitments/${commitment}/contract`)
    await axe(page)
    await fits(page)
    const contract = page.url().replace(/^https?:\/\/[^/]+/, '')
    await capture(page, '3a-contract', contract)
    // Recurring costs read better with a few more of them, each in a category.
    const categories = (await (await page.request.get('/api/v1/categories?limit=50')).json()).items as { id: string; name: string }[]
    const category = (name: string) => categories.find((c) => c.name === name)!.id
    await send(page, 'PUT', `/api/v1/organisation/commitment/${commitment}/category`, { category_id: category('Car') })
    for (const [name, amount, schedule, start, group] of [
      ['Rent', '780.00', { version: 1, frequency: 'monthly', interval: 1, day: 1 }, `${month}-01`, 'Home'],
      ['Home internet', '34.60', { version: 1, frequency: 'monthly', interval: 1, day: 10 }, `${month}-10`, 'Utilities'],
      ['Car insurance', '462.00', { version: 1, frequency: 'annual', day: 2, month: 3 }, `${month}-01`, 'Car'],
    ] as const) {
      const made = await send(page, 'POST', '/api/v1/commitments', { name, kind: name === 'Rent' ? 'service' : 'subscription', amount: { amount, currency: 'EUR' }, schedule, start_date: start })
      await send(page, 'PUT', `/api/v1/organisation/commitment/${made.id}/category`, { category_id: category(group) })
    }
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
