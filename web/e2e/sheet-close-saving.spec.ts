import { boxesTogether } from './boxes'
import AxeBuilder from '@axe-core/playwright'
import type { Page, Route } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectNoSideways, expectStackedButtonsEqual, reflowSetUp, reflowThemes } from './reflow'

// Closing a form while its save waits for the network or has been sent (C-S10-UI-10, ADR-0116), against the embedded UI
// with the API stubbed in the browser: what the question says, that a dropped save never leaves the browser, and that a
// sent one is followed to its answer. For a payment and for a secret. SHEET_CLOSE_SHOTS_DIR, when set, receives the
// captures. TYPED_KEY stands in for a secret.
const now = '2026-11-18T15:00:00Z'
const TYPED_KEY = 'e2e-typed-not-a-key'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const answer = (r: Route, status: number, body?: unknown) => r.fulfill({ status, contentType: 'application/json', body: body === undefined ? undefined : JSON.stringify(body) })
const upcoming = {
  status: 'upcoming', derived_status: 'upcoming', timing: 'upcoming', paid_amount: eur('0.00'), outstanding_amount: eur('64.30'), overpaid_amount: eur('0.00'), shortfall_amount: eur('0.00'),
  unconverted_currencies: [], evidence_count: 0, manual_evidence_count: 0, bank_evidence_count: 0, purged_evidence_count: 0, evidence_purged_at: null, grace_until: null, within_grace: false, leeway: null, override: null,
}
const month = {
  month: '2026-11', as_of: '2026-11-18', carried_in: [], filter: null,
  items: [{ id: 'elec', commitment_id: 'c-elec', commitment_name: 'Electricity', month: '2026-11', due_date: '2026-11-22', amount: eur('64.30'), version: 1, payment: upcoming, deferral: null }],
  totals: [{ currency: 'EUR', due: eur('64.30'), paid: eur('0.00'), outstanding: eur('64.30'), overdue: eur('0.00'), upcoming: eur('64.30'), upcoming_count: 1, overpaid: eur('0.00'), occurrence_count: 1, overdue_count: 0,
    unconverted_evidence_count: 0, planned: eur('0.00'), deferred_out: eur('0.00'), carried_in: eur('0.00'), adjustments: eur('0.00') }],
  freshness: { computed_at: now, occurrences_changed_at: now, bank: { available: true, connections: 1, state: 'fresh', last_success_at: now, note: '' } },
}
const merchants = (version = 1) => ({
  version, updated_at: now, pinned: [], apply_state: { state: 'applied' }, enabled: false, url: '', api_key_set: true, api_key_set_at: now, api_key_source: 'api', api_key_state: 'ok',
  country: '', timeout: '5s', attribution: '', store_logo_ref: false, retention: '720h', sources: { enabled: 'default', url: 'default', api_key: 'api' },
})

/**
 * Goes offline and returns once the page has heard so. `setOffline` alone is not enough before a save: a key press can
 * reach the page ahead of its 'offline' event, and the app, which goes by the event, then sends the save.
 */
async function goOffline(page: Page) {
  // Listening before the switch, and after the app's own listener, so the app has heard it when this one does.
  const heard = await page.evaluateHandle(() => ({ event: new Promise<void>((r) => addEventListener('offline', () => r(), { once: true })) }))
  await page.context().setOffline(true)
  await heard.evaluate((h) => h.event)
  await heard.dispose()
}

/** What a save does: `sent` counts the requests that left the page, `reply` answers them. */
interface Saves {
  sent: number
  reply: (r: Route) => unknown
}

async function stub(page: Page): Promise<Saves> {
  const saves: Saves = { sent: 0, reply: (r) => r.abort() }
  const save = (r: Route) => {
    saves.sent++
    return saves.reply(r)
  }
  const context = page.context()
  await context.route('**/api/v1/**', (r) => answer(r, 200, { items: [], next_cursor: null }))
  await context.route('**/api/v1/auth/session', (r) =>
    answer(r, 200, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } }))
  await context.route('**/api/v1/me', (r) =>
    answer(r, 200, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', username: 'alice', display_name: 'Alice Example', reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-18' },
      grants: ['commitments:read', 'commitments:write', 'settings:read', 'settings:write', 'integrations:read', 'integrations:write'] }))
  await context.route('**/api/v1/auth/methods', (r) => answer(r, 200, { password: { enabled: true }, oidc: { enabled: false, name: null, authorize_url: null } }))
  await context.route('**/api/v1/attention', (r) => answer(r, 200, { as_of: '2026-11-18', matches: { suggested: 0, needs_review: 0, to_review: 0 }, suggestions_pending: 0, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null }))
  await context.route('**/api/v1/occurrences/summary*', (r) => answer(r, 200, month))
  await context.route('**/api/v1/occurrences/*/manual-payments', (r) => (r.request().method() === 'POST' ? save(r) : answer(r, 200, { items: [], next_cursor: null })))
  await context.route('**/api/v1/settings', (r) =>
    answer(r, 200, { items: [{ group: 'merchant_enrichment', grant: 'integrations', version: 1, updated_at: now, pinned: false, apply_state: { state: 'applied' } }], next_cursor: null }))
  await context.route('**/api/v1/settings/merchant_enrichment', (r) => (r.request().method() === 'PATCH' ? save(r) : answer(r, 200, merchants())))
  // The other sections of the page.
  const off = { version: 1, updated_at: now, pinned: [], apply_state: { state: 'applied' }, sources: {} }
  await context.route('**/api/v1/settings/logos', (r) => answer(r, 200, { ...off, enabled: false, api_key_set: false }))
  await context.route('**/api/v1/settings/appearance', (r) => answer(r, 200, { ...off, icons: true }))
  return saves
}

