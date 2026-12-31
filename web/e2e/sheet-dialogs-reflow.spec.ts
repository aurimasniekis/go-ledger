import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectNoSideways, reflowSetUp, reflowThemes, expectStackedButtonsEqual } from './reflow'
import { fee, plan } from '../src/features/deferrals/fixtures'

// Sheets and dialogs at 320 and 390 CSS px with 200% text, both themes (WCAG 1.4.10), with the API stubbed in the browser
// (ADR-0085). Each opened surface must sit inside the screen, every control inside it must lie inside its box, and the
// page must not scroll sideways: a sheet's body scrolls only up and down, so a field wider than the sheet is cut at its
// edge without the page scrolling, and expectNoSideways alone cannot see it.
// Covered: the Record payment sheet (a row's and the header's chooser), the Plan and Mark paid sheets of a row, the
// Filters sheet of the transactions list (the phone's), the commitment edit page and its Delete confirm dialog, and every
// form of the Manage the plan sheet (also at 1440x900, where the sheet is 440 px wide on a wide screen), and the plan's
// figures: long and negative amounts stay whole inside their border, and a removed fee keeps its icon beside "Removed" and
// never starts a line with a semicolon.
const now = '2026-11-18T15:00:00Z'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const pay = (amount: ReturnType<typeof eur>) => ({
  status: 'upcoming', derived_status: 'upcoming', timing: 'upcoming', paid_amount: { ...amount, amount: '0.00' }, outstanding_amount: amount,
  overpaid_amount: { ...amount, amount: '0.00' }, shortfall_amount: { ...amount, amount: '0.00' }, unconverted_currencies: [], evidence_count: 0, manual_evidence_count: 0,
  bank_evidence_count: 0, purged_evidence_count: 0, evidence_purged_at: null, grace_until: null, within_grace: false, leeway: null, override: null,
})
// A long commitment name for the chooser: it is the longest option in the occurrence select.
const LONG_NAME = 'Telecommunications-broadband-and-mobile-bundle-for-the-household-holiday-cottage-annexe-contract'
const month = () => ({
  month: '2026-11', as_of: '2026-11-18',
  // An upcoming row (Electricity) and a part-paid overdue one: Mark paid… needs payment evidence on the occurrence.
  items: [
    { id: 'elec', commitment_id: 'c-elec', commitment_name: 'Electricity', month: '2026-11', due_date: '2026-11-22', amount: eur('64.30'), version: 1, payment: pay(eur('64.30')), deferral: null },
    { id: 'host', commitment_id: 'c-host', commitment_name: 'Server hosting', month: '2026-11', due_date: '2026-11-12', amount: eur('20.00'), version: 1, payment: { ...pay(eur('20.00')), status: 'partially_paid', derived_status: 'partially_paid', timing: 'overdue', paid_amount: eur('5.00'), outstanding_amount: eur('15.00'), evidence_count: 1, bank_evidence_count: 1 }, deferral: null },
    { id: 'net', commitment_id: 'c-net', commitment_name: LONG_NAME, month: '2026-11', due_date: '2026-11-25', amount: eur('39.99'), version: 1, payment: pay(eur('39.99')), deferral: null },
  ],
  carried_in: [],
  totals: [{ currency: 'EUR', due: eur('64.30'), paid: eur('0.00'), outstanding: eur('64.30'), overdue: eur('0.00'), upcoming: eur('64.30'), upcoming_count: 1, overpaid: eur('0.00'), occurrence_count: 1, overdue_count: 0,
    unconverted_evidence_count: 0, planned: eur('0.00'), deferred_out: eur('0.00'), carried_in: eur('0.00'), adjustments: eur('0.00') }],
  filter: null,
  freshness: { computed_at: now, occurrences_changed_at: now, bank: { available: true, connections: 1, state: 'fresh', last_success_at: now, note: '' } },
})
const commitment = {
  id: 'c1', name: 'Web hosting and domain renewals for the whole family', kind: 'server', amount: eur('20.00'), schedule: { version: 1, frequency: 'monthly', interval: 1, day: 12 },
  start_date: '2026-01-12', end_date: null, priority: 'essential', notes: null, match_tolerance: null, leeway: null, version: 1, created_at: now, updated_at: now,
}
const grants = ['commitments:read', 'commitments:write', 'organisation:read', 'banking:read', 'connections:read', 'merchants:read']

