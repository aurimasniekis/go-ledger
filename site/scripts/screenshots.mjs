// Regenerates the documentation screenshots (site/public/screenshots) from the real ledger binary.
//
// It reuses the offline end-to-end harness (web/e2e/journey-server.mjs): the real binary with its embedded UI, a throwaway
// database, and a simulated Enable Banking API on loopback. Every figure, name and identifier is invented; no real bank,
// credential or personal data is involved, and nothing leaves the machine.
//
// Usage (from the repository root, after `make build-full` and `cd web && pnpm exec playwright install chromium`):
//   node site/scripts/screenshots.mjs [path to the ledger binary]      or: make docs-screenshots
//
// Output: outlook-stretches-light.webp and -dark is one section of the outlook; <name>-hero-light.webp and -dark for the landscape crops (1440x900 at 2x, not clipped; from the top of the page, or from the frame element where a screen has one), <name>-light.webp and <name>-dark.webp for each desktop screen (1100 px wide at 2x, clipped to the content height), and month-mobile and sign-in-mobile in light and dark (390 px wide at 2x).
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
// Captured into a staging directory and swapped in only when every screen succeeded, so a failed run keeps the old images.
const final = join(root, 'site/public/screenshots')
const out = final + '.new'
const bin = resolve(process.argv[2] ?? join(root, 'bin/ledger'))
// Playwright and its browser come from web/ (the one toolchain the repository pins); sharp comes from site/.
const webRequire = createRequire(join(root, 'web/package.json'))
// @playwright/test is CommonJS: its exports arrive on the default of the namespace.
const playwright = await import(pathToFileURL(webRequire.resolve('@playwright/test')).href)
const { chromium, expect } = playwright.default ?? playwright
const { default: sharp } = await import('sharp')
const axeModule = await import(pathToFileURL(webRequire.resolve('@axe-core/playwright')).href)
const AxeBuilder = axeModule.default?.default ?? axeModule.default ?? axeModule.AxeBuilder
// The same WCAG tags the accessibility checks enforce (web/e2e/accessibility.spec.ts).
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']
const violations = []
const { JOURNEY_PASSWORD, JOURNEY_USER, journeyDates } = await import(pathToFileURL(join(root, 'web/e2e/journey-data.mjs')).href)
// The invented shops, categories, icons and logos of the browser tests.
const { CATEGORIES, GROUPS, LABELS, LOGOS, ROWS, SHOPS, iconify } = await import(pathToFileURL(join(root, 'web/e2e/readable-shops.mjs')).href)

// Its own ports, clear of every port playwright.config.ts uses (18080-18111). The management listener is the ledger port + 10.
const LEDGER_PORT = 18121
const BANK_PORT = 18122
const base = 'http://127.0.0.1:' + LEDGER_PORT
const d = journeyDates()

