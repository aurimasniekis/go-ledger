import { boxesTogether } from './boxes'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectBreadcrumbClear } from './reflow'

// The shell (spec v2 3, S2b): the icon rail from lg (1024 px), the tab bar and More sheet below it, the top-bar tools,
// document titles, focus after navigation, the offline state, and reflow at 320 CSS px and at 200 % zoom (WCAG 1.4.10,
// 1.4.4). The API is stubbed in the browser, so these run against the real embedded UI without a seeded database.
const now = '2026-11-21T10:00:00Z'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const payment = (status: string, timing: string, outstanding: string) => ({
  status, derived_status: status, timing, paid_amount: eur('0.00'), outstanding_amount: eur(outstanding), overpaid_amount: eur('0.00'), shortfall_amount: eur('0.00'),
  unconverted_currencies: [], evidence_count: 0, manual_evidence_count: 0, bank_evidence_count: 0, grace_until: null, within_grace: false, override: null,
})
const occ = (id: string, name: string, due: string, status: string, timing: string) => ({
  id, commitment_id: 'c' + id, commitment_name: name, month: '2026-11', due_date: due, amount: eur('1124.19'), version: 1, payment: payment(status, timing, '1124.19'),
})

// commitments:write: the Monthly view offers Record a payment only with it (ADR-0095 8), and these tests measure that button.
const allGrants = ['commitments:read', 'commitments:write', 'users:read', 'tokens:read', 'connections:read', 'merchants:read', 'organisation:read', 'decisions:read', 'rules:read', 'rates:read', 'settings:read']

async function signedIn(page: Page, grants = allGrants) {
  const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) =>
    r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants, username: 'alice', display_name: 'Alice Example', reporting: { timezone: 'UTC', currency: null, today: '2026-11-21' } })))
  await page.route('**/api/v1/attention', (r) =>
    r.fulfill(body({ as_of: '2026-11-21', matches: { suggested: 2, needs_review: 0, to_review: 2 }, suggestions_pending: 1, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null })))
  await page.route('**/api/v1/bank-connections*', (r) => r.fulfill(body({ items: [], next_cursor: null })))
  await page.route('**/api/v1/occurrences/summary*', (r) =>
    r.fulfill(body({
      month: '2026-11', as_of: '2026-11-21',
      items: [occ('a', 'Rent with a rather long commitment name that must wrap', '2026-11-05', 'overdue', 'overdue'), occ('b', 'Insurance', '2026-11-28', 'upcoming', 'upcoming')],
      totals: [{ currency: 'EUR', due: eur('2248.38'), paid: eur('0.00'), outstanding: eur('2248.38'), overdue: eur('1124.19'), overpaid: eur('0.00'), occurrence_count: 2, overdue_count: 1, unconverted_evidence_count: 0 }],
      freshness: { computed_at: now, occurrences_changed_at: null, bank: { available: false, note: '' } },
    })))
}

// SHELL_SHOTS_DIR, when set, receives screenshots for reviewers.
const shot = async (page: Page, name: string) => {
  const dir = process.env.SHELL_SHOTS_DIR
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png', fullPage: true })
}

const noOverflow = async (page: Page, label = '') => {
  const { scroll, client, wide } = await page.evaluate(() => {
    const client = document.documentElement.clientWidth
    // What sticks out, so a failure names it.
    const wide = [...document.querySelectorAll('main *')]
      .filter((e) => e.getBoundingClientRect().right > client + 0.5)
      .slice(0, 6)
      .map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 50) + '[' + (e.textContent ?? '').slice(0, 30) + ']')
      .join('; ')
    return { scroll: document.documentElement.scrollWidth, client, wide }
  })
  expect(scroll, 'no horizontal scrolling ' + label + (wide ? ' (' + wide + ')' : '')).toBeLessThanOrEqual(client)
}
const insideViewport = async (page: Page, selector: ReturnType<Page['locator']>) => {
  const box = (await selector.boundingBox())!
  const width = page.viewportSize()!.width
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(width)
}
const atLeast44 = async (loc: ReturnType<Page['locator']>, name: string) => {
  const box = (await loc.boundingBox())!
  expect(box.height, name + ' is at least 44 px tall').toBeGreaterThanOrEqual(44)
  expect(box.width, name + ' is at least 44 px wide').toBeGreaterThanOrEqual(44)
}

