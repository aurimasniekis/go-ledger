import { boxesTogether } from './boxes'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectAmountsInside, expectAmountsWhole, expectChipOutlines, expectCommitmentNamesShown, expectControlsApart, expectControlsInside, expectNoAmountOverlap, expectOutlookTable, expectRowsInside, expectScrollBoxes, expectFittedInside, expectMoneyOrder, expectMoreSheetClear, expectNoSideways, expectNothingCut, expectRowMenuInReach, expectTextScales, reflowSetUp, reflowThemes } from './reflow'
import { expectWholeWords } from './settings-screens'
import { HOME_LEDGER_PORT, HOME_READER, JOURNEY_PASSWORD, JOURNEY_USER, journeyDates } from './journey-data.mjs'

// Home at "/" (spec v2 5, slices S1a and S1b) against the real binary, seeded with the documentation's demo data (the
// seed of site/scripts/screenshots.mjs): one simulated bank, commitments overdue from last month, upcoming ones next
// month, a deferral plan, a recorded payment and a matching run. The bank runs the "home" scenario of journey-server.mjs:
// six invented accounts (day-to-day, one without a bank type, savings, an emergency fund, a card, a GBP account) with
// this month's salary, spending, a pending payment and two transfers between the accounts. Its own server instance (playwright.config.ts, port 18105).
// What needs fixtures the demo seed cannot make (failures, null attention members, a 30-day-old bank
// date) is covered by the unit tests in src/features/home.
test.use({ baseURL: `http://127.0.0.1:${HOME_LEDGER_PORT}`, timezoneId: 'UTC' })
// One worker runs the file in order: the seed first.
test.describe.configure({ mode: 'default' })

// Read here, not from the run's start: the simulated bank dates this scenario when the seed first asks it, and Ledger's
// months are the real ones then.
const d = journeyDates(new Date())
const NNBSP = String.fromCharCode(0x202f)
const MINUS = String.fromCharCode(0x2212)
/** The amount as Money shows it: U+2212 for a negative, the integer part grouped with narrow no-break spaces, then the code. */
const shown = (m: { amount: string; currency: string }) => {
  const negative = m.amount.startsWith('-')
  const [int, frac] = m.amount.replace(/^-/, '').split('.')
  return (negative ? MINUS : '') + int!.replace(/\B(?=(\d{3})+$)/g, NNBSP) + (frac !== undefined ? '.' + frac : '') + NNBSP + m.currency
}

/** An amount inside a sentence (a note): grouped like shown(), with an ordinary space before the currency. */
const inText = (m: { amount: string; currency: string }) => shown(m).slice(0, -(m.currency.length + 1)) + ' ' + m.currency

/** The id of the imported account with this name (the simulated bank's account details). */
async function accountNamed(page: Page, name: string): Promise<string> {
  const items = (await (await page.request.get('/api/v1/bank-accounts?limit=50')).json()).items as { id: string; name?: string; details?: string }[]
  const a = items.find((i) => i.name === name || i.details === name)
  if (!a) throw new Error('no account named ' + name)
  return a.id
}