// The simulated bank dates its balance on the first day of the previous month, which the outlook would show as fresh but older than its payments:
// JOURNEY_BALANCE_DATE re-dates it a few days before the capture.
const balanceDate = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10)
// The journey server makes its throwaway database in the temporary directory; pointing that at a directory of this script's own tells
// seed() where the database is (it backdates two commitments, see there).
const scratch = mkdtempSync(join(tmpdir(), 'ledger-shots-'))
// The payments of the browser tests, moved so that the newest is today's, as the bank reports them. A title names no month: it would
// be the wrong one on another day.
const shift = Date.parse(new Date().toISOString().slice(0, 10)) - Date.parse(ROWS[0][1])
// The invented salary that pictures of expected income show: its first part came today, so that one stretch is named after a
// salary that arrived (Ledger makes no day before the income was recorded), and the rest comes in twelve days.
const daysFromToday = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
const SALARY = { name: 'Harbour College', total: '2600.00', first: '1400.00', arrived: daysFromToday(0), later: daysFromToday(12) }
const payments = ROWS.map(([key, date, shop, title, category, labels, amount, , , kind, branch, bank]) => ({
  key, shop, category, labels, kind, branch, bank, amount, title: title.replace(/, (November|December)$/, ''), date: new Date(Date.parse(date) + shift).toISOString().slice(0, 10),
}))
const bankFile = join(scratch, 'bank.json')
writeFileSync(bankFile, JSON.stringify([...payments.map((p) => {
  const party = { name: p.shop ? SHOPS[p.shop] : p.title }
  const credit = !p.amount.startsWith('-')
  return {
    entry_reference: 'shots-' + p.key, transaction_amount: { currency: 'EUR', amount: p.amount.replace('-', '') }, credit_debit_indicator: credit ? 'CRDT' : 'DBIT', status: 'BOOK',
    booking_date: p.date, value_date: p.date, ...(credit ? { debtor: party } : { creditor: party }), remittance_information: [p.bank],
  }
}), {
  entry_reference: 'shots-salary', transaction_amount: { currency: 'EUR', amount: SALARY.first }, credit_debit_indicator: 'CRDT', status: 'BOOK',
  booking_date: SALARY.arrived, value_date: SALARY.arrived, debtor: { name: SALARY.name }, remittance_information: ['SALARY ADVANCE'],
}]))
const server = spawn('node', [join(root, 'web/e2e/journey-server.mjs'), bin], {
  env: { ...process.env, TMPDIR: scratch, JOURNEY_LEDGER_PORT: String(LEDGER_PORT), JOURNEY_BANK_PORT: String(BANK_PORT), JOURNEY_BALANCE_DATE: balanceDate, JOURNEY_BANK_FILE: bankFile },
  stdio: 'inherit',
})
let stopping = false
const stop = () => {
  stopping = true
  server.kill('SIGTERM')
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
server.on('exit', (code) => {
  if (!stopping) {
    console.error('the journey server exited early with code', code)
    process.exit(1)
  }
})

async function waitFor(url) {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(url)).ok) return
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('timed out waiting for ' + url)
}

