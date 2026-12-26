import { boxesTogether } from './boxes'
import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page, Route } from '@playwright/test'
import { expect, test } from './fixtures'

// The browser's "no network" report (ADR-0116), against the embedded UI with the API stubbed in the browser: the question
// before a sign-out discards a waiting save, a sign-out that fails, a page with nothing to show and a session check being
// tried again. OFFLINE_SHOTS_DIR, when set, receives the captures.
const SIGNED_OUT_UNKNOWN = 'Not confirmed: there is no connection to the server. It is not known whether you were signed out: reload the page to check.'
const now = '2026-11-21T10:00:00Z'
const answer = (r: Route, status: number, body?: unknown) => r.fulfill({ status, contentType: 'application/json', body: body === undefined ? undefined : JSON.stringify(body) })

async function stub(page: Page) {
  const state = { signedOut: false, archived: 0 }
  await page.route('**/api/v1/**', (r) => answer(r, 200, { items: [], next_cursor: null }))
  const user = (id: string, username: string) => ({ id, username, display_name: null, role: 'administrator', version: 1, disabled: false, disabled_at: null, two_factor_enabled: false, sso_linked: false, password_changed_at: now, last_sign_in_at: now, created_at: now, updated_at: now })
  await page.route(/\/api\/v1\/users(\?.*)?$/, (r) => answer(r, 200, { items: [user('u1', 'alice'), user('u2', 'bob')], next_cursor: null }))
  await page.route('**/api/v1/auth/session', (r) =>
    state.signedOut
      ? answer(r, 401, { code: 'unauthenticated', message: 'sign in' })
      : answer(r, 200, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
          session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } }))
  await page.route('**/api/v1/me', (r) => answer(r, 200, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['organisation:read', 'organisation:write', 'users:read', 'users:write'], username: 'alice', display_name: 'Alice Example' }))
  await page.route('**/api/v1/auth/methods', (r) => answer(r, 200, { password: { enabled: true }, oidc: { enabled: false, name: null, authorize_url: null } }))
  await page.route(/\/api\/v1\/labels(\?.*)?$/, (r) =>
    answer(r, 200, { items: [{ id: 'l1', kind: 'label', name: 'Tax', parent_id: null, archived: false, archived_at: null, version: 1, created_at: now, updated_at: now, used_by: 2 }], next_cursor: null }))
  await page.route('**/api/v1/labels/l1/archive', (r) => {
    state.archived++
    return answer(r, 500, { code: 'internal', message: 'not needed' })
  })
  await page.route('**/api/v1/auth/sessions', (r) =>
    answer(r, 200, { items: [{ id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' }] }))
  await page.route('**/api/v1/auth/sign-out', (r) => {
    state.signedOut = true
    return answer(r, 204)
  })
  return state
}

/** The report alone: requests still get through, as to a Ledger on the same machine. */
const reportOffline = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    dispatchEvent(new Event('offline'))
  })

const reportOnline = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
    dispatchEvent(new Event('online'))
  })

/** A request left unanswered until the test ends it. */
async function hold(page: Page, url: string | RegExp) {
  let held: Route | undefined
  await page.route(url, (r) => {
    held = r
  })
  return async () => {
    await expect.poll(() => !!held).toBe(true)
    return held!
  }
}

async function archiveTax(page: Page) {
  await page.getByRole('button', { name: 'Actions for Tax' }).click()
  await page.getByRole('menuitem', { name: 'Archive' }).click()
}

async function disableAlice(page: Page) {
  await page.getByRole('button', { name: 'Actions for alice' }).click()
  await page.getByRole('menuitem', { name: 'Disable' }).click()
}

async function openMenuSignOut(page: Page) {
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
}

