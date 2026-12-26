import { boxesTogether } from './boxes'
import type { CDPSession, Locator, Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'

// The phone tab bar's press-and-hold label viewer (C-UI-TS-1 follow-up, decision C-UI-TS-4, docs/design-system.md):
// above 100 % text, a touch held 500 ms on a tab, or 600 ms of keyboard focus on it, shows its icon and label at the text
// size in a card above the bar. Playwright has no long press, so touch is driven through CDP Input.dispatchTouchEvent in
// a touch context. The API is stubbed in the browser. TAB_LABEL_SHOTS_DIR, when set, receives the captures for the
// side-by-side with the approved mock: 320 and 390 px at 200 % text and 390 px at 100 %, both themes, in the states
// resting, held on Accounts, slid to More and keyboard focus on Month.
const now = '2026-11-18T15:00:00Z'
const grants = ['commitments:read', 'commitments:write', 'organisation:read', 'banking:read', 'connections:read', 'merchants:read']

async function stub(page: Page) {
  const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  const empty = body({ items: [], next_cursor: null })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants, username: 'alice', display_name: 'Alice Example', reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-18' } })))
  // Two matches to review: More reads "More, 2 waiting" and the viewer shows "2 waiting".
  await page.route('**/api/v1/attention', (r) => r.fulfill(body({ as_of: '2026-11-18', matches: { suggested: 2, needs_review: 0, to_review: 2 }, suggestions_pending: 0, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null })))
  await page.route(/\/api\/v1\/(transactions|bank-accounts|bank-connections|commitments|categories|labels|buckets|payment-matches)(\?.*)?$/, (r) => r.fulfill(empty))
  await page.route('**/api/v1/occurrences/summary*', (r) => r.fulfill(body({
    month: '2026-11', as_of: '2026-11-18', items: [], carried_in: [], totals: [], filter: null,
    freshness: { computed_at: now, occurrences_changed_at: now, bank: { available: false, note: '' } },
  })))
}

// Counts the router's navigations (history.pushState) and the clicks that reach a tab, and records whether each
// contextmenu was prevented.
async function instrument(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __pushes: number; __menus: boolean[]; __activations: number }
    w.__pushes = 0
    w.__menus = []
    w.__activations = 0
    // Every click that reaches a tab's own handlers (the release's, and any the browser sends after it).
    document.addEventListener('click', (e) => {
      if ((e.target as Element).closest?.('[data-shell="tabs"] [data-tab]')) w.__activations++
    })
    const push = history.pushState.bind(history)
    history.pushState = (...a: Parameters<History['pushState']>) => {
      w.__pushes++
      push(...a)
    }
    window.addEventListener('contextmenu', (e) => setTimeout(() => w.__menus.push(e.defaultPrevented)), true)
  })
}
const pushes = (page: Page) => page.evaluate(() => (window as unknown as { __pushes: number }).__pushes)
const activations = (page: Page) => page.evaluate(() => (window as unknown as { __activations: number }).__activations)
const menus = (page: Page) => page.evaluate(() => (window as unknown as { __menus: boolean[] }).__menus)

async function setUp(page: Page, opts: { theme?: 'light' | 'dark'; text?: 200 | 100 } = {}) {
  await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), opts.theme ?? 'light')
  if ((opts.text ?? 200) === 200) {
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        const s = document.createElement('style')
        s.textContent = 'html { font-size: 200% }'
        document.head.append(s)
      })
    })
  }
  await instrument(page)
  await stub(page)
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible()
  await expect(bar(page).getByRole('button', { name: 'More, 2 waiting' })).toBeVisible()
}

const bar = (page: Page) => page.locator('[data-shell="tabs"]')
const viewer = (page: Page) => page.locator('[data-shell="tab-label"]')
const tab = (page: Page, key: string) => bar(page).locator('[data-tab="' + key + '"]')

async function centre(l: Locator) {
  const b = (await l.boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}

// One finger through CDP: touchStart, touchMove, touchEnd, as a phone sends them.
async function finger(page: Page) {
  const cdp: CDPSession = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', p?: { x: number; y: number }) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y, id: 1 }] : [] })
  return {
    down: (p: { x: number; y: number }) => send('touchStart', p),
    move: (p: { x: number; y: number }) => send('touchMove', p),
    up: () => send('touchEnd'),
  }
}

// The card is inside the screen and wholly above the bar's top edge, and never covers the bar.
async function expectPlaced(page: Page, label: string) {
  const [v, b] = await boxesTogether(page, viewer(page), bar(page))
  const width = page.viewportSize()!.width
  expect(v!.x, label + ': left edge on screen').toBeGreaterThanOrEqual(0)
  expect(v!.x + v!.width, label + ': right edge on screen').toBeLessThanOrEqual(width)
  expect(v!.y, label + ': top on screen').toBeGreaterThanOrEqual(0)
  expect(v!.y + v!.height, label + ': above the bar').toBeLessThanOrEqual(b!.y)
}

// Dispatches a contextmenu on the element; true when nothing prevented it.
const contextMenuAllowed = (l: Locator) => l.evaluate((e) => e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))

