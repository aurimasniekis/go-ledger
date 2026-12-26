import type { Locator, Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'
import { expectFocusClearOfTabBar, tabBarModes } from './reflow'
import { A11Y_LEDGER_PORT, JOURNEY_PASSWORD, JOURNEY_USER, deferralDates, journeyDates } from './journey-data.mjs'

// Automated accessibility checks (U2): axe-core on the core journey's screens, in both themes, with reduced motion,
// at 320 CSS px and at 200% zoom (640 CSS px, the width a 1280 px window has at 200%). The real ledger binary and its
// embedded UI run against a simulated bank (journey-server.mjs, its own instance and database); nothing is stubbed.
// axe finds roughly a third of the WCAG problems: docs/accessibility.md records the manual keyboard and screen-reader
// checks and what no tool covers. A violation fails the test; there is no allow-list, so a new one cannot hide.
test.use({ baseURL: `http://127.0.0.1:${A11Y_LEDGER_PORT}`, timezoneId: 'UTC' })
// The setup test (tagged @a11y-setup) runs first, as the a11y-setup project (playwright.config.ts), and every check depends on
// it: a failing setup stops the checks, because they need the seeded data. A failing check does not skip the other checks,
// so one run lists every violation.
test.describe.configure({ mode: 'default' })

const d = journeyDates()
const deferred = deferralDates()
// WCAG tags plus axe's best-practice rules (landmark-one-main, region, page-has-heading-one, ...): both are enforced.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']

// The signed-in screens of the core journey: monthly view, outlook, payment matches, commitments, bank connections,
// settings (and the rules page, only scanned here).
// Each screen also names something only loaded data shows, so a skeleton, an error or an empty screen fails instead of passing axe.
const screens: [string, string, (page: Page) => Locator, string?][] = [
  // Home (S1a): the attention strip, the Balance and a Next due row (the seeded next-month commitments).
  ['home', '/', (p) => p.getByTestId('next-due-list').getByRole('listitem').first(), 'Home'],
  ['monthly view', '/month?month=' + d.prevMonth, (p) => p.getByRole('main').getByText('Rent').first()],
  // The deferred occurrence (Gym, planned in the setup into the month after): its row says where it is planned (S3: the plan
  // summary itself is in the row's Details sheet).
  ['monthly view, deferred occurrence', '/month?month=' + d.nextMonth, (p) => p.locator('[data-testid="occurrence-row"]:not([data-carried])').filter({ hasText: 'Gym' }).filter({ hasText: /planned for/ }).first()],
  // The month the deferred Gym payment is carried into: its carried-in row, listed with the month's rows but marked as carried in.
  ['monthly view, carried-in occurrence', '/month?month=' + deferred.laterMonth, (p) => p.locator('[data-testid="occurrence-row"][data-carried]').getByText('Gym', { exact: true }).first()],
  ['outlook', '/outlook', (p) => p.getByRole('main').getByTestId(/^account-/).first()],
  ['payment matches', '/matches', (p) => p.getByRole('article').filter({ hasText: 'Server hosting' }).first()],
  ['accounts', '/accounts', (p) => p.getByRole('main').getByTestId('account-row').first()],
  // The table from lg, the day feed below it (ADR-0098).
  ['transactions', '/transactions', (p) => p.getByRole('table', { name: /Bank transactions/ }).getByRole('row').nth(1).or(p.getByTestId('tx-feed').getByRole('listitem').first())],
  // The default Active view: Phone plan runs on with no end date (and Gym starts next month), so it always has active rows.
  ['commitments', '/commitments', (p) => p.getByRole('main').getByRole('link', { name: 'Phone plan', exact: true })],
  // All: Rent and Server hosting end in the fixture month, so on a later day they are under Ended; All audits both kinds of row.
  ['commitments, all', '/commitments?show=all', (p) => p.getByRole('main').getByRole('link', { name: 'Rent', exact: true })],
  ['new commitment', '/commitments/new', (p) => p.getByLabel('Name', { exact: true }), 'New commitment'],
  ['bank connections', '/connections', (p) => p.getByRole('article', { name: 'Example Bank' })],
  ['settings', '/admin/settings', (p) => p.getByRole('region', { name: 'Money and banks' }).getByRole('link').first(), 'Settings'],
  ['deployment settings', '/admin/settings/deployment', (p) => p.getByText('database.path').filter({ visible: true }), 'Deployment'],
  ['rules', '/admin/rules', (p) => p.getByRole('heading', { name: 'No rules yet' })],
]

// The screens tabbed through under the phone's tab bar. Transactions is left out: its long feed is tabbed through at all six
// combinations in transactions.spec.ts. The new commitment form is tabbed through at 320 px and 100 % only.
const tabbed = ['home', 'monthly view', 'commitments', 'new commitment', 'bank connections', 'settings']

const modes: { name: string; theme: 'light' | 'dark'; reducedMotion?: boolean; viewport: { width: number; height: number } }[] = [
  { name: 'light', theme: 'light', viewport: { width: 1280, height: 800 } },
  { name: 'dark', theme: 'dark', viewport: { width: 1280, height: 800 } },
  { name: 'reduced motion', theme: 'light', reducedMotion: true, viewport: { width: 1280, height: 800 } },
  { name: 'dark, reduced motion', theme: 'dark', reducedMotion: true, viewport: { width: 1280, height: 800 } },
  { name: '320 px, light', theme: 'light', viewport: { width: 320, height: 640 } },
  { name: '320 px, dark', theme: 'dark', viewport: { width: 320, height: 640 } },
  { name: '200% zoom, light', theme: 'light', viewport: { width: 640, height: 400 } },
  { name: '200% zoom, dark', theme: 'dark', viewport: { width: 640, height: 400 } },
]

const parts = [0, 1, 2]

async function audit(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  const summary = results.violations.map((v) => v.id + ' (' + v.impact + '): ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | '))
  expect.soft(summary, label + ': axe violations').toEqual([])
}