type M = { amount: string; currency: string }
interface OutlookBody {
  currencies: { currency: string; balance: M | null; by_purpose: { purpose: string; counts_toward_balance: boolean; owed: boolean; total: M }[] }[]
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
  await dialog.getByLabel('Country of the bank').selectOption('FI')
  await dialog.getByRole('button', { name: 'Find banks' }).click()
  await dialog.getByRole('radio', { name: /^Example Bank/ }).check()
  await dialog.getByRole('button', { name: 'Continue to your bank' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Example Bank is connected' })).toBeVisible()
  await page.getByRole('button', { name: 'Fetch accounts' }).click()
  await expect(page.getByText('6 accounts were fetched.')).toBeVisible()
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
  // S1b: the person sets the second savings account's purpose to Emergency fund, and marks the 250.00 transfer to savings
  // as an own transfer on both sides. The 100.00 transfer stays a possible pair.
  const emergency = await accountNamed(page, 'Emergency fund')
  expect((await page.request.put('/api/v1/bank-accounts/' + emergency + '/purpose', { headers, data: { purpose: 'emergency_fund' } })).status()).toBe(200)
  const txs = (await (await page.request.get('/api/v1/transactions?limit=100')).json()).items as { id: string; amount: { amount: string } }[]
  const transfer = txs.filter((t) => t.amount.amount === '250.00' || t.amount.amount === '-250.00')
  expect(transfer).toHaveLength(2)
  for (const t of transfer) expect((await page.request.put('/api/v1/transactions/' + t.id + '/transfer-mark', { headers, data: { mark: 'own_transfer' } })).status()).toBe(200)
})

test('at 1440x900 the balance, its caveat, the attention strip, the first rows and the outlook caveat are above the fold', async ({ page }) => {
  // The comparison span's wording depends on today's date ("1 Nov" on the 1st, "1–30 Oct" late in the month), and the
  // longest one wraps the tiles one line further. Pin /cash-flow's compare_to to the longest span (day 1 to day 30, or
  // the month's last day) of the month before the period, so this guard does not depend on the date it runs on. It holds
  // for the seed's notes only (ADR-0092, the fold limit): more pairs or stale accounts push the first rows down.
  await page.route('**/api/v1/cash-flow*', async (route) => {
    const res = await route.fetch()
    const body = (await res.json()) as { partial_month: boolean; period: { from: string }; compare_to: { from: string; to: string } }
    const y = Number(body.period.from.slice(0, 4))
    const m = Number(body.period.from.slice(5, 7)) // 1-based month of the period; the comparison is the month before it.
    const prev = new Date(Date.UTC(y, m - 2, 1))
    const last = new Date(Date.UTC(y, m - 1, 0)).getUTCDate()
    const ym = prev.toISOString().slice(0, 7)
    body.partial_month = true
    body.compare_to = { from: ym + '-01', to: ym + '-' + String(Math.min(30, last)).padStart(2, '0') }
    await route.fulfill({ response: res, json: body })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await signIn(page)
  await expect(page.getByTestId('flow-in-compare')).toContainText(/Same days last month \(1–(28|29|30) /)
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
  // W1 final wording (S1b): the caption from the counted purposes, the foot names what is left out.
  await expect(balance.getByText('day-to-day accounts')).toBeVisible()
  await expect(balance.getByTestId('balance-uncounted')).toHaveText('Savings, emergency fund and cards are not counted. See what counts')
  await expect(balance).not.toContainText('every account')
  // The overdue chip and the month card's Overdue figure are the same outlook figure.
  const overdueChip = page.getByTestId('attention-strip').getByRole('link', { name: /overdue/ })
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

test('Savings shows Savings and Emergency fund apart, and the card only as owed, as the server grouped them', async ({ page }) => {
  await signIn(page)
  const outlook = (await (await page.request.get('/api/v1/outlook')).json()) as OutlookBody
  const eur = outlook.currencies.find((c) => c.currency === 'EUR')!
  const group = (p: string) => eur.by_purpose.find((g) => g.purpose === p)!
  const savings = page.getByRole('region', { name: 'Savings', exact: true })
  await expect(savings.getByTestId('savings-savings').locator('[data-amount=visual]')).toHaveText(shown(group('savings').total))
  await expect(savings.getByTestId('savings-emergency_fund').locator('[data-amount=visual]')).toHaveText(shown(group('emergency_fund').total))
  // The card keeps the bank's sign (spec 10.3) and is never inside Balance.
  const card = group('credit_card')
  expect(card.owed).toBe(true)
  await expect(savings.getByTestId('owed-credit_card').locator('[data-amount=visual]')).toHaveText(shown(card.total))
  await expect(savings).toContainText('As your bank reports it')
  const balance = page.getByRole('region', { name: /^Balance/ })
  expect(await balance.locator('[data-amount=visual]').allTextContents()).not.toContain(shown(card.total))
  // Accounts by purpose: the day-to-day row counts in Balance and names the account whose bank gave no type.
  const day = page.getByTestId('purpose-day_to_day')
  await expect(day).toContainText('Counts in Balance')
  await expect(day).toContainText('bank gave no type')
  await expect(page.getByTestId('purpose-savings')).not.toContainText('Counts in Balance')
})

test('Money in and Money out are the cash-flow figures: marked transfers out, the possible one counted and linked, pending not counted', async ({ page }) => {
  await signIn(page)
  type Flow = { count: number; money_in: M; money_out: M }
  const cf = (await (await page.request.get('/api/v1/cash-flow')).json()) as {
    compare_to: { from: string; to: string }
    currencies: { currency: string; money_in: M; money_out: M; previous_money_in: M; previous_money_out: M; own_transfers_excluded: Flow; excluded: { pending: number }
      weekly: Flow[]; previous_weekly: Flow[]
      possible_own_transfers: Flow & { pairs: { out: { transaction_id: string }; in: { transaction_id: string } }[] }
      coverage: { history_starts_after_compare_start: number } }[]
  }
  const eur = cf.currencies.find((c) => c.currency === 'EUR')!
  const gbp = cf.currencies.find((c) => c.currency === 'GBP')!
  const moneyIn = page.getByRole('region', { name: /^Money in/ })
  const moneyOut = page.getByRole('region', { name: /^Money out/ })
  await expect(moneyIn.locator('[data-amount=visual]').first()).toHaveText(shown(eur.money_in))
  await expect(moneyOut.locator('[data-amount=visual]').first()).toHaveText(shown(eur.money_out))
  // The comparison is the server's figure for compare_to, labelled with what it is and that span ("Same days last month (1–18 Oct)").
  const from = Number(cf.compare_to.from.slice(8))
  const to = Number(cf.compare_to.to.slice(8))
  const mon = new Date(cf.compare_to.from + 'T00:00:00Z').toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })
  const span = (from === to ? 'Same day last month (' + from : 'Same days last month (' + from + '–' + to) + ' ' + mon + ')'
  await expect(moneyIn.getByTestId('flow-in-compare')).toContainText(span + ': ')
  // When some accounts' history starts after the comparison span, the comparison carries a caveat.
  if (eur.coverage.history_starts_after_compare_start > 0) {
    await expect(moneyOut.getByTestId('flow-out-incomplete')).toContainText('May be incomplete: ')
  } else {
    await expect(moneyOut.getByTestId('flow-out-incomplete')).toHaveCount(0)
  }
  await expect(moneyIn.getByTestId('flow-in-compare').locator('[data-amount=visual]')).toHaveText(shown(eur.previous_money_in))
  // Two currencies, two figures: GBP is its own line.
  await expect(moneyOut.getByTestId('flow-out-others').locator('[data-amount=visual]').first()).toHaveText(shown(gbp.money_out))
  // Weekly bars per currency from the server's weeks only (ADR-0094): one bar per week, and each week's amount as the
  // server sent it in the screen-reader table.
  for (const [tile, kind, field] of [[moneyIn, 'in', 'money_in'], [moneyOut, 'out', 'money_out']] as const) {
    for (const c of [eur, gbp]) {
      const weeks = tile.getByTestId('flow-' + kind + '-weeks-' + c.currency)
      // A currency with nothing in any week of either span draws no bars (its row says 0.00 for both); the table stays.
      const nothing = [...c.weekly, ...c.previous_weekly].every((w) => /^0(\.0*)?$/.test(w[field].amount))
      await expect(weeks.locator('[data-weeks=current] [data-bar]')).toHaveCount(nothing ? 0 : c.weekly.length)
      await expect(weeks.locator('[data-weeks=previous] [data-bar]')).toHaveCount(nothing ? 0 : c.previous_weekly.length)
      await expect(weeks.getByRole('table').locator('td [data-amount=visual]')).toHaveText([...c.weekly, ...c.previous_weekly].map((w) => shown(w[field])))
      if (nothing) continue
      // The sighted read-out: one tab stop per chart, focus shows the period's latest week, its dates and the server's amount.
      const chart = weeks.getByRole('group', { name: (kind === 'in' ? 'Money in' : 'Money out') + ' by week, ' + c.currency + ', bars' })
      await chart.focus()
      const last = c.weekly[c.weekly.length - 1]!
      await expect(chart.locator('[data-readout] [data-amount=visual]')).toHaveText(shown(last[field]))
      await expect(chart.locator('[data-readout]')).toBeVisible()
      await chart.blur()
    }
  }
  // The marked 250.00 pair is left out of both, and each tile says so with its own direction's amount; the 100.00 pair
  // still counts in both, and each tile links to its own side of it.
  expect(eur.own_transfers_excluded.count).toBe(2)
  await expect(moneyIn.getByTestId('flow-in-note-left-out')).toContainText('Own transfers left out: ' + inText(eur.own_transfers_excluded.money_in) + ' by you')
  await expect(moneyOut.getByTestId('flow-out-note-left-out')).toContainText('Own transfers left out: ' + inText(eur.own_transfers_excluded.money_out) + ' by you')
  expect(eur.possible_own_transfers.pairs).toHaveLength(1)
  const pair = eur.possible_own_transfers.pairs[0]!
  for (const [tile, kind, id, amount] of [[moneyIn, 'in', pair.in.transaction_id, eur.possible_own_transfers.money_in], [moneyOut, 'out', pair.out.transaction_id, eur.possible_own_transfers.money_out]] as const) {
    const possible = tile.getByTestId('flow-' + kind + '-note-possible')
    await expect(possible).toContainText('Still counted, may be own transfers: ' + inText(amount))
    await expect(possible.getByRole('link', { name: /^Check the .* transfer, / })).toHaveAttribute('href', '/transactions/' + id)
  }
  // The pending card payment is not counted.
  expect(eur.excluded.pending).toBe(1)
  // /cash-flow counts pending per currency, not per direction: both tiles say so without claiming a direction.
  // It names its currency (C-UI-S1B-2), and the notes that cover the whole tile sit apart from the GBP row.
  for (const t of [moneyIn, moneyOut]) {
    await expect(t.getByTestId(/^flow-(in|out)-note-booked$/)).toHaveText('1 pending EUR transaction not counted')
    await expect(t.getByTestId(/^flow-(in|out)-others$/).getByTestId(/^flow-(in|out)-note-/)).toHaveCount(0)
  }
})

test('a read-only person is told that bank connections cannot be read, never that there is no account', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Username').fill(HOME_READER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  for (const [path, heading] of [['/', 'Home'], ['/accounts', 'Accounts'], ['/outlook', 'Outlook']] as const) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible()
    await expect(page.getByRole('note').filter({ hasText: 'You cannot read bank connections.' })).toBeVisible()
    await page.waitForLoadState('networkidle')
    // The bank has six accounts: a sentence saying there is none would be wrong.
    await expect(page.getByRole('main')).not.toContainText(/No (account|card|counted account|bank)/)
  }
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
    page.getByRole('region', { name: 'Savings', exact: true }),
    page.getByTestId('attention-strip'),
    page.getByRole('region', { name: /commitments$/ }),
    page.getByRole('region', { name: /^Money in/ }),
    page.getByRole('region', { name: /^Money out/ }),
    page.getByRole('region', { name: /^Outlook/ }),
    page.getByRole('region', { name: 'Accounts by purpose' }),
    page.getByRole('region', { name: 'Latest bank transactions' }),
  ]
  const tops = (await boxesTogether(page, ...order)).map((b) => b.y)
  expect(tops).toEqual([...tops].sort((a, b) => a - b))
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll).toBeLessThanOrEqual(client)
})

