import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { JOURNEY_PASSWORD, JOURNEY_USER, journeyDates } from './journey-data.mjs'
import { expectAmountsWhole, expectControlsApart, expectNoSideways, reflowSetUp, reflowThemes } from './reflow'

// Ghost mode (decision C-UI-GHOST-1) against the real binary with the invented "home" bank: every page, the Sheets and
// dialogs for paying, matching, planning and editing, and the palette are opened with it on, and none of the amounts the
// server sent is in the page: not as text, not in an attribute, not in a field without the focus. The amounts are read
// from the server's own answers, so a new screen or a new figure is covered without a change here.
// Its own server instance: ledger 18191, bank 18192, management 18201. GHOST_SHOTS_DIR receives captures.
const port = 18191
test.use({ baseURL: `http://127.0.0.1:${port}`, timezoneId: 'UTC' })
// One worker, in order: the seed first.
test.describe.configure({ mode: 'default' })

let server: ChildProcess
const scratch = mkdtempSync(join(tmpdir(), 'ledger-ghost-e2e-'))
let d: ReturnType<typeof journeyDates>
const HINT = '4821'

const database = (run: (db: DatabaseSync) => void) => {
  const db = new DatabaseSync(join(scratch, readdirSync(scratch).find((n) => n.startsWith('ledger-journey-'))!, 'ledger.db'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    run(db)
  } finally {
    db.close()
  }
}

async function signIn(page: Page) {
  await page.goto('/sign-in')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  server = spawn('node', ['e2e/journey-server.mjs', process.env.E2E_LEDGER_BIN ?? '../bin/ledger'], {
    env: { ...process.env, TMPDIR: scratch, JOURNEY_LEDGER_PORT: String(port), JOURNEY_BANK_PORT: String(port + 1), JOURNEY_SCENARIO: 'home', JOURNEY_BALANCE_DATE: process.env.E2E_HOME_BALANCE_DATE ?? '' },
    stdio: 'inherit',
  })
  const base = `http://127.0.0.1:${port}`
  await expect.poll(async () => (await fetch(base).catch(() => null))?.status, { timeout: 30_000 }).toBe(200)
  d = journeyDates(new Date())
  const page = await browser.newPage({ baseURL: base })
  await signIn(page)
  await page.goto('/connections')
  await page.getByRole('button', { name: 'Connect a bank' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Connect a bank' })
  await dialog.getByLabel('Country of the bank').selectOption('FI')
  await dialog.getByRole('button', { name: 'Find banks' }).click()
  await dialog.getByRole('radio', { name: /^Example Bank/ }).check()
  await dialog.getByRole('button', { name: 'Continue to your bank' }).click()
  await page.getByRole('button', { name: 'Fetch accounts' }).click()
  await expect(page.getByText('6 accounts were fetched.')).toBeVisible()
  const headers = { 'X-CSRF-Token': (await (await page.request.get('/api/v1/auth/session')).json()).csrf_token as string }
  const post = async (path: string, data?: object) => {
    const res = await page.request.post('/api/v1' + path, { headers, data })
    expect([200, 201], path + ': ' + (await res.text())).toContain(res.status())
    return res.json()
  }
  const make = (name: string, kind: string, amount: string, day: number, month: string, more: object = {}) =>
    post('/commitments', { name, kind, amount: { amount, currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day }, start_date: month + '-01', end_date: month + '-28', ...more }) as Promise<{ id: string }>
  await make('Rent', 'service', '800.00', 2, d.prevMonth)
  const hosting = await make('Server hosting', 'server', '20.00', 12, d.prevMonth)
  const insurance = await make('Insurance premium', 'service', '1045.00', 15, d.prevMonth)
  const domain = await make('Domain renewal', 'domain', '15.00', 5, d.nextMonth)
  await make('Streaming service', 'subscription', '12.99', 20, d.nextMonth, { match_tolerance: { amount: '1.37', currency: 'EUR' } })
  await make('Backup storage', 'service', '9.50', 24, d.nextMonth)
  database((db) => {
    // As in the documentation's seed: last month's are entered as if recorded then, so they are overdue.
    for (const id of [hosting.id, insurance.id]) db.prepare('UPDATE commitments SET created_at = ? WHERE id = ?').run(d.day(1) + 'T08:00:00.000000000Z', id)
    // A balance history to draw, and an account number whose last digits are nothing else's.
    const snap = db.prepare("SELECT s.* FROM bank_balance_snapshots s WHERE s.amount = '1250.40'").get() as Record<string, string>
    const add = db.prepare('INSERT INTO bank_balance_snapshots (id, account_id, balance_type, provider_type, amount, currency, reference_date, obtained_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    for (const [n, amount] of ['2210.15', '1987.60', '-310.25', '1433.05'].entries()) {
      const at = new Date(Date.now() - (60 - n * 12) * 864e5).toISOString().slice(0, 10)
      add.run('0000000000000000000000000' + n, snap.account_id!, snap.balance_type!, snap.provider_type!, amount, snap.currency!, at, at + 'T08:00:00.000000000Z')
    }
    expect(db.prepare('UPDATE bank_accounts SET iban = ?').run('XX00JOURNEY000000' + HINT).changes).toBe(6)
  })
  const occurrence = async (month: string, commitment: string) =>
    ((await (await page.request.get('/api/v1/occurrences?month=' + month + '&limit=200')).json()).items as { id: string; commitment_id: string }[]).find((o) => o.commitment_id === commitment)!.id
  await post('/deferral-plans', { occurrence_id: await occurrence(d.prevMonth, hosting.id), plan_type: 'personal', planned_date: d.nextMonth + '-09', reason: 'Waiting for the invoice correction' })
  await post('/occurrences/' + (await occurrence(d.nextMonth, domain.id)) + '/manual-payments', { amount: { amount: '15.00', currency: 'EUR' }, paid_on: new Date().toISOString().slice(0, 10) })
  await post('/payment-matching/runs')
  await page.close()
})
test.afterAll(() => {
  server?.kill('SIGTERM')
})

/** Every amount in the server's answers to this page, without its sign; grown while the page is used. */
function watchAmounts(page: Page) {
  const amounts = new Set<string>(['2210.15', '1987.60', '310.25'])
  const walk = (v: unknown, key = ''): void => {
    if (Array.isArray(v)) v.forEach((x) => walk(x))
    else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => walk(x, k))
    else if (key === 'amount' && typeof v === 'string') amounts.add(v.replace('-', ''))
  }
  page.on('response', (r) => {
    if (r.url().includes('/api/v1/')) void r.json().then((v) => walk(v), () => {})
  })
  return amounts
}

/** Where the page shows one of the amounts, or any figure with two decimals or a currency after it, or an account number. */
async function shownAmounts(page: Page, amounts: Set<string>): Promise<string[]> {
  return page.evaluate(
    ({ amounts, hint }) => {
      const plain = (s: string) => s.replace(/(\d)[\u{202f}\u{a0} ](?=\d{3})/gu, '$1')
      const known = amounts.map((a) => new RegExp('(?<![\\d.])' + a.replace('.', '\\.') + '(?![\\d])'))
      // What Ledger's own hints give as an example of how to write an amount, a time of day, and a browser's version.
      const example = /such as \d+\.\d\d|\d\d:\d\d(:\d\d)? UTC|Mozilla\/.*/g
      const wrong = (s: string) => {
        const t = plain(s).replace(example, '')
        return known.some((k) => k.test(t)) || /\d\.\d\d(?!\d|\.)|\d [A-Z]{3}\b(?! \d{4}| accounts?\b)/.test(t) || new RegExp('(?<!\\d)' + hint + '(?!\\d)').test(t)
      }
      const out: string[] = []
      const say = (where: string, s: string) => wrong(s) && out.push(where + ': ' + s.trim().slice(0, 120))
      say('document title', document.title)
      const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = texts.nextNode(); n; n = texts.nextNode()) if (!n.parentElement!.closest('script, style')) say(n.parentElement!.tagName, n.textContent ?? '')
      for (const e of document.querySelectorAll('body *')) {
        // A sentence whose parts are separate elements, as it is read.
        if (e.children.length > 0 && e.children.length < 8 && (e.textContent ?? '').length < 200) say(e.tagName + ' as a whole', e.textContent ?? '')
        for (const a of e.attributes) if (!['class', 'style', 'd', 'points', 'viewBox', 'transform', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'width', 'height', 'id', 'href'].includes(a.name) && !(a.name === 'value' && e === document.activeElement)) say(e.tagName + '[' + a.name + ']', a.value)
        if ((e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) && e !== document.activeElement) say(e.tagName + ' value', e.value)
      }
      return [...new Set(out)]
    },
    { amounts: [...amounts].filter((a) => a !== '0'), hint: HINT },
  )
}

