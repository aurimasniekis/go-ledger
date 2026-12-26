import { boxesTogether } from './boxes'
import { spawn, type ChildProcess } from 'node:child_process'
import type { Browser, Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectNoticeButtonClear } from './reflow'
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
async function fillCommitment(page: Page, start = '2026-11-01', day = '5') {
  await page.getByLabel('Name', { exact: true }).fill('Gym membership')
  await page.getByLabel('Amount per due date').fill('12.50')
  await page.getByLabel('Currency').fill('EUR')
  await page.getByLabel('Day of the month').fill(day)
  await page.getByLabel('Start date').fill(start)
}
const notice = (page: Page) => page.locator('[data-session-ended]')
async function shots(page: Page, name: string) {
  const dir = process.env.SESSION_SHOTS_DIR
  if (!dir) return
  // The last size is a phone's narrowest with the text at 200 %.
  for (const [width, height, text] of [[1440, 900, 100], [390, 844, 100], [320, 640, 200]] as const) {
    await page.setViewportSize({ width, height })
    await page.evaluate((t) => (document.documentElement.style.fontSize = t + '%'), text)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      // As the notice does when it appears: below lg its top is brought into view.
      if (width < 1024 && (await notice(page).count()) > 0) await notice(page).evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await page.waitForTimeout(400) // colour transitions
      await page.screenshot({ path: `${dir}/${name}-${width}-${colorScheme}.png` })
    }
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await page.evaluate(() => (document.documentElement.style.fontSize = ''))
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

/** Escape from the notice, which has the focus, and from the field itself. */
async function escapeKeeps(page: Page, browser: Browser, dialog: Locator, field: Locator, typed: string) {
  await endElsewhere(browser, ports.elsewhere)
  await comeBackLater(page)
  await expect(dialog.locator('[data-session-ended]')).toBeFocused()
  for (const target of [notice(page), notice(page).getByRole('button', { name: 'Sign in again' }), field]) {
    await target.press('Escape')
    // A dialog closes on the next frames: give it the time to, so that staying open means something.
    await page.waitForTimeout(300)
    await expect(dialog).toBeVisible()
    await expect(field).toHaveValue(typed)
  }
  await notice(page).getByRole('button', { name: 'Sign in again' }).click()
  await signIn(page)
}

test('Escape on a held page closes no dialog, so what was typed in it stays', async ({ page, browser }) => {
  await page.clock.install()
  await open(page, ports.elsewhere, '/merchants')
  const id = await page.evaluate(async () => {
    const s = await (await fetch('/api/v1/auth/session')).json()
    const r = await fetch('/api/v1/merchants', { method: 'POST', headers: { 'X-CSRF-Token': s.csrf_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ display_name: 'Bakery' }) })
    return (await r.json()).id as string
  })
  await page.goto(url(ports.elsewhere) + '/merchants/' + id)
  await page.getByRole('button', { name: 'Rename', exact: true }).click()
  const rename = page.getByRole('dialog', { name: 'Rename Bakery' })
  const name = rename.getByRole('textbox')
  await name.fill('The corner bakery')
  await escapeKeeps(page, browser, rename, name, 'The corner bakery')
  await expect(page).toHaveURL(url(ports.elsewhere) + '/merchants/' + id)
})

test('Escape on a held page closes no sheet, so what was typed in it stays', async ({ page, browser }) => {
  await page.clock.install()
  await open(page, ports.elsewhere, '/commitments')

  // Next month's first day: its occurrence is upcoming on any day this runs. A fixed earlier start date would make this
  // month's occurrence fall before the commitment was created, which is "not recorded" and offers no later plan.
  const next = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toISOString().slice(0, 7)
  await page.goto(url(ports.elsewhere) + '/commitments/new')
  await fillCommitment(page, next + '-01', '1')
  await page.getByRole('button', { name: 'Create commitment' }).click()
  await expect(page.getByText('Commitment created.').first()).toBeVisible()
  await page.goto(url(ports.elsewhere) + '/month?month=' + next)
  await page.getByRole('button', { name: /^Actions for Gym membership/ }).first().click()
  await page.getByRole('menuitem', { name: 'Plan a later date' }).click()
  const plan = page.getByRole('dialog', { name: 'Plan a later date' })
  const reason = plan.getByLabel(/Reason/)
  await reason.fill('salary arrives late')
  await escapeKeeps(page, browser, plan, reason, 'salary arrives late')
  await expect(page).toHaveURL(url(ports.elsewhere) + '/month?month=' + next)
})

/** The app asks for the session again when the window is come back to and what it holds is stale (30 s). */
async function comeBackLater(page: Page) {
  await page.clock.fastForward('00:31')
  await comeBack(page)
}

test('an open actions menu closes, so the held page can be left by keyboard and by mouse', async ({ page, browser }) => {
  await page.clock.install()
  await open(page, ports.elsewhere, '/merchants')
  const id = await page.evaluate(async () => {
    const s = await (await fetch('/api/v1/auth/session')).json()
    const r = await fetch('/api/v1/merchants', { method: 'POST', headers: { 'X-CSRF-Token': s.csrf_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ display_name: 'Corner Shop' }) })
    return (await r.json()).id as string
  })
  for (const by of ['keyboard', 'mouse'] as const) {
    await page.goto(url(ports.elsewhere) + '/merchants/' + id)
    const alias = page.getByLabel('Add an alias')
    await alias.fill('corner shop 24')
    await page.getByRole('button', { name: 'Actions for Corner Shop' }).click()
    await expect(page.getByRole('menu')).toBeVisible()
    await endElsewhere(browser, ports.elsewhere)
    await comeBackLater(page)
    await expect(notice(page)).toBeFocused()
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(alias).toHaveValue('corner shop 24')
    if (by === 'keyboard') {
      await shots(page, 'held-after-menu')
      await notice(page).focus()
      await page.keyboard.press('Tab')
      await expect(notice(page).getByRole('button', { name: 'Sign in again' })).toBeFocused()
      await page.keyboard.press('Enter')
    } else {
      await notice(page).getByRole('button', { name: 'Sign in again' }).click()
    }
    await signIn(page)
    await expect(page).toHaveURL(url(ports.elsewhere) + '/merchants/' + id)
  }
})

