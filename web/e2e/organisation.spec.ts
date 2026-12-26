import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'
import { expectFocusRing, expectRingAboveTabBar } from './focus-ring'
import { expectNoSideways, reflowSetUp, reflowThemes } from './reflow'
// The group separator of counts and amounts (U+202F narrow no-break space).
const G = String.fromCharCode(0x202f)

// The organisation screen (O2, redesigned in S9: spec v2 6.9, v1 4.12, ADR-0104) in a real browser against the embedded
// UI, with the API stubbed in the browser: the segmented control with its counts, the category table in tree order, labels
// and buckets, archive with Undo from a row's ⋯ menu, the phone feed, axe in both themes, and no sideways scrolling at 390
// and at 320 px with 200 % text. ORGANISE_SHOTS_DIR, when set, receives the captures.
const now = '2026-11-21T10:00:00Z'
// An administrator holds every Organise grant, so the area's pages row (Categories & labels · Merchants · Matching rules)
// shows above the page as it does for a real administrator.
const FULL_GRANTS = ['commitments:read', 'organisation:read', 'organisation:write', 'merchants:read', 'merchants:write', 'rules:read', 'rules:write']
type Def = { id: string; kind: string; name: string; parent_id: string | null; archived: boolean; archived_at: string | null; version: number; created_at: string; updated_at: string; used_by: number }
// used_by (ADR-0105): the number of assignments, as the list and the read give it.
const def = (kind: string, id: string, name: string, parent: string | null = null, usedBy = 0): Def => ({
  id, kind, name, parent_id: parent, archived: false, archived_at: null, version: 1, created_at: now, updated_at: now, used_by: usedBy,
})

async function stub(page: Page) {
  const body = (json: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(json) })
  const data: Record<string, Def[]> = {
    categories: [
      def('category', 'c1', 'Food', null, 4),
      def('category', 'c2', 'Groceries and everyday household supplies from the neighbourhood shop', 'c1', 1287),
      def('category', 'c3', 'Dining out', 'c1', 36),
      def('category', 'c4', 'Housing'),
      def('category', 'c5', 'Utilities', 'c4', 12),
      { ...def('category', 'c6', 'Old hobbies', null, 2), archived: true, archived_at: now },
    ],
    labels: [def('label', 'l1', 'Tax', null, 9), def('label', 'l2', 'Shared with partner', null, 1), def('label', 'l3', 'Business')],
    buckets: [def('bucket', 'b1', 'Household', null, 3), def('bucket', 'b2', 'Car')],
  }
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(body({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) =>
    r.fulfill(body({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: FULL_GRANTS })))
  await page.route(/\/api\/v1\/(categories|labels|buckets)(\?.*)?$/, (r) => {
    const url = new URL(r.request().url())
    const kind = url.pathname.split('/').pop()!
    const archived = url.searchParams.get('archived')
    return r.fulfill(body({ items: data[kind]!.filter((d) => archived === null || String(d.archived) === archived), next_cursor: null }))
  })
  await page.route(/\/api\/v1\/(categories|labels|buckets)\/[^/]+\/(archive|unarchive)$/, (r) => {
    const parts = new URL(r.request().url()).pathname.split('/')
    const d = data[parts[3]!]!.find((x) => x.id === parts[4])!
    Object.assign(d, { archived: parts[5] === 'archive', archived_at: parts[5] === 'archive' ? now : null, version: d.version + 1 })
    return r.fulfill(body(d))
  })
  await page.route(/\/api\/v1\/buckets\/[^/]+\/members(\?.*)?$/, (r) => r.fulfill(body({ items: [], next_cursor: null })))
}

async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
  expect(results.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')), label + ': axe violations').toEqual([])
}
const shot = async (page: Page, name: string, fullPage = false) => {
  const dir = process.env.ORGANISE_SHOTS_DIR
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png', fullPage })
}
const noSideways = async (page: Page) => {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, 'no horizontal scrolling').toBeLessThanOrEqual(client)
}

