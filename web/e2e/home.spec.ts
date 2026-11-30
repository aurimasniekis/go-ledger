import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectNoSideways, reflowSetUp, reflowThemes } from './reflow'
import { HOME_LEDGER_PORT, JOURNEY_PASSWORD, JOURNEY_USER, journeyDates } from './journey-data.mjs'

// Home at "/" (spec v2 5, slice S1a) against the real binary, seeded with the documentation's demo data (the seed of
// site/scripts/screenshots.mjs): one simulated bank, commitments overdue from last month, upcoming ones next month, a
// deferral plan, a recorded payment and a matching run. Its own server instance (playwright.config.ts, port 18105).
// What needs fixtures the demo seed cannot make (failures, a read-only role, null attention members, a 30-day-old bank
// date) is covered by the unit tests in src/features/home.
test.use({ baseURL: `http://127.0.0.1:${HOME_LEDGER_PORT}`, timezoneId: 'UTC' })
// One worker runs the file in order: the seed first.
test.describe.configure({ mode: 'default' })

const d = journeyDates()
const NNBSP = String.fromCharCode(0x202f)
/** The amount as Money shows it: the integer part grouped with narrow no-break spaces, then the code. */
const shown = (m: { amount: string; currency: string }) => {
  const [int, frac] = m.amount.split('.')
  return int!.replace(/\B(?=(\d{3})+$)/g, NNBSP) + (frac !== undefined ? '.' + frac : '') + NNBSP + m.currency
}

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  // Wait until every part holds its data: a skeleton is not the screen to measure.
  await expect(page.getByTestId('next-due-list').getByRole('listitem').first()).toBeVisible()
  await expect(page.getByTestId('balance-caveat')).toBeVisible()
  await page.waitForLoadState('networkidle')
}