async function stub(page: Page) {
  const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants, username: 'alice', display_name: 'Alice Example', reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-18' } })))
  await page.route('**/api/v1/attention', (r) => r.fulfill(body({ as_of: '2026-11-18', matches: { suggested: 0, needs_review: 0, to_review: 0 }, suggestions_pending: 0, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null })))
  await page.route('**/api/v1/occurrences/summary*', (r) => r.fulfill(body(month())))
  await page.route('**/api/v1/occurrences/*/manual-payments**', (r) => r.fulfill(body({ items: [], next_cursor: null })))
  await page.route('**/api/v1/commitments/c1', (r) => r.fulfill(body(commitment)))
  await page.route('**/api/v1/transactions*', (r) => r.fulfill(body({ items: [], next_cursor: null })))
  await page.route('**/api/v1/bank-accounts*', (r) => r.fulfill(body({ items: [], next_cursor: null })))
  await page.route('**/api/v1/bank-connections*', (r) => r.fulfill(body({ items: [], next_cursor: null })))
  await page.route(/\/api\/v1\/(commitments|categories|labels|buckets|payment-matches)(\?.*)?$/, (r) => r.fulfill(body({ items: [], next_cursor: null })))
}

// The open dialog or sheet (role dialog or alertdialog) is inside the screen, and every control in it is inside its box.
async function expectDialogFits(page: Page, label: string) {
  const dialog = page.locator('[role="dialog"]:visible, [role="alertdialog"]:visible').last()
  await expect(dialog).toBeVisible()
  const outside = await dialog.evaluate((root) => {
    const box = root.getBoundingClientRect()
    const screen = document.documentElement.clientWidth
    const out: string[] = []
    if (box.left < -0.5 || box.right > screen + 0.5) out.push('the dialog itself, ' + Math.round(box.left) + '-' + Math.round(box.right) + ' px on a ' + screen + ' px screen')
    for (const e of root.querySelectorAll('input, select, textarea, button, label, a')) {
      if (e.getClientRects().length === 0) continue
      const b = e.getBoundingClientRect()
      if (b.left < box.left - 0.5 || b.right > box.right + 0.5) out.push((e.textContent ?? '').trim().slice(0, 30) || e.tagName.toLowerCase() + ' ' + Math.round(b.left) + '-' + Math.round(b.right) + ' px')
    }
    return out
  })
  expect(outside, label + ': parts of the dialog outside its box').toEqual([])
}

// Picks the long-named occurrence in the chooser's select (the header's Record a payment sheet).
async function chooseLongName(page: Page) {
  const select = page.getByRole('dialog', { name: 'Record a payment' }).locator('select')
  const value = await select.locator('option', { hasText: LONG_NAME }).getAttribute('value')
  expect(value, 'the long-named occurrence is an option of the chooser').not.toBeNull()
  await select.selectOption(value!)
}

// The sheet opens with focus on its amount field (data-autofocus), and the field and its label are inside the screen and
// not covered by anything. The field is focused on open, so the sheet scrolls to it: a header that stays fixed above the
// body then takes the room the field needs.
async function expectFocusInView(page: Page, label: string) {
  const r = await page.evaluate(() => {
    const vh = window.innerHeight
    const field = document.activeElement as HTMLElement | null
    const labelEl = field?.closest('label') ?? null
    const shown = (e: Element | null) => {
      if (!e) return false
      const b = e.getBoundingClientRect()
      if (b.top < 0 || b.bottom > vh) return false
      const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
      return !!at && e.contains(at)
    }
    return {
      field: field?.tagName ?? 'nothing',
      fieldShown: shown(field),
      labelShown: shown(labelEl),
    }
  })
  expect(r.field, label + ': the focused element').toBe('INPUT')
  expect(r.fieldShown, label + ': the focused amount field is in view and not covered').toBe(true)
  expect(r.labelShown, label + ': the focused amount field\'s label is in view and not covered').toBe(true)
}

// Below lg the sheet scrolls as one (sheet.tsx): its header is not fixed, so the header is part of the scrolling box. Scrolled
// to its end, the header moves up by exactly the distance the sheet scrolled. The previous sheet kept the header fixed and
// scrolled only its body: the sheet did not scroll at all, so the header never moved.
async function expectHeaderScrollsWithSheet(page: Page, label: string) {
  const r = await page.getByRole('dialog').last().evaluate((el) => {
    const header = el.querySelector<HTMLElement>('button[aria-label="Close"]')?.parentElement
    if (!header) return null
    const scrollable = el.scrollHeight - el.clientHeight
    const top0 = header.getBoundingClientRect().top
    const scroll0 = el.scrollTop
    el.scrollTop = el.scrollHeight
    return { scrollable, scrolled: el.scrollTop - scroll0, headerMoved: top0 - header.getBoundingClientRect().top }
  })
  expect(r, label + ': the sheet has a header with a close button').not.toBeNull()
  expect(r!.scrollable, label + ': the sheet is taller than the screen, so it scrolls as a whole').toBeGreaterThan(0)
  expect(r!.scrolled, label + ': the sheet scrolls to its end').toBeGreaterThan(0)
  expect(Math.abs(r!.headerMoved - r!.scrolled), label + ': the header moves up with the sheet, by the distance it scrolled').toBeLessThanOrEqual(1)
}

