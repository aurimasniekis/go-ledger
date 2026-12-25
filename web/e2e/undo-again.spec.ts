import { spawn, type ChildProcess } from 'node:child_process'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { JOURNEY_PASSWORD, JOURNEY_USER } from './journey-data.mjs'

// An Undo pressed late, against the real binary and the simulated bank (ADR-0116 point 8, ADR-0011): an old
// notification's Undo of a transfer mark or of an account's purpose must not touch what was made again since, and an Undo
// pressed again after its answer was lost says how things stand.
// Ports of its own (the simulated bank on +1, management on +10): keep clear of the other specs' and playwright.config.ts.
const port = 18171
const url = `http://127.0.0.1:${port}`
let server: ChildProcess

test.describe.configure({ mode: 'serial' })
test.use({ baseURL: url, timezoneId: 'UTC', viewport: { width: 1440, height: 900 } })
test.beforeAll(async () => {
  server = spawn('node', ['e2e/journey-server.mjs', process.env.E2E_LEDGER_BIN ?? '../bin/ledger'], {
    env: { ...process.env, JOURNEY_LEDGER_PORT: String(port), JOURNEY_BANK_PORT: String(port + 1) },
    stdio: 'inherit',
  })
  await expect.poll(async () => (await fetch(url).catch(() => null))?.status, { timeout: 30_000 }).toBe(200)
})
test.afterAll(() => server.kill('SIGTERM'))

const get = async (page: Page, path: string) => (await page.request.get('/api/v1' + path)).json()

async function signIn(page: Page) {
  await page.goto('/connections')
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByLabel('Password')).toHaveCount(0)
}

/** The next request of this method to a matching address reaches the server, and its answer is lost. */
async function loseAnswer(page: Page, address: RegExp, method: string) {
  let lost = false
  await page.route(address, async (route) => {
    if (lost || route.request().method() !== method) return route.fallback()
    lost = true
    await route.fetch()
    await route.abort()
  })
}

const toast = (page: Page, title: string | RegExp) => page.locator('[data-toast]').filter({ hasText: title })
const undo = (page: Page, title: string | RegExp) => toast(page, title).first().getByRole('button', { name: /Undo/ })
const markRow = (page: Page) => page.getByTestId('transfer-mark')
const press = (page: Page, name: string) => markRow(page).getByRole('button', { name }).click()
const MARKED = 'Marked as own transfer'
const REMOVED = 'Transfer mark removed'
const MARK_URL = /\/transfer-mark(\?.*)?$/

let ids: string[]
let account: string
const markOf = async (page: Page, id: string) => get(page, `/transactions/${id}/transfer-mark`)
async function open(page: Page, id: string) {
  await page.goto('/transactions/' + id)
  await expect(markRow(page).getByRole('button', { name: 'Mark as own transfer' })).toBeVisible()
}