for (const theme of ['light', 'dark'] as const) {
  test.describe('1440x900, ' + theme, () => {
    test.use({ viewport: { width: 1440, height: 900 } })
    test('categories in tree order, labels and buckets, with counts; axe clean', async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      await stub(page)
      await page.goto('/organisation')
      await expect(page.getByRole('heading', { level: 1, name: 'Categories, labels and buckets' })).toBeVisible()
      await expect(page.getByText('A bucket holds no money and allocates none.').first()).toBeVisible()
      const show = page.getByRole('group', { name: 'Show' })
      await expect(show.getByRole('button', { name: 'Categories 5' })).toHaveAttribute('aria-pressed', 'true')
      await expect(show.getByRole('button', { name: 'Labels 3' })).toBeVisible()
      const cats = page.getByRole('table', { name: /^Categories/ })
      await expect(cats.getByRole('row')).toHaveCount(6)
      await expect(cats.getByRole('row').nth(1)).toContainText('Food')
      await expect(cats.getByRole('row').nth(2)).toContainText('Under Food')
      await expect(cats.getByRole('row').nth(4)).toContainText('Housing')
      await noSideways(page)
      await axe(page, 'categories ' + theme)
      await shot(page, 'organisation-1440-' + theme)
      await page.getByLabel('Show archived categories').check()
      await expect(cats.getByRole('row').filter({ hasText: 'Old hobbies' })).toContainText('Archived')
      await shot(page, 'organisation-archived-1440-' + theme)
      await show.getByRole('button', { name: 'Labels 3' }).click()
      await expect(page).toHaveURL(/kind=label/)
      await expect(page.getByRole('table', { name: /^Labels/ })).toContainText('Shared with partner')
      await expect(page.getByRole('button', { name: 'Add label' })).toBeVisible()
      await show.getByRole('button', { name: 'Buckets 2' }).click()
      await expect(page.getByRole('table', { name: /^Buckets/ })).toContainText('Household')
      await axe(page, 'buckets ' + theme)
      await page.getByRole('button', { name: 'Actions for Household' }).click()
      await expect(page.getByRole('menuitem', { name: 'Members' })).toBeVisible()
      await shot(page, 'organisation-buckets-menu-1440-' + theme)
    })
  })

  test.describe('390x844, ' + theme, () => {
    test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
    test('a feed per kind, no sideways scrolling; axe clean', async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      await stub(page)
      await page.goto('/organisation')
      const feed = page.getByRole('list', { name: 'categories' })
      await expect(feed).toContainText('Groceries and everyday')
      await noSideways(page)
      await axe(page, 'categories 390 ' + theme)
      await shot(page, 'organisation-390-' + theme)
      await shot(page, 'organisation-390-full-' + theme, true)
      await page.goto('/organisation?kind=label')
      await expect(page.getByRole('list', { name: 'labels' })).toContainText('Tax')
      await noSideways(page)
    })
  })
}

test('at 390 px with 200 % text the notice that takes the focus is above the tab bar, Dismiss and all', async ({ page }) => {
  await reflowSetUp(page, 'light')
  await page.setViewportSize({ width: 390, height: 844 })
  await stub(page)
  await page.goto('/organisation?kind=label')
  await page.getByRole('button', { name: 'Actions for Tax' }).press('Enter')
  await page.getByRole('menuitem', { name: 'Archive' }).press('Enter')
  await expectRingAboveTabBar(page, page.getByTestId('org-notice'), 'organisation-notice')
})