const forms = {
  payment: {
    path: '/month?month=2026-11',
    from: '/commitments',
    link: (page: Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Month' }),
    page: (page: Page) => page.getByRole('heading', { level: 1, name: /^\w+ \d{4}$/ }),
    async fill(page: Page) {
      await page.getByRole('button', { name: 'Record a payment' }).click()
      await page.getByRole('dialog', { name: 'Record a payment' }).getByLabel(/Amount paid/).fill('4.00')
    },
    sheet: (page: Page) => page.getByRole('dialog', { name: 'Record a payment' }),
    submit: 'Save payment',
    saved: { status: 201, body: { id: 'p1', occurrence_id: 'elec', amount: eur('4.00'), paid_on: '2026-11-18', version: 2 } },
    said: 'Payment recorded for Electricity',
    refused: 'The payment for Electricity due 2026-11-22 was not saved',
    unconfirmed: 'The payment for Electricity due 2026-11-22 is not confirmed as saved',
  },
  secret: {
    path: '/settings/merchants',
    from: '/settings/deployment',
    link: (page: Page) => page.getByRole('navigation', { name: 'Settings pages' }).getByRole('link', { name: 'Merchants and logos' }),
    page: (page: Page) => page.getByRole('button', { name: 'Replace API key' }),
    async fill(page: Page) {
      await page.getByRole('button', { name: 'Replace API key' }).click()
      await page.getByRole('dialog', { name: 'Replace API key' }).getByLabel('New API key').fill(TYPED_KEY)
    },
    sheet: (page: Page) => page.getByRole('dialog', { name: 'Replace API key' }),
    submit: 'Save',
    saved: { status: 200, body: merchants(2) },
    said: 'API key was saved',
    refused: 'API key was not saved',
    unconfirmed: 'API key is not confirmed as saved',
  },
} as const
type Form = (typeof forms)[keyof typeof forms]

/** Opens the form on a page the browser can go back from. */
async function openForm(page: Page, form: Form) {
  await page.goto(form.from)
  await form.link(page).click()
  await expect(form.page(page)).toBeVisible()
  await form.fill(page)
}
const send = (page: Page, form: Form) => form.sheet(page).getByRole('button', { name: form.submit }).click()
const ways = {
  '✕': (page: Page, form: Form) => form.sheet(page).getByRole('button', { name: 'Close' }).click(),
  Escape: (page: Page) => page.keyboard.press('Escape'),
  'a press outside': (page: Page) => page.mouse.click(300, 450),
  Back: (page: Page) => page.evaluate(() => history.back()),
  Cancel: (page: Page, form: Form) => form.sheet(page).getByRole('button', { name: 'Cancel' }).click(),
}
const waiting = (page: Page) => page.getByRole('alertdialog', { name: 'Close without saving?' })
const sent = (page: Page) => page.getByRole('alertdialog', { name: 'Close this form?' })

for (const [name, form] of Object.entries(forms) as [string, Form][]) {
  test.describe('a ' + name, () => {
    test('offline: every way out asks, and what was dropped is never sent, by this tab, another one or after a reload', async ({ page, context }) => {
      const saves = await stub(page)
      saves.reply = (r) => answer(r, form.saved.status, form.saved.body)
      await openForm(page, form)
      await goOffline(page)
      await send(page, form)
      await expect(form.sheet(page).getByText('Not confirmed yet')).toBeVisible()
      for (const [way, leave] of Object.entries(ways)) {
        await leave(page, form)
        await expect(waiting(page), way).toContainText('Your change is not saved yet: it waits for the network. If you close, it is dropped and never sent.')
        const keep = waiting(page).getByRole('button', { name: 'Keep waiting' })
        await expect(keep, way).toBeFocused()
        await keep.click()
        await expect(waiting(page), way).toBeHidden()
        await expect(form.sheet(page), way).toBeVisible()
        // The focus is inside the form again.
        expect(await form.sheet(page).evaluate((s) => s.contains(document.activeElement)), way + ': focus').toBe(true)
      }
      await page.keyboard.press('Escape')
      await waiting(page).getByRole('button', { name: 'Close without saving' }).click()
      await expect(form.sheet(page)).toBeHidden()
      await context.setOffline(false)
      const other = await context.newPage()
      await other.goto(form.path)
      await expect(form.page(other)).toBeVisible()
      // Time for anything that a reconnect starts.
      await page.waitForTimeout(500)
      await page.reload()
      await expect(form.page(page)).toBeVisible()
      await page.waitForTimeout(500)
      expect(saves.sent).toBe(0)
    })

    test('offline: a save that is kept goes out once when the network returns, and the open question says so', async ({ page, context }) => {
      const saves = await stub(page)
      let release = () => {}
      const held = new Promise<void>((r) => (release = r))
      saves.reply = async (r) => {
        await held
        await answer(r, form.saved.status, form.saved.body)
      }
      await openForm(page, form)
      await goOffline(page)
      await send(page, form)
      await page.keyboard.press('Escape')
      await expect(waiting(page)).toBeVisible()
      await context.setOffline(false)
      await expect(sent(page)).toContainText('Your change was sent and may be saved.')
      await expect(sent(page).getByRole('button', { name: 'Keep open' })).toBeFocused()
      release()
      // The save finishes under the question: both go, and nothing is asked.
      await expect(sent(page)).toBeHidden()
      await expect(form.sheet(page)).toBeHidden()
      expect(saves.sent).toBe(1)
    })

    for (const [way, leave] of Object.entries(ways))
      test('a slow answer: ' + way + ' says that it was sent, closes at once, and the result is said', async ({ page }) => {
        const saves = await stub(page)
        let release = () => {}
        const held = new Promise<void>((r) => (release = r))
        saves.reply = async (r) => {
          await held
          await answer(r, form.saved.status, form.saved.body)
        }
        await openForm(page, form)
        await send(page, form)
        await expect.poll(() => saves.sent).toBe(1)
        await leave(page, form)
        await expect(sent(page)).toContainText('Your change was sent and may be saved. Closing does not take it back. Ledger will tell you the result.')
        await expect(sent(page)).not.toContainText(/lost|without saving/i)
        await sent(page).getByRole('button', { name: 'Close anyway' }).click()
        await expect(form.sheet(page)).toBeHidden()
        if (way === 'Back') await expect(page).toHaveURL(new RegExp(form.from + '$'))
        release()
        await expect(page.getByText(form.said).first()).toBeVisible()
        expect(saves.sent).toBe(1)
      })

    for (const [what, reply, said] of [
      ['a refusal', (r: Route) => answer(r, 422, { code: 'validation_failed', message: 'It was refused.' }), form.refused],
      ['an answer that never came', (r: Route) => r.abort('connectionreset'), form.unconfirmed],
    ] as const)
      test(what + ' after closing is said', async ({ page }) => {
        const saves = await stub(page)
        let release = () => {}
        const held = new Promise<void>((r) => (release = r))
        saves.reply = async (r) => {
          await held
          await reply(r)
        }
        await openForm(page, form)
        await send(page, form)
        await page.keyboard.press('Escape')
        await sent(page).getByRole('button', { name: 'Close anyway' }).click()
        await expect(form.sheet(page)).toBeHidden()
        release()
        await expect(page.getByText(said).first()).toBeVisible()
      })
  })
}

// The question for a waiting, a sent and an unconfirmed save, and for a new try behind that one, on the payment form.
async function questions(page: Page, each: (name: string) => Promise<void>) {
  const saves = await stub(page)
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  saves.reply = async (r) => {
    await held
    await r.abort('connectionreset')
  }
  await page.goto(forms.payment.path)
  await expect(forms.payment.page(page)).toBeVisible()
  await forms.payment.fill(page)
  await goOffline(page)
  await send(page, forms.payment)
  await page.keyboard.press('Escape')
  await expect(waiting(page)).toBeVisible()
  await each('waiting')
  await page.context().setOffline(false)
  await expect(sent(page)).toContainText('Ledger will tell you the result')
  await each('sent')
  release()
  await expect(sent(page)).toContainText('Ledger did not confirm your change, so it may be saved.')
  await each('unanswered')
  await sent(page).getByRole('button', { name: 'Keep open' }).click()
  await goOffline(page)
  // By keyboard: a press where the question's button was is ignored for a moment after its words changed (lib/press-guard).
  await forms.payment.sheet(page).getByRole('button', { name: forms.payment.submit }).press('Enter')
  await page.keyboard.press('Escape')
  await expect(sent(page)).toContainText('Your new try is not sent: closing drops it. The first one may be saved: check it.')
  await each('retrying')
}
async function capture(page: Page, name: string) {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === 1).map((a) => a.finished.catch(() => {}))))
  const dir = process.env.SHEET_CLOSE_SHOTS_DIR
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png' })
}