// The page does not scroll sideways, at any text size (the 1440 px checks run at 100%).
async function expectPageWithinWidth(page: Page, label: string) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, label + ': horizontal scroll').toBeLessThanOrEqual(client)
}

// On the page itself (not in a dialog): every visible control of the main content lies inside the screen.
async function expectControlsOnScreen(page: Page, label: string) {
  const outside = await page.evaluate(() => {
    const screen = document.documentElement.clientWidth
    return [...document.querySelectorAll('main input, main select, main textarea, main button')]
      .filter((e) => e.getClientRects().length > 0)
      .flatMap((e) => {
        const b = e.getBoundingClientRect()
        return b.left < -0.5 || b.right > screen + 0.5 ? [(e.textContent ?? '').trim().slice(0, 30) || e.tagName.toLowerCase() + ' ' + Math.round(b.left) + '-' + Math.round(b.right)] : []
      })
  })
  expect(outside, label + ': controls outside the screen').toEqual([])
}

for (const theme of reflowThemes) {
  for (const width of [320, 390]) {
    test.describe(width + ' px, 200% text, ' + theme, () => {
      test.beforeEach(async ({ page }) => {
        await reflowSetUp(page, theme)
        await page.setViewportSize({ width, height: 640 })
        await stub(page)
      })

      test('the Record payment sheet of a row fits the screen', async ({ page }) => {
        await page.goto('/month?month=2026-11')
        await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
        // Below lg a row keeps its actions in its menu: Record payment is a menu item there.
        await page.getByRole('button', { name: /^Actions for Electricity/ }).click()
        await page.getByRole('menuitem', { name: 'Record payment' }).click()
        await expect(page.getByRole('dialog', { name: 'Record a payment' })).toBeVisible()
        await expectNoSideways(page, 'the Record payment sheet, ' + width + ' px')
        await expectDialogFits(page, 'the Record payment sheet, ' + width + ' px')
        await expectFocusInView(page, 'the Record payment sheet, ' + width + ' px')
      })

      test('the Record a payment sheet from the header (with the occurrence chooser) fits the screen', async ({ page }) => {
        await page.goto('/month?month=2026-11')
        await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
        await page.getByRole('button', { name: 'Record a payment' }).click()
        await expect(page.getByRole('dialog', { name: 'Record a payment' })).toBeVisible()
        await expectNoSideways(page, 'the chooser sheet, ' + width + ' px')
        await expectDialogFits(page, 'the chooser sheet, ' + width + ' px')
      })

      test('the chooser sheet with a long commitment name fits the screen', async ({ page }) => {
        await page.goto('/month?month=2026-11')
        await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
        await page.getByRole('button', { name: 'Record a payment' }).click()
        await expect(page.getByRole('dialog', { name: 'Record a payment' })).toBeVisible()
        await chooseLongName(page)
        await expectNoSideways(page, 'the chooser sheet with a long name, ' + width + ' px')
        await expectDialogFits(page, 'the chooser sheet with a long name, ' + width + ' px')
      })

      test('the chooser sheet keeps its focused amount field and label in view', async ({ page }) => {
        await page.goto('/month?month=2026-11')
        await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
        await page.getByRole('button', { name: 'Record a payment' }).click()
        await expect(page.getByRole('dialog', { name: 'Record a payment' })).toBeVisible()
        await expectFocusInView(page, 'the chooser sheet, ' + width + ' px')
      })

      test('the Plan and Mark paid sheets of a row fit the screen', async ({ page }) => {
        await page.goto('/month?month=2026-11')
        await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
        for (const item of ['Plan a later date', 'Mark paid…']) {
          await page.getByRole('button', { name: /^Actions for Server hosting/ }).click()
          await page.getByRole('menuitem', { name: item }).click()
          await expect(page.getByRole('dialog').last()).toBeVisible()
          await expectNoSideways(page, item + ', ' + width + ' px')
          await expectDialogFits(page, item + ', ' + width + ' px')
          await page.keyboard.press('Escape')
          await expect(page.getByRole('dialog')).toHaveCount(0)
        }
      })

      test('the Filters sheet of the transactions list fits the screen', async ({ page }) => {
        await page.goto('/transactions')
        await page.getByRole('button', { name: /^Filters/ }).click()
        await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible()
        await expectNoSideways(page, 'the Filters sheet, ' + width + ' px')
        await expectDialogFits(page, 'the Filters sheet, ' + width + ' px')
      })

      test('the contract card of a commitment fits the screen in each of its states', async ({ page }) => {
        const contract = { commitment_id: 'c1', kind: 'lease', signed_on: null, paid_before_count: null, total: null, deposit: null, final: null, paid_before: null, version: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', figures: null }
        const refused = (status: number, code: string) => ({ status, json: { code, message: 'No.', request_id: 'r' } })
        for (const [state, answer, words] of [
          ['none', refused(404, 'not_found'), 'No contract yet'],
          ['one', { json: contract }, 'See the contract'],
          ['not read', refused(403, 'forbidden'), 'Whether there is one could not be read.'],
        ] as const) {
          await page.route('**/api/v1/commitments/c1/contract', (r) => r.fulfill(answer))
          await page.goto('/commitments/c1')
          await expect(page.getByTestId('commitment-contract')).toContainText(words)
          await expectNoSideways(page, 'the contract card, ' + state + ', ' + width + ' px')
          await expectControlsOnScreen(page, 'the contract card, ' + state + ', ' + width + ' px')
        }
      })

      test('the commitment edit page and its delete confirmation fit the screen', async ({ page }) => {
        await page.goto('/commitments/c1')
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        await expectNoSideways(page, 'the commitment edit page, ' + width + ' px')
        await expectControlsOnScreen(page, 'the commitment edit page, ' + width + ' px')
        await page.getByRole('button', { name: 'Delete commitment' }).click()
        await expect(page.getByRole('alertdialog')).toBeVisible()
        await expectNoSideways(page, 'the delete confirmation, ' + width + ' px')
        await expectDialogFits(page, 'the delete confirmation, ' + width + ' px')
        if (width === 320) await expectStackedButtonsEqual(page, 'the delete confirmation, 320 px')
      })
    })
  }
}

// Below lg the sheet scrolls as one, at two screen heights (640 and 844 px, phones' common heights): with the amount field
// focused on open, the field and its label are in view, and scrolling the sheet moves its header away.
for (const theme of reflowThemes) {
  for (const width of [320, 390]) {
    for (const height of [640, 844]) {
      test.describe(width + ' x ' + height + ' px, 200% text, ' + theme + ', sheet header', () => {
        test.beforeEach(async ({ page }) => {
          await reflowSetUp(page, theme)
          await page.setViewportSize({ width, height })
          await stub(page)
        })

        test('the Record payment sheet of a row: the header scrolls with the sheet', async ({ page }) => {
          await page.goto('/month?month=2026-11')
          await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
          await page.getByRole('button', { name: /^Actions for Electricity/ }).click()
          await page.getByRole('menuitem', { name: 'Record payment' }).click()
          await expect(page.getByRole('dialog', { name: 'Record a payment' })).toBeVisible()
          await expectFocusInView(page, 'the Record payment sheet, ' + width + ' x ' + height)
          await expectHeaderScrollsWithSheet(page, 'the Record payment sheet, ' + width + ' x ' + height)
        })

        test('the Record a payment sheet from the header: the header scrolls with the sheet', async ({ page }) => {
          await page.goto('/month?month=2026-11')
          await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
          await page.getByRole('button', { name: 'Record a payment' }).click()
          await expect(page.getByRole('dialog', { name: 'Record a payment' })).toBeVisible()
          await expectFocusInView(page, 'the chooser sheet, ' + width + ' x ' + height)
          await expectHeaderScrollsWithSheet(page, 'the chooser sheet, ' + width + ' x ' + height)
        })
      })
    }
  }
}

// 1440 x 900 at 100% text: the chooser with the long commitment name stays inside the 440 px sheet and the page does not
// scroll sideways. Both themes.
for (const theme of reflowThemes) {
  test.describe('1440 x 900 px, 100% text, ' + theme, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      await page.setViewportSize({ width: 1440, height: 900 })
      await stub(page)
      await page.goto('/month?month=2026-11')
      await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
    })

    test('the chooser sheet with a long commitment name fits the screen', async ({ page }) => {
      await page.getByRole('button', { name: 'Record a payment' }).click()
      await expect(page.getByRole('dialog', { name: 'Record a payment' })).toBeVisible()
      await chooseLongName(page)
      await expectPageWithinWidth(page, 'the chooser sheet with a long name, 1440 px')
      await expectDialogFits(page, 'the chooser sheet with a long name, 1440 px')
    })

    test('the Home chooser sheet with a long commitment name fits the screen', async ({ page }) => {
      await page.goto('/')
      await page.getByRole('button', { name: 'Record a payment' }).first().click()
      await expect(page.getByRole('dialog', { name: 'Record a payment' })).toBeVisible()
      await chooseLongName(page)
      await expectPageWithinWidth(page, 'the Home chooser sheet with a long name, 1440 px')
      await expectDialogFits(page, 'the Home chooser sheet with a long name, 1440 px')
    })
  })
}