test('archive from the ⋯ menu says what happened, takes focus to the notice, and Undo restores it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page)
  await page.goto('/organisation?kind=label')
  await page.getByRole('button', { name: 'Actions for Tax' }).press('Enter')
  await page.getByRole('menuitem', { name: 'Archive' }).press('Enter')
  const notice = page.getByTestId('org-notice')
  await expect(notice).toContainText('Tax is archived.')
  await expectFocusRing(page, notice, 'organisation-notice')
  await expect(page.getByRole('table', { name: /^Labels/ })).not.toContainText('Tax')
  await expect(page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Labels 2' })).toBeVisible()
  await shot(page, 'organisation-archived-undo-1440-light')
  await notice.getByRole('button', { name: 'Undo' }).click()
  await expect(notice).toContainText('Tax is active again.')
  await expect(page.getByRole('table', { name: /^Labels/ })).toContainText('Tax')
})

// 320 px with 200% text, both themes: every kind, and a row's ⋯ menu open.
for (const theme of reflowThemes) {
  test('at 320 px with 200% text nothing scrolls sideways, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stub(page)
    for (const kind of ['', '?kind=label', '?kind=bucket']) {
      await page.goto('/organisation' + kind)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expect(page.getByRole('list').filter({ has: page.getByRole('button', { name: /^Actions for / }) }).first()).toBeVisible()
      await expectNoSideways(page, 'organisation' + kind)
    }
    await shot(page, 'organisation-320-200pct-' + theme, true)
    await page.goto('/organisation')
    await page.getByRole('button', { name: 'Actions for Food' }).click()
    await expect(page.getByRole('menuitem', { name: 'Rename or move' })).toBeVisible()
    await expectNoSideways(page, 'organisation menu')
  })
}

// used_by (ADR-0105): the "Used by" column from lg, "Used by N" / "Not used" in the phone feed, for every kind.
test('each definition says how many assignments use it, in the table and in the phone feed', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page)
  await page.goto('/organisation')
  const table = page.getByRole('table', { name: /^Categories/ })
  await expect(table.getByRole('columnheader', { name: 'Used by' })).toBeVisible()
  await expect(table.getByRole('row', { name: /^Groceries and everyday/ }).getByTestId('used-by')).toHaveText(`1${G}287`)
  await expect(table.getByRole('row', { name: /^Housing/ }).getByTestId('used-by')).toHaveText('0')
  await page.goto('/organisation?kind=bucket')
  await expect(page.getByRole('table', { name: /^Buckets/ }).getByRole('row', { name: /^Household/ }).getByTestId('used-by')).toHaveText('3')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/organisation?kind=label')
  const feed = page.getByRole('list', { name: 'labels' })
  await expect(feed.locator('li', { hasText: 'Tax' }).getByTestId('used-by')).toHaveText('Used by 9')
  await expect(feed.locator('li', { hasText: 'Business' }).getByTestId('used-by')).toHaveText('Not used')
})

test('without organisation:read nothing is read and no count shows', async ({ page }) => {
  await stub(page)
  let reads = 0
  page.on('request', (r) => {
    if (/\/api\/v1\/(categories|labels|buckets)/.test(r.url())) reads++
  })
  await page.route('**/api/v1/me', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'user', user_id: 'u1', token_id: null, role: 'reader', grants: ['commitments:read'] }) }))
  await page.goto('/organisation')
  await expect(page.getByText(/does not hold organisation:read/)).toBeVisible()
  await expect(page.getByTestId('used-by')).toHaveCount(0)
  expect(reads).toBe(0)
})