// The tab bar's accessible names, which the viewer must leave as they are.
async function tabNames(page: Page) {
  return bar(page).evaluate((nav) => [...nav.querySelectorAll('[data-tab]')].map((t) => t.getAttribute('aria-label') ?? (t.textContent ?? '').trim()))
}
const NAMES = ['Home', 'Accounts', 'Transactions', 'Month', 'More, 2 waiting']

for (const size of [{ width: 320, height: 844 }, { width: 390, height: 844 }]) {
  test.describe(size.width + ' px with 200 % text: the tab label viewer', () => {
    test.use({ viewport: size, hasTouch: true })

    test('holding Accounts shows its label above the bar; releasing navigates exactly once', async ({ page }) => {
      await setUp(page)
      await expect(bar(page)).toHaveAttribute('data-label-viewer', 'on')
      const f = await finger(page)
      await f.down(await centre(tab(page, 'accounts')))
      await page.waitForTimeout(300)
      await expect(viewer(page)).toHaveCount(0)
      await expect(viewer(page)).toBeVisible({ timeout: 1000 })
      await expect(viewer(page)).toHaveText('Accounts')
      await expect(viewer(page)).toHaveAttribute('aria-hidden', 'true')
      expect(await viewer(page).evaluate((e) => getComputedStyle(e).pointerEvents)).toBe('none')
      expect(await viewer(page).evaluate((e) => getComputedStyle(e.querySelector('span')!).fontSize), 'the label at the text size').toBe('30px')
      await expectPlaced(page, 'held')
      // Nothing about the tabs is announced differently, and focus has not moved.
      expect(await tabNames(page)).toEqual(NAMES)
      await expect(page.getByRole('link', { name: 'Accounts', exact: true })).toHaveCount(1)
      expect(await page.evaluate(() => document.activeElement?.closest('[data-shell="tabs"]') ?? null)).toBeNull()
      // The long-press menu is cancelled while the finger is down. Headless Chromium sends no contextmenu for a CDP long
      // press (it sends a click on release instead), so one is dispatched on the held tab as a phone would.
      expect(await contextMenuAllowed(tab(page, 'accounts')), 'contextmenu on a held tab').toBe(false)
      expect((await menus(page)).every(Boolean), 'any contextmenu the browser sent was prevented').toBe(true)
      const before = await pushes(page)
      await f.up()
      await expect(page).toHaveURL(/\/accounts$/)
      await expect(viewer(page)).toBeHidden()
      await page.waitForTimeout(800)
      expect((await pushes(page)) - before, 'one navigation').toBe(1)
      // Chromium follows the release with its own click on the held tab: swallowed, so the tab is activated once.
      expect(await activations(page), 'the tab activated once').toBe(1)
      await expect(page).toHaveURL(/\/accounts$/)
    })

    test('a tap shows nothing and navigates as before', async ({ page }) => {
      await setUp(page)
      await tab(page, 'accounts').tap()
      await expect(page).toHaveURL(/\/accounts$/)
      await expect(viewer(page)).toHaveCount(0)
    })

    test('sliding to More swaps the card; releasing opens the More sheet', async ({ page }) => {
      await setUp(page)
      const f = await finger(page)
      const from = await centre(tab(page, 'accounts'))
      await f.down(from)
      await expect(viewer(page)).toHaveText('Accounts', { timeout: 1500 })
      const to = await centre(tab(page, 'more'))
      for (let i = 1; i <= 4; i++) await f.move({ x: from.x + ((to.x - from.x) * i) / 4, y: from.y })
      await expect(viewer(page)).toHaveText('More2 waiting')
      await expectPlaced(page, 'slid to More')
      await f.up()
      await expect(page.getByRole('dialog', { name: 'More' })).toBeVisible()
      expect(await activations(page), 'More activated once').toBe(1)
      await expect(viewer(page)).toBeHidden()
      await page.waitForTimeout(500)
      // The click that may follow the release did not reach the overlay: the sheet stays open.
      await expect(page.getByRole('dialog', { name: 'More' })).toBeVisible()
      await expect(page).toHaveURL(/\/transactions$/)
    })

    test('sliding off the bar and releasing does nothing', async ({ page }) => {
      await setUp(page)
      const f = await finger(page)
      const from = await centre(tab(page, 'accounts'))
      await f.down(from)
      await expect(viewer(page)).toBeVisible({ timeout: 1500 })
      await f.move({ x: from.x, y: from.y - 60 })
      await f.move({ x: from.x, y: from.y - 200 })
      await expect(viewer(page)).toBeHidden()
      const before = await pushes(page)
      await f.up()
      await page.waitForTimeout(800)
      expect(await pushes(page)).toBe(before)
      await expect(page).toHaveURL(/\/transactions$/)
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(await activations(page), 'nothing activated').toBe(0)
    })

    test('keyboard: 600 ms of focus on Month shows it, Escape hides it and keeps focus, the next tab navigates', async ({ page }) => {
      await setUp(page)
      await tab(page, 'transactions').focus()
      await page.keyboard.press('Tab')
      await expect(tab(page, 'month')).toBeFocused()
      await page.waitForTimeout(350)
      await expect(viewer(page)).toHaveCount(0)
      await expect(viewer(page)).toHaveText('Month', { timeout: 1000 })
      await expectPlaced(page, 'keyboard')
      expect(await tabNames(page)).toEqual(NAMES)
      // The axe rules see the bar as before: the card is not in the tree.
      const axe = await new AxeBuilder({ page }).include('[data-shell="tabs"]').analyze()
      expect(axe.violations.map((v) => v.id)).toEqual([])
      await page.keyboard.press('Escape')
      await expect(viewer(page)).toBeHidden()
      await expect(tab(page, 'month')).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(tab(page, 'transactions')).toBeFocused()
      await expect(viewer(page)).toHaveText('Transactions', { timeout: 1500 })
      await page.keyboard.press('Shift+Tab')
      await expect(viewer(page)).toHaveText('Accounts') // swapped at once
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(/\/accounts$/)
      await expect(viewer(page)).toBeHidden()
    })
  })
}