for (const theme of reflowThemes) {
  test('Home does not scroll sideways at 320 px with 200% text, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await signIn(page)
    await expectNoSideways(page, '/')
    // No sideways scroll is not enough: a payee squeezed beside its amount would be clipped to nothing. Each latest
    // transaction's payee keeps a readable width.
    const payees = page.getByTestId('latest-transactions').locator('li a[href^="/transactions/"]')
    await expect(payees.first()).toBeVisible()
    for (const w of await payees.evaluateAll((as) => as.map((a) => a.getBoundingClientRect().width))) expect(w).toBeGreaterThan(48)
    // The outlook table may scroll inside its card here, but never without a sign: when it is wider than its box, the
    // box fades at the edge, says so in words and takes focus (no hidden cut).
    const scroller = page.getByTestId('home-outlook-scroll')
    const { sw, cw } = await scroller.evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth }))
    if (sw > cw + 1) {
      await expect(page.getByTestId('home-outlook-scroll-cue')).toBeVisible()
      await expect(scroller).toHaveAttribute('tabindex', '0')
      await expect(scroller).toHaveAttribute('data-overflow', 'more')
    } else {
      await expect(page.getByTestId('home-outlook-scroll-cue')).toHaveCount(0)
    }
  })
}

test.describe('row menu', () => {
  test.use({ hasTouch: true })
  test('every entry can be reached on a small screen with large text', async ({ page }) => {
    await reflowSetUp(page, 'light')
    await signIn(page)
    // An upcoming row: the seed has one on every day of the month, and it offers every entry.
    const trigger = page.getByTestId('next-due-list').getByRole('button', { name: /^Actions for / }).first()
    await expectRowMenuInReach(page, trigger, ['Record payment', 'Plan a later date', 'Open in Monthly view'], 'Home')
  })
})

// Last: it changes the seed. An account's purpose moves its balance out of Balance and into Savings once the server
// confirms, and back when the person's choice is removed.
test('setting an account to Savings moves its balance from Balance into Savings after the server confirms', async ({ page }) => {
  await signIn(page)
  const session = await (await page.request.get('/api/v1/auth/session')).json()
  const headers = { 'X-CSRF-Token': session.csrf_token }
  const read = async () => (await (await page.request.get('/api/v1/outlook')).json()) as OutlookBody
  const eurOf = (o: OutlookBody) => o.currencies.find((c) => c.currency === 'EUR')!
  const savingsOf = (o: OutlookBody) => eurOf(o).by_purpose.find((g) => g.purpose === 'savings')!.total
  const balance = page.getByRole('region', { name: /^Balance/ })
  const lead = balance.locator('[data-amount=visual]').first()
  const savingsRow = page.getByTestId('savings-savings').locator('[data-amount=visual]')
  const before = await read()
  await expect(lead).toHaveText(shown(eurOf(before).balance!))
  await expect(savingsRow).toHaveText(shown(savingsOf(before)))

  const bills = await accountNamed(page, 'Bills account')
  const set = await page.request.put('/api/v1/bank-accounts/' + bills + '/purpose', { headers, data: { purpose: 'savings' } })
  expect(set.status()).toBe(200)
  const after = await read()
  expect(eurOf(after).balance!.amount).not.toBe(eurOf(before).balance!.amount)
  expect(savingsOf(after).amount).not.toBe(savingsOf(before).amount)
  // Home shows the server's new figures after a refetch, never a figure worked out in the browser.
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(lead).toHaveText(shown(eurOf(after).balance!))
  await expect(savingsRow).toHaveText(shown(savingsOf(after)))
  await expect(page.getByTestId('savings-savings')).toContainText('2 accounts')

  // Back to the bank default (Bills has no bank type, so day-to-day): the figures return.
  const reset = await page.request.delete('/api/v1/bank-accounts/' + bills + '/purpose', { headers: { ...headers, 'If-Match': set.headers()['etag']! } })
  expect(reset.status()).toBe(200)
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(lead).toHaveText(shown(eurOf(before).balance!))
  await expect(savingsRow).toHaveText(shown(savingsOf(before)))
})

// S4 (spec v2 4.1, 4.2): Settings › Purposes switches change what Balance counts once the server confirms. Both tests
// change the seed and put it back through the UI, so they run last.
test('Settings › Purposes: turning Savings on changes Balance after the server confirms, and turning it off restores it', async ({ page }) => {
  await signIn(page)
  const read = async () => (await (await page.request.get('/api/v1/outlook')).json()) as OutlookBody & { balances: { counted_purposes: string[] } }
  const eurOf = (o: OutlookBody) => o.currencies.find((c) => c.currency === 'EUR')!
  const lead = page.getByRole('region', { name: /^Balance/ }).locator('[data-amount=visual]').first()
  const before = await read()
  await page.goto('/admin/settings/purposes')
  const sw = page.getByRole('switch', { name: 'Savings' })
  await expect(sw).toHaveAttribute('aria-checked', 'false')
  await sw.click()
  await expect(page.locator('[data-toast]').filter({ hasText: 'Savings now counts in Balance' })).toBeVisible()
  await expect(sw).toHaveAttribute('aria-checked', 'true')
  const after = await read()
  expect(after.balances.counted_purposes).toContain('savings')
  expect(eurOf(after).balance!.amount).not.toBe(eurOf(before).balance!.amount)
  // Home shows the server's new figure, never one worked out in the browser.
  await page.goto('/')
  await expect(lead).toHaveText(shown(eurOf(after).balance!))
  await page.goto('/admin/settings/purposes')
  await page.getByRole('switch', { name: 'Savings' }).click()
  await expect(page.getByRole('switch', { name: 'Savings' })).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByText('Saving…')).toHaveCount(0)
  expect(eurOf(await read()).balance!.amount).toBe(eurOf(before).balance!.amount)
})

test('the PurposeControl moves an account out of Balance after the server confirms, and Undo moves it back', async ({ page }) => {
  await signIn(page)
  const read = async () => (await (await page.request.get('/api/v1/outlook')).json()) as OutlookBody
  const eurOf = (o: OutlookBody) => o.currencies.find((c) => c.currency === 'EUR')!
  const before = await read()
  const bills = await accountNamed(page, 'Bills account')
  await page.goto('/accounts/' + bills)
  const control = page.getByTestId('purpose-control')
  await expect(control.getByRole('radio', { name: /^Day-to-day/ })).toBeChecked()
  await control.getByRole('radio', { name: /^Savings/ }).click()
  const toast = page.locator('[data-toast]').filter({ hasText: 'Purpose set to Savings' })
  await expect(toast).toBeVisible()
  await expect(page.getByTestId('purpose-set-by-you')).toContainText('You set Savings')
  const after = await read()
  expect(eurOf(after).balance!.amount).not.toBe(eurOf(before).balance!.amount)
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByTestId('purpose-set-by-you')).toHaveCount(0)
  await expect(control.getByRole('radio', { name: /^Day-to-day/ })).toBeChecked()
  expect(eurOf(await read()).balance!.amount).toBe(eurOf(before).balance!.amount)
})


// WCAG 1.4.4 on every Bento page, with the demo data: at 200% text, every piece of text in main (the h1, card titles,
// feed and table rows) measures twice its 100% size; nothing scrolls sideways at 320 and 390 px with 200% text; every
// fitted figure stays inside its parent at 320, 390 and 1440 px with 200% text; every amount stays inside its card (or
// inside the visible area of its scroll box, with the first figure of each row in view); no text is drawn over an amount
// (a chip, a header) or crossed by a border at any of those widths; a chip's outline never runs through its words; the
// Home outlook box scrolls only when a figure is out of view and lays out every row the same way; no two buttons are
// drawn over each other; commitment names keep room at 1440 px; the More sheet's rows stay clear.
// TYPE_SHOTS_DIR, when set, receives each page at 320x844 and 390x844 with 200% text and at 1440x900 at 100%, in both themes.
const bentoPages: [string, string][] = [
  ['/', 'home'],
  ['/month', 'month'],
  ['/outlook', 'outlook'],
  ['/accounts', 'accounts'],
  ['/transactions', 'transactions'],
  ['/matches', 'review'],
  ['/commitments', 'commitments'],
  ['/organisation', 'organisation'],
  ['/merchants', 'merchants'],
  ['/admin/rules', 'rules'],
]

/** The id of the bank transaction with this counterparty (the simulated bank's transactions). */
async function transactionNamed(page: Page, counterparty: string): Promise<string> {
  const items = (await (await page.request.get('/api/v1/transactions?limit=200')).json()).items as { id: string; counterparty?: string }[]
  const t = items.find((i) => i.counterparty === counterparty)
  if (!t) throw new Error('no transaction from ' + counterparty)
  return t.id
}

