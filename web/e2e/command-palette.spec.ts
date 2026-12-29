import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { reflowSetUp, reflowThemes } from './reflow'

// The command palette and the letter shortcuts (S12, ADR-0091 point 11) against the real embedded UI with the API stubbed
// in the browser: by keyboard only, on a phone, offline, for a read-only session, and at 320 px with 200 % text. That the
// letters never decide a payment match is checked on the queue itself, in matches.spec.ts.
const now = '2026-11-21T10:00:00Z'
const FULL = ['commitments', 'connections', 'decisions', 'integrations', 'merchants', 'organisation', 'rates', 'rules', 'settings', 'tokens', 'users'].flatMap((r) => [r + ':read', r + ':write']).concat('banking:read')
const READER = ['commitments:read', 'organisation:read']
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']

async function signedIn(page: Page, grants = FULL) {
  const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  // The lists are empty, and nothing else is there.
  await page.route('**/api/v1/**', (r) =>
    /\/(merchants|categories|labels|buckets|commitments|bank-connections|bank-accounts)$/.test(new URL(r.request().url()).pathname)
      ? r.fulfill(body({ items: [], next_cursor: null }))
      : r.fulfill({ ...body({ code: 'not_found', message: 'not stubbed', request_id: 'e2e' }), status: 404 }))
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) =>
    r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants, username: 'alice', display_name: 'Alice Example', reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-21' } })))
  await page.route('**/api/v1/attention', (r) =>
    r.fulfill(body({ as_of: '2026-11-21', matches: { suggested: 0, needs_review: 0, to_review: 0 }, suggestions_pending: null, alerts_open: null, connections: null, unmatched_outgoing: null, overdue: null })))
}
const NAME = 'Find a page or action'
const palette = (page: Page) => page.getByRole('dialog', { name: NAME })
const chosen = (page: Page) => page.getByRole('option', { selected: true })
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name })
async function start(page: Page, grants = FULL) {
  await signedIn(page, grants)
  await page.goto('/merchants')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.locator('[data-shell] a[href="/commitments"]').first()).toBeAttached()
}
const axe = async (page: Page) => expect((await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations).toEqual([])
/** The chosen row is whole on the screen and nothing, a group's heading included, is over it. */
const rowClear = (page: Page) =>
  chosen(page).evaluate((el) => {
    const r = el.getBoundingClientRect()
    const box = el.closest('[role="listbox"]')!.getBoundingClientRect()
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + 2)
    return r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5 && el.contains(top)
  })

test.describe('desktop, by keyboard only', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('Ctrl K finds a page and an action; the focus follows, and comes back when it is closed', async ({ page }) => {
    await start(page)
    const find = page.locator('main input').first()
    await find.focus()
    await page.keyboard.press('Control+k')
    const field = page.getByRole('combobox', { name: NAME })
    await expect(field).toBeFocused()
    await expect(chosen(page)).toContainText('Home')
    // Half of the next row shows that there is more than the first two groups.
    const cut = await page.getByRole('group', { name: 'More pages' }).getByRole('option').first().evaluate((el) => {
      const r = el.getBoundingClientRect()
      return (el.closest('[role="listbox"]')!.getBoundingClientRect().bottom - r.top) / r.height
    })
    expect(cut).toBeGreaterThan(0.3)
    expect(cut).toBeLessThan(0.8)
    await axe(page)
    await page.keyboard.press('Escape')
    await expect(find).toBeFocused()
    await page.keyboard.press('Control+k')
    await page.keyboard.type('conversion')
    await expect(chosen(page)).toContainText('Exchange rates')
    await page.keyboard.press('Enter')
    await expect(h1(page, 'Exchange rates')).toBeFocused()
    await page.keyboard.press('Control+k')
    await page.keyboard.type('add bucket')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: /bucket/i })).toBeVisible()
    await expect(page).toHaveURL(/\/organisation\?kind=bucket$/)
  })

  test('down and up through the whole list, no row stays under a heading or an edge', async ({ page }) => {
    await start(page)
    await page.keyboard.press('Control+k')
    await expect(palette(page)).toBeVisible()
    const n = await page.getByRole('option').count()
    for (const key of ['ArrowDown', 'ArrowUp']) {
      for (let i = 0; i < n; i++) {
        await page.keyboard.press(key)
        await expect.poll(() => rowClear(page), { message: key + ' ' + i }).toBe(true)
      }
    }
  })

  test('letters open pages and forms, but not from a text field, under the list of shortcuts, or when switched off', async ({ page }) => {
    await start(page)
    const find = page.locator('main input').first()
    await find.focus()
    await page.keyboard.type('gn?')
    await expect(find).toHaveValue('gn?')
    await expect(h1(page, 'Merchants')).toBeVisible()
    await h1(page, 'Merchants').evaluate((el) => {
      el.tabIndex = -1
      el.focus()
    })
    await page.keyboard.type('gl')
    await expect(h1(page, 'Categories, labels and buckets')).toBeFocused()
    await page.keyboard.type('?')
    const list = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
    await expect(list).toBeFocused()
    await axe(page)
    await page.keyboard.type('n')
    await expect(list).toBeVisible()
    await list.getByRole('switch', { name: 'Letter shortcuts' }).focus()
    await page.keyboard.press('Space')
    await page.keyboard.press('Escape')
    await page.keyboard.type('n?')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(h1(page, 'Categories, labels and buckets')).toBeVisible()
    // Kept in this browser.
    await page.reload()
    await expect(h1(page, 'Categories, labels and buckets')).toBeVisible()
    await page.keyboard.press('Control+k')
    await expect(palette(page)).toBeVisible()
    await expect(palette(page).locator('kbd').filter({ hasText: /^[GPN?]$/ })).toHaveCount(0)
  })

  test('in forced colours the chosen row keeps a mark', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' })
    await start(page)
    await page.keyboard.press('Control+k')
    await page.keyboard.press('ArrowDown')
    const edge = (el: Element) => getComputedStyle(el).borderLeftWidth
    expect(await chosen(page).evaluate(edge)).toBe('4px')
    expect(await page.getByRole('option', { selected: false }).first().evaluate(edge)).toBe('0px')
  })

  for (const text of [100, 200])
    for (const width of [1024, 1280, 1440])
      test('the field in the top bar never shows a cut label: ' + width + ' px, ' + text + ' % text', async ({ page }) => {
        await page.setViewportSize({ width, height: 900 })
        await start(page)
        await page.addStyleTag({ content: 'html { font-size: ' + text + '% }' })
        const button = page.getByRole('button', { name: NAME })
        await expect(button).toBeVisible()
        const at = await button.evaluate((el) => {
          const box = el.getBoundingClientRect()
          const label = [...el.children].find((c) => c.textContent === 'Find a page or action')!
          const range = document.createRange()
          range.selectNodeContents(label)
          const words = range.getBoundingClientRect()
          const key = el.querySelector('kbd')!.getBoundingClientRect()
          return { label: getComputedStyle(label).position !== 'absolute', over: words.right > (key.width ? key.left : box.right) || label.scrollWidth > label.clientWidth, key: key.width > 0, lines: Math.round(words.height / parseFloat(getComputedStyle(label).lineHeight)) }
        })
        if (at.label) expect(at).toMatchObject({ over: false, lines: 1 })
        else expect(at.key).toBe(false)
        if (text === 100) expect(at).toMatchObject({ label: true, key: width >= 1280 })
      })
})