for (const theme of reflowThemes) {
  for (const [width, height] of [[1440, 900], [390, 844]] as const)
    test('the questions at ' + width + ' x ' + height + ', ' + theme, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      await questions(page, async (name) => {
        await capture(page, name + '-' + width + '-' + theme)
        const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
        expect.soft(violations.map((v) => v.id), name + ': axe violations').toEqual([])
      })
    })

  test('the questions fit 320 px with 200 % text, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await questions(page, async (name) => {
      await expectNoSideways(page, name)
      await expectStackedButtonsEqual(page, name)
      const question = page.getByRole('alertdialog')
      // The words of a waiting save and its two-line button are taller than the screen: the question then scrolls in itself.
      const { inside, whole } = await question.evaluate((q) => {
        const b = q.getBoundingClientRect()
        return { inside: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight && q.scrollWidth <= q.clientWidth, whole: q.scrollHeight <= q.clientHeight }
      })
      expect(inside, name + ': the question is inside the screen').toBe(true)
      if (name !== 'waiting' && name !== 'retrying') expect(whole, name + ': both buttons show without scrolling').toBe(true)
      // Also where the question scrolls: its buttons stay at its bottom.
      for (const b of await question.getByRole('button').all()) await expect(b, name).toBeInViewport({ ratio: 1 })
      await capture(page, name + '-320-200pct-' + theme)
      // By keyboard the second button comes into view, and the focus goes back to the safe one.
      const [keep, close] = [question.getByRole('button').first(), question.getByRole('button').last()]
      await page.keyboard.press('Tab')
      await expect(close, name).toBeFocused()
      await expect(close, name).toBeInViewport({ ratio: 1 })
      await page.keyboard.press('Shift+Tab')
      await expect(keep, name).toBeFocused()
    })
  })
}

