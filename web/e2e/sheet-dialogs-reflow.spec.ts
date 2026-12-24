import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectNoSideways, reflowSetUp, reflowThemes, expectStackedButtonsEqual } from './reflow'

// Sheets and dialogs at 320 and 390 CSS px with 200% text, both themes (WCAG 1.4.10), with the API stubbed in the browser
// (ADR-0085). Each opened surface must sit inside the screen, every control inside it must lie inside its box, and the
// page must not scroll sideways: a sheet's body scrolls only up and down, so a field wider than the sheet is cut at its
// edge without the page scrolling, and expectNoSideways alone cannot see it.
// Covered: the Record payment sheet (a row's and the header's chooser), the Plan and Mark paid sheets of a row, the
// Filters sheet of the transactions list (the phone's), the commitment edit page and its Delete confirm dialog.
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