// C-S10-UI-8 on a Sheet outside Settings: the shared question, with a real browser's click outside, Back and focus.
test('a payment Sheet with a typed amount asks on Escape, a click outside and Back, and keeps the field', async ({ page }) => {
  await stub(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  // Month is reached inside the app, so Back stays in the same document: a full page load would be the browser's own prompt.
  await page.goto('/commitments')
  await page.getByRole('link', { name: 'Month', exact: true }).click()
  await page.getByRole('button', { name: 'Record a payment' }).click()
  const sheet = page.getByRole('dialog', { name: 'Record a payment' })
  const amount = sheet.getByLabel(/Amount paid/)
  const question = page.getByRole('alertdialog', { name: 'Close without saving?' })
  const keep = question.getByRole('button', { name: 'Keep editing' })
  await expect(amount).toBeFocused()
  await amount.fill('1.00')

  for (const [how, ask] of [
    ['Escape', () => page.keyboard.press('Escape')],
    ['a click outside', () => page.mouse.click(100, 450)],
    ['Back', () => page.evaluate(() => history.back())],
  ] as const) {
    await ask()
    await expect(keep, how).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(question, how).toBeHidden()
    await expect(amount, how).toBeFocused()
    await expect(amount, how).toHaveValue('1.00')
    await expect(page, how).toHaveURL(/\/month/)
  }

  await page.keyboard.press('Escape')
  await question.getByRole('button', { name: 'Close without saving' }).click()
  await expect(sheet).toBeHidden()
  await expect(question).toBeHidden()
  await expect(page.getByRole('button', { name: 'Record a payment' })).toBeFocused()
})

// A key or a press can follow the last letter before React has run anything it left for later. Typing and acting in one
// task of the page is that case every time; with two protocol calls it happens only now and then.
for (const how of ['Escape', 'the close button'] as const) {
  test(`a payment Sheet asks on ${how} that comes at once after the typing`, async ({ page }) => {
    await stub(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/month?month=2026-11')
    await page.getByRole('button', { name: 'Record a payment' }).click()
    const sheet = page.getByRole('dialog', { name: 'Record a payment' })
    const amount = sheet.getByLabel(/Amount paid/)
    await expect(amount).toBeFocused()
    await amount.evaluate((field: HTMLInputElement, how) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '1.00')
      field.dispatchEvent(new Event('input', { bubbles: true }))
      if (how === 'Escape') field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      else field.closest('[role="dialog"]')!.querySelector<HTMLElement>('[aria-label="Close"]')!.click()
    }, how)
    await expect(page.getByRole('alertdialog', { name: 'Close without saving?' })).toBeVisible()
    // By label alone: the open question hides the Sheet behind it from queries by role.
    await expect(page.getByLabel(/Amount paid/)).toHaveValue('1.00')
  })
}