// Each screen names something only loaded data shows, so a skeleton or an error screen is never captured.
// main: the locator that must be visible; wait: 'networkidle' lets the queries settle first.
// The frame of the month crops starts at the status filter pills where the page is long enough to scroll there (the next month: the pills, then the overdue, upcoming and paid rows in view). The previous month is too short, so its frame shows the bottom of the page.
const monthFrame = (p) => p.getByTestId('status-filters')
const screens = [
  { name: 'sign-in', path: '/sign-in', signedOut: true, ready: (p) => p.getByRole('button', { name: 'Sign in' }) },
  // The month and the outlook look at the next month: its occurrences are upcoming whatever day the script runs, and one is paid (see seed()).
  // clipTo: the capture ends above this element (a clean boundary for the phone image).
  // frame: the landscape crop scrolls this element to 16 px below the top of the 1440x900 frame (the status pills, so the occurrence rows are in view). A page too short to scroll that far is scrolled to its end, so the crop shows its last 900 px; a page no taller than the frame is not scrolled and shows its top.
  // mobileFrom/mobileThrough: the phone image runs from the top of one element to the bottom of another, rows included.
  { name: 'month', path: '/month?month=' + d.nextMonth, ready: (p) => p.getByRole('main').getByText('Streaming service').first(), frame: monthFrame, mobileFrom: (p) => p.getByTestId('occurrence-row').first(), mobileThrough: (p) => p.getByTestId('occurrence-row').last() },
  { name: 'month-past', path: '/month?month=' + d.prevMonth, ready: (p) => p.getByRole('main').getByText('Rent').first(), frame: monthFrame },
  { name: 'outlook', path: '/outlook?through=' + d.nextMonth, ready: (p) => p.getByRole('main').getByTestId(/^account-/).first() },
  // section: only that part of the page is captured. The stretches from one salary to the next, under the outlook's totals.
  { name: 'outlook-stretches', path: '/outlook?through=' + d.nextMonth, ready: (p) => p.getByTestId('stretch').first(), section: (p) => p.getByTestId('stretches-EUR') },
  { name: 'matches', path: '/matches', ready: (p) => p.getByRole('article').filter({ hasText: 'Server hosting' }).first() },
  // All: the seed's current-month commitments (Rent, hosting, insurance) end on the 28th of the previous month, so Active would hide them.
  { name: 'commitments', path: '/commitments?show=all', ready: (p) => p.getByRole('main').getByRole('link', { name: 'Rent', exact: true }) },
  { name: 'income', path: '/commitments/income', ready: (p) => p.getByRole('main').getByRole('link', { name: SALARY.name }).first() },
  { name: 'income-new', path: '/commitments/income/new', ready: (p) => p.getByLabel('Name', { exact: true }), open: async (p) => { await fillSalary(p) } },
  { name: 'commitment-new', path: '/commitments/new', ready: (p) => p.getByLabel('Name', { exact: true }) },
  { name: 'accounts', path: '/accounts', ready: (p) => p.getByRole('main').getByTestId('account-row').first() },
  // open: the transactions crop selects a payment with a logo, a category and a label, so the DetailPanel beside the list is in the picture (ADR-0098).
  { name: 'transactions', path: '/transactions', ready: (p) => p.locator('tr[data-transaction-id]').first(), open: async (p) => { await p.locator('tr[data-transaction-id]').getByRole('link', { name: 'Fuel at Voltra' }).click(); await expect(p.getByTestId('transaction-panel')).toBeVisible(); await p.waitForLoadState('networkidle'); await p.evaluate(() => window.scrollTo(0, 0)) } },
  { name: 'connections', path: '/connections', ready: (p) => p.getByRole('article', { name: 'Example Bank' }) },
  { name: 'merchants', path: '/merchants', ready: (p) => p.getByRole('main').getByRole('heading').first() },
  { name: 'organisation', path: '/organisation', ready: (p) => p.getByRole('main').getByRole('heading').first() },
  { name: 'rates', path: '/settings/exchange-rates', ready: (p) => p.getByRole('main').getByRole('heading').first() },
  { name: 'settings', path: '/settings', ready: (p) => p.getByRole('navigation', { name: 'Settings pages' }).getByRole('group', { name: 'Money and banks' }).getByRole('link').first() },
  { name: 'suggestions', path: '/suggestions', ready: (p) => p.getByRole('heading', { level: 1, name: 'Suggestions' }) },
  { name: 'rules', path: '/admin/rules', ready: (p) => p.getByRole('main').getByRole('heading').first() },
  { name: 'security', path: '/account/security', ready: (p) => p.getByRole('main').getByRole('heading').first() },
]
// The form of a salary paid in parts, filled in and not saved.
async function fillSalary(p) {
  await p.getByLabel('Name', { exact: true }).fill('Juniper Labs')
  await p.getByRole('button', { name: 'In parts' }).or(p.getByRole('radio', { name: 'In parts' })).click()
  await p.getByLabel('Whole salary of a month').fill('3250.00')
  await p.getByRole('combobox', { name: 'Account' }).selectOption({ index: 1 })
  await p.getByLabel('Currency', { exact: true }).fill('EUR')
  await p.getByLabel('First time', { exact: true }).fill(daysFromToday(1))
  const one = p.getByRole('group', { name: 'Part 1', exact: true })
  await one.getByLabel('Day', { exact: true }).fill('15')
  await one.getByLabel('Percent', { exact: true }).fill('40')
  await p.getByRole('group', { name: 'The rest', exact: true }).getByLabel('Comes').selectOption('last_working_day')
  await expect(p.getByTestId('part-amount').first()).toContainText(/1\s300\.00/)
  await expect(p.getByTestId('part-amount').last()).toContainText(/1\s950\.00/)
  await p.waitForLoadState('networkidle')
  await p.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0) })
}

const desktop = { width: 1100, height: 800 }
const mobile = { width: 390, height: 844 }
// The landscape crops (name-hero): one 1440x900 viewport, the same 16:10 on every gallery. Without a frame element it starts at the top of the page.
const wide = { width: 1440, height: 900 }
// These screens appear on the site only as the landscape crop (the full-page capture of each would be unused).
const heroScreens = ['month', 'month-past', 'outlook', 'matches', 'commitments', 'transactions']
// Of these, only the month and the previous month are also captured full page (the monthly-view guide and the link target of each crop).
const heroOnly = heroScreens.filter((n) => !n.startsWith('month'))