const settled = async (page: Page) => {
  await page.waitForLoadState('networkidle')
  await expect(page.locator('main h1').first()).toBeVisible()
  await expect(page.locator('main [data-heading-pending]')).toHaveCount(0)
}
const ghostOnFromStart = (page: Page) => page.addInitScript(() => localStorage.setItem('ledger.ghost', 'on'))

async function addresses(page: Page): Promise<string[]> {
  const get = async (path: string) => (await (await page.request.get('/api/v1' + path)).json()).items as { id: string; name?: string; amount?: { amount: string } }[]
  const accounts = await get('/bank-accounts?limit=50')
  const commitment = (await get('/commitments?limit=50')).find((c) => c.name === 'Streaming service')!
  const transaction = (await get('/transactions?limit=100')).find((t) => t.amount?.amount === '-100.00')!
  return [
    '/', '/month?month=' + d.prevMonth, '/month?month=' + d.currentMonth, '/month?month=' + d.nextMonth, '/outlook?through=' + d.nextMonth, '/accounts',
    ...accounts.map((a) => '/accounts/' + a.id), '/transactions', '/transactions/' + transaction.id, '/commitments?show=all', '/commitments/new', '/commitments/' + commitment.id,
    '/matches', '/matches?view=confirmed', '/matches?view=closed', '/suggestions', '/suggestions?tab=alerts', '/organisation', '/organisation?kind=label', '/organisation?kind=bucket', '/merchants',
    '/connections', '/connections/callback', '/rates', '/account/security', '/account/sessions', '/account/tokens', '/admin/users', '/admin/roles', '/admin/tokens', '/admin/settings',
    '/admin/settings/deployment', '/admin/settings/purposes', '/admin/bank-applications', '/admin/rules', '/admin/rules/new', '/settings/decisions', '/settings/alerts', '/settings/jobs', '/alerts', '/no-such-page',
  ]
}