// The longest question: the authenticator's own words behind the sentence for a second try that waits.
for (const theme of reflowThemes)
  test('the question with a form’s own words keeps both buttons whole at 320 px with 200 % text, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stub(page)
    await page.context().route('**/api/v1/auth/two-factor', (r) => answer(r, 200, { enabled: false, required: false, enabled_at: null, recovery_codes_remaining: 0 }))
    await page.context().route('**/api/v1/auth/two-factor/totp', (r) =>
      answer(r, 200, { secret: 'E2ENOTAKEY', otpauth_uri: 'otpauth://totp/Ledger:alice?secret=E2ENOTAKEY', expires_at: '2026-11-18T15:10:00Z' }))
    await page.context().route('**/api/v1/auth/two-factor/totp/confirm', (r) => r.abort('connectionreset'))
    await page.goto('/account/security')
    await page.getByRole('button', { name: 'Set up an authenticator' }).click()
    const sheet = page.getByRole('dialog', { name: 'Set up an authenticator' })
    await sheet.getByRole('button', { name: 'Start' }).click()
    await sheet.getByLabel('Code from your authenticator').fill('123456')
    const confirm = sheet.getByRole('button', { name: 'Confirm and turn on' })
    await confirm.click()
    await expect(sheet.getByRole('alert')).toBeVisible()
    await goOffline(page)
    await confirm.press('Enter')
    await page.keyboard.press('Escape')
    const question = sent(page)
    await expect(question).toContainText('Your new try is not sent: closing drops it. Your code was sent but not confirmed')
    const [keep, close] = [question.getByRole('button', { name: 'Keep waiting' }), question.getByRole('button', { name: 'Close anyway' })]
    await expect(keep).toBeFocused()
    await capture(page, 'own-words-320-200pct-' + theme)
    for (const b of [keep, close]) await expect(b).toBeInViewport({ ratio: 1 })
    // Scrolled to the end, the words are whole above the buttons.
    await question.evaluate((q) => q.scrollTo(0, q.scrollHeight))
    await capture(page, 'own-words-end-320-200pct-' + theme)
    for (const b of [keep, close]) await expect(b).toBeInViewport({ ratio: 1 })
    const [words, next] = await boxesTogether(page, question.getByText(/Your new try/), keep)
    expect(words.y + words.height).toBeLessThanOrEqual(next.y)
  })