for (const theme of reflowThemes) {
  test(`the close question over a payment Sheet at 320 px and 200% text, ${theme}`, async ({ page }) => {
    await stub(page)
    await reflowSetUp(page, theme)
    await page.goto('/month?month=2026-11')
    await page.getByRole('button', { name: 'Record a payment' }).click()
    await page.getByRole('dialog', { name: 'Record a payment' }).getByLabel(/Amount paid/).fill('1.00')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('alertdialog', { name: 'Close without saving?' })).toBeVisible()
    await expectDialogFits(page, 'the close question, ' + theme)
    await expectNoSideways(page, 'the close question, ' + theme)
    await expectStackedButtonsEqual(page, 'the close question, ' + theme)
  })
}

// One unbroken word, as a pasted reference number is: it must wrap inside its box.
const LONG_WORD = 'REF-2026-11-0000000000000000000000000000000000000000-ABCDEFGHIJ'

// Seven and eight digits, and a negative amount, each as a planned, a paid and a removed fee.
const longFees = () =>
  ['1234567.89', '12345678.90', '-1234567.89'].flatMap((amount, i) => [
    fee({ id: 'planned-' + i, amount: eur(amount) }),
    fee({ id: 'paid-' + i, amount: eur(amount), paid_at: '2026-11-12T08:00:00Z' }),
    fee({ id: 'removed-' + i, amount: eur(amount), removed_at: '2026-11-13T08:00:00Z' }),
  ])