// Reflow (WCAG 1.4.10): at 320 and 640 CSS px nothing may need horizontal scrolling.
async function noHorizontalScroll(page: Page, label: string) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  // Name the widest elements in the message, so a failure says what to fix.
  const wide = scroll <= client ? '' : await page.evaluate((w) => [...document.querySelectorAll('body *')]
    .filter((e) => e.getBoundingClientRect().right > w && e.children.length < 3)
    .map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 60) + ' right=' + Math.round(e.getBoundingClientRect().right))
    .slice(0, 8).join('; '), client)
  expect.soft(scroll, label + ': horizontal scroll' + (wide ? ' (' + wide + ')' : '')).toBeLessThanOrEqual(client)
}

async function setUp(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
}

// Reduced motion is Playwright's emulation of the OS setting: check the media query matches and nothing animates.
// (Whether the app honours it everywhere stays a manual check; axe has no motion rule.)
async function checkMotion(page: Page, reduced: boolean, label: string) {
  const state = await page.evaluate(() => ({
    reduce: matchMedia('(prefers-reduced-motion: reduce)').matches,
    running: document.getAnimations().filter((a) => a.playState === 'running' && (a.effect?.getComputedTiming().iterations ?? 1) === Infinity).length,
  }))
  expect.soft(state.reduce, label + ': prefers-reduced-motion matches').toBe(reduced)
  if (reduced) expect.soft(state.running, label + ': infinite animations still running').toBe(0)
}

