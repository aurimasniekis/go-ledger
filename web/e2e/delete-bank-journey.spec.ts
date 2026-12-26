import { boxesTogether } from './boxes'
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectFocusRing } from './focus-ring'
import { JOURNEY_PASSWORD, JOURNEY_USER, journeyDates } from './journey-data.mjs'
import { axe } from './settings-screens'

// Deleting a disconnected bank against the real binary and the simulated bank (ADR-0111): the preview, a cancelled
// password check, a preview that changed, a bank that is connected again, an answer that never arrives, a backup that
// cannot be written, and the deletion itself. The first deletion is done with the keyboard only.
// Ports of its own (the simulated bank on +1, management on +10): keep clear of the other specs' and playwright.config.ts.
const port = 18161
const url = `http://127.0.0.1:${port}`
const BANK = 'Example Bank'
const d = journeyDates()
// The server's temporary directory, so the spec can see the backup files and refuse to have one written.
const tmp = mkdtempSync(join(tmpdir(), 'ledger-delete-bank-'))
const dataDir = () => join(tmp, readdirSync(tmp).find((n) => n.startsWith('ledger-journey-'))!)
const backups = () => readdirSync(dataDir()).filter((n) => /\.pre-purge-.*\.db$/.test(n))
let server: ChildProcess

// One server and one bank after the other: the tests of this file stay in one worker, in order.
test.describe.configure({ mode: 'serial' })
test.use({ baseURL: url, timezoneId: 'UTC' })
test.beforeAll(async () => {
  server = spawn('node', ['e2e/journey-server.mjs', process.env.E2E_LEDGER_BIN ?? '../bin/ledger'], {
    // A password check counts for a moment only, so every deletion asks again.
    env: { ...process.env, TMPDIR: tmp, JOURNEY_LEDGER_PORT: String(port), JOURNEY_BANK_PORT: String(port + 1), LEDGER_AUTH_SESSION_REAUTH_WINDOW: '2s' },
    stdio: 'inherit',
  })
  await expect.poll(async () => (await fetch(url).catch(() => null))?.status, { timeout: 30_000 }).toBe(200)
})
test.afterAll(() => server.kill('SIGTERM'))

async function post(page: Page, path: string, data?: unknown) {
  const session = await (await page.request.get('/api/v1/auth/session')).json()
  const res = await page.request.post('/api/v1' + path, { data, headers: { 'X-CSRF-Token': session.csrf_token } })
  expect(res.ok(), path + ': ' + (await res.text())).toBe(true)
  return res.json()
}
const get = async (page: Page, path: string) => (await page.request.get('/api/v1' + path)).json()
const connections = async (page: Page): Promise<{ id: string; status: string }[]> => (await get(page, '/bank-connections')).items