// Sets the creation time of commitments in this server's database (the only journey database under its temporary directory).
function backdate(ids: string[], createdAt: string) {
  const dir = process.env.E2E_HOME_TMP!
  const dbs = readdirSync(dir).filter((n) => n.startsWith('ledger-journey-'))
  if (dbs.length !== 1) throw new Error('expected one journey database under ' + dir + ', found ' + dbs.length)
  const db = new DatabaseSync(join(dir, dbs[0]!, 'ledger.db'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const update = db.prepare('UPDATE commitments SET created_at = ? WHERE id = ?')
    for (const id of ids) if (update.run(createdAt, id).changes !== 1) throw new Error('commitment ' + id + ' not found')
  } finally {
    db.close()
  }
}

test('seed: connect the simulated bank, record the demo commitments, a plan and a payment, run matching', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/month')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/month/)
  await page.goto('/connections')
  await page.getByRole('button', { name: 'Connect a bank' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Connect a bank' })
  await dialog.getByLabel('Country of the bank').fill('FI')
  await page.keyboard.press('Enter')
  await dialog.getByLabel('Bank', { exact: true }).selectOption('Example Bank')
  await dialog.getByRole('button', { name: 'Continue to your bank' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Example Bank is connected' })).toBeVisible()
  await page.getByRole('button', { name: 'Fetch accounts now' }).click()
  await expect(page.getByText('Fetched 1 account(s).')).toBeVisible()
  const session = await (await page.request.get('/api/v1/auth/session')).json()
  const headers = { 'X-CSRF-Token': session.csrf_token }
  const make = async (data: object) => {
    const res = await page.request.post('/api/v1/commitments', { headers, data })
    expect(res.status(), await res.text()).toBe(201)
    return (await res.json()) as { id: string }
  }
  const sched = (day: number) => ({ version: 1, frequency: 'monthly', interval: 1, day })
  const next = (n: number) => d.nextMonth + '-' + String(n).padStart(2, '0')
  await make({ name: 'Rent', kind: 'service', amount: { amount: '800.00', currency: 'EUR' }, schedule: sched(2), start_date: d.day(1), end_date: d.day(28) })
  const hosting = await make({ name: 'Server hosting', kind: 'server', amount: { amount: '20.00', currency: 'EUR' }, schedule: sched(12), start_date: d.day(1), end_date: d.day(28) })
  const insurance = await make({ name: 'Insurance premium', kind: 'service', amount: { amount: '45.00', currency: 'EUR' }, schedule: sched(15), start_date: d.day(1), end_date: d.day(28) })
  const domain = await make({ name: 'Domain renewal', kind: 'domain', amount: { amount: '15.00', currency: 'EUR' }, schedule: sched(5), start_date: next(1), end_date: next(28) })
  await make({ name: 'Streaming service', kind: 'subscription', amount: { amount: '12.99', currency: 'EUR' }, schedule: sched(20), start_date: next(1), end_date: next(28) })
  await make({ name: 'Backup storage', kind: 'service', amount: { amount: '9.50', currency: 'EUR' }, schedule: sched(24), start_date: next(1), end_date: next(28) })
  // As in the screenshot seed: last month's hosting and insurance are entered as if recorded then, so they are overdue, not "Not recorded".
  backdate([hosting.id, insurance.id], d.day(1) + 'T08:00:00.000000000Z')
  const prev = await (await page.request.get('/api/v1/occurrences?month=' + d.prevMonth + '&limit=200')).json()
  const hostingOcc = prev.items.find((o: { commitment_id: string }) => o.commitment_id === hosting.id)
  const plan = await page.request.post('/api/v1/deferral-plans', {
    headers,
    data: { occurrence_id: hostingOcc.id, plan_type: 'personal', planned_date: next(9), reason: 'Waiting for the invoice correction' },
  })
  expect(plan.status()).toBe(201)
  const occ = await (await page.request.get('/api/v1/occurrences?month=' + d.nextMonth + '&limit=200')).json()
  const domainOcc = occ.items.find((o: { commitment_id: string }) => o.commitment_id === domain.id)
  const paid = await page.request.post('/api/v1/occurrences/' + domainOcc.id + '/manual-payments', {
    headers,
    data: { amount: { amount: '15.00', currency: 'EUR' }, paid_on: new Date().toISOString().slice(0, 10) },
  })
  expect(paid.status()).toBe(201)
  expect((await page.request.post('/api/v1/payment-matching/runs', { headers })).status()).toBe(200)
})

test('at 1440x900 the balance, its caveat, the attention strip, the first rows and the outlook caveat are above the fold', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signIn(page)
  const balance = page.getByRole('region', { name: /^Balance/ })
  const parts = {
    'Balance amount': balance.locator('[data-amount=visual]').first(),
    'Balance caveat': page.getByTestId('balance-caveat'),
    'attention strip': page.getByTestId('attention-strip'),
    'first Overdue row': page.getByTestId('overdue-list').getByRole('listitem').first(),
    'first Next due row': page.getByTestId('next-due-list').getByRole('listitem').first(),
    'outlook caveat': page.getByTestId('home-outlook-caveat').getByRole('paragraph').first(),
  }
  for (const [name, loc] of Object.entries(parts)) {
    const box = await loc.boundingBox()
    expect(box, name + ' is laid out').not.toBeNull()
    expect.soft(box!.y, name + ': top inside the viewport').toBeGreaterThanOrEqual(0)
    expect.soft(box!.y + box!.height, name + ': bottom inside the viewport').toBeLessThanOrEqual(900)
  }
})

test('the Balance is the outlook balance of each currency, with the caveat under it', async ({ page }) => {
  await signIn(page)
  const outlook = (await (await page.request.get('/api/v1/outlook')).json()) as { currencies: { currency: string; balance: { amount: string; currency: string } | null }[] }
  const withBalance = outlook.currencies.filter((c) => c.balance)
  expect(withBalance.length).toBeGreaterThan(0)
  const balance = page.getByRole('region', { name: /^Balance/ })
  const amounts = await balance.locator('[data-amount=visual]').allTextContents()
  for (const c of withBalance) expect(amounts).toContain(shown(c.balance!))
  await expect(balance.getByTestId('balance-caveat')).toHaveText('As each bank last reported · not money that is safe to spend')
  await expect(balance.getByTestId('balance-meta')).toContainText('bank date')
  await expect(balance.getByTestId('balance-counted')).toHaveText('Counts Day to day accounts')
  await expect(balance).not.toContainText('every account')
  // The overdue chip and the month card's Overdue figure are the same outlook figure.
  const overdueChip = page.getByTestId('attention-strip').getByRole('link', { name: /overdue · / })
  await expect(overdueChip).toContainText('2 overdue · 65.00 EUR')
  await expect(page.getByTestId('figure-overdue')).toContainText('65.00')
  // Last month's overdue occurrences have no row on Home (no plan brings them into this month): a line links to that month (F1).
  const prevName = new Date(d.prevMonth + '-01T00:00:00Z').toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const earlier = page.getByTestId('overdue-list').getByRole('link', { name: `2 overdue from ${prevName}, open in Monthly view` })
  await expect(earlier).toBeVisible()
  // A solid overdue row with the server's amount for that month, never a dashed (correction or suggestion) outline.
  await expect(earlier).toContainText('65.00')
  await expect(earlier).toHaveCSS('border-top-width', '0px')
})

test('records a payment from a Next due row in a sheet, then Undo brings the row back', async ({ page }) => {
  await signIn(page)
  const next = page.getByTestId('next-due-list')
  const row = next.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Streaming service', exact: true }) })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: /Actions for Streaming service/ }).click()
  await page.getByRole('menuitem', { name: 'Record payment' }).click()
  const sheet = page.getByRole('dialog', { name: 'Record a payment' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByTestId('panel-occurrence')).toContainText('Streaming service')
  await expect(sheet.getByLabel(/Amount paid/)).toBeFocused()
  await sheet.getByRole('button', { name: 'Save payment' }).click()
  // The sheet closes only after the server confirmed and Home refetched; the row is then paid and leaves Next due.
  await expect(sheet).toBeHidden()
  // Radix renders the toast and a copy for its live announcement: the visible one is the first.
  await expect(page.getByText('Payment recorded for Streaming service').first()).toBeVisible()
  await expect(row).toBeHidden()
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(row).toBeVisible()
})

test('Refresh refetches Home and says so in the live region', async ({ page }) => {
  await signIn(page)
  const refetched = page.waitForResponse((r) => r.url().includes('/api/v1/outlook') && r.ok())
  await page.getByRole('button', { name: 'Refresh' }).click()
  await refetched
  await expect(page.locator('[data-announcer=polite]')).toHaveText(/^Home refreshed/)
})

test('on a phone the parts follow the agreed order, and nothing scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await signIn(page)
  const order = [
    page.getByRole('region', { name: /^Balance/ }),
    page.getByTestId('attention-strip'),
    page.getByRole('region', { name: /commitments$/ }),
    page.getByRole('region', { name: /^Outlook/ }),
    page.getByRole('region', { name: 'Latest bank transactions' }),
  ]
  const tops: number[] = []
  for (const r of order) tops.push((await r.boundingBox())!.y)
  expect(tops).toEqual([...tops].sort((a, b) => a - b))
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll).toBeLessThanOrEqual(client)
})

for (const theme of reflowThemes) {
  test('Home does not scroll sideways at 320 px with 200% text, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await signIn(page)
    await expectNoSideways(page, '/')
  })
}