// Each total amount is one line, never broken inside the number (the totals list once broke "1436.67" into "1436." / "67").
// Since S3 the totals are the month's tiles (Scheduled, Paid, Still due and, when the server sends it, Carried in).
async function amountsOnOneLine(page: Page) {
  await expect(page.getByTestId('tile-due')).toBeVisible()
  const amounts = page.locator('[data-testid^="tile-"]').filter({ has: page.locator('[data-amount]') })
  const count = await amounts.count()
  expect(count).toBeGreaterThanOrEqual(3)
  for (let n = 0; n < count; n++) {
    const dd = amounts.nth(n)
    const lines = await dd.locator('[data-amount]').evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      // A rect that starts below every earlier line's bottom starts a new line; the tiles' smaller currency code sits on
      // the number's baseline (its top is lower), which is the same line.
      const rects = [...range.getClientRects()].filter((r) => r.width > 0).sort((a, b) => a.top - b.top)
      let lines = 0
      let bottom = -Infinity
      for (const r of rects) {
        if (r.top >= bottom - 1) lines++
        bottom = Math.max(bottom, r.bottom)
      }
      return lines
    })
    expect(lines, 'amount on one line: ' + (await dd.textContent())).toBe(1)
    await insideViewport(page, dd)
  }
}

// An ISO date is one line too: it must not break at a hyphen ("2026-11-" / "05"), in rows, the freshness line or the notice.
async function datesOnOneLine(page: Page) {
  const times = page.locator('main time')
  await expect(times.first()).toBeVisible()
  const count = await times.count()
  expect(count).toBeGreaterThanOrEqual(3)
  for (let n = 0; n < count; n++) {
    const t = times.nth(n)
    const text = (await t.textContent()) ?? ''
    if (!/^\d{4}-\d{2}-\d{2}/.test(text)) continue
    const lines = await t.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size
    })
    expect(lines, 'date on one line: ' + text).toBe(1)
  }
}

const main = (page: Page) => page.getByRole('navigation', { name: 'Main' })

// Every route of spec v2 1.1 and the rail item that is current on it.
const areaRoutes: [string, string][] = [
  ['/month?month=2026-11', 'Month'],
  ['/outlook', 'Outlook'],
  ['/accounts', 'Accounts'],
  ['/accounts/01JD3Y4C8V9M2Q7W5R6T0XZA01', 'Accounts'],
  ['/connections', 'Accounts'],
  ['/connections/callback', 'Accounts'],
  ['/transactions', 'Transactions'],
  ['/transactions/01JD3Y4C8V9M2Q7W5R6T0XZA01', 'Transactions'],
  ['/commitments', 'Commitments'],
  ['/commitments/new', 'Commitments'],
  ['/commitments/01JD3Y4C8V9M2Q7W5R6T0XZA01', 'Commitments'],
  ['/matches', 'Review'],
  ['/suggestions', 'Review'],
  ['/organisation', 'Organise'],
  ['/merchants', 'Organise'],
  ['/merchants/01JD3Y4C8V9M2Q7W5R6T0XZA01', 'Organise'],
  ['/admin/rules', 'Organise'],
  ['/admin/rules/new', 'Organise'],
  ['/admin/settings', 'Settings'],
  ['/admin/settings/deployment', 'Settings'],
  ['/settings/decisions', 'Settings'],
  ['/admin/bank-applications', 'Settings'],
  ['/rates', 'Settings'],
  ['/admin/users', 'Settings'],
  ['/admin/roles', 'Settings'],
  ['/admin/tokens', 'Settings'],
]