// ADR-0116 in the dialog that adds a label: a lost answer says the label may be saved, closing over a running save asks, and
// a refusal that arrives after the dialog is gone is still said.
for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`the Add label dialog keeps the outcome of a save, ${width}x${height} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
      await stub(page)
      let posts = 0
      let refuse!: () => void
      const held = new Promise<void>((r) => (refuse = r))
      await page.route(/\/api\/v1\/labels$/, async (r) => {
        if (r.request().method() !== 'POST') return r.fallback()
        if (++posts === 2) return r.abort('failed')
        await held
        return r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'conflict', message: 'Labels cannot be added right now.' }) })
      })
      const open = async () => {
        await page.goto('/organisation?kind=label')
        await page.getByRole('button', { name: 'Add label' }).first().click()
        await dialog.getByLabel('Name').fill('Fees')
        await dialog.getByRole('button', { name: 'Add label' }).click()
      }
      const dialog = page.getByRole('dialog', { name: 'Add a label' })
      await open()
      await expect(dialog.getByRole('button', { name: 'Saving…' })).toBeVisible()
      // A click outside asks too.
      await page.mouse.click(5, 5)
      const question = page.getByRole('alertdialog', { name: 'Close this form?' })
      await expect(question).toContainText('Your change was sent and may be saved.')
      await expect(question.getByRole('button', { name: 'Keep open' })).toBeFocused()
      await axe(page, 'question over the dialog ' + theme)
      await shot(page, `label-question-${width}-${theme}`)
      await question.getByRole('button', { name: 'Close anyway' }).click()
      await expect(dialog).toBeHidden()
      refuse()
      await expect(page.getByText('The label was not saved').first()).toBeVisible()
      await expect(page.getByText('Labels cannot be added right now.').first()).toBeVisible()
      await noSideways(page)
      await shot(page, `label-refused-${width}-${theme}`)

      await open()
      await expect(dialog.getByText('Not confirmed: there is no connection to the server. It may be saved: check before you try again.')).toBeVisible()
      await noSideways(page)
      await shot(page, `label-lost-${width}-${theme}`)
    })
  }
}

// A second try after a lost answer, when the first one was stored: the dialog says so.
test('a label added or deleted again after a lost answer is not told as a new failure', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stub(page)
  const reply = (status: number, code: string, message: string) => ({ status, contentType: 'application/json', body: JSON.stringify({ code, message, request_id: 'req_e2e' }) })
  let posts = 0
  await page.route(/\/api\/v1\/labels$/, async (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    return ++posts === 1 ? r.abort('failed') : r.fulfill(reply(409, 'duplicate_name', 'A label named Fees already exists.'))
  })
  let deletes = 0
  // Once the second delete has found it gone, the list no longer has it.
  await page.route(/\/api\/v1\/labels\?/, (r) => (deletes < 2 ? r.fallback() : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], next_cursor: null }) })))
  await page.route(/\/api\/v1\/labels\/l1$/, async (r) => {
    if (r.request().method() !== 'DELETE') return r.fallback()
    return ++deletes === 1 ? r.abort('failed') : r.fulfill(reply(404, 'not_found', 'no such resource'))
  })
  const shots = async (name: string) => {
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await page.waitForTimeout(300)
      await shot(page, `${name}-390-${scheme}`)
    }
  }
  await page.goto('/organisation?kind=label')
  await page.getByRole('button', { name: 'Add label' }).first().click()
  const add = page.getByRole('dialog', { name: 'Add a label' })
  await add.getByLabel('Name').fill('Fees')
  await add.getByRole('button', { name: 'Add label' }).click()
  await expect(add.getByRole('alert')).toContainText('It may be saved')
  await add.getByRole('button', { name: 'Add label' }).click()
  await expect(add.getByText('A label named Fees already exists, perhaps from your earlier try: check the list.')).toBeVisible()
  await expect(add.getByLabel('Name')).toBeFocused()
  await noSideways(page)
  await shots('label-again')

  await page.goto('/organisation?kind=label')
  await page.getByRole('button', { name: 'Actions for Tax' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const del = page.getByRole('dialog', { name: 'Delete Tax' })
  await del.getByRole('button', { name: 'Delete Tax' }).click()
  await expect(del.getByRole('alert')).toContainText('It may be saved')
  await del.getByRole('button', { name: 'Delete Tax' }).click()
  await expect(page.getByTestId('org-notice')).toContainText('Tax was deleted, perhaps by your earlier try.')
  await expect(del).toBeHidden()
  await shots('delete-again')
})