async function stubPlanned(page: Page, feePaidAt: string | null, opts: { outstanding?: string; longFees?: boolean } = {}) {
  await stub(page)
  const data = month()
  const planned = plan({
    occurrence_id: 'elec', commitment_id: 'c-elec', original_due_date: '2026-11-22', planned_date: '2026-12-05', planned_month: '2026-12', reason: LONG_WORD,
    original_amount: eur('64.30'), outstanding_amount: eur(opts.outstanding ?? '64.30'), adjustment_total: eur('5.00'), unpaid_adjustment_total: eur(feePaidAt ? '0.00' : '5.00'),
    adjustments: [fee({ note: LONG_WORD, paid_at: feePaidAt }), ...(opts.longFees ? longFees() : [])],
  })
  const json = { ...data, items: data.items.map((i) => (i.id === 'elec' ? { ...i, deferral: planned } : i)) }
  await page.route('**/api/v1/occurrences/summary*', (r) => r.fulfill({ json }))
  await page.route('**/p1/history?*', (r) =>
    r.fulfill({ json: { items: [{ action: 'created', plan_version: 1, plan_type: 'personal', planned_date: '2026-12-05', reason: LONG_WORD, adjustment_id: null, by: { kind: 'user' }, at: '2026-11-10T08:00:00Z' }] } }),
  )
}

// As expectDialogFits, and no field or button of the sheet is drawn over another or runs out of the box of its label.
async function expectSheetForm(page: Page, label: string) {
  await expectDialogFits(page, label)
  const wrong = await page.getByRole('dialog').last().evaluate((root) => {
    const name = (e: Element) => (e.closest('label') ?? e).textContent?.trim().slice(0, 30) || e.tagName.toLowerCase()
    const controls = [...root.querySelectorAll('input, select, textarea, button')].filter((e) => e.getClientRects().length > 0)
    const out: string[] = []
    // The sheet's footer and header lie outside the forms, so only what is in the scrolling body is compared.
    const body = controls.filter((e) => e.closest('[data-sheet-body]'))
    for (const [i, a] of body.entries()) {
      const x = a.getBoundingClientRect()
      const own = a.closest('label')?.getBoundingClientRect()
      if (own && (x.left < own.left - 0.5 || x.right > own.right + 0.5)) out.push(name(a) + ' is wider than its label')
      for (const b of body.slice(i + 1)) {
        const y = b.getBoundingClientRect()
        if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1) out.push(name(a) + ' is over ' + name(b))
      }
    }
    for (const e of root.querySelectorAll('[data-sheet-body], [data-sheet-body] *')) {
      // Text that is wider than its box is cut at the sheet's edge or drawn over its neighbour.
      if (!e.matches('input, select, textarea, .sr-only') && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1) out.push('"' + (e.textContent ?? '').trim().slice(0, 30) + '" ' + e.scrollWidth + ' px in ' + e.clientWidth)
    }
    return out
  })
  expect(wrong, label + ': overlapping or cut').toEqual([])
}

// Every amount under root is drawn inside root's border and its figure stays on one line (a seven-digit amount is not split).
async function expectAmountsInside(root: Locator, label: string) {
  const wrong = await root.evaluate((r) => {
    const box = r.getBoundingClientRect()
    const out: string[] = []
    const amounts = r.querySelectorAll('[data-amount="visual"]')
    if (amounts.length === 0) out.push('no amount found')
    for (const a of amounts) {
      const x = a.getBoundingClientRect()
      const past = Math.max(box.left - x.left, x.right - box.right)
      if (past > 0.5) out.push((a.textContent ?? '').trim() + ' runs ' + Math.round(past) + ' px past the border')
      const figure = ((a.firstElementChild ?? a).firstChild) as Text
      const range = document.createRange()
      const tops: number[] = []
      for (let i = 0; i < figure.length; i++) {
        range.setStart(figure, i)
        range.setEnd(figure, i + 1)
        for (const rc of range.getClientRects()) if (rc.width > 0) tops.push(rc.top)
      }
      if (tops.length && Math.max(...tops) - Math.min(...tops) > 2) out.push((a.textContent ?? '').trim() + ': the figure is split over lines')
    }
    return out
  })
  expect(wrong, label + ': amounts').toEqual([])
}

