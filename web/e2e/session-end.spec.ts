import { spawn, type ChildProcess } from 'node:child_process'
import type { Browser, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { JOURNEY_PASSWORD, JOURNEY_USER } from './journey-data.mjs'

// A session that ends under an open page (ADR-0036, C-S10-SESS-2), against the real binary: ended from another browser,
// and expired by the server's own idle timeout. SESSION_SHOTS_DIR, when set, receives screenshots for reviewers.
// Ports of their own (management on +10, the simulated bank on +1): keep clear of those in playwright.config.ts.
const ports = { elsewhere: 18121, expiry: 18123 }
const IDLE_SECONDS = 6
const servers: ChildProcess[] = []
const url = (port: number) => `http://127.0.0.1:${port}`

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  for (const [port, env] of [
    [ports.elsewhere, {}],
    [ports.expiry, { LEDGER_AUTH_SESSION_IDLE_TIMEOUT: IDLE_SECONDS + 's' }],
  ] as const) {
    servers.push(
      spawn('node', ['e2e/journey-server.mjs', process.env.E2E_LEDGER_BIN ?? '../bin/ledger'], {
        env: { ...process.env, ...env, JOURNEY_LEDGER_PORT: String(port), JOURNEY_BANK_PORT: String(port + 1), JOURNEY_SCENARIO: 'commitments' },
        stdio: 'inherit',
      }),
    )
    await expect.poll(async () => (await fetch(url(port)).catch(() => null))?.status, { timeout: 30_000 }).toBe(200)
  }
})
test.afterAll(() => void servers.forEach((s) => s.kill('SIGTERM')))

async function signIn(page: Page) {
  await page.getByLabel('Username').fill(JOURNEY_USER)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}
async function open(page: Page, port: number, path: string) {
  await page.goto(url(port) + path)
  await signIn(page)
  await expect(page).toHaveURL(url(port) + path)
}

/** Another browser of the same person ends all other sessions, as the Sessions page does. */
async function endElsewhere(browser: Browser, port: number) {
  const other = await browser.newContext()
  const page = await other.newPage()
  await open(page, port, '/account/tokens')
  const status = await page.evaluate(async () => {
    const s = await (await fetch('/api/v1/auth/session')).json()
    return (await fetch('/api/v1/auth/sessions/end-others', { method: 'POST', headers: { 'X-CSRF-Token': s.csrf_token } })).status
  })
  expect(status).toBe(200)
  await other.close()
}

/** What the app does when the person comes back to the window: it asks for stale data again. */
const comeBack = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event('visibilitychange'))
  })

const apiRequests = (page: Page) => {
  const seen: string[] = []
  page.on('request', (r) => r.url().includes('/api/') && seen.push(r.method() + ' ' + new URL(r.url()).pathname))
  return seen
}
async function fillCommitment(page: Page) {
  await page.getByLabel('Name', { exact: true }).fill('Gym membership')
  await page.getByLabel('Amount per due date').fill('12.50')
  await page.getByLabel('Currency').fill('EUR')
  await page.getByLabel('Day of the month').fill('5')
  await page.getByLabel('Start date').fill('2026-11-01')
}
const notice = (page: Page) => page.locator('[data-session-ended]')
async function shots(page: Page, name: string) {
  const dir = process.env.SESSION_SHOTS_DIR
  if (!dir) return
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height })
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.waitForTimeout(400) // colour transitions
      await page.screenshot({ path: `${dir}/${name}-${width}-${colorScheme}.png` })
    }
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1280, height: 720 })
}

test('ended elsewhere, on a read page: sign-in with a notice, and back to the same page', async ({ page, browser }) => {
  await open(page, ports.elsewhere, '/commitments')
  await endElsewhere(browser, ports.elsewhere)
  await page.getByRole('link', { name: 'Accounts' }).first().click()
  await expect(page.getByText('Your session ended. Sign in again')).toBeVisible()
  await expect(page).toHaveURL(/\/sign-in\?/)
  const asked = apiRequests(page)
  await page.waitForTimeout(1500)
  expect(asked, 'no redirect loop').toEqual([])
  await shots(page, 'sign-in-after')
  await signIn(page)
  await expect(page).toHaveURL(url(ports.elsewhere) + '/accounts')
})

test('ended elsewhere, during a save of a form without a guard: the text stays, read-only, and nothing more is sent', async ({ page, browser }) => {
  await open(page, ports.elsewhere, '/commitments/new')
  const name = page.getByLabel('Name', { exact: true })
  await fillCommitment(page)
  await endElsewhere(browser, ports.elsewhere)
  await page.getByRole('button', { name: /^(Create|Add|Save)/ }).last().click()
  await expect(notice(page)).toBeFocused()
  await expect(name).toHaveValue('Gym membership')
  await expect(name).not.toBeEditable()
  await expect(page.getByRole('button', { name: /^(Create|Add|Save)/ }).last()).toBeDisabled()
  const asked = apiRequests(page)
  await name.press('Enter')
  await comeBack(page)
  await page.waitForTimeout(1000)
  expect(asked).toEqual([])
  await shots(page, 'held-form')
  await notice(page).getByRole('button', { name: 'Sign in again' }).click()
  await signIn(page)
  await expect(page).toHaveURL(url(ports.elsewhere) + '/commitments/new')
  await expect(name).toHaveValue('')
  await expect(name).toBeEditable()
})

test('ended elsewhere, with an open Sheet with edits: the notice is in the Sheet and its button works', async ({ page, browser }) => {
  await open(page, ports.elsewhere, '/account/tokens')
  await page.getByRole('button', { name: 'Create token' }).click()
  const sheet = page.getByRole('dialog', { name: 'Create a token' })
  await sheet.getByLabel('Name').fill('backup job')
  await endElsewhere(browser, ports.elsewhere)
  await sheet.getByRole('checkbox', { name: 'Read Commitments' }).check()
  await sheet.getByRole('button', { name: 'Create token' }).click()
  await expect(sheet.locator('[data-session-ended]')).toBeFocused()
  await expect(sheet.getByLabel('Name')).toHaveValue('backup job')
  await page.keyboard.press('Escape')
  await page.mouse.click(20, 300)
  await expect(sheet).toBeVisible()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await shots(page, 'held-sheet')
  await sheet.getByRole('button', { name: 'Sign in again' }).click()
  await signIn(page)
  await expect(page).toHaveURL(url(ports.elsewhere) + '/account/tokens')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('expired, on a read page: sign-in, and back to the same page', async ({ page }) => {
  await open(page, ports.expiry, '/commitments')
  await page.waitForTimeout((IDLE_SECONDS + 2) * 1000)
  await page.getByRole('link', { name: 'Accounts' }).first().click()
  await expect(page.getByText('Your session ended. Sign in again')).toBeVisible()
  await signIn(page)
  await expect(page).toHaveURL(url(ports.expiry) + '/accounts')
})

test('expired, during a save: the typed text stays until the person signs in again', async ({ page }) => {
  await open(page, ports.expiry, '/commitments/new')
  const name = page.getByLabel('Name', { exact: true })
  await fillCommitment(page)
  await page.waitForTimeout((IDLE_SECONDS + 2) * 1000)
  await page.getByRole('button', { name: /^(Create|Add|Save)/ }).last().click()
  await expect(notice(page)).toBeVisible()
  await expect(name).toHaveValue('Gym membership')
  await notice(page).getByRole('button', { name: 'Sign in again' }).click()
  await signIn(page)
  await expect(page).toHaveURL(url(ports.expiry) + '/commitments/new')
})
