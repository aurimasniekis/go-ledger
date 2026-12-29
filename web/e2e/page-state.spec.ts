import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

// A page that is loading, was not found or could not load keeps a heading and its back link, and its panel starts below
// the shell's floated top bar, at both reference sizes and with large text. The API is stubbed in the browser (ADR-0085).
const now = '2026-11-21T10:00:00Z'

type Answer = 500 | 404 | 'never'

interface Case {
  name: string
  path: string
  answer: Answer
  heading: string
  /** The back link's name, where the loaded page has one. */
  back?: string
  /** What the person may read, where the case needs less than all of the grants below. */
  grants?: string[]
}

const GRANTS = ['commitments:read', 'connections:read', 'merchants:read', 'rates:read', 'rules:read']

const CASES: Case[] = [
  { name: 'commitment-failed', path: '/commitments/c-1', answer: 500, heading: 'Commitment', back: 'Commitments' },
  { name: 'commitment-not-found', path: '/commitments/c-1', answer: 404, heading: 'Commitment not found', back: 'Commitments' },
  { name: 'commitment-loading', path: '/commitments/c-1', answer: 'never', heading: 'Commitment', back: 'Commitments' },
  { name: 'rule-failed', path: '/admin/rules/r-1', answer: 500, heading: 'Matching rule', back: 'Matching rules' },
  { name: 'rule-loading', path: '/admin/rules/r-1', answer: 'never', heading: 'Matching rule', back: 'Matching rules' },
  { name: 'account-failed', path: '/accounts/a-1', answer: 500, heading: 'Account', back: 'Accounts' },
  { name: 'merchant-failed', path: '/merchants/m-1', answer: 500, heading: 'Merchant', back: 'Merchants' },
  { name: 'merchant-not-found', path: '/merchants/m-1', answer: 404, heading: 'Merchant not found', back: 'Merchants' },
  { name: 'connections-failed', path: '/connections', answer: 500, heading: 'Bank connections', back: 'Accounts' },
  { name: 'merchant-not-permitted', path: '/merchants/m-1', answer: 404, heading: 'Merchant', back: 'Merchants', grants: [] },
  { name: 'rule-not-permitted', path: '/admin/rules/r-1', answer: 404, heading: 'Matching rule', back: 'Matching rules', grants: [] },
  { name: 'new-rule-not-permitted', path: '/admin/rules/new', answer: 404, heading: 'New matching rule', back: 'Matching rules', grants: [] },
  { name: 'rates-not-permitted', path: '/rates', answer: 404, heading: 'Exchange rates', back: 'Settings', grants: [] },
  { name: 'rates-not-permitted-settings', path: '/rates', answer: 404, heading: 'Exchange rates', back: 'Settings', grants: ['settings:read'] },
  { name: 'unknown-address', path: '/no-such-page', answer: 404, heading: 'Page not found' },
]

async function stub(page: Page, c: Case) {
  const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
  // Everything the case does not name is answered as the case says; the later routes win over this one.
  await page.route('**/api/v1/**', (r) => {
    if (c.answer === 'never') return
    return r.fulfill(json(c.answer, { code: c.answer === 404 ? 'not_found' : 'internal', message: 'The server could not answer', request_id: 'req-e2e' }))
  })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(json(200, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) =>
    r.fulfill(json(200, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', username: 'alice', display_name: null, reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-21' },
      grants: c.grants ?? GRANTS })))
  // The top bar's freshness pill makes it as wide as a real one.
  if (c.path !== '/connections') await page.route('**/api/v1/bank-connections*', (r) => r.fulfill(json(200, { items: [], next_cursor: null })))
}

const SIZES = [
  { name: '1440x900', width: 1440, height: 900, text: 100 },
  { name: '390x844', width: 390, height: 844, text: 100 },
  { name: '1440x900-200', width: 1440, height: 900, text: 200 },
  { name: '320x640-200', width: 320, height: 640, text: 200 },
]
const shots = process.env.PAGE_STATE_SHOTS_DIR

for (const c of CASES) {
  test(c.name + ': a heading, the way back and no panel under the top bar', async ({ browser }) => {
    // Eight pages in one test, and a server error is retried for some seconds before the page says so.
    test.setTimeout(180_000)
    for (const theme of ['light', 'dark'] as const) {
      for (const size of SIZES) {
        const label = c.name + ', ' + size.name + ', ' + theme
        const context = await browser.newContext({ viewport: { width: size.width, height: size.height } })
        const page = await context.newPage()
        await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
        if (size.text !== 100)
          await page.addInitScript((percent) => {
            document.addEventListener('DOMContentLoaded', () => {
              const s = document.createElement('style')
              s.textContent = 'html { font-size: ' + percent + '% }'
              document.head.append(s)
            })
          }, size.text)
        await stub(page, c)
        await page.goto(c.path)
        await expect(page.getByRole('heading', { level: 1, name: c.heading }), label).toBeVisible({ timeout: 15_000 })
        // A failed read is retried before the page says so.
        const settled = c.answer === 'never' || c.answer === 404 ? page.locator('main h1') : page.getByRole('button', { name: 'Try again' })
        await expect(settled.first(), label).toBeVisible({ timeout: 15_000 })
        // On a wide screen a settings page has the list beside it in place of a breadcrumb.
        if (c.back && (page.viewportSize()!.width < 1024 || !c.path.startsWith('/rates'))) await expect(page.locator('main').getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: c.back, exact: true }), label).toBeVisible()
        const under = await page.evaluate(() => {
          const bar = document.querySelector('[data-shell-topbar]')!.getBoundingClientRect()
          const panels = [...document.querySelectorAll('[data-state-panel]')].filter((p) => p.getClientRects().length > 0)
          return panels.filter((p) => p.getBoundingClientRect().top < bar.bottom - 0.5).map((p) => (p.textContent ?? '').slice(0, 60))
        })
        expect(under, label + ': panels that start beside or under the top bar').toEqual([])
        if (shots) await page.screenshot({ path: shots + '/' + c.name + '-' + size.name + '-' + theme + '.png', animations: 'disabled' })
        await context.close()
      }
    }
  })
}
