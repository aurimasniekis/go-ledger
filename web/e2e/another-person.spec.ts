import { spawn, type ChildProcess } from 'node:child_process'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { JOURNEY_PASSWORD, JOURNEY_USER } from './journey-data.mjs'

// Somebody else signs in from a second tab of the same browser (ADR-0117), against the real binary.
// Ports of its own (management on +10, the simulated bank on +1): keep clear of the other specs' and playwright.config.ts.
const port = 18151
const url = `http://127.0.0.1:${port}`
const OTHER = 'second'
const TYPED = 'Private therapy label'
let server: ChildProcess

// One server on fixed ports: the tests of this file stay in one worker.
test.describe.configure({ mode: 'default' })

test.beforeAll(async () => {
  server = spawn('node', ['e2e/journey-server.mjs', process.env.E2E_LEDGER_BIN ?? '../bin/ledger'], {
    env: { ...process.env, JOURNEY_LEDGER_PORT: String(port), JOURNEY_BANK_PORT: String(port + 1), JOURNEY_SCENARIO: 'commitments', JOURNEY_SECOND_USER: OTHER },
    stdio: 'inherit',
  })
  await expect.poll(async () => (await fetch(url).catch(() => null))?.status, { timeout: 30_000 }).toBe(200)
})
test.afterAll(() => void server.kill('SIGTERM'))

async function signIn(page: Page, name: string) {
  await page.getByLabel('Username').fill(name)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  // The account menu, not the button gone: its name changes while the request is out.
  await expect(page.getByRole('button', { name: 'Account menu' }).first()).toBeVisible()
}

test('the first person’s page is replaced, and its waiting save is never sent', async ({ context, page }) => {
  await page.goto(url + '/organisation?kind=label')
  await signIn(page, JOURNEY_USER)
  await page.getByRole('button', { name: 'Add label' }).first().click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Name').fill(TYPED)
  // The first tab's browser reports no network while the server answers (ADR-0116): its save waits.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    window.dispatchEvent(new Event('offline'))
  })
  await form.getByRole('button', { name: 'Add label' }).click()
  await expect(form.getByRole('button', { name: 'Saving…' })).toBeVisible()

  const prompts: string[] = []
  page.on('dialog', (d) => {
    prompts.push(d.type())
    void d.accept()
  })
  const second = await context.newPage()
  await second.goto(url + '/')
  await second.getByRole('button', { name: /account/i }).first().click()
  await second.getByRole('button', { name: 'Sign out' }).click()
  await expect(second.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  // Signing out tells the first tab nothing: it still holds what was typed.
  await expect(form.getByLabel('Name')).toHaveValue(TYPED)

  // Every request of the first tab from here on, until it has loaded a new page.
  const fromFirstPage: string[] = []
  let replaced = false
  page.on('framenavigated', (f) => f === page.mainFrame() && (replaced = true))
  page.on('request', (r) => !replaced && !r.isNavigationRequest() && r.url().includes('/api/') && fromFirstPage.push(r.method() + ' ' + new URL(r.url()).pathname))
  // The second tab held the first person too: what it shows now is a new page at Home.
  await signIn(second, OTHER)

  await expect(page).toHaveURL(url + '/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.locator('body')).not.toContainText(TYPED)
  expect(fromFirstPage).toEqual([])
  expect(prompts).toEqual([])
  const made = await second.evaluate(async () => JSON.stringify(await (await fetch('/api/v1/labels')).json()))
  expect(made).not.toContain(TYPED)
})

test('a tab waiting at sign-in does not open the first person’s address for the second', async ({ context, page }) => {
  await page.goto(url + '/transactions?q=private+therapy')
  await signIn(page, JOURNEY_USER)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  const second = await context.newPage()
  await second.goto(url + '/')
  await second.getByRole('button', { name: /account/i }).first().click()
  await second.getByRole('button', { name: 'Sign out' }).click()
  await expect(second.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await page.reload()
  await expect(page).toHaveURL(/\/sign-in\?redirect=.*therapy/)
  await signIn(second, OTHER)

  const asked: string[] = []
  page.on('request', (r) => r.url().includes('therapy') && !r.url().includes('/sign-in') && asked.push(r.url()))
  await page.reload()
  await expect(page).toHaveURL(url + '/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  expect(asked).toEqual([])
})