// No line of text under root starts with a semicolon (a stray one left on its own line after an element, as in a removed fee).
async function expectNoLineStartsWithSemicolon(root: Locator, label: string) {
  const starts = await root.evaluate((r) => {
    const out: string[] = []
    const walker = document.createTreeWalker(r, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    let prevTop: number | null = null
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n as Text
      if (t.parentElement?.closest('.sr-only')) continue
      for (let i = 0; i < t.length; i++) {
        range.setStart(t, i)
        range.setEnd(t, i + 1)
        const rc = range.getClientRects()[0]
        if (!rc || rc.width === 0) continue
        if (t.data[i] === ';' && prevTop !== null && rc.top > prevTop + 2) out.push(t.data.slice(Math.max(0, i - 20), i + 20))
        prevTop = rc.top
      }
    }
    return out
  })
  expect(starts, label + ': a line starts with a semicolon').toEqual([])
}

// The icon of a fee's state is on the same line as the state's first word, not alone above it.
async function expectIconBeside(row: Locator, first: string, label: string) {
  const apart = await row.evaluate((r, first) => {
    const icon = r.querySelector('svg')!.getBoundingClientRect()
    const walker = document.createTreeWalker(r, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = (n as Text).data.indexOf(first)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(n, at)
      range.setEnd(n, at + 1)
      const word = range.getClientRects()[0]!
      const middle = (icon.top + icon.bottom) / 2
      return middle > word.top && middle < word.bottom ? null : 'icon ' + Math.round(icon.top) + '-' + Math.round(icon.bottom) + ' px, "' + first + '" ' + Math.round(word.top) + '-' + Math.round(word.bottom) + ' px'
    }
    return 'no "' + first + '"'
  }, first)
  expect(apart, label + ': the icon is not beside "' + first + '"').toBeNull()
}

// How many lines an amount (figure and currency) is drawn on.
const amountLines = (root: Locator) =>
  root.locator('[data-amount="visual"]').first().evaluate((a) => new Set([...a.getClientRects()].map((r) => Math.round(r.top))).size)