/** The Bento pages, one account's page (Accounts › account) and one transaction's page (Transactions › transaction). */
const withAccount = async (page: Page): Promise<[string, string][]> => [
  ...bentoPages,
  ['/accounts/' + (await accountNamed(page, 'Emergency fund')), 'account'],
  ['/transactions/' + (await transactionNamed(page, 'Example Rail')), 'transaction'],
]

async function settled(page: Page, path: string) {
  await page.goto(path)
  // The session check can take a few seconds on a loaded machine.
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('main').locator('[data-skeleton]')).toHaveCount(0)
}

const text200 = (page: Page) => page.addStyleTag({ content: 'html { font-size: 200% }' })

/** Collects a guard's failure instead of stopping, so one run names every page that breaks. */
type Check = (what: () => Promise<unknown>) => Promise<void>
function collector(failures: string[]): Check {
  return async (what) => {
    try {
      await what()
    } catch (e) {
      failures.push((e as Error).message.split('\n').filter((l) => l.trim()).slice(0, 12).join(' '))
    }
  }
}

/** The type-scale guards on one page: its text doubles; at 390 and 320 px with 200% text, then at 1440 px with 200% text, nothing runs out of its card or row, scrolls sideways or is drawn over an amount. */
async function guardPage(page: Page, path: string, name: string, check: Check) {
  await page.setViewportSize({ width: 390, height: 844 })
  await settled(page, path)
  await check(() => expectTextScales(page, name))
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await settled(page, path)
    await text200(page)
    await check(() => expectNoSideways(page, name + ' at ' + width + ' px'))
    await check(() => expectFittedInside(page, name + ' at ' + width + ' px'))
    await check(() => expectAmountsInside(page, name + ' at ' + width + ' px'))
    await check(() => expectScrollBoxes(page, name + ' at ' + width + ' px'))
    await check(() => expectNoAmountOverlap(page, name + ' at ' + width + ' px'))
    await check(() => expectControlsInside(page, name + ' at ' + width + ' px'))
    await check(() => expectControlsApart(page, name + ' at ' + width + ' px'))
    await check(() => expectChipOutlines(page, name + ' at ' + width + ' px'))
    await check(() => expectOutlookTable(page, name + ' at ' + width + ' px'))
    await check(() => expectMoneyOrder(page, name + ' at ' + width + ' px'))
    await check(() => expectRowsInside(page, name + ' at ' + width + ' px'))
    if (name === 'home') await check(() => expectMoreSheetClear(page, 'More sheet at ' + width + ' px'))
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await settled(page, path)
  await text200(page)
  await check(() => expectFittedInside(page, name + ' at 1440 px'))
  await check(() => expectAmountsInside(page, name + ' at 1440 px'))
  await check(() => expectScrollBoxes(page, name + ' at 1440 px'))
  await check(() => expectNoAmountOverlap(page, name + ' at 1440 px'))
  await check(() => expectControlsInside(page, name + ' at 1440 px'))
  await check(() => expectControlsApart(page, name + ' at 1440 px'))
  await check(() => expectChipOutlines(page, name + ' at 1440 px'))
  await check(() => expectOutlookTable(page, name + ' at 1440 px'))
  await check(() => expectCommitmentNamesShown(page, name + ' at 1440 px'))
  await check(() => expectMoneyOrder(page, name + ' at 1440 px'))
}

// One test for each page, so that each is short and a failure names its page.
test.describe('Bento type scale: text on every page doubles at 200%, and nothing scrolls sideways at 320 and 390 px', () => {
  for (const name of [...bentoPages.map(([, n]) => n), 'account', 'transaction']) {
    test(name, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await signIn(page)
      // Every guard runs before the test fails, so one run names everything that breaks.
      const failures: string[] = []
      const path = (await withAccount(page)).find(([, n]) => n === name)![0]
      await guardPage(page, path, name, collector(failures))
      expect(failures).toEqual([])
    })
  }
})

/** The outlook with a second line in KWD (three decimals), a copy of the euro one, and a converted total in EUR. */
function withConvertedTotal(o: { currencies: { currency: string; still_due: M; overdue: M }[]; converted?: unknown }) {
  const eur = o.currencies.find((l) => l.currency === 'EUR')!
  const kwd = JSON.parse(JSON.stringify(eur).replaceAll('"currency":"EUR"', '"currency":"KWD"').replace(/("amount":"-?\d+\.\d\d)"/g, '$15"'))
  const rate = { base: 'KWD', quote: 'EUR', value: '2.9', date: d.day(1), provider: 'frankfurter', source: 'ECB', retrieved_at: d.day(1) + 'T00:00:00Z' }
  const total = (amount: string) => ({ amount, currency: 'EUR' })
  return {
    ...o,
    currencies: [...o.currencies, kwd],
    converted: {
      currency: 'EUR', complete: true, still_due: eur.still_due, overdue: eur.overdue,
      balance: total('3893815.34'), balance_less_still_due: total('-3891234.56'), balance_account_count: 2, stale_balance_account_count: 0,
      included: [{ currency: 'EUR', rate: null, age_seconds: null, from_cache: false, refresh_failed: false }, { currency: 'KWD', rate, age_seconds: 0, from_cache: true, refresh_failed: false }],
      excluded: [],
    },
  }
}

// Amounts on the pages that show money, with the demo figures and with seven-digit ones (every amount of every API
// answer is lengthened: a million and more). The demo run is before the tests that add commitments, so that its figures
// are the demo's; the seven-digit run is after the partly paid and overdue rows, so that Month, Outlook and Commitments
// show those too. AMOUNT_PAGES, when set, names the pages to check (comma separated).
function amountsAreWhole(figures: 'demo' | 'seven-digit') {
  test('every amount is whole from 320 to 1440 px and 100 to 200% text, ' + figures + ' figures', async ({ page }) => {
    test.setTimeout(900_000)
    // What the demo lacks comes with the long figures: a second currency with three decimals (KWD), so a converted total,
    // and a transaction in it.
    let rail = ''
    if (figures === 'seven-digit')
      await page.route('**/api/v1/**', async (route) => {
        if (route.request().method() !== 'GET') return route.fallback()
        const res = await route.fetch()
        let body = (await res.text()).replace(/("amount":\s*"-?)([1-9]\d*)/g, '$11234$2')
        const { pathname } = new URL(route.request().url())
        if (res.ok() && pathname === '/api/v1/outlook') body = JSON.stringify(withConvertedTotal(JSON.parse(body)))
        if (res.ok() && pathname === '/api/v1/transactions/' + rail) body = JSON.stringify({ ...JSON.parse(body), amount: { amount: '-1234321.125', currency: 'KWD' } })
        await route.fulfill({ response: res, body })
      })
    await signIn(page)
    rail = await transactionNamed(page, 'Example Rail')
    const matched = ((await (await page.request.get('/api/v1/payment-matches?limit=50')).json()).items as { state: string; transaction_id?: string }[]).find((m) => m.state === 'suggested' && m.transaction_id)
    const paths: [string, string][] = [
      ['/transactions', 'transactions'],
      ['/transactions/' + rail, 'transaction'],
      ['/transactions/' + matched!.transaction_id, 'transaction-match'],
      ['/', 'home'],
      // The demo commitments start next month or ended with the last: this month has rows only once the overdue rows exist.
      ['/month?month=' + d.nextMonth, 'month'],
      // Not on the 1st, when the test that adds those rows is skipped.
      ...(figures === 'seven-digit' && new Date().getUTCDate() !== 1 ? [['/month', 'month'] as [string, string]] : []),
      ['/accounts', 'accounts'],
      ['/accounts/' + (await accountNamed(page, 'Emergency fund')), 'account'],
      ['/matches', 'matches'],
      ['/matches?view=confirmed', 'matches-confirmed'],
      ['/outlook', 'outlook'],
      ['/commitments', 'commitments'],
    ]
    const only = process.env.AMOUNT_PAGES?.split(',')
    for (const width of [320, 390, 768, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: width < 1024 ? 844 : 900 })
      for (const [path, name] of paths) {
        if (only && !only.includes(name)) continue
        await settled(page, path)
        for (const size of [100, 150, 200]) {
          await page.addStyleTag({ content: 'html { font-size: ' + size + '% }' })
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))))
          const label = name + ' at ' + width + ' px, ' + size + '%'
          if (process.env.SHOTS && figures === process.env.SHOTS_FIGURES && process.env.SHOTS_AT!.split(',').includes(width + '-' + size)) await page.screenshot({ path: process.env.SHOTS + '/' + name + '-' + width + '-' + size + '.png', fullPage: true })
          // A confirmed match's whole card too.
          if (name === 'matches-confirmed') {
            const details = page.getByRole('button', { name: 'Details' }).first()
            if ((await details.getAttribute('aria-expanded')) !== 'true') await details.click()
            await page.waitForLoadState('networkidle')
          }
          // Nor without the match, or the converted total.
          if (name === 'transaction-match') await expect(page.getByTestId('match-block').first(), label + ': the match').toBeVisible()
          if (figures === 'seven-digit' && (name === 'home' || name === 'accounts')) await expect(page.getByTestId('balance-converted'), label + ': the converted total').toBeVisible()
          if (figures === 'seven-digit' && name === 'outlook') await expect(page.getByText('Converted to EUR (secondary)'), label + ': the converted total').toBeVisible()
          // Not an empty state: these pages are checked with their rows.
          if (['month', 'outlook', 'commitments', 'matches'].includes(name)) await expect(page.getByRole('main').locator('[data-amount="visual"]').nth(1), label + ': rows are loaded').toBeAttached({ timeout: 15_000 })
          // Month rows at 1024 px with 200 % text squeeze their columns (a task of their own): an amount's box there is
          // narrower than its figure, and the code under it has no edge to share.
          const known = name === 'month' && width === 1024 && size === 200 ? /px off the edge of its figure/ : undefined
          const measured = await expectAmountsWhole(page, label, known)
          if (name === 'transactions') {
            expect(measured, label + ': amounts are measured').toBeGreaterThan(10)
            // A payee has room for a word at least; shortened, its row opens the whole name.
            const narrow = await page.evaluate(() => {
              const names = [...document.querySelectorAll('[data-transaction-id] [data-payee]')] as HTMLElement[]
              const em = parseFloat(getComputedStyle(document.documentElement).fontSize)
              return names.filter((n) => n.clientWidth < 4 * em && n.scrollWidth > n.clientWidth).map((n) => n.textContent + ' ' + n.clientWidth + 'px')
            })
            expect.soft(narrow, label + ': payees with no room').toEqual([])
          }
        }
      }
    }
  })
}
amountsAreWhole('demo')