for (const [width, height] of [[1440, 900], [390, 844]] as const)
  test(`no page shows an amount or an account number at ${width} px`, async ({ page }) => {
    test.setTimeout(240_000)
    await page.setViewportSize({ width, height })
    const amounts = watchAmounts(page)
    await ghostOnFromStart(page)
    await signIn(page)
    let dots = 0
    for (const at of await addresses(page)) {
      await page.goto(at)
      await settled(page)
      expect.soft(await shownAmounts(page, amounts), at).toEqual([])
      // Said in words on every page, so the dots are not read as missing data.
      await expect.soft(page.getByText('Amounts hidden', { exact: true }).filter({ visible: true }), at).toHaveCount(1)
      dots += await page.getByText('••••').count()
    }
    // The check had amounts to look for, and the pages had them to hide.
    expect(amounts.size).toBeGreaterThan(25)
    expect(dots).toBeGreaterThan(80)
  })

test('the check finds the amounts when the mode is off', async ({ page }) => {
  const amounts = watchAmounts(page)
  await signIn(page)
  for (const at of ['/', '/month?month=' + d.prevMonth, '/outlook?through=' + d.nextMonth, '/accounts', '/transactions', '/commitments?show=all', '/matches']) {
    await page.goto(at)
    await settled(page)
    expect((await shownAmounts(page, amounts)).length, at).toBeGreaterThan(3)
  }
})