test('on a phone, the More sheet closes and the notice is reached by touch', async ({ browser }) => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await phone.newPage()
  await page.clock.install()
  await open(page, ports.elsewhere, '/commitments/new')
  await fillCommitment(page)
  await page.getByRole('button', { name: /^More/ }).tap()
  await expect(page.getByRole('dialog', { name: 'More' })).toBeVisible()
  await endElsewhere(browser, ports.elsewhere)
  await comeBackLater(page)
  await expect(notice(page)).toBeFocused()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(notice(page)).toBeInViewport()
  await shots(page, 'held-after-more')
  await page.setViewportSize({ width: 390, height: 844 })
  await notice(page).getByRole('button', { name: 'Sign in again' }).tap()
  await expect(page).toHaveURL(/\/sign-in\?/)
  await phone.close()
})

test('a token or a setup key on screen is removed, and the notice says what to do', async ({ page, browser }) => {
  await page.clock.install()
  await open(page, ports.elsewhere, '/account/tokens')
  await page.getByRole('button', { name: 'Create token' }).click()
  const sheet = page.getByRole('dialog', { name: 'Create a token' })
  await sheet.getByLabel('Name').fill('ci')
  await sheet.getByRole('checkbox', { name: 'Read Commitments' }).check()
  await sheet.getByRole('button', { name: 'Create token' }).click()
  await expect(page.getByRole('list', { name: 'API token' })).toBeVisible()
  await endElsewhere(browser, ports.elsewhere)
  await comeBackLater(page)
  await expect(notice(page)).toContainText('revoke it and create a new one')
  await expect(page.getByRole('list', { name: 'API token' })).toHaveCount(0)
  await shots(page, 'token-removed')
  // At 320 px with 200 % text the button is on the screen, clear of the tab bar.
  await page.setViewportSize({ width: 320, height: 640 })
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  await notice(page).evaluate((el) => el.scrollIntoView({ block: 'start' }))
  const [bar, button] = await boxesTogether(page, page.getByRole('navigation', { name: 'Main' }).last(), notice(page).getByRole('button', { name: 'Sign in again' }))
  expect(button.y + button.height).toBeLessThanOrEqual(bar.y)
  expect(await expectNoticeButtonClear(page, 'the notice at 320 px, 200%'), 'the notice is taller than the screen').toBeGreaterThan(0)
  await page.evaluate(() => (document.documentElement.style.fontSize = ''))
  await page.setViewportSize({ width: 1280, height: 720 })
  await notice(page).getByRole('button', { name: 'Sign in again' }).click()
  await signIn(page)
  await expect(page).toHaveURL(url(ports.elsewhere) + '/account/tokens')

  await page.goto(url(ports.elsewhere) + '/account/security')
  await page.getByRole('button', { name: 'Set up an authenticator' }).click()
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page.getByLabel('Setup key', { exact: true })).toBeVisible()
  await endElsewhere(browser, ports.elsewhere)
  await comeBackLater(page)
  await expect(notice(page)).toContainText('Two-factor sign-in has not changed')
  await expect(page.getByLabel('Setup key', { exact: true })).toHaveCount(0)
  await shots(page, 'setup-key-removed')
})

test('on a wide screen the page does not move when the notice appears, and nothing lies under it', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.clock.install()
  await open(page, ports.elsewhere, '/commitments/new')
  await fillCommitment(page)
  const currency = page.getByLabel('Currency')
  await page.evaluate(() => window.scrollTo(0, 300))
  const top = async () => Math.round((await currency.boundingBox())!.y)
  const before = await top()
  await endElsewhere(browser, ports.elsewhere)
  await comeBackLater(page)
  await expect(notice(page)).toBeFocused()
  expect(Math.abs((await top()) - before), 'the page stays where it was').toBeLessThanOrEqual(1)
  const bottom = async () => (await notice(page).boundingBox())!.y + (await notice(page).boundingBox())!.height
  const preview = page.getByRole('heading', { name: 'Preview' })
  await expect.poll(async () => (await preview.boundingBox())!.y - (await bottom())).toBeGreaterThanOrEqual(0)
  if (process.env.SESSION_SHOTS_DIR) await page.screenshot({ path: `${process.env.SESSION_SHOTS_DIR}/held-form-scrolled-1440-light.png` })
  // Reached backwards with the keyboard, a field does not end up under the notice.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await page.getByLabel('Start date').focus()
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Shift+Tab')
    const box = await page.evaluate(() => {
      const el = document.activeElement!
      const n = document.querySelector('[data-session-ended]')!
      return n.contains(el) || !el.closest('main form') ? null : el.getBoundingClientRect().top - n.getBoundingClientRect().bottom
    })
    if (box !== null) expect(box).toBeGreaterThanOrEqual(0)
  }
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