test('captures of Transactions with 200% text at 1024 and 1280', async ({ page }) => {
  const dir = process.env.AMOUNT_SHOTS_DIR
  test.skip(!dir, 'AMOUNT_SHOTS_DIR is not set')
  await signIn(page)
  for (const theme of reflowThemes) {
    await page.evaluate((t) => localStorage.setItem('ledger.theme', t), theme)
    for (const width of [1024, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      for (const size of [100, 200]) {
        await settled(page, '/transactions')
        if (size === 200) await text200(page)
        const table = page.getByRole('table', { name: /Bank transactions/ })
        await table.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 16))
        await page.screenshot({ path: dir + '/' + ['transactions', width, size, theme].join('-') + '.png' })
        if (size === 100) await table.screenshot({ path: dir + '/' + ['table', width, size, theme].join('-') + '.png' })
        // Stacked or not, it stays a table to assistive technology.
        await expect(table.getByRole('row')).toHaveCount(15)
        await expect(table.getByRole('columnheader', { name: /Amount/ })).toBeVisible()
      }
    }
  }
})

test('Home overdue rows: a partly paid overdue commitment and an overdue one stay inside their rows at 320 and 390 px, 200% text; Month, Outlook and Commitments keep them inside their cards', async ({ page }) => {
  // Current-month commitments due on the 1st (already past on any day from the 2nd): one partly paid (1 200.00 of
  // 2 318.45 EUR, the widest amounts), so its chip reads "Partly paid, overdue". The demo seed has no such row; this test
  // adds them after the seed and the type-scale sweep, then runs the sweep's guards again on Month, Outlook and
  // Commitments, which show the same amounts. On the 1st itself the due date is today, not overdue, so the test is
  // skipped then.
  test.setTimeout(300_000)
  test.skip(new Date().getUTCDate() === 1, 'a commitment due on the 1st is due today, not overdue, on the 1st')
  await signIn(page)
  const session = await (await page.request.get('/api/v1/auth/session')).json()
  const headers = { 'X-CSRF-Token': session.csrf_token }
  const make = async (data: object) => {
    const res = await page.request.post('/api/v1/commitments', { headers, data })
    expect(res.status(), await res.text()).toBe(201)
    return (await res.json()) as { id: string }
  }
  const sched = { version: 1, frequency: 'monthly', interval: 1, day: 1 }
  const cur = d.currentMonth
  const car = await make({ name: 'Car loan', kind: 'service', amount: { amount: '2318.45', currency: 'EUR' }, schedule: sched, start_date: cur + '-01', end_date: cur + '-28' })
  const electricity = await make({ name: 'Electricity and heating', kind: 'service', amount: { amount: '96.00', currency: 'EUR' }, schedule: sched, start_date: cur + '-01', end_date: cur + '-28' })
  // Entered last month, so the current month's occurrence is not "Not recorded" (as the seed's overdue rows are).
  backdate([car.id, electricity.id], d.day(1) + 'T08:00:00.000000000Z')
  const occ = await (await page.request.get('/api/v1/occurrences?month=' + cur + '&limit=200')).json()
  const carOcc = occ.items.find((o: { commitment_id: string }) => o.commitment_id === car.id)
  const paid = await page.request.post('/api/v1/occurrences/' + carOcc.id + '/manual-payments', {
    headers,
    data: { amount: { amount: '1200.00', currency: 'EUR' }, paid_on: new Date().toISOString().slice(0, 10) },
  })
  expect(paid.status()).toBe(201)
  await page.goto('/')
  const list = page.getByTestId('overdue-list')
  await expect(list.getByRole('listitem').filter({ hasText: 'Car loan' })).toBeVisible()
  await expect(list.getByRole('listitem').filter({ hasText: 'Electricity and heating' })).toBeVisible()
  await expect(list.getByText('Partly paid, overdue')).toBeVisible()
  await page.waitForLoadState('networkidle')
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await text200(page)
    await page.waitForTimeout(300)
    await expectNoSideways(page, 'Home overdue rows at ' + width + ' px')
    await expectRowsInside(page, 'Home overdue rows at ' + width + ' px')
    await expectChipOutlines(page, 'Home overdue rows at ' + width + ' px')
    await expectMoneyOrder(page, 'Home overdue rows at ' + width + ' px')
    await page.reload()
    await page.waitForLoadState('networkidle')
  }
  // The same amounts on Month (the row's figure, "of" the total, the pill and Record payment), Outlook (the payment
  // recorded after the balance's date, in a sentence) and Commitments (the pill in the This month column).
  await page.setViewportSize({ width: 1440, height: 900 })
  await settled(page, '/month')
  // The overdue look (words, tone and triangle icon) on Month and on Commitments, as on Home (C-UI-ST-1).
  const monthPill = page.getByTestId('occurrence-row').filter({ hasText: 'Car loan' }).locator('[data-status="partially_paid"]')
  await expect(monthPill).toContainText('Partly paid, overdue')
  await expect(monthPill).toHaveClass(/text-status-overdue/)
  await expect(monthPill.locator('svg.lucide-triangle-alert')).toHaveCount(1)
  await settled(page, '/commitments')
  const commitmentsPill = page.getByTestId('commitments-table').getByRole('row').filter({ hasText: 'Car loan' }).locator('[data-status="partially_paid"]')
  await expect(commitmentsPill).toContainText('Partly paid, overdue')
  await expect(commitmentsPill).toHaveClass(/text-status-overdue/)
  await expect(commitmentsPill.locator('svg.lucide-triangle-alert')).toHaveCount(1)
  const failures: string[] = []
  const check = collector(failures)
  // The Outlook note about the payment recorded today must be on the page before its guards run, or they pass over nothing.
  await settled(page, '/outlook')
  await expect(page.getByTestId('outlook-after-EUR')).toContainText('payment')
  for (const [path, name] of [['/month', 'month'], ['/outlook', 'outlook'], ['/commitments', 'commitments']] as const) await guardPage(page, path, name + ' with a partly paid loan', check)
  expect(failures).toEqual([])
  // STATUS_SHOTS_DIR, when set, receives the overdue look (C-UI-ST-1) on Home and Month at 1440x900 and 390x844 in both
  // themes, then Month's Details sheet for the car loan with an unpaid override over its part payment, where the
  // "By the payments alone" pill keeps the overdue look (C-UI-ST-1a). The override is undone afterwards.
  const shots = process.env.STATUS_SHOTS_DIR
  if (shots) {
    const views = [[1440, 900], [390, 844]] as const
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      for (const [width, height] of views) {
        await page.setViewportSize({ width, height })
        for (const [path, name] of [['/', 'home'], ['/month', 'month']] as const) {
          await settled(page, path)
          await page.screenshot({ path: shots + '/status-pill-overdue-' + name + '-' + width + 'x' + height + '-100-' + theme + '.png', fullPage: true })
        }
      }
    }
    const carOccurrence = async () => {
      const list = await (await page.request.get('/api/v1/occurrences?month=' + cur + '&limit=200')).json()
      return list.items.find((o: { commitment_id: string }) => o.commitment_id === car.id) as { id: string; version: number }
    }
    const overrideHeaders = (version: number) => ({ 'X-CSRF-Token': session.csrf_token, 'If-Match': '"' + version + '"' })
    const before = await carOccurrence()
    const set = await page.request.put('/api/v1/occurrences/' + before.id + '/status-override', { headers: overrideHeaders(before.version), data: { status: 'unpaid', reason: 'Bank reversed the part payment' } })
    expect(set.status(), await set.text()).toBeLessThan(300)
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      for (const [width, height] of views) {
        await page.setViewportSize({ width, height })
        await settled(page, '/month')
        await page.getByRole('button', { name: /^Actions for Car loan/ }).click()
        await page.getByRole('menuitem', { name: 'Details' }).click()
        await expect(page.getByTestId('details-payments')).toContainText('By the payments alone: Partly paid, overdue')
        await page.screenshot({ path: shots + '/status-pill-overdue-month-details-override-' + width + 'x' + height + '-100-' + theme + '.png' })
        await page.keyboard.press('Escape')
      }
    }
    const after = await carOccurrence()
    const undo = await page.request.delete('/api/v1/occurrences/' + after.id + '/status-override', { headers: overrideHeaders(after.version) })
    expect(undo.status(), await undo.text()).toBeLessThan(300)
  }
})