test('nor do the Sheets, dialogs, toasts and the palette', async ({ page }) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  const amounts = watchAmounts(page)
  await ghostOnFromStart(page)
  await signIn(page)
  const none = async (what: string) => expect.soft(await shownAmounts(page, amounts), what).toEqual([])
  const open = async (at: string) => {
    await page.goto(at)
    await settled(page)
  }

  // Paying: the Sheet does not start on the amount, which shows only while it is edited; what is saved is the amount.
  await page.getByTestId('next-due-list').getByRole('button', { name: /Actions for Streaming service/ }).click()
  await none('row menu')
  await page.getByRole('menuitem', { name: 'Record payment' }).click()
  const pay = page.getByRole('dialog', { name: 'Record a payment' })
  const paid = pay.getByLabel(/Amount paid/)
  await expect(paid).toHaveValue('••••')
  await expect(paid).toHaveAccessibleDescription(/Amount hidden/)
  await none('payment sheet')
  await paid.focus()
  await expect(paid).toHaveValue('12.99')
  await none('payment sheet, amount focused')
  await pay.getByLabel(/Paid on/).focus()
  await expect(paid).toHaveValue('••••')
  const [sent] = await Promise.all([page.waitForRequest((r) => r.method() === 'POST' && r.url().includes('/manual-payments')), pay.getByRole('button', { name: 'Save payment' }).click()])
  expect(sent.postDataJSON()).toMatchObject({ amount: { amount: '12.99', currency: 'EUR' } })
  await expect(page.getByText('Payment recorded for Streaming service').first()).toBeVisible()
  await none('payment toast')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByTestId('next-due-list').getByRole('link', { name: 'Streaming service', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Record a payment' }).click()
  await expect(pay).toBeVisible()
  await none('payment sheet with the chooser')

  // The Monthly view's Sheets: every entry of every row's menu.
  for (const month of [d.prevMonth, d.nextMonth]) {
    await open('/month?month=' + month)
    const menus = page.getByTestId('occurrence-row').getByRole('button', { name: /^Actions for/ })
    for (let row = 0; row < (await menus.count()); row++) {
      await menus.nth(row).click()
      const entries = await page.getByRole('menuitem').allTextContents()
      expect(entries.length).toBeGreaterThan(0)
      await page.keyboard.press('Escape')
      for (const entry of entries) {
        await menus.nth(row).click()
        const item = page.getByRole('menuitem', { name: entry, exact: true })
        if ((await item.getAttribute('href')) !== null) {
          await page.keyboard.press('Escape')
          continue
        }
        await item.click()
        await expect(page.getByRole('dialog'), entry).toBeVisible()
        await page.waitForLoadState('networkidle')
        await none(month + ', row ' + row + ', ' + entry)
        const fee = page.getByRole('dialog').getByRole('button', { name: 'Record a fee or interest' })
        if (await fee.isVisible()) {
          await fee.click()
          await page.getByLabel(/^Amount \(/).fill('3.45')
          await page.getByRole('dialog').getByLabel('Kind').focus()
          await expect(page.getByLabel(/^Amount \(/)).toHaveValue('••••')
          await none('fee form')
        }
        await open('/month?month=' + month)
      }
    }
  }

  // Matching: the correction form, and the toast of a confirmation.
  await open('/matches?view=confirmed')
  await page.locator('[data-match-row]').filter({ hasText: 'Rent' }).getByRole('button', { name: 'Details' }).click()
  await page.getByRole('button', { name: 'Correct amount' }).click()
  await page.getByLabel(/Reason \(optional\)/).focus()
  await expect(page.getByLabel(/Allocated amount/)).toHaveValue('••••')
  await none('correcting a match')
  await open('/matches')
  await page.getByRole('article').filter({ hasText: 'Server hosting' }).getByRole('button', { name: 'Confirm selected' }).click()
  await expect(page.getByText('Payment confirmed').first()).toBeVisible()
  await none('confirmation toast')

  // Editing a commitment: both amounts are kept as they were by a save of something else.
  await open('/commitments?show=all')
  await page.getByRole('main').getByRole('link', { name: 'Streaming service', exact: true }).click()
  await expect(page.getByLabel('Amount per due date')).toHaveValue('••••')
  await expect(page.getByLabel('Match tolerance (optional)')).toHaveValue('••••')
  await page.getByLabel('Name', { exact: true }).fill('Streaming service, family')
  await none('edit form')
  const [saved] = await Promise.all([page.waitForResponse((r) => ['PATCH', 'PUT'].includes(r.request().method()) && r.url().includes('/commitments/')), page.getByRole('button', { name: 'Save changes' }).click()])
  expect(await saved.json()).toMatchObject({ amount: { amount: '12.99', currency: 'EUR' }, match_tolerance: { amount: '1.37', currency: 'EUR' } })
  await none('edit form, saved')

  // The account number is in the account filter's options too, and the balances are in the chart's table.
  await open('/transactions')
  await page.getByRole('table', { name: /Bank transactions/ }).locator('tr[data-transaction-id]').first().click()
  await expect(page.getByTestId('transaction-panel')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await none('transaction panel')
  await open('/accounts')
  await page.getByTestId('account-row').filter({ hasText: 'Everyday account' }).getByRole('link').first().click()
  await page.getByRole('button', { name: 'Table', exact: true }).click()
  await expect(page.getByTestId('balance-table').getByRole('row')).toHaveCount(6)
  await none('balance table')

  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Find a page or action' }).fill('amounts')
  await none('palette')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('balance-table')).toContainText('2\u{202f}210.15')
})

test('switching it on hides what the open page shows, and off brings back exactly that', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  const amounts = watchAmounts(page)
  await signIn(page)
  const button = page.locator('header [data-ghost-toggle]')
  // Ids are made for each element and a time ago moves on by itself.
  const markup = () => page.locator('main').evaluate((m) => m.innerHTML.replace(/\b(just now|\d+ (second|minute)s? ago)\b/g, 'ago'))
  for (const at of ['/', '/month?month=' + d.prevMonth, '/month?month=' + d.nextMonth, '/outlook?through=' + d.nextMonth, '/accounts', '/transactions', '/commitments?show=all', '/matches', '/connections']) {
    await page.goto(at)
    await settled(page)
    await expect(button).toHaveAccessibleName('Amounts shown')
    const before = await markup()
    await button.click()
    await expect(button).toHaveAccessibleName('Amounts hidden')
    expect.soft(await shownAmounts(page, amounts), at).toEqual([])
    await button.click()
    await expect.poll(markup, { message: at }).toBe(before)
  }
})

test('a reload shows no amount at any moment, and another tab follows', async ({ page, context }) => {
  const amounts = watchAmounts(page)
  await signIn(page)
  await page.locator('header [data-ghost-toggle]').click()
  // Everything the page puts into the document from the start on, whether it stays or not.
  await page.addInitScript(() => {
    const seen = ((window as unknown as { seen: string[] }).seen = [] as string[])
    new MutationObserver((all) => {
      for (const m of all) {
        if (m.type === 'characterData') seen.push(m.target.textContent ?? '')
        for (const n of m.addedNodes) seen.push(n.textContent ?? '')
      }
    }).observe(document, { childList: true, subtree: true, characterData: true })
  })
  await page.reload()
  await settled(page)
  expect(await shownAmounts(page, amounts)).toEqual([])
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen.join('\n'))
  expect(seen).toContain('••••')
  expect(seen.match(/\d\.\d\d(?!\d|\.)/g)).toBeNull()

  const other = await context.newPage()
  await other.goto('/month?month=' + d.prevMonth)
  await settled(other)
  await expect(other.locator('header [data-ghost-toggle]')).toHaveAccessibleName('Amounts hidden')
  await other.locator('header [data-ghost-toggle]').click()
  await expect(page.locator('header [data-ghost-toggle]')).toHaveAccessibleName('Amounts shown')
  expect((await shownAmounts(page, amounts)).length).toBeGreaterThan(3)
})

test('on a phone it is switched in the account menu, and signed out in the top row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await signIn(page)
  await expect(page.locator('header [data-ghost-toggle]')).toBeHidden()
  await page.getByRole('button', { name: 'Account menu' }).click()
  const hide = page.getByRole('switch', { name: 'Hide amounts' })
  await expect(hide).not.toBeChecked()
  await hide.click()
  await expect(hide).toBeChecked()
  await expect(page.locator('[data-ghost-note]')).toBeInViewport()
  await page.context().clearCookies()
  for (const at of ['/sign-in', '/connections/callback?state=x&code=y']) {
    await page.goto(at)
    await expect(page.getByLabel('Username')).toBeVisible()
    await expect(page.locator('[data-ghost-note]')).toHaveText('Amounts hidden')
    await expect(page.getByRole('button', { name: 'Amounts hidden' })).toBeVisible()
  }
  await page.getByRole('button', { name: 'Amounts hidden' }).click()
  await expect(page.locator('[data-ghost-note]')).toHaveCount(0)
})