test.describe('390 px at 100 % text: no viewer', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  test('holding a tab shows nothing and leaves the long-press menu alone; focus shows nothing', async ({ page }) => {
    await setUp(page, { text: 100 })
    await expect(bar(page)).not.toHaveAttribute('data-label-viewer', 'on')
    const f = await finger(page)
    await f.down(await centre(tab(page, 'accounts')))
    await page.waitForTimeout(1200)
    await expect(viewer(page)).toHaveCount(0)
    expect(await contextMenuAllowed(tab(page, 'accounts')), 'contextmenu on a held tab at 100 %').toBe(true)
    expect((await menus(page)).some(Boolean), 'no contextmenu prevented').toBe(false)
    await f.up()
    await tab(page, 'transactions').focus()
    await page.keyboard.press('Tab')
    await page.waitForTimeout(900)
    await expect(viewer(page)).toHaveCount(0)
  })
})

// The captures for the review, side by side with the mock (reviews/ui-redesign/).
const shots = process.env.TAB_LABEL_SHOTS_DIR
for (const theme of ['light', 'dark'] as const) {
  for (const c of [{ width: 320, text: 200 }, { width: 390, text: 200 }, { width: 390, text: 100 }] as const) {
    test.describe('captures ' + c.width + '/' + c.text + ' ' + theme, () => {
      test.skip(!shots, 'TAB_LABEL_SHOTS_DIR not set')
      test.use({ viewport: { width: c.width, height: 844 }, hasTouch: true })
      test('resting, held, slid to More, keyboard focus', async ({ page }) => {
        await setUp(page, { theme, text: c.text })
        const name = (state: string) => shots + '/tab-label-' + state + '-' + c.width + '-' + c.text + '-' + theme + '.png'
        await page.screenshot({ path: name('rest') })
        const f = await finger(page)
        const from = await centre(tab(page, 'accounts'))
        await f.down(from)
        await page.waitForTimeout(800)
        await page.screenshot({ path: name('held') })
        const to = await centre(tab(page, 'more'))
        for (let i = 1; i <= 4; i++) await f.move({ x: from.x + ((to.x - from.x) * i) / 4, y: from.y })
        await page.waitForTimeout(200)
        await page.screenshot({ path: name('slide') })
        // Off the bar before letting go, so the page stays as it was.
        await f.move({ x: to.x, y: 100 })
        await f.up()
        await tab(page, 'transactions').focus()
        await page.keyboard.press('Tab')
        await page.waitForTimeout(900)
        await page.screenshot({ path: name('key') })
      })
    })
  }
  // From lg the rail replaces the tab bar, so there is no viewer: the desktop is unchanged.
  test.describe('captures 1440x900 ' + theme, () => {
    test.skip(!shots, 'TAB_LABEL_SHOTS_DIR not set')
    test.use({ viewport: { width: 1440, height: 900 } })
    test('no tab bar, no viewer', async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      await stub(page)
      await page.goto('/transactions')
      await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible()
      await expect(bar(page)).toBeHidden()
      await expect(viewer(page)).toHaveCount(0)
      await page.screenshot({ path: shots + '/tab-label-rest-1440-100-' + theme + '.png' })
    })
  })
}