test.describe('1440 CSS px wide: the rail', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('the rail lists every area for an administrator, Settings at its foot; no tab bar', async ({ page }) => {
    await signedIn(page)
    await page.goto('/month?month=2026-11')
    const rail = main(page)
    await expect(rail).toHaveCount(1) // the tab bar is hidden from lg up
    await expect(rail.getByRole('link', { name: 'Settings' })).toBeVisible()
    const names = await rail.getByRole('link').evaluateAll((ls) => ls.map((l) => (l.getAttribute('aria-label') ?? l.textContent ?? '').replace(/, \d+ waiting$/, '').replace(/^Review\d+$/, 'Review')))
    expect(names).toEqual(['Ledger, home', 'Home', 'Month', 'Outlook', 'Accounts', 'Transactions', 'Commitments', 'Review', 'Organise', 'Settings'])
    await expect(rail.getByRole('link', { name: 'Review, 3 waiting' })).toBeVisible()
    await expect(rail.getByRole('link', { name: 'Month' })).toHaveAttribute('aria-current', 'page')
    // The rail is 88 px wide, 12 px from the edges; the content starts at 108 px.
    const box = (await rail.boundingBox())!
    expect([box.x, box.width]).toEqual([12, 88])
    const content = (await page.locator('main').boundingBox())!
    expect(content.x).toBeGreaterThanOrEqual(108)
    await expect(page.getByRole('button', { name: 'More' })).toBeHidden()
    await noOverflow(page)
  })

  test('aria-current is on the right rail item on every route of the rail, and every route has its own title', async ({ page }) => {
    test.setTimeout(120_000)
    await signedIn(page)
    const titles = new Set<string>()
    for (const [path, area] of areaRoutes) {
      await page.goto(path)
      await expect(main(page).getByRole('link', { name: new RegExp('^' + area) }), path).toHaveAttribute('aria-current', 'page')
      await expect(main(page).locator('[aria-current="page"]'), path + ': one current item').toHaveCount(1)
      await expect(page).toHaveTitle(/ - Ledger$/)
      titles.add(await page.title())
    }
    // Detail routes of the same kind share one title ("Account - Ledger"); every route pattern differs.
    expect(titles.size).toBe(areaRoutes.length)
  })

  test('after a navigation focus is on the new page\'s h1, and the title names the page', async ({ page }) => {
    await signedIn(page)
    await page.goto('/month?month=2026-11')
    await expect(page).toHaveTitle('Month - Ledger')
    await main(page).getByRole('link', { name: 'Outlook' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
    await expect(page).toHaveTitle('Outlook - Ledger')
    await main(page).getByRole('link', { name: 'Month' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
    await expect(page).toHaveTitle('Month - Ledger')
  })

  test('the top bar: search placeholder, freshness pill, theme toggle and avatar menu', async ({ page }) => {
    await signedIn(page)
    await page.goto('/month?month=2026-11')
    const search = page.getByRole('button', { name: /Search or jump to/ })
    await expect(search).toHaveAttribute('aria-disabled', 'true')
    await expect(search).toHaveAttribute('title', 'Search comes later')
    await expect(page.getByRole('link', { name: 'No bank connected' })).toBeVisible()
    const toggle = page.getByRole('button', { name: 'Theme: System' })
    await toggle.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    const avatar = page.getByRole('button', { name: 'Account menu' })
    await expect(avatar.locator('[aria-hidden]')).toHaveText('AE')
    await avatar.click()
    const menu = page.locator('#' + (await avatar.getAttribute('aria-controls')))
    await expect(menu.getByRole('link', { name: 'Security' })).toBeVisible()
    await menu.locator('label', { hasText: 'Dark' }).click()
    await expect(menu.getByRole('radio', { name: 'Dark' })).toBeChecked()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.getByRole('button', { name: 'Theme: Dark' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(avatar).toBeFocused()
    await shot(page, 'shell-1440')
  })

  test('a page opened offline with nothing cached says "Not available offline" within 5 s', async ({ page, context }) => {
    await signedIn(page)
    await page.goto('/month?month=2026-11')
    await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
    await context.setOffline(true)
    await main(page).getByRole('link', { name: 'Outlook' }).click()
    await expect(page.getByRole('heading', { name: 'Not available offline' })).toBeVisible({ timeout: 5000 })
    await expect(page.getByRole('link', { name: /^Offline/ })).toBeVisible()
    await context.setOffline(false)
  })
})

test.describe('390 CSS px wide: the tab bar and More', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the tab bar has Home, Accounts, Transactions, Month and More, each at least 44 px', async ({ page }) => {
    await signedIn(page)
    await page.goto('/month?month=2026-11')
    const tabs = main(page)
    await expect(tabs).toHaveCount(1) // the rail is hidden below lg
    for (const name of ['Home', 'Accounts', 'Transactions', 'Month']) await atLeast44(tabs.getByRole('link', { name }), name)
    await atLeast44(tabs.getByRole('button', { name: 'More, 3 waiting' }), 'More')
    await expect(tabs.getByRole('link', { name: 'Month' })).toHaveAttribute('aria-current', 'page')
    await atLeast44(page.getByRole('button', { name: 'Account menu' }), 'Account menu')
    // The compact pill: its first clause only, the whole sentence in its name.
    await expect(page.getByRole('link', { name: 'No bank connected' })).toBeVisible()
    // Buttons are 44 px below lg (spec v2 0.1 rule 8).
    await atLeast44(page.getByRole('button', { name: 'Record a payment' }), 'Record a payment')
    await noOverflow(page)
  })

  test('More opens a sheet that traps focus, closes on Escape with focus back on More, and on navigation', async ({ page }) => {
    await signedIn(page)
    await page.goto('/month?month=2026-11')
    const more = main(page).getByRole('button', { name: /^More/ })
    await more.click()
    const sheet = page.getByRole('dialog', { name: 'More' })
    await expect(sheet).toBeVisible()
    for (const name of ['Outlook', 'Commitments', 'Categories & labels', 'Merchants', 'Matching rules', 'Runtime settings', 'Users', 'Security']) {
      await atLeast44(sheet.getByRole('link', { name, exact: true }), name)
    }
    await insideViewport(page, sheet)
    await shot(page, 'more-390')
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab')
      expect(await sheet.evaluate((s) => s.contains(document.activeElement)), 'focus stays in the sheet').toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(more).toBeFocused()
    await more.click()
    await sheet.getByRole('link', { name: 'Outlook' }).click()
    await expect(sheet).toBeHidden()
    await expect(page).toHaveURL(/\/outlook$/)
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
    // Outlook lives in More: the More tab shows the place, and the sheet marks the page.
    await more.click()
    await expect(sheet.getByRole('link', { name: 'Outlook' })).toHaveAttribute('aria-current', 'page')
    await page.keyboard.press('Escape')
  })

  test('read-only: the tab bar keeps four tabs and More holds Review and Organise', async ({ page }) => {
    await signedIn(page, ['commitments:read', 'organisation:read'])
    await page.goto('/month?month=2026-11')
    await expect(main(page).getByRole('link', { name: 'Commitments' })).toBeVisible() // the grants have loaded
    const names = await main(page).getByRole('link').evaluateAll((ls) => ls.map((l) => l.textContent))
    expect(names).toEqual(['Home', 'Month', 'Outlook', 'Commitments'])
    await expect(main(page).getByRole('link', { name: /Accounts|Transactions|Settings/ })).toHaveCount(0)
    await main(page).getByRole('button', { name: /^More/ }).click()
    const sheet = page.getByRole('dialog', { name: 'More' })
    const links = await sheet.getByRole('link').evaluateAll((ls) => ls.map((l) => (l.getAttribute('aria-label') ?? l.textContent ?? '').replace(/, \d+ waiting$/, '')))
    expect(links).toEqual(['Review', 'Organise', 'Security', 'Sessions', 'Your API tokens'])
  })
})

// One extra phone width (375), kept separate so the browser is launched for as few extra pages as possible.
test.describe('375 CSS px wide', () => {
  test.use({ viewport: { width: 375, height: 667 } })
  test('each total amount stays on one line', async ({ page }) => {
    await signedIn(page)
    await page.goto('/month?month=2026-11')
    await amountsOnOneLine(page)
    await datesOnOneLine(page)
  })
})

// No horizontal scroll at the widths of the S2b done-when, on every route of the rail (stubbed: most pages show their
// empty or failed state here; the accessibility checks sweep the populated screens against the seeded server).
// 1023 is the last width with the tab bar, 1024 the first with the rail (S2b code review).
// The routes are shared out over several tests for each width: all of them in one came close to the 30 s limit.
const parts = [0, 1, 2]
for (const width of [1440, 1024, 1023, 768, 390, 320]) {
  test.describe(width + ' CSS px wide, every route', () => {
    test.use({ viewport: { width, height: 800 } })
    for (const part of parts) {
      test('nothing scrolls sideways, part ' + (part + 1) + ' of ' + parts.length, async ({ page }) => {
        await signedIn(page)
        const routes = [['/sign-in'], ...areaRoutes, ['/account/security'], ['/account/sessions'], ['/account/tokens'], ['/design'], ['/no/such/page']]
        for (const [path] of routes.filter((_, i) => i % parts.length === part)) {
          await page.goto(path!)
          // Most pages end in their failed or empty state here (the API is not stubbed for them); some have no h1 then.
          await expect(page.getByRole('main')).not.toBeEmpty()
          await page.waitForLoadState('networkidle')
          await noOverflow(page, 'at ' + width + ' px on ' + path)
        }
      })
    }
  })
}

const sizes = [
  { name: '320 CSS px wide', viewport: { width: 320, height: 640 }, textScale: false },
  { name: '200% page zoom (1280 px at 200% is 640 CSS px)', viewport: { width: 640, height: 360 }, textScale: false },
  { name: '320 CSS px wide with 200% text size', viewport: { width: 320, height: 640 }, textScale: true },
]

for (const s of sizes) {
  test.describe(s.name, () => {
    test.use({ viewport: s.viewport })
    const zoomText = (page: Page) => (s.textScale ? page.addStyleTag({ content: 'html { font-size: 200% }' }) : Promise.resolve())

    test('signed-out sign-in page: brand and theme only, nothing overflows', async ({ page }) => {
      await page.goto('/sign-in')
      await zoomText(page)
      await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible()
      await expect(page.getByRole('navigation')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Account menu' })).toHaveCount(0)
      await insideViewport(page, page.getByRole('button', { name: /^Theme: / }))
      await noOverflow(page)
    })

    test('signed-in month page: tools, tab bar, More and content fit', async ({ page }) => {
      await signedIn(page)
      await page.goto('/month?month=2026-11')
      await zoomText(page)
      await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
      await noOverflow(page)
      const account = page.getByRole('button', { name: 'Account menu' })
      await insideViewport(page, account)
      await insideViewport(page, page.getByRole('button', { name: 'Record a payment' }))
      for (const name of ['Home', 'Accounts', 'Transactions', 'Month']) await insideViewport(page, main(page).getByRole('link', { name }))

      // The avatar menu opens by keyboard, fits, and Escape returns to the button.
      await account.focus()
      await page.keyboard.press('Enter')
      await expect(account).toHaveAttribute('aria-expanded', 'true')
      const menu = page.locator('#' + (await account.getAttribute('aria-controls')))
      await expect(menu).toBeVisible()
      await insideViewport(page, menu)
      await expect(menu.getByRole('button', { name: 'Sign out' })).toBeVisible()
      await noOverflow(page)
      await page.keyboard.press('Tab')
      await expect(menu.getByRole('link', { name: 'Security' })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(account).toBeFocused()
      await expect(menu).toBeHidden()

      // The More sheet fits too.
      await main(page).getByRole('button', { name: /^More/ }).click()
      const sheet = page.getByRole('dialog', { name: 'More' })
      await expect(sheet).toBeVisible()
      await insideViewport(page, sheet)
      await noOverflow(page)
      await page.keyboard.press('Escape')
    })

    test('the in-page content reflows: rows and totals stay inside the viewport', async ({ page }) => {
      await signedIn(page)
      await page.goto('/month?month=2026-11')
      await zoomText(page)
      await expect(page.getByRole('heading', { name: 'Occurrences' })).toBeVisible()
      await amountsOnOneLine(page)
      await datesOnOneLine(page)
      await insideViewport(page, page.getByRole('heading', { name: 'Occurrences' }))
      for (const row of await page.getByRole('main').getByRole('listitem').all()) await insideViewport(page, row)
      await noOverflow(page)
    })
  })
}

// C-UI-S2B-2: the top bar is never a row of its own. On desktop the h1 sits on the top bar's row; on a phone the h1
// comes before the compact pill, and the area's pages row sits under the h1.
test.describe('the page title and the top bar', () => {
  test('desktop: the h1 is on the row of the search field and the pill', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await signedIn(page)
    await page.goto('/account/sessions')
    // The h1 box spans the row (its text flows beside the floated top bar): measure the text itself.
    const h1 = await page.getByRole('heading', { level: 1, name: 'Sessions' }).evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const r = range.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
    const search = await page.getByRole('button', { name: /Search or jump to/ }).boundingBox()
    const pill = await page.getByRole('link', { name: 'No bank connected' }).boundingBox()
    expect(h1 && search && pill).toBeTruthy()
    expect(h1!.y).toBeLessThan(search!.y + search!.height)
    expect(search!.y).toBeLessThan(h1!.y + h1!.height)
    expect(h1!.x + h1!.width).toBeLessThanOrEqual(search!.x)
  })

  test('phone: the h1 comes before the pill, and the area pages row is under the h1', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await signedIn(page)
    await page.goto('/admin/roles')
    const h1 = page.getByRole('heading', { level: 1, name: 'Roles' })
    const pill = page.getByRole('link', { name: 'No bank connected' })
    await expect(pill).toBeVisible()
    const [hb, pb, ab] = await boxesTogether(page, h1, pill, page.getByRole('navigation', { name: 'Settings pages' }))
    expect(pb!.y).toBeGreaterThan(hb!.y + hb!.height - 1)
    expect(ab!.y).toBeGreaterThan(hb!.y + hb!.height - 1)
  })

  test('navigating with the area pages row moves focus to the new h1', async ({ page }) => {
    await signedIn(page)
    // Both pages loaded with data: a failed page moves focus to its own error panel, which is right but not this test.
    const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    await page.route('**/api/v1/users*', (r) => r.fulfill(json({ items: [], next_cursor: null })))
    await page.route('**/api/v1/grants', (r) => r.fulfill(json({ resources: [], roles: [] })))
    await page.goto('/admin/users')
    await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible()
    await page.getByRole('navigation', { name: 'Settings pages' }).getByRole('link', { name: 'Roles' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Roles' })).toBeFocused()
  })
})

// The breadcrumb and the floated top bar at 200 % text: beside each other only while there is room.
test.describe('the breadcrumb and the top bar at 200% text', () => {
  const pages = ['/admin/settings/deployment', '/admin/settings/purposes', '/admin/settings/banking', '/commitments/new', '/merchants/m1', '/admin/rules/new', '/admin/bank-applications', '/settings/decisions', '/admin/users', '/admin/tokens']
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 640 }]) {
    test(viewport.width + ' px: no breadcrumb runs under the top bar', async ({ page }) => {
      await page.setViewportSize(viewport)
      await signedIn(page, [...allGrants, 'integrations:read'])
      for (const path of pages) {
        await page.goto(path)
        await page.addStyleTag({ content: 'html { font-size: 200% }' })
        await expectBreadcrumbClear(page, path + ' at ' + viewport.width + ' px')
      }
    })
  }
})

// The chevron stays beside its link where the two fit on one line: it takes no line of its own.
test.describe('the breadcrumb chevron at 200% text', () => {
  for (const [path, width, height] of [['/commitments/new', 390, 844], ['/admin/settings/deployment', 320, 640], ['/admin/settings/purposes', 320, 640]] as const) {
    test(path + ' at ' + width + ' px: the breadcrumb is one line', async ({ page }) => {
      await page.setViewportSize({ width, height })
      await signedIn(page, [...allGrants, 'integrations:read'])
      await page.goto(path)
      await page.addStyleTag({ content: 'html { font-size: 200% }' })
      const crumb = page.getByRole('navigation', { name: 'Breadcrumb' })
      await expect(crumb).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const { height: tall, line } = await crumb.locator('ol').evaluate((el) => ({ height: el.getBoundingClientRect().height, line: parseFloat(getComputedStyle(el).lineHeight) }))
      expect(tall, 'one line').toBeLessThan(line * 1.5)
    })
  }
})

// Two banks, one stale: the pill's first clause is "1 of 2 banks stale" and its sentence is long.
const bankConnection = (id: string, name: string, freshness: 'fresh' | 'stale', bankDate: string) => ({
  id, provider: 'enable_banking', application: 'app', mode: 'app', environment: 'production', account_access: 'all', institution: { id: 'i-' + id, name, country: 'FI' },
  status: 'active', needs_reconnect: false, freshness, consent_granted_at: '2026-09-03T10:00:00Z', consent_valid_until: '2027-03-02T10:00:00Z', consent_expires_soon: false,
  last_error: null,
  accounts: [{
    id: 'acc-' + id, name: 'Current', product: 'Account', currency: 'EUR', identifier_hint: null, provider_account_type: 'CACC', purpose: 'day_to_day', purpose_source: 'default',
    no_longer_reported: false, freshness: { state: freshness, stale: freshness === 'stale', last_success_at: now, last_attempt_at: now, last_error: null, notice_code: null },
    balances: [{ type: 'booked', amount: eur('10.00'), reference_date: bankDate, obtained_at: now }],
  }],
  last_refresh_run: null, refresh_running: false, refresh_available_at: null, schedule: null, as_of: now, version: 1, created_at: now, updated_at: now,
})

const twoBanksOneStale = (page: Page) =>
  page.route('**/api/v1/bank-connections*', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      items: [bankConnection('k1', 'Example Bank', 'stale', '2026-11-14'), bankConnection('k2', 'North Bank', 'fresh', '2026-11-20')], next_cursor: null }) }))

