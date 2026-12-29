import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'
import { presented } from './presented'
import { expectFocusRing, expectRingAboveTabBar } from './focus-ring'
import { expectChipOutlines, expectNoSideways, reflowSetUp, reflowThemes } from './reflow'
// The group separator of counts and amounts (U+202F narrow no-break space).
const G = String.fromCharCode(0x202f)

// The merchant screens (E3) in a real browser against the embedded UI, with the API stubbed in the browser: the list, one
// record with its aliases, the merge preview that says a merge cannot be undone in place, and no sideways scrolling at 390 px.
// S9 (spec v2 6.9, v1 4.13, ADR-0104): the card with its table and phone feed, the record's cards and ⋯ menu, axe in both
// themes. ORGANISE_SHOTS_DIR, when set, receives the captures.
const now = '2026-11-21T10:00:00Z'
// An administrator holds every Organise grant: the area's pages row shows, and the record shows its category and labels.
const FULL_GRANTS = ['commitments:read', 'connections:read', 'organisation:read', 'organisation:write', 'merchants:read', 'merchants:write', 'rules:read', 'rules:write']
const alias = (id: string, name: string) => ({ id, name, key: name.toLowerCase(), origin: 'user', created_at: now })
// As the list and the read give a record (ADR-0105): its usage, category and labels (null and empty when redacted).
const usage = (transactions = 0, decisions = 0, assignments = 0, merged = 0) => ({ transactions, decisions, assignments, merged_merchants: merged })
const rec = (id: string, name: string, aliases: string[]) => ({
  id, display_name: name, aliases: aliases.map((a, i) => alias(id + 'a' + i, a)), archived: false, archived_at: null, merged_into: null, version: 1, created_at: now, updated_at: now,
  usage: usage(), category: null as { id: string; name: string } | null, labels: [] as { id: string; name: string }[], organisation_redacted: false,
})
const LIDL = {
  ...rec('01HZX3K8M2N4P6Q8R0S2T4V6W8', 'Lidl', ['Lidl', 'Lidl Vilnius supermarket with a deliberately long alias name to test wrapping on a narrow screen']),
  usage: usage(1287, 4, 2, 1), category: { id: 'c1', name: 'Food' }, labels: [{ id: 'l1', name: 'Groceries run' }, { id: 'l2', name: 'Weekly' }],
}
const MAXIMA = { ...rec('m2', 'Maxima', ['Maxima']), usage: usage(1) }
// The Transactions screen reads every field of a bank transaction, so its rows are whole ones (the record needs fewer).
const fullTx = (t: { id: string; date: string }) => ({
  source: 'bank', account_id: 'acc1', connection_id: 'conn-1', booking_status: 'booked', provider_status: 'BOOK', instructed_amount: null,
  booking_date: t.date, value_date: null, transaction_date: null, countable: true, superseded_by: null,
  provenance: { provider: 'enable_banking', connection_id: 'conn-1', account_id: 'acc1', key_kind: 'entry_reference', entry_reference: 'ref-' + t.id, provider_transaction_id: null, imported_at: now },
  freshness: { state: 'fresh', stale: false, account_last_success_at: now, last_seen_at: now, reported: true, no_longer_reported_at: null },
  match_state: 'unmatched', matches: [], matches_redacted: false,
  links: { self: '/api/v1/transactions/' + t.id, payment_matches: '/api/v1/payment-matches?transaction_id=' + t.id, merchant: '/api/v1/transactions/' + t.id + '/merchant' },
  ...t,
})
// The newest countable transactions of Lidl (GET /transactions?merchant_id=01HZX3K8M2N4P6Q8R0S2T4V6W8&countable=true), and every one of them on the
// Transactions screen (GET /transactions?merchant_id=01HZX3K8M2N4P6Q8R0S2T4V6W8, "Open in Transactions").
const LIDL_TX = [
  { id: 't1', counterparty: 'LIDL VILNIUS ZIRMUNU G. 64 WITH A LONG BANK TEXT', description: 'Card payment', bank_text_redacted: false, date: '2026-11-20', amount: { amount: '-42.17', currency: 'EUR' } },
  { id: 't2', counterparty: 'LIDL KAUNAS', description: 'Card payment', bank_text_redacted: false, date: '2026-11-14', amount: { amount: '-8.90', currency: 'EUR' } },
  { id: 't3', counterparty: 'LIDL REFUND', description: 'Refund', bank_text_redacted: false, date: '2026-11-03', amount: { amount: '5.00', currency: 'EUR' } },
]
const RIMI = { ...rec('m3', 'Rimi', ['Rimi', 'RIMI HYPER']), archived: true, archived_at: now }
const OLD = { ...rec('m4', 'Maxima LT', ['Maxima LT']), archived: true, archived_at: now, merged_into: 'm2' }