// The three commitment figures as drawn: each amount's text (its client rects, not the box it sits in) and the Figure box
// around it. A figure's amounts never break inside a group of digits (amountGroups counts the lines of each group).
async function figureGeometry(page: Page) {
  return page.evaluate(() => {
    const rects = (el: Element) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return [...range.getClientRects()].filter((r) => r.width > 0)
    }
    return ['figure-paid', 'figure-upcoming', 'figure-overdue'].map((id) => {
      const root = document.querySelector('[data-testid="' + id + '"]')!
      const visual = root.querySelector('[data-amount="visual"]')
      if (!visual) return null
      const box = root.getBoundingClientRect()
      const list = root.closest('dl')!.getBoundingClientRect()
      const drawn = rects(visual)
      // The figure's width on one line: the break opportunities (wbr) are taken out while they are measured, then put back.
      const breaks = [...root.querySelectorAll('wbr')].map((w) => ({ w, parent: w.parentNode!, next: w.nextSibling }))
      breaks.forEach((b) => b.w.remove())
      // The figure without its currency code: the digits and the separator before the code (the code may wrap under them).
      const beforeCode = [...visual.children].slice(0, -1).flatMap((c) => rects(c))
      breaks.forEach((b) => b.parent.insertBefore(b.w, b.next))
      const digitsWidth = Math.max(...beforeCode.map((r) => r.right)) - Math.min(...beforeCode.map((r) => r.left))
      return {
        id,
        box: { left: box.left, right: box.right, bottom: box.bottom },
        list: { left: list.left, right: list.right, bottom: list.bottom, width: list.width },
        digitsWidth,
        drawn: {
          left: Math.min(...drawn.map((r) => r.left)),
          right: Math.max(...drawn.map((r) => r.right)),
          top: Math.min(...drawn.map((r) => r.top)),
          bottom: Math.max(...drawn.map((r) => r.bottom)),
        },
      }
    })
  })
}

/**
 * No line of the overdue chip holds only the "·" separator: at a narrow chip the separator goes and the amount takes its
 * own line (C-UI-FIG-1a), so a dot alone on a line never shows. Lines are the chip's visible characters grouped by their
 * vertical overlap.
 */
async function expectNoLoneDot(page: Page, label: string) {
  const lines = await page.getByTestId('attention-strip').getByRole('link', { name: /overdue/ }).evaluate((el) => {
    const range = document.createRange()
    const chars: { ch: string; top: number; bottom: number }[] = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      if (n.parentElement?.closest('.sr-only')) continue
      const text = n.textContent ?? ''
      for (let i = 0; i < text.length; i++) {
        if (/\s/.test(text[i]!)) continue
        range.setStart(n, i)
        range.setEnd(n, i + 1)
        const r = [...range.getClientRects()].find((x) => x.width > 0)
        if (r) chars.push({ ch: text[i]!, top: r.top, bottom: r.bottom })
      }
    }
    const rows: { top: number; bottom: number; text: string }[] = []
    for (const c of chars) {
      const row = rows.find((l) => Math.min(l.bottom, c.bottom) - Math.max(l.top, c.top) > 0.5 * Math.min(l.bottom - l.top, c.bottom - c.top))
      if (row) row.text += c.ch
      else rows.push({ top: c.top, bottom: c.bottom, text: c.ch })
    }
    return rows.map((r) => r.text)
  })
  expect(lines.length, label + ': the chip has text').toBeGreaterThan(0)
  expect(lines.filter((l) => /^·+$/.test(l)), label + ': no line of the chip is a lone "·"').toEqual([])
}

/** Each digit group (data-money-group) of the amounts inside root: its text, the number of lines it is drawn on, and its top. */
async function amountGroups(root: Locator) {
  return root.evaluate((el) => {
    const range = document.createRange()
    return [...el.querySelectorAll('[data-money-group]')].map((g) => {
      range.selectNodeContents(g)
      const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)))
      return { text: g.textContent ?? '', lines: tops.size, top: Math.min(...tops) }
    })
  })
}

/**
 * The figures stay in their boxes, and each pair is apart: side by side at least the 16 px column gap (gap-x-4), one above
 * the other at least the 12 px row gap (gap-y-3). A figure that does not fit its row moves to its own row.
 * Each amount ends inside its own figure box and inside the commitments list (the dl). Its digit groups share one line
 * whenever the digits fit the list on one line; a figure wider than the list may break after a group separator, the
 * last resort (decision C-UI-FIG-1), and then only the box and list checks apply.
 */