async function capture(page: Page, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === 1).map((a) => a.finished.catch(() => {}))))
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    expect.soft(violations.map((v) => v.id), name + ' ' + colorScheme + ': axe violations').toEqual([])
    const dir = process.env.OFFLINE_SHOTS_DIR
    if (dir) await page.screenshot({ path: dir + '/' + name + '-' + page.viewportSize()!.width + '-' + colorScheme + '.png' })
  }
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test.describe(width + ' x ' + height, () => {
    test.use({ viewport: { width, height } })

    test('signing out while a save waits asks first; the second press discards it', async ({ page }) => {
      const state = await stub(page)
      await page.goto('/organisation?kind=label')
      await expect(page.getByRole('button', { name: 'Actions for Tax' })).toBeVisible()
      await reportOffline(page)
      await page.getByRole('button', { name: 'Actions for Tax' }).click()
      await page.getByRole('menuitem', { name: 'Archive' }).click()
      await page.getByRole('button', { name: 'Account menu' }).click()
      await page.getByRole('button', { name: 'Sign out' }).click()
      const question = page.getByRole('alertdialog', { name: 'Sign out and discard what is not saved?' })
      await expect(question).toContainText('1 change is not saved yet')
      await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused()
      expect(state.signedOut).toBe(false)
      await capture(page, 'sign-out-question')
      await question.getByRole('button', { name: 'Sign out and discard' }).click()
      await expect(page.getByText('You signed out.')).toBeVisible()
      expect(state.archived).toBe(0)
    })

    test('the Sessions page asks the same question, and a failed sign-out is said in it', async ({ page }) => {
      const state = await stub(page)
      await page.route('**/api/v1/auth/sessions/s1', (r) => r.abort())
      await page.goto('/organisation?kind=label')
      await expect(page.getByRole('button', { name: 'Actions for Tax' })).toBeVisible()
      await reportOffline(page)
      await page.getByRole('button', { name: 'Actions for Tax' }).click()
      await page.getByRole('menuitem', { name: 'Archive' }).click()
      await page.getByRole('button', { name: 'Account menu' }).click()
      await page.getByRole('link', { name: 'Sessions' }).click()
      await page.getByRole('button', { name: 'Sign out of this session' }).click()
      const question = page.getByRole('alertdialog', { name: 'Sign out and discard what is not saved?' })
      await expect(question).toContainText('1 change is not saved yet')
      await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused()
      await capture(page, 'sessions-sign-out-question')
      await question.getByRole('button', { name: 'Sign out and discard' }).click()
      await expect(question.getByRole('alert')).toContainText(SIGNED_OUT_UNKNOWN)
      await expect(question).toContainText('1 change is not saved yet')
      await capture(page, 'sign-out-failed-in-question')
      expect(state.signedOut).toBe(false)
      expect(state.archived).toBe(0)
    })

    for (const refused of [false, true]) {
      test('after a failed sign-out the question says what became of the change: ' + (refused ? 'refused' : 'sent'), async ({ page }) => {
        await stub(page)
        await page.route('**/api/v1/labels/l1/archive', (r) => (refused ? answer(r, 409, { code: 'conflict', message: 'It was changed elsewhere' }) : answer(r, 200, { id: 'l1', kind: 'label', name: 'Tax', parent_id: null, archived: true, archived_at: now, version: 2, created_at: now, updated_at: now, used_by: 2 })))
        const signOut = await hold(page, '**/api/v1/auth/sign-out')
        await page.goto('/organisation?kind=label')
        await expect(page.getByRole('button', { name: 'Actions for Tax' })).toBeVisible()
        await reportOffline(page)
        await archiveTax(page)
        await openMenuSignOut(page)
        await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out and discard' }).click()
        const sent = page.waitForResponse('**/api/v1/labels/l1/archive')
        await reportOnline(page)
        await sent
        await (await signOut()).abort()
        const question = page.getByRole('alertdialog', { name: 'Sign out?' })
        await expect(question.getByRole('alert')).toContainText(SIGNED_OUT_UNKNOWN)
        await expect(question).toContainText('What was waiting has been sent.')
        await expect(question).toContainText(refused ? '1 change was not saved: It was changed elsewhere.' : 'Choose Cancel to check that it was saved.')
        await capture(page, 'sign-out-failed-after-' + (refused ? 'refused' : 'sent'))
      })
    }

    test('after a failed sign-out the Sessions page says the change was sent', async ({ page }) => {
      await stub(page)
      await page.route('**/api/v1/labels/l1/archive', (r) => answer(r, 200, { id: 'l1', kind: 'label', name: 'Tax', parent_id: null, archived: true, archived_at: now, version: 2, created_at: now, updated_at: now, used_by: 2 }))
      const signOut = await hold(page, '**/api/v1/auth/sessions/s1')
      await page.goto('/organisation?kind=label')
      await expect(page.getByRole('button', { name: 'Actions for Tax' })).toBeVisible()
      await reportOffline(page)
      await archiveTax(page)
      await page.getByRole('button', { name: 'Account menu' }).click()
      await page.getByRole('link', { name: 'Sessions' }).click()
      await page.getByRole('button', { name: 'Sign out of this session' }).click()
      await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out and discard' }).click()
      await reportOnline(page)
      await (await signOut()).abort()
      const question = page.getByRole('alertdialog', { name: 'Sign out of this session?' })
      await expect(question).toContainText('What was waiting has been sent. Choose Cancel to check that it was saved. You will be signed out of this browser')
      await capture(page, 'sessions-sign-out-failed-after-sent')
    })

    /** Opens the question before disabling your own account on the Users page, against a server that cannot be reached. */
    const askToDisableOwn = async (page: Page) => {
      await stub(page)
      await page.route('**/api/v1/users/u1', (r) => r.abort())
      await page.goto('/admin/users')
      await expect(page.getByRole('button', { name: 'Actions for alice' })).toBeVisible()
      await disableAlice(page)
      const plain = page.getByRole('alertdialog', { name: 'Disable your own account?' })
      await expect(plain).toBeVisible()
      return plain
    }

    test('the question before disabling your own account, without a save waiting, before and after a failure', async ({ page }) => {
      const plain = await askToDisableOwn(page)
      await capture(page, 'disable-own')
      await plain.getByRole('button', { name: 'Disable my account' }).click()
      await expect(plain.getByRole('alert')).toContainText('Not confirmed: there is no connection to the server. It is not known whether your account was disabled: reload the page to check.')
      await capture(page, 'disable-own-failed')
    })

    test('the question before disabling your own account, with a save waiting, after a failure', async ({ page }) => {
      const plain = await askToDisableOwn(page)
      await plain.getByRole('button', { name: 'Disable my account' }).click()
      await expect(plain.getByRole('alert')).toContainText('Not confirmed: there is no connection to the server. It is not known whether your account was disabled: reload the page to check.')
      await plain.getByRole('button', { name: 'Cancel' }).click()
      // A save waiting from another page: the Users page itself takes no second change while one of its own waits.
      await page.goto('/organisation?kind=label')
      await expect(page.getByRole('button', { name: 'Actions for Tax' })).toBeVisible()
      await reportOffline(page)
      await archiveTax(page)
      await page.evaluate(() => {
        history.pushState({ __TSR_index: 1 }, '', '/admin/users')
        dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
      })
      await expect(page.getByRole('button', { name: 'Actions for alice' })).toBeVisible()
      await disableAlice(page)
      const question = page.getByRole('alertdialog', { name: 'Disable your account and discard what is not saved?' })
      await expect(question).toContainText('1 change is not saved yet, waiting for the network. Disabling your account discards it.')
      await capture(page, 'disable-own-waiting')
    })

    test('a change that starts waiting during the sign-out is said once', async ({ page }) => {
      const state = await stub(page)
      const signOut = await hold(page, '**/api/v1/auth/sign-out')
      await page.goto('/organisation?kind=label')
      await expect(page.getByRole('button', { name: 'Actions for Tax' })).toBeVisible()
      await openMenuSignOut(page)
      await reportOffline(page)
      await archiveTax(page)
      state.signedOut = true
      await answer(await signOut(), 204)
      const late = page.getByText('You signed out. 1 change made while you were signing out was not confirmed as saved. Check it after you sign in.')
      await expect(late).toBeVisible()
      await expect(page).not.toHaveURL(/unsaved/)
      await capture(page, 'late-save-notice')
      await page.reload()
      await expect(page.getByText('You signed out.', { exact: true })).toBeVisible()
      await expect(late).toHaveCount(0)
      await page.goto('/sign-in?notice=signed_out&unsaved=5')
      await expect(page.getByText('You signed out.', { exact: true })).toBeVisible()
      await expect(page.getByText(/not confirmed as saved/)).toHaveCount(0)
    })

    test('a sign-out that fails is shown in the menu', async ({ page }) => {
      await stub(page)
      await page.route('**/api/v1/auth/sign-out', (r) => r.abort())
      await page.goto('/organisation?kind=label')
      await expect(page.getByRole('button', { name: 'Actions for Tax' })).toBeVisible()
      await reportOffline(page)
      await page.getByRole('button', { name: 'Account menu' }).click()
      await page.getByRole('button', { name: 'Sign out' }).click()
      await expect(page.getByText(SIGNED_OUT_UNKNOWN)).toBeVisible()
      await capture(page, 'sign-out-failed')
    })

    test('a page says "Not available offline" once its request has failed', async ({ page }) => {
      await stub(page)
      await page.route(/\/api\/v1\/labels(\?.*)?$/, (r) => r.abort())
      await page.goto('/account/sessions')
      await expect(page.getByRole('heading', { level: 1, name: 'Sessions' })).toBeVisible()
      await reportOffline(page)
      await page.evaluate(() => {
        history.pushState({ __TSR_index: 1 }, '', '/organisation?kind=label')
        dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
      })
      await expect(page.getByRole('heading', { name: 'Not available offline' })).toBeVisible({ timeout: 10_000 })
      // One box says it: no banner over it and no panel under it.
      const main = page.getByRole('main')
      await expect(page.getByText('You are offline. Pages keep')).toHaveCount(0)
      await expect(page.locator('[data-state-panel]')).toHaveCount(0)
      const again = main.getByRole('button', { name: /^Try/ })
      await expect(again).toHaveCount(1)
      await capture(page, 'not-available-offline')
      // It stays, with the focus on its button, while a try is out.
      const labels = await hold(page, /\/api\/v1\/labels(\?.*)?$/)
      const width = (await again.boundingBox())!.width
      await again.click()
      await expect(again).toHaveText(/Trying again…/)
      await expect(again).toBeFocused()
      expect((await again.boundingBox())!.width).toBe(width)
      await answer(await labels(), 200, { items: [], next_cursor: null })
      await expect(page.getByRole('heading', { name: 'Not available offline' })).toHaveCount(0)
      await expect(page.getByText('You are offline. Pages keep')).toBeVisible()
    })

    test('a confirmation shows its focus after a mouse press, and no button moves while it works', async ({ page }) => {
      const plain = await askToDisableOwn(page)
      const cancel = plain.getByRole('button', { name: 'Cancel' })
      const confirm = plain.getByRole('button', { name: /Disable my account|Working…/ })
      const ring = (b: Locator) => b.evaluate((e) => [getComputedStyle(e).outlineStyle, getComputedStyle(e).outlineWidth].join(' '))
      await expect(cancel).toBeFocused()
      expect(await ring(cancel)).toBe('solid 2px')
      await capture(page, 'confirm-focus-after-mouse')
      const boxes = () => boxesTogether(page, cancel, confirm)
      const press = async (name: string) => {
        const request = await hold(page, '**/api/v1/users/u1')
        const before = await boxes()
        await confirm.click()
        await expect(confirm).toHaveAccessibleName('Working…')
        await expect(confirm).toBeFocused()
        expect(await ring(confirm)).toBe('solid 2px')
        expect(await boxes()).toEqual(before)
        await capture(page, name)
        await (await request()).abort()
        await expect(plain.getByRole('alert')).toContainText('Not confirmed')
      }
      await press('confirm-working')
      // The error of the last try goes at the next press, and leaves its room.
      await press('confirm-working-again')
    })

    test('a failed session check keeps its card while it is tried again', async ({ page }) => {
      await stub(page)
      let held = false
      await page.route('**/api/v1/auth/session', (r) => (held ? undefined : answer(r, 503, { code: 'unavailable', message: 'x' })))
      await page.goto('/organisation')
      const again = page.getByRole('button', { name: 'Try again' })
      await expect(again).toBeVisible({ timeout: 10_000 })
      held = true
      await again.click()
      const trying = page.getByRole('button', { name: 'Trying again…' })
      await expect(trying).toBeFocused()
      await expect(page.getByRole('heading', { name: 'Could not check your session' })).toBeVisible()
      await capture(page, 'trying-again')
    })
  })
}