async function stub(page: Page) {
  const body = (json: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) =>
    r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: FULL_GRANTS })))
  await page.route('**/api/v1/merchants*', (r) => r.fulfill(body({ items: new URL(r.request().url()).searchParams.get('archived') === 'true' ? [LIDL, MAXIMA, RIMI, OLD] : [LIDL, MAXIMA], next_cursor: null })))
  const by = { kind: 'user', user_id: 'u1', via: 'session' }
  const def = (kind: string, id: string, name: string) => ({ id, kind, name, parent_id: null, archived: false, archived_at: null, version: 1, created_at: now, updated_at: now })
  await page.route('**/api/v1/organisation/merchant/01HZX3K8M2N4P6Q8R0S2T4V6W8', (r) =>
    r.fulfill(body({ object_type: 'merchant', object_id: '01HZX3K8M2N4P6Q8R0S2T4V6W8', category: { category: def('category', 'c1', 'Food'), origin: 'user', source: null, by, at: now, inherited: false },
      labels: [{ label: def('label', 'l1', 'Groceries run'), origin: 'user', source: null, by, at: now, inherited: false }, { label: def('label', 'l2', 'Weekly'), origin: 'user', source: null, by, at: now, inherited: false }], removed_labels: [], buckets: [] })))
  for (const k of ['categories', 'labels', 'buckets']) await page.route('**/api/v1/' + k + '*', (r) => r.fulfill(body({ items: [], next_cursor: null })))
  await page.route('**/api/v1/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8', (r) => r.fulfill(body(LIDL)))
  await page.route(/\/api\/v1\/transactions(\?|$)/, (r) => {
    const q = new URL(r.request().url()).searchParams
    return r.fulfill(body({ items: q.get('merchant_id') === '01HZX3K8M2N4P6Q8R0S2T4V6W8' ? LIDL_TX.map((t) => presented(fullTx(t))) : [], next_cursor: null }))
  })
}

test('archiving from the keyboard moves the focus to the notice, which shows the ring', async ({ page }) => {
  await stub(page)
  await page.route('**/api/v1/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8/archive', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...LIDL, archived: true, archived_at: now, version: 2 }) }))
  await page.goto('/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8')
  await page.getByRole('button', { name: 'Actions for Lidl' }).press('Enter')
  await page.getByRole('menuitem', { name: 'Archive' }).press('Enter')
  const notice = page.getByRole('status').filter({ hasText: 'Lidl is archived.' })
  await expectFocusRing(page, notice, 'merchant-notice')
  // Undo takes its button away: the focus waits on the "Saving…" line, which shows the ring too.
  await page.route('**/api/v1/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8/unarchive', () => {})
  await notice.getByRole('button', { name: 'Undo' }).press('Enter')
  await expectFocusRing(page, page.getByRole('status').filter({ hasText: 'Saving…' }), 'merchant-saving')
})

test('at 390 px with 200 % text the notice and the "Saving…" line that take the focus are above the tab bar', async ({ page }) => {
  await reflowSetUp(page, 'light')
  await page.setViewportSize({ width: 390, height: 844 })
  await stub(page)
  await page.route('**/api/v1/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8/archive', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...LIDL, archived: true, archived_at: now, version: 2 }) }))
  await page.route('**/api/v1/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8/unarchive', () => {})
  await page.goto('/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8')
  await page.getByRole('button', { name: 'Actions for Lidl' }).press('Enter')
  await page.getByRole('menuitem', { name: 'Archive' }).press('Enter')
  const notice = page.getByRole('status').filter({ hasText: 'Lidl is archived.' })
  await expectRingAboveTabBar(page, notice, 'merchant-notice')
  await notice.getByRole('button', { name: 'Undo' }).press('Enter')
  await expectRingAboveTabBar(page, page.getByRole('status').filter({ hasText: 'Saving…' }), 'merchant-saving')
})

test('the merchant list links to a record with its aliases', async ({ page }) => {
  await stub(page)
  await page.goto('/merchants')
  await expect(page.getByRole('heading', { level: 1, name: 'Merchants' })).toBeVisible()
  await expect(page.getByRole('table', { name: /^Merchants/ }).getByRole('row', { name: /^Lidl/ })).toContainText('Lidl Vilnius supermarket')
  await page.getByRole('link', { name: 'Lidl' }).click()
  await expect(page).toHaveURL(/\/merchants\/01HZX3K8M2N4P6Q8R0S2T4V6W8$/)
  await expect(page.getByRole('heading', { level: 1, name: /Lidl/ })).toBeVisible()
  await expect(page.getByRole('list', { name: 'aliases' })).toContainText('Lidl Vilnius supermarket')
})