async function expectFiguresApart(page: Page, label: string) {
  // A figure without an amount (no payment this month, for instance) has nothing to measure: it is skipped.
  const figs = (await figureGeometry(page)).filter((f) => f !== null)
  for (const f of figs) {
    const what = label + ', ' + f.id
    expect(f.drawn.left, what + ': the amount starts inside its box').toBeGreaterThanOrEqual(f.box.left - 1)
    expect(f.drawn.right, what + ': the amount ends inside its box').toBeLessThanOrEqual(f.box.right + 1)
    expect(f.drawn.bottom, what + ': the amount ends inside its box').toBeLessThanOrEqual(f.box.bottom + 1)
    expect(f.drawn.left, what + ': the amount starts inside the list').toBeGreaterThanOrEqual(f.list.left - 1)
    expect(f.drawn.right, what + ': the amount ends inside the list').toBeLessThanOrEqual(f.list.right + 1)
    expect(f.drawn.bottom, what + ': the amount ends inside the list').toBeLessThanOrEqual(f.list.bottom + 1)
    const groups = await amountGroups(page.getByTestId(f.id))
    for (const g of groups) {
      expect(g.lines, what + ': ' + g.text + ' is drawn on one line').toBe(1)
    }
    if (f.digitsWidth <= f.list.width) {
      expect(new Set(groups.map((g) => g.top)).size, what + ': the digit groups share one line').toBe(1)
    }
  }
  for (let i = 0; i < figs.length; i++) {
    for (let j = i + 1; j < figs.length; j++) {
      const a = figs[i]!.drawn
      const b = figs[j]!.drawn
      const across = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 4
      const gap = across ? Math.max(b.left - a.right, a.left - b.right) : Math.max(b.top - a.bottom, a.top - b.bottom)
      expect(gap, label + ': ' + figs[i]!.id + ' and ' + figs[j]!.id + (across ? ', side by side' : ', one above the other')).toBeGreaterThanOrEqual(across ? 16 : 12)
    }
  }
}

amountsAreWhole('seven-digit')

test('Home figures keep a gap at 320 and 390 px, 100% and 200% text, and the overdue chip groups its amount', async ({ page }) => {
  // Paid, Upcoming and Overdue (the commitments card) are apart at every size: see expectFiguresApart.
  test.setTimeout(120_000)
  await signIn(page)
  for (const width of [390, 320]) {
    for (const size of [100, 200]) {
      await page.setViewportSize({ width, height: 844 })
      await page.reload()
      await page.waitForLoadState('networkidle')
      if (size === 200) await text200(page)
      await page.waitForTimeout(300)
      await expectFiguresApart(page, 'Home figures at ' + width + ' px, ' + size + '% text')
      await expectNoLoneDot(page, 'Home overdue chip at ' + width + ' px, ' + size + '% text')
      if (size === 200) await expectNoSideways(page, 'Home figures at ' + width + ' px, 200% text')
    }
  }
  // The overdue chip shows its amount through Money: grouped, never a four-digit integer run together.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.waitForLoadState('networkidle')
  // The chip's amount is the server's overdue Money for that currency, drawn with Money: grouped as shown() groups it.
  const attention = (await (await page.request.get('/api/v1/attention')).json()) as { overdue?: { count: number; amount: M }[] }
  const over = attention.overdue?.find((o) => o.count > 0)
  expect(over, 'the attention feed has an overdue entry').toBeDefined()
  const chip = page.getByTestId('attention-strip').getByRole('link', { name: /overdue/ })
  const visual = (await chip.locator('[data-amount="visual"]').textContent()) ?? ''
  expect(visual).toBe(shown(over!.amount))
})

const SHOTS = [
  [1440, 900, 100],
  [1440, 900, 200],
  [390, 844, 100],
  [390, 844, 200],
  [320, 844, 200],
] as const

/** Screenshots of the commitments card and the attention strip (and the whole page) into dir, named with prefix. */
async function captureFigures(page: Page, dir: string, prefix: string, theme: string, [width, height, size]: readonly [number, number, number]) {
  await page.setViewportSize({ width, height })
  await page.reload()
  await page.waitForLoadState('networkidle')
  if (size === 200) await text200(page)
  await page.waitForTimeout(300)
  const name = prefix + width + 'x' + height + '-' + size + '-' + theme
  await page.screenshot({ path: dir + '/' + name + '.png', fullPage: true })
  await page.getByTestId('figure-paid').locator('xpath=ancestor::section[1]').screenshot({ path: dir + '/' + name + '-commitments.png' })
  await page.getByTestId('attention-strip').screenshot({ path: dir + '/' + name + '-attention.png' })
}

test('Home figures: captures of the commitments card and the attention strip', async ({ page }) => {
  const dir = process.env.FIGURE_SHOTS_DIR
  test.skip(!dir, 'FIGURE_SHOTS_DIR is not set')
  test.setTimeout(240_000)
  await signIn(page)
  for (const theme of reflowThemes) {
    await page.evaluate((t) => localStorage.setItem('ledger.theme', t), theme)
    for (const shot of SHOTS) await captureFigures(page, dir!, 'home-figures-', theme, shot)
  }
})

function lastDayOf(month: string) {
  return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()
}

// Large commitments for the figure test: 123 456.78 paid this month, 234 567.89 not yet due (it falls on the last day of
// this month) and 1 234 567.89 overdue (it fell on the 1st). They add to the seed's, so each figure has six digits or more.
// The overdue amount has seven: a figure wider than its card at 320 px and 200 % text, where only the last-resort break
// after a group separator (decision C-UI-FIG-1) lets it fit, so that test fails without the break.
async function addSixDigitFigures(page: Page) {
  const session = await (await page.request.get('/api/v1/auth/session')).json()
  const headers = { 'X-CSRF-Token': session.csrf_token }
  const cur = d.currentMonth
  const make = async (name: string, amount: string, day: number, date: string) => {
    const res = await page.request.post('/api/v1/commitments', {
      headers,
      data: { name, kind: 'service', amount: { amount, currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day }, start_date: date, end_date: date },
    })
    expect(res.status(), await res.text()).toBe(201)
    return ((await res.json()) as { id: string }).id
  }
  const last = cur + '-' + String(lastDayOf(cur)).padStart(2, '0')
  const paidId = await make('Six-digit paid', '123456.78', 1, cur + '-01')
  await make('Six-digit upcoming', '234567.89', lastDayOf(cur), last)
  const overdueId = await make('Seven-digit overdue', '1234567.89', 1, cur + '-01')
  backdate([paidId, overdueId], d.day(1) + 'T08:00:00.000000000Z')
  const occ = (await (await page.request.get('/api/v1/occurrences?month=' + cur + '&limit=200')).json()) as { items: { id: string; commitment_id: string }[] }
  const paidOcc = occ.items.find((o) => o.commitment_id === paidId)!
  const paid = await page.request.post('/api/v1/occurrences/' + paidOcc.id + '/manual-payments', {
    headers,
    data: { amount: { amount: '123456.78', currency: 'EUR' }, paid_on: new Date().toISOString().slice(0, 10) },
  })
  expect(paid.status()).toBe(201)
  await page.goto('/')
}

test('Home figures with six- and seven-digit amounts keep a gap and stay in their boxes at 320 and 390 px, in both themes', async ({ page }) => {
  test.setTimeout(240_000)
  const today = new Date().getUTCDate()
  test.skip(today === 1 || today === lastDayOf(d.currentMonth), 'on the 1st the overdue large commitment is due today; on the last day the upcoming one is')
  const dir = process.env.FIGURE_SHOTS_DIR
  await signIn(page)
  await addSixDigitFigures(page)
  for (const theme of reflowThemes) {
    await page.evaluate((t) => localStorage.setItem('ledger.theme', t), theme)
    for (const [width, size] of [[390, 100], [390, 200], [320, 100], [320, 200]] as const) {
      await page.setViewportSize({ width, height: 844 })
      await page.reload()
      await page.waitForLoadState('networkidle')
      if (size === 200) await text200(page)
      await page.waitForTimeout(300)
      const label = 'Home, large figures, ' + width + ' px, ' + size + '% text, ' + theme
      for (const id of ['figure-paid', 'figure-upcoming', 'figure-overdue']) {
        const amount = (await page.getByTestId(id).locator('[data-amount="visual"]').textContent()) ?? ''
        expect(amount, label + ': ' + id + ' has six digits before the point').toMatch(/\d{3}\u202f\d{3}\.\d{2}/)
      }
      await expectFiguresApart(page, label)
      await expectNoLoneDot(page, label + ', overdue chip')
      const chip = await amountGroups(page.getByTestId('attention-strip').getByRole('link', { name: /overdue/ }))
      expect(chip.length, label + ': the overdue chip shows its amount').toBeGreaterThan(0)
      for (const g of chip) expect(g.lines, label + ': chip amount ' + g.text + ' is drawn on one line').toBe(1)
      // The chip's digit groups share one line: a break between groups would split the number (only the code may wrap).
      expect(new Set(chip.map((g) => g.top)).size, label + ': the overdue chip amount is not split between its digit groups').toBe(1)
      if (size === 200) await expectNoSideways(page, label)
    }
    if (dir) for (const shot of SHOTS) await captureFigures(page, dir, 'home-figures-large-', theme, shot)
  }
})