// At 200% text the search field and a long pill are wider than the content column: the top bar must stay inside it, not
// slide under the icon rail, and the pill's words must wrap, never be cut off.
test.describe('the top bar with a long freshness pill at 200% text', () => {
  // oneLine: the search field narrows fully before the pill wraps, so at these widths the pill's text stays on one line.
  for (const viewport of [
    { width: 1440, height: 900, oneLine: true },
    { width: 1280, height: 800, oneLine: true },
    { width: 1024, height: 768, oneLine: false },
  ]) {
    test(viewport.width + ' px: inside the content column, the whole pill readable', async ({ page }) => {
      await page.setViewportSize(viewport)
      await signedIn(page)
      await twoBanksOneStale(page)
      await page.goto('/month?month=2026-11')
      await page.addStyleTag({ content: 'html { font-size: 200% }' })
      const pill = page.getByRole('link', { name: /^1 of 2 banks stale\s*· oldest bank date 2026-11-14$/ })
      await expect(pill).toHaveAttribute('data-freshness', 'stale')
      await page.evaluate(() => document.fonts.ready)
      const column = (await page.locator('main').boundingBox())!
      const controls = [page.getByRole('button', { name: /Search or jump to/ }), pill, page.getByRole('button', { name: /^Theme:/ }), page.getByRole('button', { name: 'Account menu' })]
      for (const control of controls) {
        const box = (await control.boundingBox())!
        expect(box.x, 'starts inside the content column').toBeGreaterThanOrEqual(column.x - 0.5)
        expect(box.x + box.width, 'ends inside the content column').toBeLessThanOrEqual(column.x + column.width + 0.5)
        expect(box.width, 'keeps a usable width').toBeGreaterThanOrEqual(44)
      }
      const cut = await pill.evaluate((el) => [el, ...el.querySelectorAll('span')].filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0).map((e) => e.textContent))
      expect(cut, 'no part of the pill is cut off').toEqual([])
      const dateLines = await pill.getByText('2026-11-14', { exact: true }).evaluate((el) => el.getClientRects().length)
      expect(dateLines, 'the bank date stays on one line').toBe(1)
      if (viewport.oneLine) {
        // The text runs of the pill all sit on one line: their boxes overlap vertically (a wrapped pill spans two line heights).
        const span = await pill.evaluate((el) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
          const boxes: DOMRect[] = []
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (!n.textContent?.trim()) continue
            const range = document.createRange()
            range.selectNodeContents(n)
            boxes.push(...range.getClientRects())
          }
          const top = Math.min(...boxes.map((b) => b.top))
          const bottom = Math.max(...boxes.map((b) => b.bottom))
          const height = Math.max(...boxes.map((b) => b.height))
          return { span: bottom - top, height }
        })
        expect(span.span, 'the pill stays on one line while the search field still has room').toBeLessThan(span.height * 1.5)
      }
      await noOverflow(page, 'with a long pill at 200% text')
      await shot(page, 'topbar-' + viewport.width + '-200')
    })
  }
})