async function connect(page: Page) {
  await page.goto('/connections')
  await page.getByRole('button', { name: 'Connect a bank' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Connect a bank' })
  await dialog.getByLabel('Country of the bank').selectOption('FI')
  await dialog.getByRole('button', { name: 'Find banks' }).click()
  await dialog.getByRole('radio', { name: /^Example Bank/ }).check()
  await dialog.getByRole('button', { name: 'Continue to your bank' }).click()
  await page.getByRole('button', { name: 'Fetch accounts' }).click()
  await expect(page.getByText('1 account was fetched.')).toBeVisible()
  await page.getByRole('link', { name: 'Go to bank connections' }).first().click()
}
async function disconnect(page: Page) {
  await page.getByRole('button', { name: 'Actions for ' + BANK }).click()
  await page.getByRole('menuitem', { name: /^Disconnect/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.getByRole('heading', { name: /^Not connected/ })).toBeVisible()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
}
/** Until the last password check no longer counts. */
const checkExpired = (page: Page) =>
  expect.poll(async () => { const until = (await get(page, '/auth/session')).recent_auth_until; return !until || Date.parse(until) < Date.now() }, { timeout: 15_000 }).toBe(true)
const prompt = (page: Page) => page.getByRole('dialog', { name: 'Confirm your password' })
const field = (page: Page) => page.getByRole('textbox', { name: /to confirm/ })
/** Types the name and the password, with the keyboard. */
async function confirm(page: Page) {
  await checkExpired(page)
  await field(page).focus()
  await page.keyboard.type(BANK)
  await page.keyboard.press('Enter')
  await expect(prompt(page).getByLabel('Password')).toBeFocused()
  await page.keyboard.type(JOURNEY_PASSWORD)
  await page.keyboard.press('Enter')
}

for (const theme of ['light', 'dark'] as const)
  test('a disconnected bank is deleted, ' + theme, async ({ page }) => {
    test.setTimeout(90_000)
    const first = theme === 'light'
    await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const sent: unknown[] = []
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/purge')) sent.push(r.postDataJSON()) })

    await page.goto('/connections')
    await page.getByLabel('Username').fill(JOURNEY_USER)
    await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('button', { name: 'Account menu' }).first()).toBeVisible()
    const before = backups().length

    await test.step('a bank with a paid commitment and open suggestions, then disconnected', async () => {
      if (first)
        for (const [name, amount, day] of [['Rent', '800.00', 2], ['Server hosting', '20.00', 12]] as const)
          await post(page, '/commitments', { name, kind: 'service', amount: { amount, currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day }, start_date: d.day(1), end_date: d.day(28) })
      await connect(page)
      await post(page, '/payment-matching/runs')
      // Inside the app, there and back, so what the transactions page read stays in the cache.
      await page.getByRole('link', { name: 'Transactions' }).filter({ visible: true }).first().click()
      await expect(page.getByText('Example Shop Ltd').filter({ visible: true }).first()).toBeVisible()
      await page.goBack()
      await disconnect(page)
    })
    const [bank] = await connections(page)

    await test.step('opened with the keyboard, the preview says what goes', async () => {
      const open = async () => {
        await page.keyboard.press('Enter')
        await expect(page.getByRole('menuitem').first()).toBeFocused()
        await page.keyboard.press('End')
        await expect(page.getByRole('menuitem', { name: 'Delete bank and data…' })).toBeFocused()
        await page.keyboard.press('Enter')
      }
      await page.getByRole('button', { name: 'Actions for ' + BANK }).focus()
      await open()
      const sheet = page.getByRole('dialog', { name: `Delete ${BANK}?` })
      await expect(sheet.getByText('This cannot be undone in Ledger')).toBeVisible()
      await expect(sheet.locator('dl').first()).toContainText('transactions4')
      if (first) await expect(sheet.getByText('1 payment is locked')).toBeVisible()
      await expect.poll(() => sheet.evaluate((e) => e.contains(document.activeElement))).toBe(true)
      await axe(page, 'preview')
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Actions for ' + BANK })).toBeFocused()
      await open()
      await expect(field(page)).toBeVisible()
    })

    if (first) {
      await test.step('the password check cancelled: not carried out', async () => {
        await checkExpired(page)
        await field(page).focus()
        await page.keyboard.type(BANK)
        await page.keyboard.press('Enter')
        await expect(prompt(page)).toBeVisible()
        await axe(page, 'password')
        await page.keyboard.press('Escape')
        await expect(page.getByText('Your request was not carried out: the password check was cancelled.')).toBeVisible()
        await expect(field(page)).toHaveValue(BANK)
        expect(await connections(page)).toHaveLength(1)
      })
      await test.step('something changed since: the new preview, and the name again', async () => {
        const match = (await get(page, '/payment-matches?state=suggested')).items[0]
        await post(page, `/payment-matches/${match.id}/reject`, { version: match.version })
        await field(page).fill('')
        await confirm(page)
        await expect(page.getByText('Not deleted: something changed since you looked')).toBeVisible()
        await expect(page.getByText(/the ones that differ are marked/)).toBeVisible()
        await expect(field(page)).toHaveValue('')
        await axe(page, 'changed')
        expect(await connections(page)).toHaveLength(1)
      })
      await test.step('the answer never arrives: not known, then checked', async () => {
        await page.route('**/purge', async (r) => {
          // The server deletes, and only that answer is lost.
          const response = await r.fetch()
          await (response.ok() ? r.abort('connectionreset') : r.fulfill({ response }))
        })
        await confirm(page)
        const sheet = page.getByRole('dialog', { name: 'Not confirmed' })
        await expect(sheet.getByRole('heading', { name: `It is not known whether ${BANK} was deleted` })).toBeFocused()
        await axe(page, 'not known')
        await page.keyboard.press('Tab')
        await expect(sheet.getByRole('button', { name: 'Close' }).last()).toBeFocused()
        await page.keyboard.press('Tab')
        await page.keyboard.press('Enter')
        const gone = page.getByRole('dialog', { name: 'No longer in Ledger' })
        await expect(gone).toContainText('The counts and the name of the backup file did not reach this page.')
        await axe(page, 'checked')
        await expect(gone.getByRole('heading', { name: BANK + ' is deleted' })).toBeFocused()
        await page.keyboard.press('Tab')
        await page.keyboard.press('Enter')
      })
      // The refused one, the changed one, the one that was cancelled, and each again after its password.
      expect(sent).toHaveLength(5)
    } else {
      await test.step('connected again meanwhile: refused', async () => {
        const other = await page.context().newPage()
        await other.goto('/connections')
        await other.getByRole('button', { name: 'Reconnect' }).first().click()
        await expect.poll(async () => (await connections(page))[0]!.status).toBe('active')
        await confirm(page)
        await expect(page.getByText('This bank is not disconnected')).toBeVisible()
        await expect(page.getByRole('dialog').getByRole('button', { name: /Delete/ })).toHaveCount(0)
        await axe(page, 'connected')
        await other.goto('/connections')
        await disconnect(other)
        await other.close()
        await page.keyboard.press('Escape')
        await page.reload()
      })
      await test.step('the backup cannot be written: nothing was deleted', async () => {
        await page.getByRole('button', { name: 'Actions for ' + BANK }).click()
        await page.getByRole('menuitem', { name: 'Delete bank and data…' }).click()
        chmodSync(dataDir(), 0o500)
        try {
          await confirm(page)
          await expect(page.getByText(/^Not deleted: the backup before the deletion could not be written/)).toBeVisible()
        } finally {
          chmodSync(dataDir(), 0o700)
        }
        await axe(page, 'backup failed')
        expect((await connections(page)).map((c) => c.id)).toEqual([bank!.id])
      })
      await test.step('deleted: the result names the backup file on the host', async () => {
        await field(page).fill('')
        await confirm(page)
        const done = page.getByRole('dialog', { name: 'Bank deleted' })
        await expect(done.getByRole('heading', { name: BANK + ' is deleted' })).toBeFocused()
        await axe(page, 'deleted')
        const name = await done.locator('code').innerText()
        expect(backups()).toContain(name)
        await done.getByRole('button', { name: 'Done' }).click()
      })
    }

    await test.step('nothing of the bank is left on a page, and the focus is on the page', async () => {
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
      await expect(page.getByRole('main').getByText(BANK)).toHaveCount(0)
      expect(await connections(page)).toEqual([])
      expect(backups()).toHaveLength(before + 1)
      await page.getByRole('link', { name: 'Transactions' }).filter({ visible: true }).first().click()
      await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible()
      await expect(page.getByText('Example Shop Ltd')).toHaveCount(0)
      // What was paid with the bank stays paid.
      await page.goto('/month?month=' + d.prevMonth)
      await expect(page.getByTestId('occurrence-row').filter({ hasText: 'Rent' })).toContainText('Paid')
    })
  })

// A first request that the server has not finished, or whose answer the page never saw, while the person goes on.
test('a deletion whose answer is not known is never called "not deleted"', async ({ page }) => {
  test.setTimeout(90_000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/connections')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Account menu' }).first()).toBeVisible()
  const openDelete = async () => {
    await page.getByRole('button', { name: 'Actions for ' + BANK }).click()
    await page.getByRole('menuitem', { name: 'Delete bank and data…' }).click()
  }
  const sheet = page.getByRole('dialog').last()
  const gone = page.getByRole('dialog', { name: 'No longer in Ledger' })

  await test.step('lost, the list cannot be read, closed and opened again: not "somewhere else"', async () => {
    await connect(page)
    await disconnect(page)
    await openDelete()
    await page.route('**/purge', async (r) => {
      const response = await r.fetch()
      // The password question comes first, and is answered as usual.
      if (!response.ok()) return r.fulfill({ response })
      // From here on the page reaches nothing.
      await page.route('**/api/v1/bank-connections**', (x) => x.abort('connectionreset'))
      await r.abort('connectionreset')
    })
    await confirm(page)
    await expect(sheet.getByRole('heading', { name: `It is not known whether ${BANK} was deleted` })).toBeVisible()
    await sheet.getByRole('button', { name: 'Close' }).last().click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.unroute('**/api/v1/bank-connections**')
    await page.unroute('**/purge')
    await openDelete()
    await expect(gone.getByRole('heading', { name: BANK + ' is deleted' })).toBeVisible()
    await expect(gone).not.toContainText(/somewhere else|from here|Nothing was deleted/)
    await gone.getByRole('button', { name: 'Close' }).last().click()
  })

  await test.step('the first request is still on its way: a cancelled check speaks of the new one only', async () => {
    await connect(page)
    await disconnect(page)
    await openDelete()
    // The first request is held back, and the page's connection breaks.
    let held = ''
    await page.route(
      '**/purge',
      async (r) => {
        held = r.request().postData()!
        await r.abort('connectionreset')
      },
      { times: 1 },
    )
    await field(page).fill(BANK)
    await page.getByRole('button', { name: 'Delete bank and data' }).click()
    await sheet.getByRole('button', { name: 'Check now' }).click()
    await expect(sheet.getByText(/^Still in Ledger, checked/)).toBeVisible()
    await checkExpired(page)
    await field(page).fill(BANK)
    await page.getByRole('button', { name: 'Delete bank and data' }).click()
    await prompt(page).getByRole('button', { name: 'Cancel' }).click()
    await expect(sheet.getByText(/^Your new request was not carried out: the password check was cancelled\./)).toContainText('it may still finish')
    await expect(page.getByText(/Not deleted|[Nn]othing was deleted/)).toHaveCount(0)
    // Now the first one reaches the server.
    const [still] = await connections(page)
    await post(page, '/auth/reauthenticate', { password: JOURNEY_PASSWORD })
    await post(page, `/bank-connections/${still!.id}/purge`, JSON.parse(held))
    await sheet.getByRole('button', { name: 'Check again' }).click()
    await expect(gone.getByRole('heading', { name: BANK + ' is deleted' })).toBeVisible()
  })

  await test.step('a 404 with nothing unknown before it: only "no longer in Ledger"', async () => {
    await gone.getByRole('button', { name: 'Close' }).last().click()
    await connect(page)
    await disconnect(page)
    await openDelete()
    await expect(field(page)).toBeVisible()
    await page.route('**/purge', async (r) => {
      const response = await r.fetch()
      if (!response.ok()) return r.fulfill({ response })
      await r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 'not_found', message: 'no such bank connection', request_id: 'req_e2e' }) })
    })
    await confirm(page)
    await expect(gone.getByRole('heading', { name: BANK + ' is no longer in Ledger' })).toBeVisible()
    await expect(gone).not.toContainText(/somewhere else|from here/)
  })
})