test('Bento type scale: captures of every page', async ({ page }) => {
  const dir = process.env.TYPE_SHOTS_DIR
  test.skip(!dir, 'TYPE_SHOTS_DIR is not set')
  test.setTimeout(360_000)
  await signIn(page)
  for (const theme of reflowThemes) {
    await page.evaluate((t) => localStorage.setItem('ledger.theme', t), theme)
    for (const [path, name] of await withAccount(page)) {
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 })
        await settled(page, path)
        await text200(page)
        await page.screenshot({ path: dir + '/' + name + '-' + width + '-200-' + theme + '.png', fullPage: true })
      }
      await page.setViewportSize({ width: 390, height: 844 })
      await settled(page, path)
      await page.screenshot({ path: dir + '/' + name + '-390-100-' + theme + '.png', fullPage: true })
      await page.setViewportSize({ width: 1440, height: 900 })
      await settled(page, path)
      await page.screenshot({ path: dir + '/' + name + '-1440-100-' + theme + '.png', fullPage: true })
      await text200(page)
      await page.screenshot({ path: dir + '/' + name + '-1440-200-' + theme + '.png', fullPage: true })
    }
  }
})

// LABEL_SHOTS_DIR, when set, receives each page at each size in both themes.
test('no label of Ledger’s own is cut on Home, Accounts and Outlook, at 100% and 200% text', async ({ page }) => {
  test.setTimeout(240_000)
  const dir = process.env.LABEL_SHOTS_DIR
  await signIn(page)
  const failures: string[] = []
  const check = collector(failures)
  for (const theme of dir ? reflowThemes : (['light'] as const)) {
    await page.evaluate((t) => localStorage.setItem('ledger.theme', t), theme)
    for (const [path, name] of [['/', 'home'], ['/accounts', 'accounts'], ['/outlook', 'outlook']] as const)
      for (const width of [320, 390, 1024, 1440])
        for (const size of [100, 200]) {
          await page.setViewportSize({ width, height: width < 1024 ? 844 : 900 })
          await settled(page, path)
          if (size === 200) await text200(page)
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))))
          const label = name + ' at ' + width + ' px, ' + size + '%'
          // The payee of a transaction is the bank's text.
          await check(() => expectNothingCut(page, label, '[data-testid="latest-transactions"] a'))
          await check(() => expectWholeWords(page, label))
          await check(() => expectChipOutlines(page, label))
          if (dir) await page.screenshot({ path: dir + '/' + [name, width, size, theme].join('-') + '.png', fullPage: true })
        }
  }
  expect(failures).toEqual([])
})

test('Home at 1440 with 200% text: Savings and December figures are no smaller than the Accounts rows', async ({ page }) => {
  // Decision C-UI-TS-3: the stat cap comes from the hero and the primary tile figures, so a secondary-currency well
  // (Balance's further currency) does not pull Savings and the December figures below the Accounts rows.
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await signIn(page)
  await text200(page)
  const stats = await page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))
    return [...document.querySelectorAll('main [data-money="stat"]')]
      .filter((e) => e.getClientRects().length > 0)
      .map((e) => ({ px: parseFloat(getComputedStyle(e).fontSize), text: (e.querySelector('[data-amount="visual"]')?.textContent ?? '').trim() }))
  })
  expect(stats.length, 'Savings and December stat figures on Home').toBeGreaterThan(0)
  await page.goto('/accounts')
  await page.waitForLoadState('networkidle')
  await text200(page)
  const rows = await page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))
    return [...document.querySelectorAll('main [data-amount="visual"]')]
      .filter((e) => e.getClientRects().length > 0 && !e.closest('[data-money]'))
      .map((e) => ({ px: parseFloat(getComputedStyle(e.parentElement!).fontSize), text: (e.textContent ?? '').trim() }))
  })
  expect(rows.length, 'Accounts rows at 200% text').toBeGreaterThan(0)
  const rowPx = Math.min(...rows.map((r) => r.px))
  const small = stats.filter((s) => s.px < rowPx - 0.01).map((s) => s.text + ' at ' + s.px + 'px')
  expect(small, 'Home stat figures smaller than the Accounts rows at ' + rowPx + 'px').toEqual([])
})

// Sideways scrolling with 200% text between the phone and the widest desktop (not browser zoom, which narrows the viewport):
// the rail and the desktop layouts are on screen there, while every rem-sized column is twice as wide. A table wider than
// its card scrolls inside the card, is a named region that takes focus, and says so. WIDTH_SHOTS_DIR, when set, receives
// the Outlook and Commitments at 1024 with 100% and 200% text, in both themes.
test('no main page scrolls sideways at 768, 1024 and 1280 px with 200% text; a wide table scrolls inside its card', async ({ page }) => {
  test.setTimeout(420_000)
  const dir = process.env.WIDTH_SHOTS_DIR
  await signIn(page)
  const failures: string[] = []
  const check = collector(failures)
  const pages: [string, string][] = [
    ...(await withAccount(page)),
    ['/connections', 'connections'],
    ['/suggestions', 'suggestions'],
    ['/suggestions?tab=alerts', 'alerts'],
    ['/admin/settings', 'settings'],
    ['/admin/settings/purposes', 'purposes'],
    ['/admin/bank-applications', 'bank-applications'],
    ['/rates', 'rates'],
    ['/settings/decisions', 'decision-settings'],
    ['/admin/users', 'users'],
    ['/admin/roles', 'roles'],
    ['/admin/tokens', 'all-tokens'],
    ['/account/security', 'security'],
    ['/account/sessions', 'sessions'],
    ['/account/tokens', 'tokens'],
  ]
  for (const width of [768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [path, name] of pages) {
      await settled(page, path)
      await text200(page)
      await check(() => expectNoSideways(page, name + ' at ' + width + ' px'))
    }
  }
  await page.setViewportSize({ width: 1024, height: 900 })
  for (const [path, name, region] of [
    ['/outlook', 'outlook', 'Accounts counted, scrolls sideways'],
    ['/commitments', 'commitments', 'Commitments, scrolls sideways'],
  ] as const) {
    await settled(page, path)
    await text200(page)
    const box = page.getByRole('region', { name: region })
    await check(async () => {
      await box.focus({ timeout: 5_000 })
      await expect(box, name).toBeFocused()
      // The last column can be brought into view.
      await box.evaluate((el) => el.scrollTo(el.scrollWidth, 0))
      await expect(box, name + ': at the end').not.toHaveAttribute('data-overflow', 'more')
      const [cell, frame] = [await box.locator('tbody tr').first().locator('td').last().boundingBox(), await box.boundingBox()]
      expect(cell!.x + cell!.width, name + ': the last column').toBeLessThanOrEqual(frame!.x + frame!.width + 1)
    })
  }
  if (dir)
    for (const theme of reflowThemes) {
      await page.evaluate((t) => localStorage.setItem('ledger.theme', t), theme)
      for (const [path, name] of [['/outlook', 'outlook'], ['/commitments', 'commitments']] as const)
        for (const size of [100, 200]) {
          await settled(page, path)
          if (size === 200) await text200(page)
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))))
          await page.screenshot({ path: dir + '/' + [name, 1024, size, theme].join('-') + '.png', fullPage: true })
        }
    }
  expect(failures).toEqual([])
})