// The freshness pill on a phone (C-UI-S2B-2): its state wraps, so it is readable at 320 CSS px with 200% text, in both
// themes.
for (const theme of ['light', 'dark'] as const) {
  test.describe('320 CSS px wide with 200% text, ' + theme + ': the freshness pill wraps', () => {
    test.use({ viewport: { width: 320, height: 640 } })
    test('the whole state is on screen, not cut off', async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      await signedIn(page)
      await page.route('**/api/v1/bank-connections*', (r) =>
        r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          items: [bankConnection('k1', 'Example Bank', 'stale', '2026-11-14'), bankConnection('k2', 'North Bank', 'fresh', '2026-11-20')], next_cursor: null }) }))
      await page.goto('/month?month=2026-11')
      await page.addStyleTag({ content: 'html { font-size: 200% }' })
      const pill = page.getByRole('link', { name: /^1 of 2 banks stale/ })
      await expect(pill).toBeVisible()
      await expect(pill).toHaveAttribute('data-freshness', 'stale')
      // Wrapped, not clipped: the visible state fits its own box, and the pill sits inside the viewport.
      const text = pill.getByText('1 of 2 banks stale', { exact: true })
      const fits = await text.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5 && el.textContent === '1 of 2 banks stale')
      expect(fits, 'the state is not truncated').toBe(true)
      await insideViewport(page, pill)
      await noOverflow(page, 'with the freshness pill wrapped')
      await shot(page, 'pill-320-200-' + theme)
    })
  })

  test.describe('390 CSS px wide, ' + theme + ': the freshness pill on the phone', () => {
    test.use({ viewport: { width: 390, height: 844 } })
    test('the state and its clock are on screen', async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      await signedIn(page)
      await page.route('**/api/v1/bank-connections*', (r) =>
        r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          items: [bankConnection('k1', 'Example Bank', 'stale', '2026-11-14'), bankConnection('k2', 'North Bank', 'fresh', '2026-11-20')], next_cursor: null }) }))
      await page.goto('/month?month=2026-11')
      const pill = page.getByRole('link', { name: /^1 of 2 banks stale/ })
      await expect(pill).toBeVisible()
      await insideViewport(page, pill)
      await noOverflow(page, 'at 390 px with the freshness pill')
      await shot(page, 'pill-390-' + theme)
    })
  })
}