// ADR-0118, point 6: the page and the dialog over it each hold a text, and one question answers for both.
for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`an alias on the page and a new name in the dialog are asked about once at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await stub(page)
    await page.goto('/merchants')
    await page.getByRole('link', { name: 'Lidl' }).filter({ visible: true }).first().click()
    const alias = page.getByRole('textbox', { name: 'Add an alias', includeHidden: true })
    await alias.fill('Lidl Kaunas')
    await page.getByRole('button', { name: /^Rename/ }).click()
    const name = page.getByLabel('Display name')
    await name.fill('Lidl LT')
    const asked = page.getByRole('alertdialog')
    const shot = async (what: string) => {
      const dir = process.env.ORGANISE_SHOTS_DIR
      if (!dir) return
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
        await page.screenshot({ path: `${dir}/one-question-${what}-${width}-${scheme}.png` })
      }
    }

    await page.goBack()
    await expect(asked).toHaveCount(1)
    await expect(asked).toHaveAccessibleName('Leave without saving?')
    await shot('typed')
    await asked.getByRole('button', { name: 'Stay' }).click()
    await expect(asked).toHaveCount(0)
    await expect(name).toBeFocused()
    await expect(name).toHaveValue('Lidl LT')
    await expect(alias).toHaveValue('Lidl Kaunas')

    const prompts: string[] = []
    page.on('dialog', (d) => {
      prompts.push(d.type())
      void d.dismiss()
    })
    await page.reload({ timeout: 2000 }).catch(() => {})
    expect(prompts).toEqual(['beforeunload'])

    // The new name is sent and its answer is lost: the same one question, with words that are true of both.
    await page.route('**/api/v1/merchants/' + LIDL.id, (r) => (r.request().method() === 'PATCH' ? r.abort() : r.fallback()))
    await page.getByRole('button', { name: 'Save name' }).click()
    await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible()
    await page.goBack()
    await expect(asked).toHaveCount(1)
    await expect(asked).toHaveAccessibleName('Leave this page?')
    await shot('lost')
    await asked.getByRole('button', { name: 'Leave anyway' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Merchants' })).toBeVisible()
    // Long enough for a second question to open.
    await page.waitForTimeout(300)
    await expect(asked).toHaveCount(0)
    await expect(page.getByText('The new name is not confirmed as saved').first()).toBeVisible()
  })
}

// The list stub above also answers GET /merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8 (a list page): the record is answered again here, as the chip reads it.
async function stubLidl(page: Page) {
  await stub(page)
  await page.route('**/api/v1/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(LIDL) }))
  await page.route('**/api/v1/bank-accounts*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], next_cursor: null }) }))
}

test('Open in Transactions opens the Transactions screen filtered by the merchant, and the chip removes the filter', async ({ page }) => {
  await stubLidl(page)
  await page.goto('/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8')
  await expect(page.getByRole('list', { name: 'Recent transactions of Lidl' }).getByRole('listitem')).toHaveCount(3)
  await page.getByRole('link', { name: 'Open in Transactions' }).click()
  await expect(page).toHaveURL(/\/transactions\?merchant_id=01HZX3K8M2N4P6Q8R0S2T4V6W8$/)
  const chip = page.getByTestId('merchant-filter')
  await expect(chip).toContainText('Lidl')
  await expect(page.getByText('LIDL KAUNAS').first()).toBeVisible()
  await page.getByRole('button', { name: 'Remove the merchant filter: Lidl' }).click()
  await expect(page).toHaveURL(/\/transactions$/)
  await expect(page.getByTestId('merchant-filter')).toHaveCount(0)
})

test('the phone chip is 44 px tall like the filter controls, and an id the server would refuse is dropped from the address', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stubLidl(page)
  await page.goto('/transactions?merchant_id=01HZX3K8M2N4P6Q8R0S2T4V6W8')
  const chip = page.getByTestId('merchant-filter').locator('[data-chip]')
  await expect(chip).toContainText('Lidl')
  expect((await chip.boundingBox())!.height).toBe(44)
  // A first character above 7 is refused by the server (resource.ValidID): not kept, not sent, no Try again that cannot succeed.
  await page.goto('/transactions?merchant_id=8' + '01HZX3K8M2N4P6Q8R0S2T4V6W8'.slice(1))
  await expect(page).toHaveURL(/\/transactions$/)
  await expect(page.getByTestId('merchant-filter')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
})

test('the merge preview says what moves and that it cannot be undone in place', async ({ page }) => {
  await stub(page)
  await page.goto('/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8')
  await page.getByRole('button', { name: 'Merge another merchant into this one' }).click()
  const dlg = page.getByRole('dialog')
  await expect(dlg.getByRole('button', { name: 'Merge', exact: true })).toBeDisabled()
  await dlg.getByLabel('Merchant to merge into this one').selectOption('m2')
  await expect(dlg).toContainText('Maxima will be merged into Lidl, which remains.')
  await expect(dlg).toContainText('A merge cannot be undone in place.')
  await dlg.getByLabel('I understand this merge cannot be undone in place.').check()
  await expect(dlg.getByRole('button', { name: 'Merge', exact: true })).toBeEnabled()
})

test('a merchant record can be organised by its id', async ({ page }) => {
  await stub(page)
  await page.route('**/api/v1/me', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: FULL_GRANTS }) }))
  await page.route('**/api/v1/organisation/merchant/01HZX3K8M2N4P6Q8R0S2T4V6W8', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ object_type: 'merchant', object_id: '01HZX3K8M2N4P6Q8R0S2T4V6W8', category: null, labels: [], removed_labels: [], buckets: [] }) }))
  await page.route('**/api/v1/categories*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], next_cursor: null }) }))
  await page.route('**/api/v1/labels*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], next_cursor: null }) }))
  await page.route('**/api/v1/buckets*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], next_cursor: null }) }))
  await page.goto('/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8')
  await page.getByRole('button', { name: 'Change the category and labels of Lidl' }).click()
  const panel = page.getByRole('group', { name: 'Organisation of Lidl' })
  await expect(panel).toContainText('No category yet')
  await expect(panel.getByRole('heading', { name: 'Buckets' })).toHaveCount(0)
})

for (const path of ['/merchants', '/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8']) {
  test('at 390 px nothing scrolls sideways: ' + path, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await stub(page)
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByText('Lidl').first()).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
}

// 320 px with 200% text, both themes: the merchant list and record, and the merge form with its Merge button.
for (const theme of reflowThemes) {
  test('at 320 px with 200% text nothing scrolls sideways, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stub(page)
    await page.goto('/merchants')
    await expect(page.getByText('Lidl').first()).toBeVisible()
    await expectNoSideways(page, 'merchants')
    await shot(page, 'merchants-320-200pct-' + theme, true)
    await page.goto('/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8')
    await expect(page.getByRole('list', { name: 'aliases' })).toContainText('Lidl Vilnius supermarket')
    await expect(page.getByRole('list', { name: 'Recent transactions of Lidl' }).getByRole('listitem')).toHaveCount(3)
    await expectNoSideways(page, 'merchant')
    await shot(page, 'merchant-320-200pct-' + theme, true)
    await page.getByRole('button', { name: 'Merge another merchant into this one' }).click()
    const dlg = page.getByRole('dialog')
    await dlg.getByLabel('Merchant to merge into this one').selectOption('m2')
    await dlg.getByLabel('I understand this merge cannot be undone in place.').check()
    await expect(dlg.getByRole('button', { name: 'Merge', exact: true })).toBeEnabled()
    await expectNoSideways(page, 'merge form')
    await shot(page, 'merchant-merge-320-200pct-' + theme)
  })
}

async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
  expect(results.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')), label + ': axe violations').toEqual([])
}
const shotIn = async (page: Page, name: string) => {
  const dir = process.env.MERCHANT_VIEW_ALL_SHOTS_DIR
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png', fullPage: false })
}
const shot = async (page: Page, name: string, fullPage = false) => {
  const dir = process.env.ORGANISE_SHOTS_DIR
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png', fullPage })
}

// The merchant's "Open in Transactions" link and the Transactions screen it opens with the merchant filter (merchant_id), at 1440x900 and
// 390x844 in both themes: axe clean, nothing sideways. MERCHANT_VIEW_ALL_SHOTS_DIR, when set, receives the captures.
for (const theme of ['light', 'dark'] as const) {
  for (const vp of [{ width: 1440, height: 900, scale: 1 }, { width: 390, height: 844, scale: 2 }]) {
    test.describe('Open in Transactions ' + vp.width + 'x' + vp.height + ', ' + theme, () => {
      test.use({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.scale })
      test('the record and the filtered Transactions screen', async ({ page }) => {
        await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
        await stubLidl(page)
        await page.goto('/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8')
        const viewAll = page.getByRole('link', { name: 'Open in Transactions' })
        await viewAll.scrollIntoViewIfNeeded()
        await expect(viewAll).toBeVisible()
        await expectNoSidewaysAt(page)
        await shotIn(page, 'merchant-view-all-' + vp.width + '-' + theme)
        await page.goto('/transactions?merchant_id=01HZX3K8M2N4P6Q8R0S2T4V6W8')
        await expect(page.getByTestId('merchant-filter')).toContainText('Lidl')
        await expect(page.getByText('LIDL KAUNAS').first()).toBeVisible()
        await expectNoSidewaysAt(page)
        await axe(page, 'transactions merchant filter ' + vp.width + ' ' + theme)
        await shotIn(page, 'transactions-merchant-' + vp.width + '-' + theme)
      })
    })
  }
}

// The list (with archived and merged ones shown) and a record, at 1440x900 and 390x844 in both themes: axe clean.
for (const theme of ['light', 'dark'] as const) {
  for (const vp of [{ width: 1440, height: 900, scale: 1 }, { width: 390, height: 844, scale: 2 }]) {
    test.describe(vp.width + 'x' + vp.height + ', ' + theme, () => {
      test.use({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.scale })
      test('list and record: axe clean, nothing sideways', async ({ page }) => {
        await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
        await stub(page)
        const json = (v: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(v) })
        await page.route('**/api/v1/me', (r) =>
          r.fulfill(json({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: FULL_GRANTS })))
        for (const k of ['categories', 'labels', 'buckets']) await page.route('**/api/v1/' + k + '*', (r) => r.fulfill(json({ items: [], next_cursor: null })))
        await page.goto('/merchants')
        await page.getByLabel('Show archived and merged merchants').check()
        await expect(page.getByText('Rimi').first()).toBeVisible()
        await expect(page.getByText('Merged').first()).toBeVisible()
        await expectNoSidewaysAt(page)
        await axe(page, 'merchants ' + vp.width + ' ' + theme)
        await shot(page, 'merchants-' + vp.width + '-' + theme)
        await page.goto('/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8')
        await expect(page.getByRole('list', { name: 'aliases' })).toContainText('Lidl Vilnius supermarket')
        await expect(page.getByRole('button', { name: 'Change the category and labels of Lidl' })).toBeVisible()
        // The category and labels show as chips on the record, without opening anything.
        await expect(page.getByTestId('merchant-organisation')).toContainText('Food')
        await expect(page.getByTestId('merchant-organisation')).toContainText('Groceries run')
        // The usage line and the recent transactions (ADR-0105) are loaded before axe and the captures.
        await expect(page.getByRole('list', { name: 'Recent transactions of Lidl' }).getByRole('listitem')).toHaveCount(3)
        await expectNoSidewaysAt(page)
        await axe(page, 'merchant ' + vp.width + ' ' + theme)
        await shot(page, 'merchant-' + vp.width + '-' + theme)
        if (vp.width === 390) await shot(page, 'merchant-390-full-' + theme, true)
        await page.getByRole('button', { name: 'Actions for Lidl' }).click()
        await expect(page.getByRole('menuitem', { name: 'Archive' })).toBeVisible()
        await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible()
        await shot(page, 'merchant-menu-' + vp.width + '-' + theme)
      })
    })
  }
}

async function expectNoSidewaysAt(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
}

// ADR-0105: the list's category, labels and transactions columns; the record's usage and its recent transactions.
test('the list shows each merchant\'s category, labels and counted transactions, and the record its usage and recent transactions', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page)
  await page.goto('/merchants')
  const table = page.getByRole('table', { name: /^Merchants/ })
  const lidl = table.getByRole('row', { name: /^Lidl/ })
  await expect(lidl.getByTestId('merchant-category')).toHaveText('Food')
  await expect(lidl.getByTestId('merchant-labels')).toHaveText('Groceries run, Weekly')
  await expect(lidl.getByTestId('merchant-transactions')).toHaveText(`1${G}287`)
  await expect(table.getByRole('row', { name: /^Maxima/ })).toContainText('No category')
  await lidl.getByRole('link', { name: 'Lidl' }).click()
  await expect(page.getByTestId('merchant-usage')).toHaveText(`Referred to by 4 decisions of yours, 2 category and label assignments and 1 merged merchant; 1${G}287 booked transactions resolve to it.`)
  const list = page.getByRole('list', { name: 'Recent transactions of Lidl' })
  await expect(list.getByRole('listitem')).toHaveCount(3)
  await expect(list.getByRole('link', { name: 'LIDL KAUNAS' })).toHaveAttribute('href', '/transactions/t2')
  // Three rows under a total of 1 287: fewer than five come back, so the total is not claimed.
  await expect(page.getByTestId('merchant-transactions-total')).not.toContainText('newest of')
})

// The phone line spaces the dot evenly: the gap before it and the gap after it are the same (measured, not assumed).
test('the phone merchant line spaces its dot evenly', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stub(page)
  await page.goto('/merchants')
  const gaps = await page.getByTestId('merchants-feed').getByTestId('merchant-meta').first().evaluate((el) => {
    const [name, labels] = Array.from(el.children) as HTMLElement[]
    const dot = labels!.children[0] as HTMLElement
    const text = labels!.children[1] as HTMLElement
    const before = dot.getBoundingClientRect().left - name!.getBoundingClientRect().right
    const after = text.getBoundingClientRect().left - dot.getBoundingClientRect().right
    return { sameLine: Math.abs(name!.getBoundingClientRect().top - labels!.getBoundingClientRect().top) < 2, before, after }
  })
  expect(gaps.sameLine).toBe(true)
  expect(Math.abs(gaps.before - gaps.after)).toBeLessThan(0.5)
})

test('without organisation:read the list leaves out category and labels and says why', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page)
  const redacted = (m: typeof LIDL | typeof MAXIMA) => ({ ...m, category: null, labels: [], organisation_redacted: true })
  await page.route('**/api/v1/me', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['commitments:read', 'merchants:read'] }) }))
  await page.route('**/api/v1/merchants*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [redacted(LIDL), redacted(MAXIMA)], next_cursor: null }) }))
  await page.goto('/merchants')
  const table = page.getByRole('table', { name: /^Merchants/ })
  await expect(table.getByRole('row', { name: /^Lidl/ }).getByTestId('merchant-transactions')).toHaveText(`1${G}287`)
  await expect(page.getByTestId('merchants-organisation-redacted')).toHaveText('Categories and labels are not shown: your token or role does not hold organisation:read.')
  await expect(table.getByRole('columnheader', { name: 'Category' })).toHaveCount(0)
  await expect(table.getByTestId('merchant-category')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByTestId('merchants-feed').getByTestId('merchant-meta').first()).toHaveText(`1${G}287 transactions`)
  await page.goto('/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8')
  await expect(page.getByText('Your token or role does not hold connections:read, so the transactions are not listed.')).toBeVisible()
})

// S9 follow-ups (ADR-0104): a Delete that something blocks leads with the refusal, and the redacted note sits inside the
// Merchant records card. Both at 1440x900 and 390x844 in both themes; ORGANISE_SHOTS_DIR receives the captures.
for (const theme of ['light', 'dark'] as const) {
  for (const vp of [{ width: 1440, height: 900, scale: 1 }, { width: 390, height: 844, scale: 2 }]) {
    test.describe('follow-ups ' + vp.width + 'x' + vp.height + ', ' + theme, () => {
      test.use({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.scale })
      test('the Delete dialog leads with the refusal; the redacted note is inside the card', async ({ page }) => {
        await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
        await stub(page)
        await page.goto('/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8')
        await page.getByRole('button', { name: 'Actions for Lidl' }).click()
        await page.getByRole('menuitem', { name: 'Delete' }).click()
        const dialog = page.getByRole('alertdialog')
        await expect(dialog).toContainText('Deleting Lidl will be refused: it is referred to by 4 decisions of yours, 2 category and label assignments and 1 merged merchant. Archive it or merge it instead.')
        await expect(dialog).not.toContainText('It is refused while')
        await shot(page, 'followups-delete-' + vp.width + '-' + theme)
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()

        const redacted = (m: typeof LIDL | typeof MAXIMA) => ({ ...m, category: null, labels: [], organisation_redacted: true })
        await page.route('**/api/v1/me', (r) =>
          r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: FULL_GRANTS.filter((g) => !g.startsWith('organisation:')) }) }))
        await page.route('**/api/v1/merchants*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [redacted(LIDL), redacted(MAXIMA)], next_cursor: null }) }))
        await page.goto('/merchants')
        const card = page.getByRole('region', { name: 'Merchant records' })
        await expect(card.getByTestId('merchants-organisation-redacted')).toBeVisible()
        await expectNoSidewaysAt(page)
        await shot(page, 'followups-redacted-list-' + vp.width + '-' + theme)
      })
    })
  }
}

// 320 CSS px wide with text at 200% (WCAG 1.4.10 and 1.4.4), both themes: the record's link and the filtered list, no sideways scrolling, axe clean.
for (const theme of reflowThemes) {
  test.describe('Open in Transactions 320 px, 200 % text, ' + theme, () => {
    test('the record link and the filtered Transactions screen reflow', async ({ page }) => {
      await reflowSetUp(page, theme)
      await stubLidl(page)
      await page.goto('/merchants/01HZX3K8M2N4P6Q8R0S2T4V6W8')
      const link = page.getByRole('link', { name: 'Open in Transactions' })
      await link.scrollIntoViewIfNeeded()
      await expect(link).toBeVisible()
      await expectNoSideways(page, 'record 320 200% ' + theme)
      await shotIn(page, 'merchant-view-all-320-200pct-' + theme)
      await page.goto('/transactions?merchant_id=01HZX3K8M2N4P6Q8R0S2T4V6W8')
      await expect(page.getByTestId('merchant-filter')).toContainText('Lidl')
      await expect(page.getByText('LIDL KAUNAS').first()).toBeVisible()
      await expectNoSideways(page, 'transactions 320 200% ' + theme)
      await expectChipOutlines(page, 'merchant chip 320 200% ' + theme)
      await axe(page, 'transactions merchant filter 320 200% ' + theme)
      await page.getByTestId('merchant-filter').evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await shotIn(page, 'transactions-merchant-320-200pct-' + theme)
    })
  })
}

// The merchant filter on the Transactions screen (merchant_id in the address): focus stays in the filter bar when the chip
// or Clear removes it, a malformed id is dropped from the request and the address, a merchant that is gone reads as not
// found (with no retry), and the phone Filters sheet lists the filter. MERCHANT_VIEW_ALL_SHOTS_DIR receives the captures.
const LIDL_ID = '01HZX3K8M2N4P6Q8R0S2T4V6W8'
const reply = (v: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(v) })
// The element the keyboard lands on after a filter is removed: the first filter control (the Account select on a laptop, the Filters button on a phone).
const isFilterStart = (page: Page) => page.evaluate(() => document.activeElement !== null && document.activeElement === document.querySelector('[data-filter-start]'))

test('removing the merchant chip with the keyboard keeps focus in the filter bar (1440 px)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stubLidl(page)
  await page.goto('/transactions?merchant_id=' + LIDL_ID)
  const remove = page.getByRole('button', { name: 'Remove the merchant filter: Lidl' })
  await remove.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/transactions$/)
  await expect(page.getByTestId('merchant-filter')).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY')
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Account')
  expect(await isFilterStart(page)).toBe(true)
})

test('removing the merchant chip with the keyboard moves focus to the Filters button (390 px)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stubLidl(page)
  await page.goto('/transactions?merchant_id=' + LIDL_ID)
  const remove = page.getByRole('button', { name: 'Remove the merchant filter: Lidl' })
  await remove.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/transactions$/)
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY')
  expect(await isFilterStart(page)).toBe(true)
  expect(await page.evaluate(() => document.activeElement?.textContent)).toMatch(/^Filters/)
})

test('desktop Clear with the keyboard keeps focus in the filter bar, and drops the merchant filter with the rest', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stubLidl(page)
  await page.goto('/transactions?merchant_id=' + LIDL_ID + '&direction=out')
  const clear = page.getByRole('button', { name: 'Clear', exact: true })
  await clear.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/transactions$/)
  await expect(page.getByTestId('merchant-filter')).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY')
  expect(await isFilterStart(page)).toBe(true)
})

test('a malformed merchant_id is dropped from the request and the address, with no chip and no error', async ({ page }) => {
  await stubLidl(page)
  const sent: string[] = []
  await page.route(/\/api\/v1\/transactions(\?|$)/, (r) => {
    sent.push(new URL(r.request().url()).search)
    return r.fulfill(reply({ items: [], next_cursor: null }))
  })
  await page.goto('/transactions?merchant_id=m1')
  await expect(page).toHaveURL(/\/transactions$/)
  await expect(page.getByTestId('merchant-filter')).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(sent.length).toBeGreaterThan(0)
  expect(sent.every((q) => !q.includes('merchant_id'))).toBe(true)
})

test('a merchant that is gone reads as not found, with no retry, and its empty state clears the filter', async ({ page }) => {
  await stubLidl(page)
  await page.route('**/api/v1/merchants/' + LIDL_ID, (r) => r.fulfill(reply({ code: 'not_found', message: 'no such merchant', request_id: 'req_e2e' }, 404)))
  await page.route(/\/api\/v1\/transactions(\?|$)/, (r) => r.fulfill(reply({ items: [], next_cursor: null })))
  await page.goto('/transactions?merchant_id=' + LIDL_ID)
  const chip = page.getByTestId('merchant-filter')
  await expect(chip).toContainText('not found')
  await expect(chip.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  await expect(page.getByText('This merchant no longer exists (it may have been merged or deleted).')).toBeVisible()
  await page.getByRole('button', { name: 'Show all transactions' }).click()
  await expect(page).toHaveURL(/\/transactions$/)
  await expect(chip).toHaveCount(0)
})

test('the phone Filters sheet lists the merchant filter, so the count matches what the sheet shows (390 px)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stubLidl(page)
  await page.goto('/transactions?merchant_id=' + LIDL_ID + '&direction=out')
  const filters = page.getByRole('button', { name: /^Filters/ })
  await expect(filters).toContainText('· 2')
  await filters.click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByTestId('sheet-merchant')).toContainText('Merchant: Lidl')
  await sheet.getByRole('button', { name: 'Remove the merchant filter: Lidl' }).click()
  await expect(page).not.toHaveURL(/merchant_id/)
  await expect(sheet.getByTestId('sheet-merchant')).toHaveCount(0)
  await expect(sheet.getByRole('button', { name: 'Show transactions' })).toBeFocused()
})

// The states for review, at 1440x900 and 390x844 in both themes: the chip with its keyboard focus ring, the not-found state,
// and (phone) the Filters sheet with the merchant row. MERCHANT_VIEW_ALL_SHOTS_DIR receives the captures.
for (const theme of ['light', 'dark'] as const) {
  for (const vp of [{ width: 1440, height: 900, scale: 1 }, { width: 390, height: 844, scale: 2 }]) {
    test.describe('merchant filter states ' + vp.width + 'x' + vp.height + ', ' + theme, () => {
      test.use({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.scale })
      test('the chip with focus, the not-found state and the phone sheet', async ({ page }) => {
        await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
        await stubLidl(page)
        await page.goto('/transactions?merchant_id=' + LIDL_ID + '&direction=out')
        const remove = page.getByRole('button', { name: 'Remove the merchant filter: Lidl' })
        await expect(remove).toBeVisible()
        await remove.focus()
        await page.keyboard.press('Shift+Tab')
        await page.keyboard.press('Tab')
        await expect(remove).toBeFocused()
        await expectNoSidewaysAt(page)
        await shotIn(page, 'merchant-filter-focus-' + vp.width + '-' + theme)
        await page.route('**/api/v1/merchants/' + LIDL_ID, (r) => r.fulfill(reply({ code: 'not_found', message: 'no such merchant', request_id: 'req_e2e' }, 404)))
        await page.route(/\/api\/v1\/transactions(\?|$)/, (r) => r.fulfill(reply({ items: [], next_cursor: null })))
        await page.goto('/transactions?merchant_id=' + LIDL_ID + '&direction=out')
        await expect(page.getByTestId('merchant-filter')).toContainText('not found')
        await expect(page.getByText('This merchant no longer exists (it may have been merged or deleted).')).toBeVisible()
        await shotIn(page, 'merchant-filter-not-found-' + vp.width + '-' + theme)
        if (vp.width === 390) {
          await page.goto('/transactions?merchant_id=' + LIDL_ID + '&direction=out')
          await page.route('**/api/v1/merchants/' + LIDL_ID, (r) => r.fulfill(reply(LIDL)))
          await page.route(/\/api\/v1\/transactions(\?|$)/, (r) => r.fulfill(reply({ items: LIDL_TX.map((t) => presented(fullTx(t))), next_cursor: null })))
          await page.goto('/transactions?merchant_id=' + LIDL_ID + '&direction=out')
          await page.getByRole('button', { name: /^Filters/ }).click()
          await expect(page.getByRole('dialog').getByTestId('sheet-merchant')).toContainText('Merchant: Lidl')
          await shotIn(page, 'merchant-filter-sheet-' + vp.width + '-' + theme)
        }
      })
    })
  }
}

// 320 CSS px with 200% text, both themes: the chip keeps a rounded box (not an oval) and the phone sheet lists the filter.
for (const theme of reflowThemes) {
  test.describe('merchant filter 320 px, 200 % text, ' + theme, () => {
    test('the chip and the sheet reflow', async ({ page }) => {
      await reflowSetUp(page, theme)
      await stubLidl(page)
      await page.goto('/transactions?merchant_id=' + LIDL_ID + '&direction=out')
      await expect(page.getByTestId('merchant-filter')).toContainText('Lidl')
      await expectChipOutlines(page, 'merchant chip 320 200% ' + theme)
      await expectNoSideways(page, 'merchant chip 320 200% ' + theme)
      await page.getByTestId('merchant-filter').evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await shotIn(page, 'merchant-filter-320-200pct-' + theme)
      await page.getByRole('button', { name: /^Filters/ }).click()
      await expect(page.getByRole('dialog').getByTestId('sheet-merchant')).toContainText('Merchant: Lidl')
      await expectNoSideways(page, 'merchant sheet 320 200% ' + theme)
      await shotIn(page, 'merchant-filter-sheet-320-200pct-' + theme)
    })
  })
}

// The question that is closing must not arm the press guard over the next one, which comes up in the same spot.
for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`Leave pressed at once after staying is not ignored at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await stub(page)
    await page.goto('/merchants')
    await page.getByRole('link', { name: 'Lidl' }).filter({ visible: true }).first().click()
    await page.getByRole('textbox', { name: 'Add an alias' }).fill('Lidl Kaunas')
    await page.getByRole('button', { name: /^Rename/ }).click()
    await page.getByLabel('Display name').fill('Lidl LT')
    const asked = page.getByRole('alertdialog')
    await page.goBack()
    await asked.getByRole('button', { name: 'Stay' }).click()
    await expect(asked).toHaveCount(0)
    await page.goBack()
    await asked.getByRole('button', { name: 'Leave without saving' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Merchants' })).toBeVisible()
  })

  test(`a merchant added again after a lost answer says that the earlier try may have stored it at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await stub(page)
    let adds = 0
    await page.route('**/api/v1/merchants', (r) => {
      if (r.request().method() !== 'POST') return r.fallback()
      return ++adds === 1 ? r.abort('failed') : r.fulfill(reply({ code: 'merchant_alias_taken', message: 'taken', request_id: 'req_e2e' }, 409))
    })
    await page.goto('/merchants')
    await page.getByRole('button', { name: 'Add merchant' }).first().click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Display name').fill('Iki')
    await dialog.getByRole('button', { name: 'Add merchant' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Not confirmed')
    await dialog.getByRole('button', { name: 'Add merchant' }).click()
    await expect(dialog.getByText('A merchant already has the name or alias Iki, perhaps from your earlier try: check the list.')).toBeVisible()
    await expect(dialog.getByLabel('Display name')).toBeFocused()
    const dir = process.env.ORGANISE_SHOTS_DIR
    if (!dir) return
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await page.waitForTimeout(300)
      await page.screenshot({ path: `${dir}/add-again-${width}-${scheme}.png` })
    }
  })
}

// Renamed between the form's read and the merge: the server refuses, and the form says what became of which merchant.
for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`a merge refused because the absorbed merchant was renamed shows it as it is now, at ${width}px, ${scheme}`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await stubLidl(page)
      let now = MAXIMA
      const sent: unknown[] = []
      await page.route('**/api/v1/merchants*', (r) => r.fulfill(reply({ items: [LIDL, now], next_cursor: null })))
      await page.route('**/api/v1/merchants/' + MAXIMA.id, (r) => r.fulfill(reply(now)))
      await page.route('**/api/v1/merchants/' + LIDL.id + '/merge', (r) => {
        sent.push(r.request().postDataJSON())
        now = { ...MAXIMA, display_name: 'Maxima LT', aliases: [...MAXIMA.aliases, alias('n1', 'Maxima LT')], version: 2 }
        return r.fulfill(reply({ code: 'version_conflict', message: 'changed', field: 'merchant_version', request_id: 'req_e2e', reconciliation: { current_version: 2, current: now } }, 409))
      })
      await page.goto('/merchants/' + LIDL.id)
      await page.getByRole('button', { name: /^Merge/ }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('Merchant to merge into this one').selectOption(MAXIMA.id)
      await dialog.getByRole('checkbox').check()
      await dialog.getByRole('button', { name: 'Merge', exact: true }).click()
      await expect(dialog.getByRole('alert')).toHaveText('Maxima was renamed to Maxima LT. Nothing was merged. Check what the merge does and tick the box again.')
      await expect(dialog.getByLabel('Merchant to merge into this one').locator('option:checked')).toHaveText('Maxima LT')
      await expect(dialog.getByLabel('What the merge does')).toContainText('Maxima LT will be merged into Lidl')
      await expect(dialog.getByRole('checkbox')).not.toBeChecked()
      await expect(dialog.getByRole('button', { name: 'Merge', exact: true })).toBeDisabled()
      expect(sent).toEqual([{ merchant_id: MAXIMA.id, merchant_version: 1 }])
      expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([])
      const dir = process.env.ORGANISE_SHOTS_DIR
      if (dir) await page.screenshot({ path: `${dir}/merge-refused-${width}-${scheme}.png` })
    })
  }
}

// The first merge was stored and its answer lost: the second try says so, and not that somebody else changed the merchant.
test('a merge pressed again after a lost answer says that the earlier try merged', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stubLidl(page)
  let merges = 0
  await page.route('**/api/v1/merchants/' + LIDL.id + '/merge', (r) =>
    ++merges === 1 ? r.abort('failed') : r.fulfill(reply({ code: 'version_conflict', message: 'changed', request_id: 'req_e2e' }, 409)))
  await page.route('**/api/v1/merchants/' + MAXIMA.id, (r) => r.fulfill(reply({ ...MAXIMA, archived: true, merged_into: LIDL.id })))
  await page.goto('/merchants/' + LIDL.id)
  await page.getByRole('button', { name: /^Merge/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Merchant to merge into this one').selectOption(MAXIMA.id)
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('Not confirmed')
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click()
  await expect(page.getByText('Maxima was merged into Lidl and archived, perhaps by your earlier try. This cannot be undone in place.')).toBeVisible()
  await expect(dialog).toBeHidden()
  await expect(page.getByText(/Nothing was changed/)).toHaveCount(0)
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await page.waitForTimeout(300)
    const dir = process.env.ORGANISE_SHOTS_DIR
    if (dir) await page.screenshot({ path: `${dir}/merge-again-390-${scheme}.png` })
  }
})