// Seeds the same data the accessibility checks use: connect the simulated bank, fetch its account, record two
// commitments and run matching. The rent is confirmed automatically; the two identical hosting payments stay ambiguous.
async function seed(page) {
  await page.goto(base + '/month')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/month/)
  await page.goto(base + '/connections')
  await page.getByRole('button', { name: 'Connect a bank' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Connect a bank' })
  await dialog.getByLabel('Country of the bank').selectOption('FI')
  await dialog.getByRole('button', { name: 'Find banks' }).click()
  await dialog.getByRole('radio', { name: /^Example Bank/ }).check()
  await dialog.getByRole('button', { name: 'Continue to your bank' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Example Bank is connected' })).toBeVisible()
  await page.getByRole('button', { name: 'Fetch accounts' }).click()
  await expect(page.getByText('1 account was fetched.')).toBeVisible()
  const session = await (await page.request.get(base + '/api/v1/auth/session')).json()
  const headers = { 'X-CSRF-Token': session.csrf_token }
  const make = async (data) => {
    const res = await page.request.post(base + '/api/v1/commitments', { headers, data })
    if (res.status() !== 201) throw new Error('commitment not created: ' + res.status() + ' ' + (await res.text()))
    return res.json()
  }
  await make({ name: 'Rent', kind: 'service', amount: { amount: '800.00', currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 2 }, start_date: d.day(1), end_date: d.day(28) })
  const hosting = await make({ name: 'Server hosting', kind: 'server', amount: { amount: '20.00', currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 12 }, start_date: d.day(1), end_date: d.day(28) })
  const insurance = await make({ name: 'Insurance premium', kind: 'service', amount: { amount: '45.00', currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 15 }, start_date: d.day(1), end_date: d.day(28) })
  // Commitments for the next month, so the month and the outlook show upcoming amounts and one paid occurrence on any day.
  const next = d.nextMonth
  const nextDay = (n) => next + '-' + String(n).padStart(2, '0')
  const sched = (day) => ({ version: 1, frequency: 'monthly', interval: 1, day })
  const domainCommitment = await make({ name: 'Domain renewal', kind: 'domain', amount: { amount: '15.00', currency: 'EUR' }, schedule: sched(5), start_date: nextDay(1), end_date: nextDay(28) })
  await make({ name: 'Streaming service', kind: 'subscription', amount: { amount: '12.99', currency: 'EUR' }, schedule: sched(20), start_date: nextDay(1), end_date: nextDay(28) })
  await make({ name: 'Backup storage', kind: 'service', amount: { amount: '9.50', currency: 'EUR' }, schedule: sched(24), start_date: nextDay(1), end_date: nextDay(28) })
  // Overdue and deferred rows. An unpaid occurrence due before its commitment was created is "Not recorded" (ADR-0042), and a commitment
  // made now is created now, so the hosting and the insurance (both due last month) would show that. The record is therefore dated to
  // the start of last month directly in the throwaway database, as if they had been entered then. This is a screenshot-only edit of a
  // file nobody else uses; the product has no way to do it and gains none (ADR-0086).
  backdate([hosting.id, insurance.id], d.day(1) + 'T08:00:00.000000000Z')
  const prevOcc = await (await page.request.get(base + '/api/v1/occurrences?month=' + d.prevMonth + '&limit=200')).json()
  const hostingOcc = prevOcc.items.find((o) => o.commitment_id === hosting.id)
  if (!hostingOcc) throw new Error('the Server hosting occurrence was not found for ' + d.prevMonth)
  // The hosting stays unpaid: its planned date moves it into next month (it is still overdue), the insurance stays plainly overdue.
  const plan = await page.request.post(base + '/api/v1/deferral-plans', {
    headers,
    data: { occurrence_id: hostingOcc.id, plan_type: 'personal', planned_date: nextDay(9), reason: 'Waiting for the invoice correction' },
  })
  if (plan.status() !== 201) throw new Error('deferral not planned: ' + plan.status() + ' ' + (await plan.text()))
  const occ = await (await page.request.get(base + '/api/v1/occurrences?month=' + next + '&limit=200')).json()
  const domain = occ.items.find((o) => o.commitment_id === domainCommitment.id)
  if (!domain) throw new Error('the Domain renewal occurrence was not found for ' + next)
  const paid = await page.request.post(base + '/api/v1/occurrences/' + domain.id + '/manual-payments', {
    headers,
    data: { amount: { amount: '15.00', currency: 'EUR' }, paid_on: new Date().toISOString().slice(0, 10), note: 'Paid by card, recorded by hand' },
  })
  if (paid.status() !== 201) throw new Error('manual payment not recorded: ' + paid.status() + ' ' + (await paid.text()))
  const run = await page.request.post(base + '/api/v1/payment-matching/runs', { headers })
  if (run.status() !== 200) throw new Error('matching run failed: ' + run.status())
  await sort(page, headers)
  await expectIncome(page, headers, make, next)
}

// Records what is expected: a salary paid in two parts, whose first part Ledger links to the payment of the same day, and a
// pension-like second income. Two bills of the next month give the stretches between them something to pay.
async function expectIncome(page, headers, make, next) {
  const monthly = (day) => ({ version: 1, frequency: 'monthly', interval: 1, day })
  await make({ name: 'Flat rent', kind: 'service', amount: { amount: '780.00', currency: 'EUR' }, schedule: monthly(3), start_date: next + '-01' })
  await make({ name: 'Electricity', kind: 'service', amount: { amount: '84.30', currency: 'EUR' }, schedule: monthly(14), start_date: next + '-01' })
  const account = (await (await page.request.get(base + '/api/v1/bank-accounts')).json()).items[0].id
  const post = async (path, data) => {
    const res = await page.request.post(base + '/api/v1' + path, { headers, data })
    if (res.status() !== 201) throw new Error(path + ': ' + res.status() + ' ' + (await res.text()))
  }
  const onDayOf = (date) => ({ kind: 'day_of_month', every: 1, day: Number(date.slice(8)), weekend: 'same' })
  await post('/expected-income-splits', {
    name: SALARY.name, amount: { amount: SALARY.total, currency: 'EUR' }, amount_kind: 'exact', account_id: account, start_date: SALARY.arrived,
    parts: [{ share: 'amount', amount: { amount: SALARY.first, currency: 'EUR' }, schedule: onDayOf(SALARY.arrived) }, { share: 'rest', schedule: onDayOf(SALARY.later) }],
  })
  await post('/expected-incomes', {
    name: 'Evening classes', amount: { amount: '350.00', currency: 'EUR' }, amount_kind: 'about', account_id: account, start_date: daysFromToday(0),
    schedule: onDayOf(daysFromToday(23)), starts_stretch: false,
  })
  // Linking runs with payment matching.
  const run = await page.request.post(base + '/api/v1/payment-matching/runs', { headers })
  if (run.status() !== 200) throw new Error('matching run failed: ' + run.status())
  const days = await (await page.request.get(base + '/api/v1/expected-income-days?from=' + SALARY.arrived + '&to=' + daysFromToday(0))).json()
  if (!JSON.stringify(days).includes('"state":"arrived"')) throw new Error('the first part of the salary was not linked to its payment: ' + JSON.stringify(days))
}

// Names and sorts the payments as a person would, through the API. Only the logos go straight into the throwaway database: Ledger
// would ask logo.dev for them, and nothing here leaves the machine.
async function sort(page, headers) {
  const call = async (method, path, data) => {
    const res = await page.request.fetch(base + '/api/v1' + path, { method, headers, data })
    if (!res.ok()) throw new Error(method + ' ' + path + ': ' + res.status() + ' ' + (await res.text()))
    return res.status() === 204 ? undefined : res.json()
  }
  const ids = {}
  for (const [key, [name, icon, color, parent]] of Object.entries({ ...GROUPS, ...CATEGORIES })) ids[key] = (await call('POST', '/categories', { name, icon, color, ...(parent ? { parent_id: ids[parent] } : {}) })).id
  const labels = {}
  for (const [key, [name, icon, color]] of Object.entries(LABELS)) labels[key] = (await call('POST', '/labels', { name, icon, color })).id
  const shops = {}
  for (const [key, display_name] of Object.entries(SHOPS)) {
    const made = await call('POST', '/merchants', { display_name })
    const m = await page.request.patch(base + '/api/v1/merchants/' + made.id, { headers: { ...headers, 'If-Match': '"' + made.version + '"', 'Content-Type': 'application/merge-patch+json' }, data: JSON.stringify({ domain: key + '.example' }) })
    if (!m.ok()) throw new Error('website not set: ' + m.status() + ' ' + (await m.text()))
    shops[key] = made.id
    // What is mostly bought there.
    await call('PUT', '/organisation/merchant/' + made.id + '/category', { category_id: ids[payments.find((p) => p.shop === key).category] })
  }
  await storeLogos(shops)
  const { items } = await call('GET', '/transactions?limit=200')
  const at = (key) => {
    const p = payments.find((x) => x.key === key)
    const t = items.find((x) => x.description === p.bank)
    if (!t) throw new Error('payment ' + key + ' was not imported')
    return t.id
  }
  for (const p of payments) {
    const id = at(p.key)
    if (p.shop) await call('PUT', '/transactions/' + id + '/merchant/review', { decision: 'corrected', merchant_id: shops[p.shop] })
    if (!p.category) continue
    await call('PUT', '/transactions/' + id + '/details/title', { value: p.title })
    if (p.branch) await call('PUT', '/transactions/' + id + '/details/branch', { value: p.branch })
    await call('PUT', '/organisation/transaction/' + id + '/category', { category_id: ids[p.category] })
    for (const l of p.labels) await call('PUT', '/organisation/transaction/' + id + '/labels/' + labels[l])
  }
  await call('PUT', '/transactions/' + at('t08') + '/fee-of', { payment_id: at('t07') })
  for (const t of items) {
    const category = { 'Example Landlord': 'home', 'Hosting Provider Ltd': 'servers', 'Example Shop Ltd': 'groceries' }[t.counterparty]
    if (category) await call('PUT', '/organisation/transaction/' + t.id + '/category', { category_id: ids[category] })
  }
}

async function storeLogos(shops) {
  const db = openThrowaway()
  try {
    const put = db.prepare("INSERT INTO merchant_logos (merchant_id, status, domain, source, image, sha256, checked_at) VALUES (?, 'stored', ?, 'logo.dev', ?, ?, ?)")
    for (const [key, id] of Object.entries(shops)) {
      const image = await sharp(Buffer.from(LOGOS[key]), { density: 256 }).resize(128, 128).png().toBuffer()
      put.run(id, key + '.example', image, createHash('sha256').update(image).digest('hex'), new Date().toISOString().replace('Z', '000000Z'))
    }
  } finally {
    db.close()
  }
}

// Sets the creation time of the given commitments in the journey server's database (the only database under scratch).
function backdate(ids, createdAt) {
  const db = openThrowaway()
  try {
    const update = db.prepare('UPDATE commitments SET created_at = ? WHERE id = ?')
    for (const id of ids) if (update.run(createdAt, id).changes !== 1) throw new Error('commitment ' + id + ' not found')
  } finally {
    db.close()
  }
}

function openThrowaway() {
  const dbs = readdirSync(scratch).filter((n) => n.startsWith('ledger-journey-'))
  if (dbs.length !== 1) throw new Error('expected one journey database under the scratch directory, found ' + dbs.length)
  const db = new DatabaseSync(join(scratch, dbs[0], 'ledger.db'))
  db.exec('PRAGMA busy_timeout = 5000')
  return db
}

// A section's cards reach its edges: give the picture a margin in the page's own colour, taken from its first pixel.
async function margin(png) {
  const [r, g, b] = await sharp(png).raw().toBuffer()
  return sharp(png).extend({ top: 32, bottom: 32, left: 32, right: 32, background: { r, g, b } }).png().toBuffer()
}

async function optimise(png, file) {
  // Lossy WebP at this quality keeps UI text crisp and is roughly a tenth of the PNG size.
  await sharp(png).webp({ quality: 72, effort: 6 }).toFile(file)
}

// Chromium's --single-process mode (PLAYWRIGHT_SINGLE_PROCESS=1, which the shared build host sets, see web/e2e/fixtures.ts)
// dies when its first browser context closes, so every context gets a browser of its own.
// SM_CHROMIUM_ARGS (space-separated) adds flags for environments where Chromium's sandbox is unavailable; unset adds none.
const launch = () => chromium.launch({
  args: [...(process.env.PLAYWRIGHT_SINGLE_PROCESS === '1' ? ['--single-process'] : []), ...(process.env.SM_CHROMIUM_ARGS ?? '').split(' ').filter(Boolean)],
})

// viewportOnly: one viewport-sized frame from the top of the page (the landscape 16:10 crops), not the clipped full page.
async function capture(theme, viewport, suffix, list, viewportOnly = false) {
  const browser = await launch()
  // reducedMotion and a fixed locale and zone keep animations and date formatting identical between runs.
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC', deviceScaleFactor: 2 })
  await context.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
  const page = await context.newPage()
  // Icons are answered here: nothing is asked of Iconify.
  await page.route('https://api.iconify.design/**', (r) => r.fulfill({ json: iconify(r.request().url()), headers: { 'Access-Control-Allow-Origin': '*' } }))
  let signedIn = false
  for (const s of list) {
    if (!s.signedOut && !signedIn) {
      await page.goto(base + '/month')
      await page.getByLabel('Username').fill(JOURNEY_USER)
      await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page).toHaveURL(/\/month/)
      signedIn = true
    }
    if (s.signedOut && signedIn) {
      await context.clearCookies()
      signedIn = false
    }
    await page.goto(base + s.path)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await page.waitForLoadState('networkidle')
    await expect(s.ready(page), s.name + ' holds its data').toBeVisible()
    if (s.open) await s.open(page)
    await page.evaluate(() => document.fonts.ready)
    // Audit what is about to be published: a screenshot of a screen with an accessibility violation is not captured silently.
    const audit = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()
    for (const v of audit.violations) violations.push(s.name + suffix + ' (' + theme + '): ' + v.id + ' (' + v.impact + '): ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | '))
    // Clip to the content: the page's last element, or the top of s.clipTo (phone image of the month), so no blank margin is published.
    let bottom = await page.evaluate(() => Math.max(...[...document.querySelectorAll('main > *, main')].map((e) => e.getBoundingClientRect().bottom)) + scrollY)
    let top = 0
    if (s.mobileThrough && viewport.width < 600) {
      const from = await s.mobileFrom(page).boundingBox()
      const through = await s.mobileThrough(page).boundingBox()
      top = Math.max(0, Math.round(from.y - 16))
      bottom = through.y + through.height
      // The fixed tab bar stays at the first viewport's bottom in a full-page capture: hide it, or it lands over rows of the
      // clipped region. The phone image shows the rows only.
      await page.addStyleTag({ content: 'nav[aria-label="Main"].fixed { visibility: hidden !important; }' })
    }
    const height = Math.round(Math.min(Math.max(bottom + 24, 320), 2400)) - top
    if (viewportOnly && s.frame) {
      const y = (await s.frame(page).boundingBox()).y
      await page.evaluate((y) => window.scrollTo(0, y - 16), y)
      await page.waitForTimeout(150)
    }
    const png = s.section
      ? await s.section(page).screenshot({ type: 'png', animations: 'disabled', caret: 'hide' })
      : viewportOnly
      ? await page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' })
      : await page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide', fullPage: true, clip: { x: 0, y: top, width: viewport.width, height } })
    await optimise(s.section ? await margin(png) : png, join(out, s.name + suffix + '-' + theme + '.webp'))
    console.log('captured', s.name + suffix, theme)
  }
  await context.close()
  await browser.close().catch(() => {})
}

let code = 0
try {
  await waitFor(base + '/')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const seedBrowser = await launch()
  await seed(await (await seedBrowser.newContext({ viewport: desktop })).newPage())
  await seedBrowser.close().catch(() => {})
  for (const theme of ['light', 'dark']) {
    await capture(theme, desktop, '', screens.filter((s) => !heroOnly.includes(s.name)))
    await capture(theme, mobile, '-mobile', screens.filter((s) => s.name === 'month' || s.name === 'sign-in'))
    await capture(theme, wide, '-hero', screens.filter((s) => heroScreens.includes(s.name)), true)
  }
  if (violations.length) throw new Error('axe violations on the captured screens:\n  ' + violations.join('\n  '))
  rmSync(final, { recursive: true, force: true })
  renameSync(out, final)
  const files = readdirSync(final)
  const bytes = files.reduce((n, f) => n + statSync(join(final, f)).size, 0)
  console.log(files.length + ' images, ' + Math.round(bytes / 1024) + ' KiB in total')
} catch (e) {
  console.error(e)
  code = 1
} finally {
  rmSync(out, { recursive: true, force: true })
  // Let the journey server stop its ledger process and the simulated bank before this script ends, then remove its scratch directory.
  const exited = new Promise((resolve) => server.once('exit', resolve))
  stop()
  await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))])
  rmSync(scratch, { recursive: true, force: true })
}
process.exit(code)