test('import the simulated bank', async ({ page }) => {
  await signIn(page)
  await page.getByRole('button', { name: 'Connect a bank' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Connect a bank' })
  await dialog.getByLabel('Country of the bank').selectOption('FI')
  await dialog.getByRole('button', { name: 'Find banks' }).click()
  await dialog.getByRole('radio', { name: /^Example Bank/ }).check()
  await dialog.getByRole('button', { name: 'Continue to your bank' }).click()
  await page.getByRole('button', { name: 'Fetch accounts' }).click()
  await expect(page.getByText('1 account was fetched.')).toBeVisible()
  ids = (await get(page, '/transactions')).items.map((t: { id: string }) => t.id)
  expect(ids.length).toBeGreaterThanOrEqual(4)
  account = (await get(page, '/bank-accounts')).items[0].id
})

test('the first notice of three does not remove a transfer mark set again', async ({ page }) => {
  await signIn(page)
  await open(page, ids[0]!)
  await press(page, 'Mark as own transfer')
  await expect(toast(page, MARKED)).toHaveCount(1)
  await press(page, 'Remove mark')
  await expect(toast(page, REMOVED)).toHaveCount(1)
  await press(page, 'Mark as own transfer')
  await expect(toast(page, MARKED)).toHaveCount(2)
  await undo(page, MARKED).click()
  await expect(toast(page, 'Could not undo')).toContainText('This transfer mark has changed since this notice. It is marked “Own transfer” now. Nothing was undone.')
  expect(await markOf(page, ids[0]!)).toMatchObject({ mark: 'own_transfer', version: 2 })
})

test('the Undo of an older removal does not set the mark again', async ({ page }) => {
  await signIn(page)
  await open(page, ids[1]!)
  await press(page, 'Mark as own transfer')
  await expect(markRow(page)).toContainText('Own transfer')
  await press(page, 'Remove mark')
  await expect(toast(page, REMOVED)).toHaveCount(1)
  await press(page, 'Mark as own transfer')
  await expect(markRow(page)).toContainText('Own transfer')
  await press(page, 'Remove mark')
  await expect(toast(page, REMOVED)).toHaveCount(2)
  // The older of the two "removed" notices.
  await undo(page, REMOVED).click()
  await expect(toast(page, 'Could not undo')).toContainText('This transfer mark has changed since this notice. It is not marked now. Nothing was undone.')
  expect((await markOf(page, ids[1]!)).code).toBe('not_found')
})

test('after an Undo with a lost answer, the old notice does not remove a new mark', async ({ page }) => {
  await signIn(page)
  await open(page, ids[2]!)
  await press(page, 'Mark as own transfer')
  await expect(toast(page, MARKED)).toHaveCount(1)
  await loseAnswer(page, MARK_URL, 'DELETE')
  await undo(page, MARKED).click()
  await expect(toast(page, 'Undo not confirmed.')).toBeVisible()
  await press(page, 'Mark as own transfer')
  await expect(toast(page, MARKED)).toHaveCount(2)
  await undo(page, 'Undo not confirmed.').click()
  await expect(toast(page, 'Could not undo')).toContainText('This transfer mark has changed since this notice. It is marked “Own transfer” now. Nothing was undone.')
  expect(await markOf(page, ids[2]!)).toMatchObject({ mark: 'own_transfer', version: 2 })
})

test('Undo of Remove mark, pressed again after its answer was lost, says the mark is back', async ({ page }) => {
  await signIn(page)
  await open(page, ids[3]!)
  await press(page, 'Mark as own transfer')
  await expect(markRow(page)).toContainText('Own transfer')
  await press(page, 'Remove mark')
  await expect(toast(page, REMOVED)).toHaveCount(1)
  await loseAnswer(page, MARK_URL, 'PUT')
  await undo(page, REMOVED).click()
  await expect(toast(page, 'Undo not confirmed.')).toBeVisible()
  await undo(page, 'Undo not confirmed.').click()
  await expect(toast(page, 'The transfer mark is as it was before')).toContainText('Undone, perhaps by your earlier try.')
  await expect(toast(page, 'Undo not confirmed.')).toHaveCount(0)
  expect(await markOf(page, ids[3]!)).toMatchObject({ mark: 'own_transfer', version: 2 })
})

const purposeOf = async (page: Page) => get(page, `/bank-accounts/${account}/purpose`)
const radio = (page: Page, name: RegExp) => page.getByRole('radio', { name })
/** Chooses a purpose and waits until the server has it. */
async function choose(page: Page, name: RegExp, purpose: string) {
  await radio(page, name).click()
  await expect.poll(async () => (await purposeOf(page)).purpose).toBe(purpose)
  await expect(radio(page, name)).toBeChecked()
}

test('the first notice of three does not reset a purpose chosen again', async ({ page }) => {
  await signIn(page)
  await page.goto('/accounts/' + account)
  await choose(page, /^Savings/, 'savings')
  await expect(toast(page, 'Purpose set to Savings')).toHaveCount(1)
  await choose(page, /^Day-to-day/, 'day_to_day')
  await expect(toast(page, 'Purpose back to the bank default')).toHaveCount(1)
  await choose(page, /^Emergency fund/, 'emergency_fund')
  await expect(toast(page, 'Purpose set to Emergency fund')).toHaveCount(1)
  await undo(page, 'Purpose set to Savings').click()
  await expect(toast(page, 'Could not undo')).toContainText("This account's purpose has changed since this notice. It is Emergency fund now. Nothing was undone.")
  expect(await purposeOf(page)).toMatchObject({ purpose: 'emergency_fund', purpose_source: 'user', version: 2 })
})

test('Undo of "back to the bank default", pressed again after its answer was lost, says the purpose is back', async ({ page }) => {
  await signIn(page)
  await page.goto('/accounts/' + account)
  await expect(radio(page, /^Emergency fund/)).toBeChecked()
  await choose(page, /^Day-to-day/, 'day_to_day')
  await loseAnswer(page, /\/purpose(\?.*)?$/, 'PUT')
  await undo(page, 'Purpose back to the bank default').click()
  await expect(toast(page, 'Undo not confirmed.')).toBeVisible()
  await undo(page, 'Undo not confirmed.').click()
  await expect(toast(page, 'The purpose is as it was before')).toContainText('Undone, perhaps by your earlier try.')
  expect(await purposeOf(page)).toMatchObject({ purpose: 'emergency_fund', purpose_source: 'user', version: 3 })
})

test('Undo of a counting setting, pressed again after its answer was lost, says how it stands', async ({ page }) => {
  await signIn(page)
  await page.goto('/admin/settings/purposes')
  const savings = page.getByTestId('counting-savings')
  await savings.getByRole('switch').click()
  await expect(toast(page, 'Savings now counts in Balance')).toBeVisible()
  await loseAnswer(page, /\/bank-account-purposes\/savings$/, 'PUT')
  await undo(page, 'Savings now counts').click()
  await expect(toast(page, 'Undo not confirmed.')).toBeVisible()
  await undo(page, 'Undo not confirmed.').click()
  await expect(toast(page, 'Savings is as it was before')).toContainText('Undone, perhaps by your earlier try.')
  await expect(savings).toContainText('Not counted')
})