const violations = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()).violations.flatMap((v) => v.nodes.map((n) => v.id + ': ' + n.target.join(' ')))
const SCREENS = () => ['/', '/month?month=' + d.nextMonth, '/outlook?through=' + d.nextMonth, '/accounts', '/transactions', '/commitments?show=all', '/matches']
test('where large text leaves the top bar no room for the button, the words are above the page', async ({ page }) => {
  await ghostOnFromStart(page)
  await signIn(page)
  const toggle = page.locator('header [data-ghost-toggle]')
  const note = page.locator('[data-ghost-note]')
  // 100 % text: the button says it, and nothing is above the page.
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/month?month=' + d.nextMonth)
  await expect(toggle).toContainText('Amounts hidden')
  await expect(note).toBeHidden()
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  await expect(note).toBeInViewport()
  await expect(toggle).toBeHidden()
  // A little more room: the icon alone, still under the words.
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(toggle).toBeVisible()
  await expect(toggle).not.toContainText('Amounts hidden')
  await expect(note).toBeInViewport()
})

for (const theme of reflowThemes)
  test('nothing scrolls sideways or overlaps at 320 px with 200% text, ' + theme, async ({ page }) => {
    test.setTimeout(120_000)
    await reflowSetUp(page, theme)
    await ghostOnFromStart(page)
    await page.goto('/sign-in')
    await expect(page.getByLabel('Username')).toBeVisible()
    await expectNoSideways(page, 'sign-in')
    await signIn(page)
    for (const at of SCREENS()) {
      await page.goto(at)
      await settled(page)
      await expect(page.locator('[data-ghost-note]')).toBeInViewport()
      await expectNoSideways(page, at)
      await expectControlsApart(page, at)
      expect(await expectAmountsWhole(page, at), at).toBeGreaterThan(0)
    }
  })

