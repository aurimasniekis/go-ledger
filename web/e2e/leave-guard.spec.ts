import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

// Leaving a commitment's page with typed text (ADR-0118), in a real browser against the embedded UI with the API stubbed:
// a link, Back, reload and sign-out ask first, and End and Delete are off within the keystroke that makes the form dirty.
// LEAVE_SHOTS_DIR, when set, receives screenshots of the two questions for reviewers.
const now = '2026-11-21T10:00:00Z'
const rent = {
  id: 'c-rent', name: 'Rent', kind: 'service', amount: { amount: '800.00', currency: 'EUR' },
  schedule: { version: 1, frequency: 'monthly', interval: 1, day: 2 }, start_date: '2026-01-01', end_date: null, priority: 'essential',
  notes: null, match_tolerance: null, leeway: null, version: 1, created_at: now, updated_at: now,
}

async function stub(page: Page) {
  const s = { held: { ...rent }, signedOut: false, /** The answer to an edit is lost. */ losing: false }
  const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route('**/api/v1/auth/session', (r) =>
    s.signedOut
      ? r.fulfill(json(401, { code: 'unauthenticated', message: 'sign in', request_id: 'r' }))
      : r.fulfill(json(200, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
          session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/auth/sign-out', (r) => {
    s.signedOut = true
    return r.fulfill({ status: 204 })
  })
  await page.route('**/api/v1/me', (r) => r.fulfill(json(200, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['commitments:read', 'commitments:write'], username: 'alice', display_name: null, reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-21' } })))
  await page.route(/\/api\/v1\/commitments(\?.*)?$/, (r) => r.fulfill(json(200, { items: [s.held], next_cursor: null })))
  await page.route('**/api/v1/commitments/c-rent', (r) => {
    const req = r.request()
    if (req.method() === 'GET') return r.fulfill(json(200, s.held))
    if (s.losing) return r.abort()
    const { version, ...body } = req.postDataJSON() as { version: number }
    s.held = { ...s.held, ...body, version: version + 1 }
    return r.fulfill(json(200, s.held))
  })
  return s
}

const ask = (page: Page, name = 'Leave without saving?') => page.getByRole('alertdialog', { name })
/** Opened through an in-app link, so that Back stays inside the app. */
async function open(page: Page) {
  await page.goto('/commitments')
  await page.getByRole('link', { name: 'Rent', exact: true }).first().click()
  await expect(page.getByLabel('Name')).toBeEnabled()
}
const signOut = async (page: Page) => {
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
}
const shot = async (page: Page, name: string) => {
  const dir = process.env.LEAVE_SHOTS_DIR
  if (!dir) return
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await page.screenshot({ path: `${dir}/${name}-${scheme}.png` })
  }
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`typed text on a commitment is asked about on Back, a link, reload and sign-out at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await stub(page)
    await open(page)
    const name = page.getByLabel('Name')
    await name.fill('Rent two')

    await page.goBack()
    await expect(ask(page)).toBeVisible()
    await shot(page, `typed-${width}`)
    await page.keyboard.press('Escape')
    await expect(ask(page)).toBeHidden()
    await expect(name).toHaveValue('Rent two')

    await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Commitments' }).click()
    await ask(page).getByRole('button', { name: 'Stay' }).click()

    const prompts: string[] = []
    page.on('dialog', (d) => {
      prompts.push(d.type())
      void d.dismiss()
    })
    await page.reload({ timeout: 2000 }).catch(() => {})
    expect(prompts).toEqual(['beforeunload'])

    await signOut(page)
    await ask(page).getByRole('button', { name: 'Stay' }).click()
    await expect(page.getByRole('button', { name: 'Account menu' })).toBeFocused()
    await expect(name).toHaveValue('Rent two')
    await signOut(page)
    await ask(page).getByRole('button', { name: 'Leave without saving' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible()
  })
}

test('an untouched or just saved commitment is left without a question, one with a lost answer with other words', async ({ page }) => {
  const s = await stub(page)
  await open(page)
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Commitments' })).toBeVisible()
  await page.goForward()
  await page.getByLabel('Name').fill('Rent two')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Changes saved.' })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Commitments' })).toBeVisible()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)

  await page.goForward()
  s.losing = true
  await page.getByLabel('Name').fill('Rent three')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Not confirmed', { exact: true })).toBeVisible()
  await page.goBack()
  await expect(ask(page, 'Leave this page?')).toContainText('may be saved')
  await shot(page, 'sent-1280')
  await ask(page, 'Leave this page?').getByRole('button', { name: 'Leave anyway' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Commitments' })).toBeVisible()
})

test('End and Delete are off within the keystroke that makes the form dirty', async ({ page }) => {
  await stub(page)
  await open(page)
  await expect(page.getByRole('button', { name: 'End commitment' })).toBeEnabled()
  // In the browser's own task, as a press that comes right after the letter: nothing left for later has run.
  const off = await page.getByLabel('Name').evaluate((el: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, 'Rent!')
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return [...document.querySelectorAll('button')].filter((b) => /^(End|Delete) commitment$/.test(b.textContent ?? '')).map((b) => b.disabled)
  })
  expect(off).toEqual([true, true])
})