// Opens a row's plan entry in the sheet: 'Manage plan' for Electricity, which has a plan, and 'Plan a later date' for one that has none.
async function openPlanSheet(page: Page, row: string, item: string) {
  await page.goto('/month?month=2026-11')
  await expect(page.getByRole('heading', { level: 1, name: 'November 2026' })).toBeVisible()
  await page.getByRole('button', { name: new RegExp('^Actions for ' + row) }).click()
  await page.getByRole('menuitem', { name: item }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
}

// A date before the due one is refused in the browser, and the error is shown under the field.
async function expectDateError(page: Page, form: Locator, save: string, label: string) {
  await form.getByLabel(/Planned date/).fill('2026-11-01')
  await form.getByRole('button', { name: save }).click()
  await expect(form.getByText('must be after the original due date')).toBeVisible()
  await expectSheetForm(page, label)
}

for (const theme of reflowThemes) {
  for (const [width, height, text] of [[1440, 900, 100], [390, 844, 100], [320, 640, 200]] as const) {
    const at = width + ' px, ' + text + '% text, ' + theme
    test.describe('the plan sheets, ' + at, () => {
      test.beforeEach(async ({ page }) => {
        if (text === 200) await reflowSetUp(page, theme)
        else await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
        await page.setViewportSize({ width, height })
      })

      test('Manage the plan: the plan, the fee form and the plan form fit, also with errors', async ({ page }) => {
        await stubPlanned(page, null)
        await openPlanSheet(page, 'Electricity', 'Manage plan')
        const sheet = page.getByRole('dialog', { name: 'Manage the plan' })
        await sheet.getByRole('button', { name: 'Show history' }).click()
        await expect(sheet.getByRole('list', { name: 'Plan history' })).toBeVisible()
        await expectSheetForm(page, 'the plan, ' + at)

        await sheet.getByRole('button', { name: 'Record a fee or interest' }).click()
        const feeForm = sheet.getByRole('group', { name: 'Record a fee or interest' })
        await expectSheetForm(page, 'the fee form, ' + at)
        await feeForm.getByRole('button', { name: 'Save fee' }).click()
        await expect(feeForm.getByText('Enter a positive amount')).toBeVisible()
        await expectSheetForm(page, 'the fee form with its error, ' + at)
        await feeForm.getByRole('button', { name: 'Cancel' }).click()

        await sheet.getByRole('button', { name: 'Change plan' }).click()
        const planForm = sheet.getByRole('form', { name: 'Change the plan' })
        await expectSheetForm(page, 'the plan form, ' + at)
        await expectDateError(page, planForm, 'Save changes', 'the plan form with its error, ' + at)
      })

      test('Manage the plan: the undo question fits', async ({ page }) => {
        // A plan is undone only when none of its fees is still planned.
        await stubPlanned(page, '2026-11-12T08:00:00Z')
        await openPlanSheet(page, 'Electricity', 'Manage plan')
        await page.getByRole('button', { name: 'Undo plan' }).click()
        await expect(page.getByRole('group', { name: 'Undo this plan' })).toBeVisible()
        await expectSheetForm(page, 'the undo question, ' + at)
      })

      test('Plan a later date: the form fits, also with its error', async ({ page }) => {
        await stub(page)
        await openPlanSheet(page, 'Server hosting', 'Plan a later date')
        const form = page.getByRole('form', { name: 'Plan a later payment date' })
        await expectSheetForm(page, 'the new plan form, ' + at)
        await expectDateError(page, form, 'Save plan', 'the new plan form with its error, ' + at)
      })

      test('long amounts stay whole inside their border, and a fee keeps its icon beside its state and its semicolon in place', async ({ page }) => {
        await stubPlanned(page, null, { outstanding: '1234567.89', longFees: true })
        await openPlanSheet(page, 'Electricity', 'Manage plan')
        const sheet = page.getByRole('dialog', { name: 'Manage the plan' })
        const summary = sheet.getByTestId('plan-summary')
        await expect(summary).toContainText(/Still owed in November 2026 \(1.234.567\.89.EUR/)
        await expectAmountsInside(summary, 'the plan summary, ' + at)
        const rows = sheet.locator('li[data-testid^="fee-"]')
        await expect(rows).toHaveCount(10)
        for (const row of await rows.all()) await expectAmountsInside(row, 'a fee, ' + at)
        for (const removed of await sheet.getByTestId('fee-removed').all()) {
          await expect(removed).toContainText('kept as history, not counted')
          await expectNoLineStartsWithSemicolon(removed, 'a removed fee, ' + at)
        }
        const iconsBeside = async (where: string) => {
          for (const [state, first] of [['planned', 'Planned'], ['paid', 'Marked'], ['removed', 'Removed']] as const)
            for (const row of await sheet.getByTestId('fee-' + state).all()) await expectIconBeside(row, first, 'a ' + state + ' fee, ' + where)
        }
        await iconsBeside(at)
        const paid = sheet.getByTestId('fee-paid').first()
        /** How far under the icon's line the time begins: it goes on beside the words "Marked paid". */
        const timeBelow = () => paid.locator('time').evaluate((t) => Math.max(0, t.getClientRects()[0]!.top - t.parentElement!.querySelector('svg')!.getBoundingClientRect().bottom))
        await expectSheetForm(page, 'the plan with long fees, ' + at)
        if (process.env.PLAN_SHOTS_DIR) {
          await paid.screenshot({ path: process.env.PLAN_SHOTS_DIR + '/paid-fee-' + width + 'px-' + text + '-' + theme + '.png' })
          await summary.screenshot({ path: process.env.PLAN_SHOTS_DIR + '/plan-summary-' + width + 'px-' + text + '-' + theme + '.png' })
          await sheet.getByTestId('fee-removed').first().screenshot({ path: process.env.PLAN_SHOTS_DIR + '/removed-fee-' + width + 'px-' + text + '-' + theme + '.png' })
        }
        // At normal text size the summary's amount keeps its currency beside it.
        if (text === 100) {
          for (const w of width === 390 ? [390, 360, 340, 320] : [width]) {
            await page.setViewportSize({ width: w, height })
            expect(await amountLines(summary), 'lines of the still-owed amount at ' + w + ' px, ' + theme).toBe(1)
            await iconsBeside(w + ' px, ' + theme)
            expect(await timeBelow(), 'the time starts a line of its own under "Marked paid" at ' + w + ' px, ' + theme).toBe(0)
            if (w === 340 && process.env.PLAN_SHOTS_DIR) await paid.screenshot({ path: process.env.PLAN_SHOTS_DIR + '/paid-fee-340px-100-' + theme + '.png' })
          }
        }
      })
    })
  }
}