for (const theme of reflowThemes)
  for (const [width, height] of [[1440, 900], [390, 844]] as const)
    test(`contrast, names and the room for each amount hold at ${width} px, ${theme}`, async ({ page }) => {
      test.setTimeout(180_000)
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      await ghostOnFromStart(page)
      const shots = process.env.GHOST_SHOTS_DIR
      if (shots) mkdirSync(shots, { recursive: true })
      const check = async (name: string) => {
        if (shots) await page.screenshot({ path: join(shots, name + '-' + width + '-' + theme + '.png') })
        const found = await violations(page)
        // What axe says of the same screen with the amounts shown is not Ghost mode's.
        if (found.length > 0) {
          await page.evaluate(() => (localStorage.removeItem('ledger.ghost'), window.dispatchEvent(new StorageEvent('storage'))))
          await expect(page.getByText('••••')).toHaveCount(0)
          const before = await violations(page)
          await page.evaluate(() => (localStorage.setItem('ledger.ghost', 'on'), window.dispatchEvent(new StorageEvent('storage'))))
          expect.soft(found.filter((v) => !before.includes(v)), name).toEqual([])
        }
        expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name + ': sideways').toBeLessThanOrEqual(0)
        // The open menu lies over the page's amounts.
        if (name !== 'account-menu') await expectAmountsWhole(page, name)
      }
      await page.goto('/sign-in')
      await expect(page.getByLabel('Username')).toBeVisible()
      await check('sign-in')
      await signIn(page)
      const names = ['home', 'month', 'outlook', 'accounts', 'transactions', 'commitments', 'matches']
      for (const [i, at] of SCREENS().entries()) {
        await page.goto(at)
        await settled(page)
        await check(names[i]!)
      }
      const everyday = ((await (await page.request.get('/api/v1/bank-accounts?limit=50')).json()).items as { id: string; name: string }[]).find((a) => a.name === 'Everyday account')!
      await page.goto('/accounts/' + everyday.id)
      await settled(page)
      await expect(page.getByTestId('balance-chart')).toBeVisible()
      await check('account')
      const commitment = ((await (await page.request.get('/api/v1/commitments?limit=50')).json()).items as { id: string; name: string }[]).find((c) => c.name.startsWith('Streaming service'))!
      await page.goto('/commitments/' + commitment.id)
      await settled(page)
      await check('edit')
      await page.goto('/')
      await settled(page)
      await page.getByRole('button', { name: 'Account menu' }).click()
      await check('account-menu')
    })
