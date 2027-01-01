import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { reflowSetUp, reflowThemes } from './reflow'
import { checkScreens } from './settings-screens'

// A commitment edited, or about to be ended or deleted, while somebody else changes it, against the embedded UI with the
// API stubbed in the browser: the write is refused, what changed is listed, and nothing is overwritten unseen.
// COMMITMENT_CONFLICT_SHOTS_DIR, when set, receives screenshots for reviewers.
const now = '2026-11-21T10:00:00Z'
const rent = {
  id: 'c-rent', name: 'Rent', kind: 'service', amount: { amount: '800.00', currency: 'EUR' },
  schedule: { version: 1, frequency: 'monthly', interval: 1, day: 2 }, start_date: '2026-01-01', end_date: null as string | null, priority: 'essential',
  notes: null as string | null, match_tolerance: null as { amount: string; currency: string } | null, leeway: null, version: 1, created_at: now, updated_at: now,
}

async function stub(page: Page, over: object = {}) {
  const s = { held: { ...rent, ...over }, writes: [] as unknown[], /** The next answer to an edit is lost. */ losing: undefined as 'stored' | 'dropped' | undefined }
  const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
  const stale = () => json(409, { code: 'version_conflict', message: 'stale', request_id: 'r', reconciliation: { current_version: s.held.version } })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(json(200, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(json(200, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['commitments:read', 'commitments:write'], username: 'alice', display_name: null, reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-21' } })))
  await page.route('**/api/v1/commitments/c-rent/occurrences*', (r) => r.fulfill(json(200, { items: [], next_cursor: null, last_paid: null })))
  await page.route('**/api/v1/commitments/c-rent', (r) => {
    const req = r.request()
    if (req.method() === 'GET') return r.fulfill(json(200, s.held))
    if (req.method() === 'DELETE') {
      s.writes.push(req.headers()['if-match'])
      return r.fulfill(req.headers()['if-match'] === '"' + s.held.version + '"' ? { status: 204 } : stale())
    }
    const { version, ...body } = req.postDataJSON() as { version: number }
    s.writes.push(req.postDataJSON())
    if (version !== s.held.version) return r.fulfill(stale())
    const how = s.losing
    s.losing = undefined
    if (how === 'dropped') return r.abort()
    s.held = { ...s.held, ...body, version: version + 1 }
    return how ? r.abort() : r.fulfill(json(200, s.held))
  })
  // As the server: a preview for a version that has moved on is refused; here a change touches no due date.
  await page.route('**/api/v1/commitments/c-rent/preview', (r) => {
    if ((r.request().postDataJSON() as { version: number }).version !== s.held.version) return r.fulfill(stale())
    return r.fulfill(json(200, { effective_from: '', next_after_generated: null, occurrences: [] }))
  })
  /** Somebody else's change, which the open page has not loaded. */
  const change = (over: Partial<typeof rent>) => (s.held = { ...s.held, ...over, version: s.held.version + 1 })
  await page.goto('/commitments/c-rent')
  await expect(page.getByLabel('Name')).toBeEnabled()
  return Object.assign(s, { change })
}

const note = (page: Page) => page.getByRole('region', { name: 'Changed elsewhere' })
// A dialog taller than a small screen scrolls: the captures and checks look at what changed, not at its opening text.
const shown = async (page: Page) => {
  await expect(note(page)).toBeVisible()
  await note(page).evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
}

/** Signed in, and the commitment's own request fails. */
async function stubFailed(page: Page) {
  const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(json(200, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) => r.fulfill(json(200, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['commitments:read', 'connections:read'], username: 'alice', display_name: null, reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-21' } })))
  // The top bar's freshness pill makes it as wide as a real one, which is what squeezed the heading.
  await page.route('**/api/v1/bank-connections*', (r) => r.fulfill(json(200, { items: [], next_cursor: null })))
  await page.route('**/api/v1/commitments/c-rent/occurrences*', (r) => r.fulfill(json(200, { items: [], next_cursor: null, last_paid: null })))
  await page.route('**/api/v1/commitments/c-rent', (r) => r.fulfill(json(500, { code: 'internal', message: 'The server could not answer.', request_id: 'req-e2e' })))
}

/** The person changes the amount, somebody else changes its currency and the notes, and the person saves. */
async function editConflict(page: Page) {
  const s = await stub(page)
  await page.getByLabel('Amount per due date').fill('810.50')
  s.change({ amount: { amount: '900.00', currency: 'USD' }, notes: 'New lease from January' })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(note(page)).toBeVisible()
  return s
}

/** The person picks an end date while somebody else sets another one. */
async function endConflict(page: Page) {
  const s = await stub(page)
  await page.getByRole('button', { name: 'End commitment' }).click()
  const dialog = page.getByRole('dialog', { name: 'End Rent' })
  await dialog.getByLabel('End date', { exact: true }).fill('2099-01-31')
  s.change({ end_date: '2099-06-30' })
  await dialog.getByRole('button', { name: 'End commitment' }).click()
  await shown(page)
  return s
}

/** The person ends the commitment, somebody else sets another end date, and the person presses Undo. */
async function undoConflict(page: Page) {
  const s = await stub(page)
  await page.getByRole('button', { name: 'End commitment' }).click()
  const dialog = page.getByRole('dialog', { name: 'End Rent' })
  await dialog.getByLabel('End date', { exact: true }).fill('2099-01-31')
  await dialog.getByRole('button', { name: 'End commitment' }).click()
  await expect(dialog).toBeHidden()
  s.change({ end_date: '2099-06-30' })
  await page.getByRole('button', { name: /^Undo/ }).click()
  await shown(page)
  return s
}

/** Somebody else changes the amount under the open delete question. */
async function deleteConflict(page: Page) {
  const s = await stub(page)
  await page.getByRole('button', { name: 'Delete commitment' }).click()
  s.change({ amount: { amount: '950.00', currency: 'EUR' } })
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete commitment' }).click()
  await shown(page)
  return s
}

/** The person changes the currency of a commitment that has a match tolerance. */
async function currencyChange(page: Page) {
  const s = await stub(page, { match_tolerance: { amount: '1.00', currency: 'EUR' } })
  await page.getByLabel('Currency').fill('SEK')
  await page.getByTestId('tolerance-removed').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await expect(page.getByTestId('tolerance-removed')).toHaveText('Match tolerance 1.00 EUR was removed because the currency changed. Enter one in SEK if you need it.')
  return s
}

test('the edit page lists a change made elsewhere and saves only what the person chooses', async ({ page }) => {
  const s = await editConflict(page)
  await expect(note(page)).toBeInViewport()
  await expect(note(page)).toContainText('Amount. Now 900.00 USD (was 800.00 EUR). You had: 810.50 EUR.')
  await expect(note(page)).toContainText('Notes. Now New lease from January (was empty).')
  await expect(page.getByLabel('Amount per due date')).toHaveValue('900.00')
  await expect(page.getByLabel('Currency')).toHaveValue('USD')
  await note(page).getByRole('button', { name: 'Use mine for Amount' }).click()
  await expect(page.getByLabel('Amount per due date')).toHaveValue('810.50')
  await expect(page.getByLabel('Currency')).toHaveValue('EUR')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(note(page)).toBeHidden()
  expect(s.writes).toEqual([{ amount: { amount: '810.50', currency: 'EUR' }, version: 1 }, { amount: { amount: '810.50', currency: 'EUR' }, version: 2 }])
})

/** A tolerance waits beside the newer one, and a half-typed currency is in the field when the next save is refused. */
async function halfCode(page: Page) {
  const s = await stub(page)
  await page.getByLabel('Match tolerance (optional)').fill('0.50')
  s.change({ match_tolerance: { amount: '5.00', currency: 'EUR' } })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(note(page)).toBeVisible()
  await page.getByLabel('Name').fill('Flat')
  s.change({ notes: 'New lease from January' })
  // The save is held back until the code is half typed.
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  await page.route('**/api/v1/commitments/c-rent', async (r) => {
    if (r.request().method() === 'PATCH') await held
    await r.fallback()
  })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.getByLabel('Currency').fill('SE')
  release()
  await expect(page.getByText('The currency went back to EUR: “SE” was not a currency code of three capital letters.')).toBeVisible()
  return s
}

test('a waiting value can be given up, and a half-typed currency that was put back is named', async ({ page }) => {
  const s = await halfCode(page)
  await expect(page.getByLabel('Currency')).toHaveValue('EUR')
  await expect(note(page)).toContainText('You had: 0.50 EUR.')
  await note(page).getByRole('button', { name: 'Keep the newer value for Match tolerance' }).click()
  await expect(note(page)).not.toContainText('You had')
  await expect(page.getByLabel('Match tolerance (optional)')).toBeFocused()
  await expect(page.getByLabel('Match tolerance (optional)')).toBeInViewport()
  await expect(page.getByLabel('Match tolerance (optional)')).toHaveValue('5.00')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(note(page)).toBeHidden()
  expect(s.held).toMatchObject({ name: 'Flat', match_tolerance: { amount: '5.00', currency: 'EUR' } })
})

test('End does not overwrite an end date set elsewhere, and Delete asks again', async ({ page }) => {
  const s = await endConflict(page)
  await expect(note(page)).toContainText('End date. Now 2099-06-30 (was empty). You had: 2099-01-31.')
  await expect(page.getByRole('dialog').getByLabel('End date', { exact: true })).toHaveValue('2099-06-30')
  expect(s.held.end_date).toBe('2099-06-30')
  await page.keyboard.press('Escape')

  const d = await deleteConflict(page)
  expect(d.writes).toEqual(['"1"'])
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete commitment' }).click()
  await expect.poll(() => d.writes).toEqual(['"1"', '"2"'])
})

test('Undo does not put the earlier end date back over one set elsewhere until the person says so', async ({ page }) => {
  const s = await undoConflict(page)
  await expect(note(page)).toContainText('End date. Now 2099-06-30 (was 2099-01-31). You had: empty.')
  await expect(page.getByRole('button', { name: /^Undo/ })).toBeDisabled()
  expect(s.held.end_date).toBe('2099-06-30')
  await note(page).getByRole('button', { name: 'Use mine for End date' }).click()
  await page.getByRole('button', { name: /^Undo/ }).click()
  await expect(page.getByText('End date restored.')).toBeVisible()
  expect(s.held.end_date).toBeNull()
})

/** The person saves, the server stores it, and the answer never arrives. */
async function lostAnswer(page: Page, how: 'stored' | 'dropped') {
  const s = await stub(page)
  await page.getByLabel('Amount per due date').fill('810.5')
  s.losing = how
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('alert')).toContainText('It may be saved: check before you try again.')
  return s
}
async function storedBefore(page: Page) {
  const s = await lostAnswer(page, 'stored')
  // The server writes the amount in its own way, and somebody else changes the notes.
  s.held = { ...s.held, amount: { amount: '810.50', currency: 'EUR' } }
  s.change({ notes: 'New lease from January' })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.locator('[data-stored-note]')).toBeVisible()
  return s
}

test('an edit whose answer was lost is not called a change made elsewhere, and what else changed is listed', async ({ page }) => {
  const s = await storedBefore(page)
  await expect(page.locator('[data-stored-note]')).toContainText('Your earlier save was stored. Something else was changed elsewhere: see below.')
  await expect(note(page).getByRole('listitem')).toHaveCount(1)
  await expect(note(page)).toContainText('Notes. Now New lease from January (was empty).')
  await expect(page.locator('main')).not.toContainText(/Not saved|Not confirmed/)
  await expect(page.getByLabel('Amount per due date')).toHaveValue('810.50')
  expect(s.writes).toEqual([1, 2].map(() => ({ amount: { amount: '810.5', currency: 'EUR' }, version: 1 })))
})

test('after a lost answer another amount is still refused and listed', async ({ page }) => {
  const s = await lostAnswer(page, 'dropped')
  s.change({ amount: { amount: '900.00', currency: 'EUR' } })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(note(page)).toContainText('Amount. Now 900.00 EUR (was 800.00 EUR). You had: 810.5 EUR.')
  await expect(page.locator('[data-stored-note]')).toHaveCount(0)
})

test('an End whose answer was lost is finished by pressing it again', async ({ page }) => {
  const s = await stub(page)
  await page.getByRole('button', { name: 'End commitment' }).click()
  const dialog = page.getByRole('dialog', { name: 'End Rent' })
  await dialog.getByLabel('End date', { exact: true }).fill('2099-01-31')
  s.losing = 'stored'
  await dialog.getByRole('button', { name: 'End commitment' }).click()
  await expect(dialog.getByRole('alert')).toContainText('It may be saved')
  await dialog.getByRole('button', { name: 'End commitment' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.locator('main')).toContainText('Rent now ends on')
})

checkScreens(
  [
    { name: 'commitment-conflict', open: editConflict },
    { name: 'commitment-earlier-save-stored', open: storedBefore },
    { name: 'commitment-tolerance-removed', open: currencyChange },
    { name: 'commitment-half-code', open: halfCode },
    { name: 'commitment-end-conflict', open: endConflict, over: 'dialog' },
    { name: 'commitment-undo-conflict', open: undoConflict },
    { name: 'commitment-delete-conflict', open: deleteConflict, over: 'alertdialog' },
  ],
  'COMMITMENT_CONFLICT_SHOTS_DIR',
)

// The words of the shared failed panel stay whole and clear of the floated top bar (page-state.spec.ts has the panel).
for (const theme of reflowThemes) {
  test('a commitment that cannot be loaded, at 1440 px and 200 % text: no word of the heading is broken, ' + theme, async ({ page }) => {
    await reflowSetUp(page, theme)
    await stubFailed(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/commitments/c-rent')
    const label = 'commitment not loaded, 1440 px, 200% text, ' + theme
    const title = page.getByText('Could not load this commitment')
    await expect(title, label).toBeVisible({ timeout: 15_000 })
    const shots = process.env.COMMITMENT_CONFLICT_SHOTS_DIR
    if (shots) await page.screenshot({ path: shots + '/not-loaded-1440x900-200-' + theme + '.png', animations: 'disabled' })
    const found = await title.evaluate((el) => {
      const text = el.firstChild!
      // A word drawn on one line has one box.
      const broken = [...(text.textContent ?? '').matchAll(/\S+/g)]
        .filter((m) => {
          const range = document.createRange()
          range.setStart(text, m.index)
          range.setEnd(text, m.index + m[0].length)
          return range.getClientRects().length > 1
        })
        .map((m) => m[0])
      const bar = document.querySelector('[data-shell-topbar]')!.getBoundingClientRect()
      const t = el.getBoundingClientRect()
      return { broken, overBar: t.right > bar.left && t.left < bar.right && t.bottom > bar.top && t.top < bar.bottom }
    })
    expect(found.broken, label + ': words broken across lines').toEqual([])
    expect(found.overBar, label + ': the heading lies over the top bar').toBe(false)
    await expect(page.getByRole('button', { name: 'Try again' }), label).toBeInViewport()
  })
}
