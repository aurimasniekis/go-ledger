import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { ASK_BANK_PORT, ASK_LEDGER_PORT, JOURNEY_PASSWORD, JOURNEY_USER, journeyDates } from './journey-data.mjs'

// "Ask for suggestions" (ADR-0120): the real ledger binary with its embedded UI, a simulated bank and a model double in
// the provider's place (journey-server.mjs, scenario "ask"). No request leaves the machine. The transactions are
// imported before the consent is recorded, so the pass that follows a refresh asks about none of them.
test.use({ baseURL: `http://127.0.0.1:${ASK_LEDGER_PORT}`, timezoneId: 'UTC' })

const d = journeyDates()
const asked = async () => (await (await fetch(`http://127.0.0.1:${ASK_BANK_PORT + 1}/__control/asked`)).json()) as { transaction: Record<string, string>; candidates: unknown[] }[]

async function post(page: Page, path: string, data: Record<string, unknown>) {
  const session = await (await page.request.get('/api/v1/auth/session')).json()
  const res = await page.request.post(path, { data, headers: { 'X-CSRF-Token': session.csrf_token } })
  expect(res.ok(), await res.text()).toBe(true)
}

const axe = async (page: Page, label: string) => {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(results.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).join(' | ')), label).toEqual([])
}

test('ask about stored transactions: the reason, the count, the run, a suggestion, accept', async ({ page }) => {
  test.slow()
  await test.step('sign in, import the bank and make a category', async () => {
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
    await post(page, '/api/v1/categories', { name: 'Housing' })
  })

  const ask = page.getByRole('button', { name: 'Ask for suggestions' })
  const dialog = page.getByRole('dialog', { name: 'Ask for suggestions' })
  await test.step('without a consent the page and the dialog say so, and nothing can be asked', async () => {
    await page.goto('/suggestions')
    const empty = page.getByRole('region', { name: 'Nothing to review' })
    await expect(empty).toContainText('No consent covers what would be sent')
    await ask.click()
    await expect(dialog.getByRole('button', { name: 'Ask', exact: true })).toBeDisabled()
    await expect(dialog).toContainText('Nothing can be asked')
    await axe(page, 'dialog when nothing can run')
    await page.keyboard.press('Escape')
    await expect(ask).toBeFocused()
    expect(await asked()).toHaveLength(0)
  })

  await post(page, '/api/v1/decision-consents', { provider: 'openai', purpose: 'categorisation', terms: 'e2e', fields: ['description', 'amount', 'currency', 'booking_date', 'merchant_name', 'candidate_names'] })

  await test.step('the count follows how far back, and a preview sends nothing', async () => {
    await page.reload()
    await ask.click()
    await dialog.getByRole('radio', { name: 'Everything' }).check()
    await expect(dialog.getByRole('button', { name: 'Ask about 4 transactions' })).toBeEnabled()
    // Nothing is booked from today on: the data is all in the previous month.
    await dialog.getByRole('radio', { name: 'From a date' }).check()
    await dialog.getByRole('textbox', { name: 'From date' }).fill(d.day(10))
    await dialog.getByRole('textbox', { name: 'From date' }).blur()
    await expect(dialog.getByRole('button', { name: 'Ask about 2 transactions' })).toBeEnabled()
    await dialog.getByRole('radio', { name: 'Everything' }).check()
    await expect(dialog.getByTestId('ask-sends')).toContainText('go to openai/test-model.')
    await axe(page, 'dialog')
    expect(await asked()).toHaveLength(0)
  })

  await test.step('start, see it run, reload, and see the suggestions and the result', async () => {
    await dialog.getByRole('button', { name: 'Ask about 4 transactions' }).click()
    await expect(page.getByRole('heading', { name: 'Asking for suggestions' })).toBeVisible()
    await page.reload()
    await expect(page.getByTestId('run-panel')).toBeVisible()
    await expect(page.getByRole('article').first()).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Finished asking' })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('run-panel')).toContainText('Categories: asked about 4 transactions (4 suggestions to review).')
    await expect(page.getByRole('article')).toHaveCount(4)
    expect(await asked()).toHaveLength(4)
    // Each card says which transaction it is about, not only its identifier.
    const facts = page.getByTestId('suggestion-transaction')
    await expect(facts).toHaveCount(4)
    await expect(facts.first().getByRole('link')).toHaveAttribute('href', /^\/transactions\/[0-9A-Z]{26}$/)
    await expect(facts.first()).toContainText('EUR')
    await axe(page, 'suggestions to review')
  })

  await test.step('accept one; asking again has nothing to ask', async () => {
    await page.getByRole('article').first().getByRole('button', { name: 'Accept' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Accepted: category Housing' })).toBeVisible()
    await ask.click()
    await dialog.getByRole('radio', { name: 'Everything' }).check()
    await expect(dialog).toContainText('There is nothing to ask about in this time.')
    await expect(dialog.getByRole('button', { name: 'Ask', exact: true })).toBeDisabled()
    expect(await asked()).toHaveLength(4)
  })
})