// Last in this file: it takes the application out of the server's configuration for good (C-BANK-NOAPP-1).
test('a bank whose application was removed is disconnected, told that access was not ended, and deleted', async ({ page }) => {
  test.setTimeout(90_000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/connections')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Account menu' }).first()).toBeVisible()
  await connect(page)
  server.kill('SIGUSR2')
  type Listed = { schedule: { state: string } | null }
  await expect.poll(async () => ((await connections(page).catch(() => [])) as unknown as Listed[])[0]?.schedule?.state, { timeout: 30_000 }).toBe('no_provider')
  await page.reload()

  await page.getByRole('button', { name: 'Actions for ' + BANK }).click()
  await expect(page.getByRole('menuitem', { name: /Delete bank and data/ })).toHaveAttribute('aria-disabled', 'true')
  await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click()
  const dialog = page.getByRole('alertdialog', { name: `Disconnect ${BANK}?` })
  await expect(dialog).toContainText('Ledger will not end the access at your bank.')
  await axe(page, 'disconnect without the application')
  await dialog.getByRole('button', { name: 'Disconnect bank' }).press('Enter')
  await expect(dialog).toHaveCount(0)
  const notice = page.getByRole('note').filter({ hasText: `${BANK} is disconnected in Ledger.` })
  await expect(notice).toContainText('Ledger did not end the access at your bank. If it is still open, it ends on ')
  await expect(notice).toBeInViewport()
  await expectFocusRing(page, page.getByRole('heading', { name: /^Not connected/ }), 'not-connected-heading')
  // The line under it starts beyond the ring (2 px at an offset of 2). Both boxes come from one read of the page: read one after
  // the other, a move between the two reads gave -12 px here (PR 468, a fixed 16 px move), where at least 4 is expected.
  const [headingBox, line] = await boxesTogether(page, page.getByRole('heading', { name: /^Not connected/ }), page.getByText('Nothing new is fetched.'))
  expect(line.y - (headingBox.y + headingBox.height)).toBeGreaterThanOrEqual(4)
  await axe(page, 'not ended')

  await page.getByRole('button', { name: 'Actions for ' + BANK }).click()
  await page.getByRole('menuitem', { name: 'Delete bank and data…' }).click()
  await expect(page.getByRole('dialog').getByText('Deleting does not end access at your bank.')).toBeVisible()
  await axe(page, 'delete without the application')
  await confirm(page)
  await page.getByRole('dialog', { name: 'Bank deleted' }).getByRole('button', { name: 'Done' }).click()
  await expect(notice).toHaveCount(0)
  expect(await connections(page)).toEqual([])
})
