import { boxesTogether } from './boxes'
import type { Page, Route } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectFocusRing } from './focus-ring'
import { expectNoSideways, expectNoticeButtonClear, reflowSetUp, reflowThemes } from './reflow'
import { axe, checkScreens, expectWholeWords, expectWordsInside, type Screen } from './settings-screens'

// Deleting a disconnected bank (ADR-0111): every state of the sheet with the API stubbed in the browser and the clock
// fixed. e2e/delete-bank-journey.spec.ts walks the same screen against the real server. DELETE_BANK_SHOTS_DIR, when set,
// receives screenshots for reviewers.
const now = '2026-12-21T18:10:00Z'
const FETCHED = '2026-12-09T08:20:00Z'
const ID = '01JD3Y4C8V9M2Q7W5R6T0XZC07'
const NEVER = '01JD3Y4C8V9M2Q7W5R6T0XZC08'
const BANK = 'Sample Savings Bank'
type Json = Record<string, unknown>
const reply = (r: Route, body: unknown, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
const error = (r: Route, status: number, code: string, message = 'x') => reply(r, { code, message, request_id: 'req_e2e' }, status)

const conn = (id: string, name: string, country: string, over: Json = {}) => ({
  id, provider: 'enablebanking', application: 'demo-main', mode: 'app', environment: 'production', account_access: 'all', institution: { id: name, name, country },
  status: 'disconnected', needs_reconnect: false, freshness: 'disconnected', consent_granted_at: '2026-09-21T08:00:00Z', consent_valid_until: '2027-01-31T08:00:00Z', consent_expires_soon: false, last_error: null,
  accounts: [], last_refresh_run: null, refresh_running: false, refresh_available_at: null, schedule: { state: 'not_active', next_attempt_at: null, consecutive_failures: 0 }, as_of: now, version: 3, created_at: FETCHED, updated_at: FETCHED, ...over,
})
const account = (id: string, name: string, state: string, at: string, amount: string) => ({
  id, name, product: 'Savings account', currency: 'EUR', identifier_hint: '5530', provider_account_type: 'SVGS', purpose: 'savings', purpose_source: 'provider', default_purpose: 'savings', purpose_version: null, purpose_set_at: null,
  no_longer_reported: false, transactions_through: at.slice(0, 10), freshness: { state, stale: state !== 'fresh', last_success_at: at, last_attempt_at: at, last_error: null, notice_code: null },
  balances: [{ type: 'booked', amount: { amount, currency: 'EUR' }, reference_date: at.slice(0, 10), obtained_at: at }],
})
const BANKS = [
  conn('01JD3Y4C8V9M2Q7W5R6T0XZC01', 'Example Bank', 'FI', { status: 'active', freshness: 'fresh', schedule: { state: 'waiting', next_attempt_at: '2026-12-21T23:58:00Z', consecutive_failures: 0 }, accounts: [account('A1', 'Everyday account', 'fresh', '2026-12-21T17:58:00Z', '1562.40')] }),
  conn(ID, BANK, 'DE', { accounts: [account('A2', 'Rainy-day savings', 'disconnected', FETCHED, '9590.55'), account('A3', 'Emergency fund', 'disconnected', FETCHED, '5000.00')] }),
  conn('01JD3Y4C8V9M2Q7W5R6T0XZC09', 'Demo Card Bank', 'LT', { application: 'demo-own-accounts', schedule: { state: 'no_provider', next_attempt_at: null, consecutive_failures: 0 }, accounts: [account('A4', 'Example card', 'disconnected', FETCHED, '-412.37')] }),
  conn(NEVER, 'Placeholder Bank', 'EE', { consent_granted_at: null, consent_valid_until: null, schedule: null }),
]
const COUNTS = {
  deleted: { accounts: 2, transactions: 1284, balances: 418, refresh_runs: 386, merchant_enrichments: 903, derived_assignments: 187, derived_matches: 6, derived_details: 0 },
  removed_decisions: { merchant_decisions: 12, assignments: 38, transfer_marks: 4, bucket_members: 1, account_purposes: 1, transaction_details: 0 },
  kept_matches: { paid_evidence: 14, within_tolerance: 0, replacing_manual_payments: 0, other_history: 3, closed_suggestions: 1, occurrences: 14 },
  changed: { suggestions_superseded: 2, alerts_resolved: 1 },
}
const ZERO = Object.fromEntries(Object.entries(COUNTS).map(([k, v]) => [k, Object.fromEntries(Object.keys(v).map((x) => [x, 0]))]))
const LATER = { ...COUNTS, deleted: { ...COUNTS.deleted, derived_matches: 5 }, kept_matches: { ...COUNTS.kept_matches, paid_evidence: 15 } }
const preview = (counts: Json = COUNTS, over: Json = {}) => ({ connection_id: ID, provider: 'enablebanking', application: 'demo-main', institution: { id: BANK, name: BANK, country: 'DE' }, status: 'disconnected', can_purge: true, refusals: [], confirmation: 'print', as_of: now, version: 3, ...counts, ...over })
const refused = (code: string) => preview(COUNTS, { can_purge: false, refusals: [code], confirmation: null })
const purged = (counts: Json = COUNTS) => ({ ...preview(counts), purged_at: '2026-12-21T18:10:04Z', backup_file: 'ledger.db.pre-purge-20261221T181004.512345678Z.db' })

type Answer = (r: Route) => unknown
interface Api { preview?: Answer[]; purge?: Answer[]; reauth?: Answer }
/** Answers in order; the last one stays. */
const inTurn = (answers: Answer[]) => {
  let n = 0
  return (r: Route) => answers[Math.min(n++, answers.length - 1)]!(r)
}
const never: Answer = () => {}
const lost: Answer = (r) => r.abort('connectionreset')

async function visit(page: Page, api: Api = {}) {
  await page.clock.setFixedTime(new Date(now))
  const grants = ['commitments:read', 'commitments:write', 'connections:read', 'connections:write', 'banking:read']
  await page.route('**/api/v1/**', (r) => reply(r, { items: [], next_cursor: null }))
  await page.route('**/api/v1/auth/session', (r) =>
    reply(r, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false }, session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } }))
  await page.route('**/api/v1/me', (r) => reply(r, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', username: 'alice', display_name: 'Alice Example', grants }))
  await page.route('**/api/v1/auth/methods', (r) => reply(r, { password: { enabled: true }, oidc: { enabled: false, name: null, authorize_url: '' } }))
  await page.route('**/api/v1/auth/reauthenticate', api.reauth ?? ((r) => reply(r, {})))
  await page.route('**/api/v1/bank-applications', (r) => reply(r, { items: [{ provider: 'enablebanking', name: 'demo-main', mode: 'app', environment: 'production', account_access: 'all', capabilities: { balance_types: ['booked'], pending_transactions: true, max_consent_validity_days: 180, max_history_days: 730, background_fetches_per_day: 4 } }] }))
  await page.route('**/api/v1/bank-connections?*', (r) => reply(r, { items: BANKS, next_cursor: null }))
  await page.route('**/api/v1/bank-connections', (r) => reply(r, { items: BANKS, next_cursor: null }))
  await page.route('**/api/v1/bank-connections/*/purge-preview', inTurn(api.preview ?? [(r) => reply(r, preview())]))
  await page.route('**/api/v1/bank-connections/*/purge', inTurn(api.purge ?? [never]))
  await page.goto('/connections')
}
const menu = async (page: Page, bank = BANK) => {
  await page.getByRole('button', { name: 'Actions for ' + bank }).click()
  await expect(page.getByRole('menu')).toBeVisible()
}
const open = async (page: Page, api: Api = {}, bank = BANK) => {
  await visit(page, api)
  await menu(page, bank)
  await page.getByRole('menuitem', { name: /^Delete / }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
}
const confirm = async (page: Page) => {
  await page.getByRole('textbox', { name: /to confirm/ }).fill(BANK)
  await page.getByRole('button', { name: 'Delete bank and data' }).click()
}
/** The sheet, and what must be on it before it is checked. */
const sheet = (name: string, api: Api, text: string | RegExp, act?: (p: Page) => Promise<unknown>, bank?: string): Screen => ({
  name, sheet: true,
  open: async (page) => {
    await open(page, api, bank)
    await act?.(page)
    await expect(page.getByRole('dialog').getByText(text).first()).toBeVisible()
  },
})
const check = async (page: Page) => {
  await confirm(page)
  await page.getByRole('button', { name: 'Check now' }).click()
}
const LOADED: Answer = (r) => reply(r, preview())
const GONE: Answer = (r) => error(r, 404, 'not_found')

const SCREENS: Screen[] = [
  { name: 'menu', over: 'menu', open: async (p) => { await visit(p); await menu(p) } },
  { name: 'menu-off', over: 'menu', open: async (p) => { await visit(p); await menu(p, 'Demo Card Bank') } },
  sheet('loading', { preview: [never] }, 'Counting what would be deleted.'),
  sheet('load-failed', { preview: [(r) => error(r, 400, 'bad_request', 'the preview could not be read')] }, 'What would be deleted is not loaded'),
  sheet('ask', {}, 'This cannot be undone in Ledger'),
  sheet('ask-open', {}, 'Merchants recognised', async (p) => p.getByText(/^Also deleted/).click()),
  sheet('ask-wrong', {}, /^This is not the bank’s name/, async (p) => { await p.getByRole('textbox').fill('Sample Bank'); await p.getByRole('textbox').press('Enter') }),
  sheet('ask-offline', {}, /^This browser reports no network/, async (p) => p.context().setOffline(true)),
  sheet('entry', { preview: [(r) => reply(r, preview(ZERO))] }, 'This entry never connected', undefined, 'Placeholder Bank'),
  sheet('connected', { preview: [(r) => reply(r, refused('connection_not_disconnected'))] }, 'This bank is not disconnected'),
  sheet('refreshing', { preview: [(r) => reply(r, refused('refresh_in_progress'))] }, 'Ledger is busy with this bank'),
  sheet('running', {}, 'Backup first, then the deletion', confirm),
  sheet('changed', { preview: [LOADED, (r) => reply(r, preview(LATER))], purge: [(r) => error(r, 409, 'purge_preview_changed')] }, 'was 14, now 15', confirm),
  sheet('cancelled', { purge: [(r) => error(r, 403, 'reauthentication_required')] }, 'Your request was not carried out: the password check was cancelled.', async (p) => {
    await confirm(p)
    await p.getByRole('dialog', { name: 'Confirm your password' }).getByRole('button', { name: 'Cancel' }).click()
    await expect(p.getByRole('dialog')).toHaveCount(1)
  }),
  sheet('refused', { purge: [(r) => error(r, 403, 'forbidden', 'you do not hold the connections:write grant')] }, /^Your request was refused/, confirm),
  sheet('backup-failed', { purge: [(r) => error(r, 503, 'purge_backup_failed')] }, /^Not deleted: the backup/, confirm),
  sheet('host', { purge: [(r) => error(r, 503, 'dependency_unavailable')] }, 'This has to be done on the host', confirm),
  sheet('lost', { purge: [lost] }, 'It is not known whether Sample Savings Bank was deleted', confirm),
  sheet('lost-error', { purge: [(r) => error(r, 500, 'internal')] }, 'Ledger answered with an error that does not say whether the bank was deleted.', confirm),
  sheet('lost-again', { purge: [lost], preview: [LOADED, lost] }, /so it is still not known/, check),
  sheet('still-there', { purge: [lost] }, /^Still in Ledger, checked/, check),
  sheet('gone-checked', { purge: [lost], preview: [LOADED, GONE] }, /^Checked 2026-12-21 18:10 UTC/, check),
  sheet('gone', { purge: [GONE] }, 'Sample Savings Bank is no longer in Ledger', confirm),
  sheet('new-figures', { preview: [LOADED, (r) => reply(r, preview(LATER))], purge: [(r) => error(r, 409, 'refresh_in_progress')] }, 'New figures since you confirmed', async (p) => {
    await confirm(p)
    await p.getByRole('button', { name: 'Check again' }).click()
  }),
  // A new request refused while the first one is unknown speaks only of itself.
  sheet('still-cancelled', { purge: [lost, (r) => error(r, 403, 'reauthentication_required')] }, /^Your new request was not carried out/, async (p) => {
    await check(p)
    await confirm(p)
    await p.getByRole('dialog', { name: 'Confirm your password' }).getByRole('button', { name: 'Cancel' }).click()
    await expect(p.getByRole('dialog')).toHaveCount(1)
  }),
  sheet('still-busy', { purge: [lost, (r) => error(r, 409, 'refresh_in_progress')] }, /It is still not known what became of your earlier request/, async (p) => {
    await check(p)
    await confirm(p)
    await expect(p.getByText('Ledger is busy with this bank')).toBeVisible()
  }),
  // And where no figures can be read any more, there is only that it is not known.
  sheet('still-unreadable', { purge: [lost, (r) => error(r, 403, 'forbidden', 'no')], preview: [LOADED, LOADED, lost] }, /so it is still not known/, async (p) => {
    await check(p)
    await confirm(p)
    await expect(p.getByText(/^Your new request was refused/)).toBeVisible()
    await p.getByRole('button', { name: 'Check again' }).click()
  }),
  sheet('session-ended', {}, /^The deletion of Sample Savings Bank was sent/, async (p) => {
    await confirm(p)
    await expect(p.getByRole('heading', { name: 'Backup first, then the deletion' })).toBeVisible()
    await expect(p.getByText(/^Keep this page open/)).toBeVisible()
    await p.route('**/api/v1/auth/session', (r) => error(r, 401, 'unauthenticated', 'Sign in.'))
    await p.clock.setFixedTime(new Date(Date.parse(now) + 3_600_000))
    await p.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
    // The notice says to sign in again: nothing beside it says to stay.
    await expect(p.getByRole('dialog').getByRole('button', { name: 'Sign in again' })).toBeVisible()
    await expect(p.getByText(/^Keep this page open/)).toHaveCount(0)
    await expectNoticeButtonClear(p, 'the notice in the sheet')
  }),
  sheet('done', { purge: [(r) => reply(r, purged())] }, 'The backup file still holds this data', confirm),
  sheet('done-entry', { preview: [(r) => reply(r, preview(ZERO))], purge: [(r) => reply(r, purged(ZERO))] }, 'Ledger wrote a backup file', async (p) => p.getByRole('button', { name: 'Delete entry' }).click(), 'Placeholder Bank'),
]
checkScreens(SCREENS, 'DELETE_BANK_SHOTS_DIR')

const shot = async (page: Page, name: string) => {
  if (process.env.DELETE_BANK_SHOTS_DIR) await page.screenshot({ path: process.env.DELETE_BANK_SHOTS_DIR + '/' + name + '.png' })
}
// Two dialogs at once, which checkScreens does not know: the password prompt over the sheet.
const prompt = async (page: Page, wrong: boolean) => {
  await open(page, { purge: [(r) => error(r, 403, 'reauthentication_required')], reauth: (r) => error(r, 403, 'invalid_credentials', 'The password is not correct.') })
  await confirm(page)
  const dialog = page.getByRole('dialog', { name: 'Confirm your password' })
  await expect(dialog.getByLabel('Password')).toBeFocused()
  await expect(dialog).toHaveAccessibleDescription('Deleting Sample Savings Bank needs your password again. The deletion starts when you confirm.')
  if (wrong) {
    await dialog.getByLabel('Password').fill('wrong')
    await dialog.getByRole('button', { name: 'Confirm and delete' }).click()
    await expect(dialog.getByText('The password is not correct.')).toBeVisible()
  }
  return dialog
}
for (const theme of reflowThemes)
  for (const wrong of [false, true]) {
    const name = wrong ? 'password-wrong' : 'password'
    for (const [width, height] of [[1440, 900], [390, 844]] as const)
      test(`${name}, ${width}x${height}, ${theme}: axe clean and on the screen`, async ({ page }) => {
        await page.setViewportSize({ width, height })
        await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
        await page.emulateMedia({ reducedMotion: 'reduce' })
        const dialog = await prompt(page, wrong)
        await expect(dialog.getByRole('button', { name: 'Confirm and delete' })).toBeInViewport({ ratio: 1 })
        await axe(page, name)
        await shot(page, [name, width, theme].join('-'))
      })
    test(`${name} at 320 px with 200 % text, ${theme}: reflows, and both buttons can be reached`, async ({ page }) => {
      await reflowSetUp(page, theme)
      const dialog = await prompt(page, wrong)
      await expectNoSideways(page, name)
      const root = '[role="dialog"]:not([data-sheet])'
      await expectWholeWords(page, name, root)
      await expectWordsInside(page, name, root)
      await shot(page, [name, '320-200', theme].join('-'))
      // After a refusal the dialog is taller: it has moved down to the buttons by itself.
      if (wrong) for (const button of ['Confirm and delete', 'Cancel']) await expect(dialog.getByRole('button', { name: button })).toBeInViewport({ ratio: 0.99 })
      // Without scrolling, at least the edge of the first button shows that there is more.
      const [box, cancel] = await boxesTogether(page, dialog, dialog.getByRole('button', { name: 'Cancel' }))
      expect(cancel!.y + 12, 'the first button is cut visibly').toBeLessThan(box!.y + box!.height)
      for (const button of ['Confirm and delete', 'Cancel']) {
        await dialog.getByRole('button', { name: button }).scrollIntoViewIfNeeded()
        await expect(dialog.getByRole('button', { name: button })).toBeInViewport({ ratio: 0.99 })
      }
      await shot(page, [name, '320-200', theme, 'end'].join('-'))
    })
  }

test('on a phone the header keeps one line, the fold is a full touch target, and the backup and the name are seen together', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  const line = page.getByRole('dialog').getByText(/^Germany/)
  await expect(line).toHaveText(/Germany.*demo-main.*fetched 2026-12-09/)
  expect(await line.evaluate((e) => e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight))).toBeLessThan(1.5)
  const fold = page.getByText(/^Also deleted/).locator('xpath=ancestor-or-self::summary')
  expect((await fold.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await page.getByRole('dialog').evaluate((el) => [el, el.querySelector('[data-sheet-body]')!].forEach((e) => (e.scrollTop = e.scrollHeight)))
  await expect(page.getByRole('heading', { name: 'A backup file will still hold this data' })).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('textbox', { name: /to confirm/ })).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('button', { name: 'Delete bank and data' })).toBeInViewport({ ratio: 1 })
})

test('leaving the page while it runs is asked first, and never sends it again', async ({ page }) => {
  await open(page)
  const sent: string[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/purge')) sent.push(r.url()) })
  await page.getByRole('textbox', { name: /to confirm/ }).fill(BANK)
  await page.getByRole('button', { name: 'Delete bank and data' }).press('Enter')
  await expectFocusRing(page, page.getByRole('heading', { name: 'Backup first, then the deletion' }), 'delete-sheet-heading')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Deleting ' + BANK })).toBeVisible()
  const asked = page.waitForEvent('dialog')
  const left = page.close({ runBeforeUnload: true })
  const question = await asked
  expect(question.type()).toBe('beforeunload')
  await question.dismiss()
  await left
  await expect(page.getByRole('dialog', { name: 'Deleting ' + BANK })).toBeVisible()
  expect(sent).toHaveLength(1)
})