test('a read-only session is offered only what it may use', async ({ page }) => {
  await signedIn(page, READER)
  await page.goto('/organisation')
  await expect(page.locator('[data-shell] a[href="/commitments"]').first()).toBeAttached()
  await page.keyboard.type('n')
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('option').locator('xpath=./span[1]/span[1]')).toHaveText([
    'Home', 'Month', 'Outlook', 'Commitments', 'Payment matches', 'Keyboard shortcuts', 'Categories & labels', 'Security', 'Sessions', 'Your API tokens',
    'Create an API token', 'Use the light theme', 'Use the dark theme', 'Hide amounts', 'Sign out',
  ])
})

test('offline: it says so, pages stay on, and an action that needs the network does nothing', async ({ page, context }) => {
  await start(page)
  await context.setOffline(true)
  await page.keyboard.press('Control+k')
  await expect(palette(page)).toContainText('You are offline. Pages keep the data they last loaded.')
  await page.keyboard.type('connect a')
  await expect(chosen(page)).toContainText('Not available offline')
  await axe(page)
  await page.keyboard.press('Enter')
  await expect(palette(page)).toBeVisible()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('commitments')
  await page.keyboard.press('Enter')
  await expect(h1(page, 'Commitments')).toBeFocused()
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  test('from More it fills the screen, rows are 44 px, and closing it leads back to More', async ({ page }) => {
    await start(page)
    const more = page.locator('[data-tab="more"]')
    await more.tap()
    await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: NAME }).tap()
    await expect(page.getByRole('combobox', { name: NAME })).toBeFocused()
    expect(await palette(page).boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 })
    for (const row of await page.getByRole('option').all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await axe(page)
    await palette(page).getByRole('button', { name: 'Close' }).tap()
    await expect(more).toBeFocused()
    await more.tap()
    await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: NAME }).tap()
    await page.getByRole('option', { name: /^Outlook/ }).tap()
    await expect(h1(page, 'Outlook')).toBeFocused()
  })
})

for (const theme of reflowThemes)
  test('320 px with 200 % text, ' + theme + ': nothing is cut or scrolls sideways', async ({ page }) => {
    await reflowSetUp(page, theme)
    await start(page)
    const fits = async (label: string) => {
      const wide = await page.getByRole('dialog').evaluate((d) =>
        [d, ...d.querySelectorAll('*')].filter((e) => !e.closest('.sr-only, svg') && (e.getBoundingClientRect().right > window.innerWidth + 0.5 || e.getBoundingClientRect().left < -0.5)).map((e) => e.tagName + ' ' + (e.textContent ?? '').slice(0, 30)))
      expect(wide, label).toEqual([])
    }
    await page.locator('[data-tab="more"]').click()
    await fits('More')
    await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: NAME }).click()
    await expect(palette(page)).toBeVisible()
    await fits('open')
    await page.keyboard.press('ArrowUp')
    await expect(chosen(page)).toContainText('Sign out')
    await expect.poll(() => rowClear(page)).toBe(true)
    await page.keyboard.type('a transaction')
    await expect(palette(page)).toContainText('To find a transaction')
    await fits('nothing found')
    await axe(page)
    await page.keyboard.press('Control+a')
    await page.keyboard.type('keyboard')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()
    await fits('shortcuts')
    await axe(page)
  })