test.describe('setup', () => {
  test('connect the simulated bank, import, record a commitment and run matching', { tag: '@a11y-setup' }, async ({ page }) => {
    test.setTimeout(120_000)
    await page.goto('/month')
    await page.getByLabel('Username').fill(JOURNEY_USER)
    await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/month/)
    await page.goto('/connections')
    await page.getByRole('button', { name: 'Connect a bank' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Connect a bank' })
    await dialog.getByLabel('Country of the bank').selectOption('FI')
    await dialog.getByRole('button', { name: 'Find banks' }).click()
    await dialog.getByRole('radio', { name: /^Example Bank/ }).check()
    await dialog.getByRole('button', { name: 'Continue to your bank' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Example Bank is connected' })).toBeVisible()
    await page.getByRole('button', { name: 'Fetch accounts' }).click()
    await expect(page.getByText('1 account was fetched.')).toBeVisible()
    const session = await (await page.request.get('/api/v1/auth/session')).json()
    const headers = { 'X-CSRF-Token': session.csrf_token }
    const rent = await page.request.post('/api/v1/commitments', {
      headers,
      data: { name: 'Rent', kind: 'service', amount: { amount: '800.00', currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 2 }, start_date: d.day(1), end_date: d.day(28) },
    })
    expect(rent.status(), await rent.text()).toBe(201)
    const host = await page.request.post('/api/v1/commitments', {
      headers,
      data: { name: 'Server hosting', kind: 'server', amount: { amount: '20.00', currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 12 }, start_date: d.day(1), end_date: d.day(28) },
    })
    expect(host.status(), await host.text()).toBe(201)
    // An ongoing commitment with no end date, so the default Active view of /commitments has a running row to audit.
    const phone = await page.request.post('/api/v1/commitments', {
      headers,
      data: { name: 'Phone plan', kind: 'subscription', amount: { amount: '7.77', currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 9 }, start_date: d.day(1), end_date: null },
    })
    expect(phone.status(), await phone.text()).toBe(201)
    // A deferred occurrence for the monthly views: Gym falls due in the next month (upcoming, so it can be planned) and its plan
    // moves the payment to the 3rd of the month after, so the next month shows the "moved" line and the later month lists it as carried in.
    // Plans are saved through the API only; the UI is the deferral journey's job.
    const gym = await page.request.post('/api/v1/commitments', {
      headers,
      data: { name: 'Gym', kind: 'service', amount: { amount: '50.00', currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 20 }, start_date: d.nextMonth + '-01', end_date: null },
    })
    expect(gym.status(), await gym.text()).toBe(201)
    const gymId = (await gym.json()).id
    const occurrences = await page.request.get('/api/v1/occurrences?month=' + d.nextMonth + '&commitment_id=' + gymId)
    expect(occurrences.status(), await occurrences.text()).toBe(200)
    const [occurrence] = (await occurrences.json()).items
    expect(occurrence, 'the Gym occurrence of the next month').toBeDefined()
    const plan = await page.request.post('/api/v1/deferral-plans', {
      headers,
      data: { occurrence_id: occurrence.id, plan_type: 'personal', planned_date: deferred.carried, reason: 'paid on the 3rd of the month after' },
    })
    expect(plan.status(), await plan.text()).toBe(201)
    const run = await page.request.post('/api/v1/payment-matching/runs', { headers })
    expect(run.status()).toBe(200)
  })
})

// The phone's tab bar is fixed over the page: tabbing never leaves what has the focus behind it (WCAG 2.4.11).
// Each width once and both text sizes; the long feed in transactions.spec.ts takes every combination.
for (const { width, height, text } of tabBarModes.filter((m) => ['320/100', '390/200', '768/100'].includes(m.width + '/' + m.text))) {
  test.describe('tab bar, ' + width + ' px, ' + text + ' % text', () => {
    test.use({ viewport: { width, height } })

    test('keyboard focus stays above the tab bar', async ({ page }) => {
      test.setTimeout(240_000)
      if (text !== 100) {
        await page.addInitScript((size) => {
          document.addEventListener('DOMContentLoaded', () => {
            const s = document.createElement('style')
            s.textContent = 'html { font-size: ' + size + '% }'
            document.head.append(s)
          })
        }, text)
      }
      await page.goto('/month')
      await page.getByLabel('Username').fill(JOURNEY_USER)
      await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page).toHaveURL(/\/month/)
      // Some of the screens: long lists, cards with menus, and forms with text fields. All of them take too long.
      for (const [name, path, data] of screens.filter(([name]) => tabbed.includes(name) && (name !== 'new commitment' || (width === 320 && text === 100)))) {
        await test.step(name, async () => {
          await page.goto(path)
          await page.waitForLoadState('networkidle')
          await expect(data(page), name + ': the screen holds its data').toBeVisible()
          expect(await expectFocusClearOfTabBar(page, name), name + ': things to tab to').toBeGreaterThan(3)        })
      }
    })
  })
}

for (const mode of modes) {
  test.describe(mode.name, () => {
    test.use({ viewport: mode.viewport, reducedMotion: mode.reducedMotion ? 'reduce' : 'no-preference' })

    test('sign-in screen', async ({ page }) => {
      await setUp(page, mode.theme)
      await page.goto('/sign-in')
      await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode.theme)
      await checkMotion(page, !!mode.reducedMotion, 'sign-in, ' + mode.name)
      await audit(page, 'sign-in, ' + mode.name)
      if (mode.viewport.width <= 640) await noHorizontalScroll(page, 'sign-in, ' + mode.name)
    })

    // The screens are shared out over several tests: all of them in one came close to the 30 s limit.
    for (const part of parts) {
      test('core journey screens, signed in, part ' + (part + 1) + ' of ' + parts.length, async ({ page }) => {
        await setUp(page, mode.theme)
        await page.goto('/month')
        await page.getByLabel('Username').fill(JOURNEY_USER)
        await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
        await page.getByRole('button', { name: 'Sign in' }).click()
        await expect(page).toHaveURL(/\/month/)
        for (const [name, path, data, heading] of screens.filter((_, i) => i % parts.length === part)) {
          await test.step(name, async () => {
            await page.goto(path)
            await expect(page.getByRole('main')).toBeVisible()
            await expect(page.getByRole('main').getByRole('heading').first()).toBeVisible()
            await expect(page.locator('html')).toHaveAttribute('data-theme', mode.theme)
            // Let the page's queries settle: a skeleton or a loading line is not the screen to audit.
            await page.waitForLoadState('networkidle')
            await expect(data(page), name + ': the screen holds its data').toBeVisible()
            if (heading) await expect(page.getByRole('main').getByRole('heading', { name: heading, exact: true }), name + ': heading').toBeVisible()
            // The commitment form is read-only until the signed-in user has loaded: the name field must accept input.
            if (name === 'new commitment') await expect(data(page), name + ': the form is editable').toBeEditable()
            await checkMotion(page, !!mode.reducedMotion, name + ', ' + mode.name)
            await audit(page, name + ', ' + mode.name)
            if (mode.viewport.width <= 640) await noHorizontalScroll(page, name + ', ' + mode.name)
          })
        }
      })
    }
  })
}
