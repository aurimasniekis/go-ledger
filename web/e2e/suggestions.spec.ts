import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'
import { expectChipOutlines } from './reflow'

// The suggestions and alerts review (L7) in a real browser against the embedded UI, with the API stubbed in the browser
// (as merchants.spec.ts does): no model, bank or network service is involved. Nothing here needs its own server or port:
// the stub holds the state, so the shared main server on 18080 only serves the UI bundle.
const now = '2026-11-21T10:00:00Z'
const json = (b: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(b) })
const def = (id: string, name: string, kind: string) => ({ id, kind, name, parent_id: null, archived: false, archived_at: null, version: 1, created_at: now, updated_at: now })
const sug = (id: string, over: Record<string, unknown> = {}) => ({
  id, task: 'categorisation', object_type: 'commitment', object_id: 'c1', state: 'pending',
  suggested_by: { provider: 'testprov', model: 'test-model', label: 'Test provider' }, provenance: 'suggested by testprov/test-model',
  response_id: null, decision: { choice: 'cat1', choices: [], confidence: 'medium' }, auto_apply: false, reversal: null,
  created_at: now, decided_at: null, version: 1, ...over,
})

async function stub(page: Page, n = 2) {
  const sugs = [sug('s1'), sug('s2', { object_id: 'c2', decision: { choice: 'cat2', choices: [], confidence: '0.85' }, auto_apply_floor: '0.90', auto_apply_blocked: true }), sug('s3', { object_id: 'c3' }), sug('s4', { object_id: 'c4' })].slice(0, n)
  const alerts = [{ id: 'a1', kind: 'consent_expiring', object_type: 'bank_connection', object_id: 'bc1', facts: { days_left: '5' }, message: 'The consent for this bank connection ends in 5 days.', model_text: null, state: 'open', created_at: now, closed_at: null, version: 1 }]
  const posts: string[] = []
  const conflict = new Set<string>()
  // The alerts' "Raised" time is relative to this clock, as it would be a moment after the stub's data was made.
  await page.clock.setFixedTime(new Date(now))
  await page.route('**/api/v1/auth/session', (r) =>
    r.fulfill(json({ user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } })))
  await page.route('**/api/v1/me', (r) =>
    r.fulfill(json({ kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: ['commitments:read', 'decisions:read', 'decisions:write', 'organisation:read', 'organisation:write'] })))
  await page.route('**/api/v1/categories*', (r) => r.fulfill(json({ items: [def('cat1', 'Groceries', 'category'), def('cat2', 'Home', 'category')], next_cursor: null })))
  await page.route('**/api/v1/labels*', (r) => r.fulfill(json({ items: [], next_cursor: null })))
  await page.route('**/api/v1/commitments/*', (r) => r.fulfill(json({ id: 'c1', name: 'Weekly shop' })))
  await page.route('**/api/v1/suggestions?*', (r) => {
    const st = new URL(r.request().url()).searchParams.getAll('state')
    return r.fulfill(json({ items: sugs.filter((s) => st.includes(s.state as string)), next_cursor: null }))
  })
  await page.route('**/api/v1/suggestions/*/*', (r) => {
    const [, id = '', action = ''] = new URL(r.request().url()).pathname.match(/suggestions\/([^/]+)\/([^/]+)$/)!
    posts.push(id + ':' + action)
    const s = sugs.find((x) => x.id === id)!
    if (conflict.has(id)) {
      s.state = 'accepted'
      conflict.delete(id)
      return r.fulfill(json({ code: 'suggestion_not_pending', message: 'already decided', request_id: 'req_e2e' }, 409))
    }
    s.state = action === 'accept' ? 'accepted' : 'rejected'
    s.version = 2
    return r.fulfill(json(s))
  })
  await page.route('**/api/v1/alerts?*', (r) => {
    const st = new URL(r.request().url()).searchParams.getAll('state')
    return r.fulfill(json({ items: alerts.filter((a) => st.includes(a.state)), next_cursor: null }))
  })
  await page.route('**/api/v1/alerts/*/dismiss', (r) => {
    alerts[0]!.state = 'dismissed'
    posts.push('a1:dismiss')
    return r.fulfill(json(alerts[0]))
  })
  return { posts, conflict }
}

async function noOverflow(page: Page) {
  const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, view: document.documentElement.clientWidth }))
  expect(w.doc, 'no sideways scrolling').toBeLessThanOrEqual(w.view)
}

test('review: provenance is visible, accept and reject by keyboard-reachable buttons, alerts dismiss', async ({ page }) => {
  const { posts } = await stub(page)
  await page.goto('/suggestions')
  await expect(page.getByRole('heading', { level: 1, name: 'Suggestions' })).toBeVisible()
  // Review holds both pages (spec v2 1.1): the rail item is current and the Review pages row marks this one.
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Review' })).toHaveAttribute('aria-current', 'page')
  const reviewPages = page.getByRole('navigation', { name: 'Review pages' })
  await expect(reviewPages.getByRole('link', { name: 'Suggestions', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(reviewPages.getByRole('link', { name: 'Alerts', exact: true })).not.toHaveAttribute('aria-current', 'page')
  const first = page.getByRole('article').first()
  await expect(first).toContainText('suggested by testprov/test-model')
  await expect(first).toContainText('Groceries')
  await expect(first.getByTestId('floor-note')).toHaveCount(0)
  await expect(page.getByRole('article').nth(1).getByTestId('floor-note')).toContainText('below the auto-apply floor 0.90')
  await first.getByRole('button', { name: 'Accept' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Accepted: category Groceries' })).toBeVisible()
  // The decided card keeps its place (ADR-0101, point 12).
  await expect(page.getByRole('article')).toHaveCount(2)
  await expect(first.getByRole('button')).toHaveCount(0)
  await page.getByRole('article').nth(1).getByRole('button', { name: 'Reject' }).click()
  await expect(page.getByText(/Rejected: nothing was assigned/)).toBeVisible()
  await expect(page.getByText(/Nothing left to review/)).toBeVisible()
  await page.getByRole('button', { name: 'Decided' }).click()
  await expect(page.getByRole('article')).toHaveCount(2)
  // Alerts are the third Review segment, a tab of the same route (spec v2 6.5, 6.8).
  await reviewPages.getByRole('link', { name: 'Alerts', exact: true }).click()
  await expect(page).toHaveURL(/\/alerts$/)
  await expect(reviewPages.getByRole('link', { name: 'Alerts', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', { name: 'Open', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('article')).toContainText('ends in 5 days')
  await page.getByRole('button', { name: 'Dismiss', exact: true }).last().click()
  await expect(page.getByText(/Dismissed: "Bank consent expiring"/)).toBeVisible()
  expect(posts).toEqual(['s1:accept', 's2:reject', 'a1:dismiss'])
})

test('a refused accept is explained on its card, which keeps its place and the focus', async ({ page }) => {
  const { conflict } = await stub(page)
  conflict.add('s1')
  await page.goto('/suggestions')
  await page.getByRole('article').first().getByRole('button', { name: 'Accept' }).click()
  const note = page.getByRole('alert').filter({ hasText: 'already decided' })
  await expect(note).toBeVisible()
  await expect(page.getByRole('article').first()).toContainText('No longer waiting')
  await expect(page.getByRole('article')).toHaveCount(2)
  await expect(note).toBeFocused()
})

test('Give my own moves focus into the form and Cancel returns it', async ({ page }) => {
  await stub(page)
  await page.goto('/suggestions')
  await page.getByRole('button', { name: 'Give my own…' }).first().click()
  await expect(page.getByLabel('Your category')).toBeFocused()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('button', { name: 'Give my own…' }).first()).toBeFocused()
})

for (const s of [
  { name: '320 CSS px wide', width: 320, height: 640 },
  { name: '390 CSS px wide', width: 390, height: 844 },
]) {
  test.describe('suggestions at ' + s.name, () => {
    test.use({ viewport: { width: s.width, height: s.height } })
    for (const theme of ['light', 'dark'] as const) {
      test('the chips keep their outline at 200% text (' + theme + ')', async ({ page }) => {
        await stub(page)
        await page.emulateMedia({ colorScheme: theme })
        await page.goto('/suggestions')
        await expect(page.getByRole('article')).toHaveCount(2)
        await page.addStyleTag({ content: 'html { font-size: 200% }' })
        await expectChipOutlines(page, 'suggestions at ' + s.name + ', 200% text, ' + theme)
        if (process.env.MATCHES_SHOTS_DIR) await page.screenshot({ path: process.env.MATCHES_SHOTS_DIR + '/suggestions-200-' + s.name + '-' + theme + '.png', fullPage: true })
      })
    }
    test('the list, the correct form and the alerts reflow without sideways scrolling', async ({ page }) => {
      await stub(page)
      await page.goto('/suggestions')
      await expect(page.getByRole('article')).toHaveCount(2)
      await noOverflow(page)
      await expectChipOutlines(page, 'suggestions at ' + s.name)
      await page.getByRole('button', { name: 'Give my own…' }).first().click()
      await expect(page.getByLabel('Your category')).toBeVisible()
      await noOverflow(page)
      await page.getByRole('navigation', { name: 'Review pages' }).getByRole('link', { name: 'Alerts', exact: true }).click()
      await expect(page.getByRole('article')).toHaveCount(1)
      await noOverflow(page)
      for (const b of await page.getByRole('button').all()) {
        const box = await b.boundingBox()
        if (!box) continue
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(s.width)
      }
    })
  })
}

// Captures for the side-by-side (MATCHES_SHOTS_DIR) and axe on both tabs, both themes, desktop and phone (spec v2 6.8, S6).
for (const v of [
  { name: '1440', viewport: { width: 1440, height: 900 } },
  { name: '390', viewport: { width: 390, height: 844 } },
]) {
  test.describe('suggestions and alerts at ' + v.name, () => {
    test.use({ viewport: v.viewport, deviceScaleFactor: v.name === '390' ? 2 : 1 })
    for (const theme of ['light', 'dark'] as const) {
      test('both tabs are axe-clean and show provenance and the chips (' + theme + ')', async ({ page }) => {
        await stub(page)
        await page.emulateMedia({ colorScheme: theme })
        await page.goto('/suggestions')
        await expect(page.getByRole('article')).toHaveCount(2)
        await expect(page.getByRole('article').first()).toContainText('Review: Groceries?')
        await expect(page.getByRole('article').first().getByTestId('provenance')).toContainText('Model output')
        const dir = process.env.MATCHES_SHOTS_DIR
        const axe = async (label: string) => {
          const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
          expect(r.violations.map((x) => x.id + ': ' + x.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')), label).toEqual([])
        }
        await axe('suggestions ' + theme)
        if (dir) await page.waitForTimeout(300)
        if (dir) await page.screenshot({ path: dir + '/suggestions-' + v.name + '-' + theme + '.png' })
        await page.goto('/suggestions?tab=alerts')
        await expect(page.getByRole('article')).toContainText('ends in 5 days')
        await axe('alerts ' + theme)
        if (dir) await page.waitForTimeout(300)
        if (dir) await page.screenshot({ path: dir + '/alerts-' + v.name + '-' + theme + '.png' })
        await noOverflow(page)
      })
    }
  })
}

// A decided suggestion keeps its place, as a payment match does (ADR-0101, point 12): the second press of a double press,
// by mouse, touch or key, never decides or opens anything on another card. Accept, Reject and an own answer are final.
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe('a double press on suggestions at ' + size.width + 'x' + size.height, () => {
    test.use({ viewport: size, hasTouch: true })
    const card = (page: Page, i: number) => page.getByRole('list', { name: 'Suggestions to review' }).getByRole('listitem').nth(i).getByRole('article')
    const tops = (page: Page) => page.getByRole('list', { name: 'Suggestions to review' }).getByRole('listitem').evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().top + window.scrollY)))
    const spot = async (button: ReturnType<Page['locator']>) => {
      await button.evaluate((e) => e.scrollIntoView({ block: 'center' }))
      const b = (await button.boundingBox())!
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    }
    /** The pressed card and the one above stay; what follows may only move down, by what the answer takes. */
    const stayed = (after: number[], before: number[]) => {
      expect(after.slice(0, 2)).toEqual(before.slice(0, 2))
      after.forEach((t, i) => expect(t).toBeGreaterThanOrEqual(before[i]!))
    }
    // The second suggestion, by what it says (the first has been decided by then).
    const second = (page: Page) => page.getByRole('article').filter({ hasText: 'confidence: 0.85' })
    async function open(page: Page) {
      const fake = await stub(page, 4)
      await page.goto('/suggestions')
      await expect(page.getByRole('article')).toHaveCount(4)
      await expect(card(page, 3).getByRole('button', { name: 'Give my own…' })).toBeEnabled()
      // The first decision of a visit, so that whatever it adds to the page is already there.
      await card(page, 0).getByRole('button', { name: 'Accept' }).click()
      await expect(page.getByText(/Accepted: category/)).toBeVisible()
      return fake
    }
    for (const name of ['Accept', 'Reject']) {
      for (const how of ['double click', 'slow second click', 'double tap'] as const) {
        test(how + ' on "' + name + '" decides one suggestion', async ({ page }) => {
          const { posts } = await open(page)
          const at = await spot(second(page).getByRole('button', { name }))
          const before = await tops(page)
          if (how === 'double tap') {
            await page.touchscreen.tap(at.x, at.y)
            await page.waitForTimeout(400)
            await page.touchscreen.tap(at.x, at.y)
          } else {
            await page.mouse.click(at.x, at.y)
            await page.waitForTimeout(how === 'double click' ? 80 : 1500)
            await page.mouse.click(at.x, at.y, { clickCount: how === 'double click' ? 2 : 1 })
          }
          await page.waitForTimeout(500)
          expect(posts).toEqual(['s1:accept', 's2:' + name.toLowerCase()])
          stayed(await tops(page), before)
          await expect(second(page)).toContainText(name + 'ed:')
          await expect(second(page).getByRole('button')).toHaveCount(0)
          // What was decided has the focus and is a live region, so it is read out.
          await expect(second(page).getByRole('status').filter({ hasText: name + 'ed:' })).toBeVisible()
          expect(await second(page).evaluate((e) => e.contains(document.activeElement)), 'focus stays in the card').toBe(true)
        })
      }
      test('Enter twice on "' + name + '" decides one suggestion', async ({ page }) => {
        const { posts } = await open(page)
        await second(page).getByRole('button', { name }).focus()
        await page.keyboard.press('Enter')
        await expect(second(page).getByRole('status').filter({ hasText: name + 'ed:' })).toBeFocused()
        await page.waitForTimeout(700)
        await page.keyboard.press('Enter')
        await page.waitForTimeout(300)
        expect(posts).toEqual(['s1:accept', 's2:' + name.toLowerCase()])
      })
    }
    test('a second press on "Cancel" or "Save my answer" opens and decides nothing on the next card', async ({ page }) => {
      const { posts } = await open(page)
      for (const name of ['Cancel', 'Save my answer']) {
        await second(page).getByRole('button', { name: 'Give my own…' }).click()
        const at = await spot(second(page).getByRole('button', { name }))
        const before = await tops(page)
        await page.mouse.click(at.x, at.y)
        await page.waitForTimeout(700)
        await page.mouse.click(at.x, at.y)
        await page.waitForTimeout(300)
        await expect(page.getByRole('list', { name: 'Suggestions to review' }).locator('form')).toHaveCount(0)
        stayed(await tops(page), before)
      }
      expect(posts).toEqual(['s1:accept', 's2:correct'])
    })
    // Every decision reads the names again, so the note above the list changes as the result takes the focus.
    test('suggestions decided while the names cannot be read stay in place', async ({ page }) => {
      // The page tries a failed list again for some seconds before it says so.
      test.slow()
      const { posts } = await stub(page, 4)
      for (const names of ['categories', 'labels']) await page.route('**/api/v1/' + names + '*', (r) => r.fulfill(json({ error: { code: 'internal', message: 'It failed.' } }, 500)))
      await page.goto('/suggestions')
      const note = page.getByText('Category and label names could not be read')
      for (const [i, name] of ['Accept', 'Reject', 'Accept', 'Reject'].entries()) {
        await expect(note).toBeVisible({ timeout: 15_000 })
        const at = await spot(card(page, i).getByRole('button', { name }))
        const place = () => card(page, i).evaluate((e) => Math.round(e.getBoundingClientRect().top))
        const before = await place()
        await page.mouse.click(at.x, at.y)
        await expect(card(page, i)).toContainText(name + 'ed:')
        await page.waitForTimeout(100)
        expect(Math.abs((await place()) - before), 'while they are read again').toBeLessThanOrEqual(1)
        await expect(note).toBeVisible({ timeout: 15_000 })
        await page.waitForTimeout(100)
        expect(Math.abs((await place()) - before), 'afterwards').toBeLessThanOrEqual(1)
        await page.mouse.click(at.x, at.y)
      }
      expect(posts).toEqual(['s1:accept', 's2:reject', 's3:accept', 's4:reject'])
    })
    test('a refused accept keeps its place too, and says why on the card', async ({ page }) => {
      const { posts, conflict } = await open(page)
      conflict.add('s2')
      const at = await spot(second(page).getByRole('button', { name: 'Accept' }))
      const before = await tops(page)
      await page.mouse.click(at.x, at.y)
      const note = second(page).getByRole('alert').filter({ hasText: 'already decided' })
      await expect(note).toBeFocused()
      await page.waitForTimeout(700)
      await page.mouse.click(at.x, at.y)
      await page.waitForTimeout(300)
      expect(posts).toEqual(['s1:accept', 's2:accept'])
      stayed(await tops(page), before)
      await expect(second(page).getByRole('button')).toHaveCount(0)
    })
  })
}

// A dismissed alert keeps its place with its result: the next one does not move up under a second press (ADR-0101, point 12).
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe('a double press on alerts at ' + size.width + 'x' + size.height, () => {
    test.use({ viewport: size, hasTouch: true })
    for (const how of ['double click', 'slow second click', 'double tap', 'Enter twice'] as const) {
      test(how + ' on "Dismiss" dismisses one alert', async ({ page }) => {
        await stub(page)
        const alerts = ['a1', 'a2', 'a3', 'a4'].map((id) => ({ id, kind: 'consent_expiring', object_type: 'bank_connection', object_id: 'bc1', facts: { days_left: '5' }, message: 'The consent of alert ' + id + ' ends in 5 days.', model_text: null, state: 'open', created_at: now, closed_at: null as string | null, version: 1 }))
        const posts: string[] = []
        await page.route('**/api/v1/alerts?*', (r) => r.fulfill(json({ items: alerts.filter((a) => a.state === 'open'), next_cursor: null })))
        await page.route('**/api/v1/alerts/*/dismiss', (r) => {
          const id = new URL(r.request().url()).pathname.split('/').at(-2)!
          posts.push(id)
          const a = alerts.find((x) => x.id === id)!
          Object.assign(a, { state: 'dismissed', closed_at: now, version: 2 })
          return r.fulfill(json(a))
        })
        await page.goto('/suggestions?tab=alerts')
        await expect(page.getByRole('article')).toHaveCount(4)
        const card = page.getByRole('article').filter({ hasText: 'alert a2' })
        const button = card.getByRole('button', { name: 'Dismiss' })
        await button.evaluate((e) => e.scrollIntoView({ block: 'center' }))
        const b = (await button.boundingBox())!
        const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
        const top = () => card.evaluate((e) => Math.round(e.getBoundingClientRect().top + window.scrollY))
        const before = await top()
        if (how === 'Enter twice') {
          await button.focus()
          await page.keyboard.press('Enter')
          await expect(card.getByRole('status')).toBeFocused()
          await page.waitForTimeout(700)
          await page.keyboard.press('Enter')
        } else if (how === 'double tap') {
          await page.touchscreen.tap(at.x, at.y)
          await page.waitForTimeout(400)
          await page.touchscreen.tap(at.x, at.y)
        } else {
          await page.mouse.click(at.x, at.y)
          await page.waitForTimeout(how === 'double click' ? 80 : 1500)
          await page.mouse.click(at.x, at.y, { clickCount: how === 'double click' ? 2 : 1 })
        }
        await page.waitForTimeout(500)
        expect(posts).toEqual(['a2'])
        await expect(page.getByRole('article')).toHaveCount(4)
        await expect(card).toContainText('Dismissed: "Bank consent expiring". It stays in the closed list.')
        await expect(card.getByRole('button')).toHaveCount(0)
        expect(await top()).toBe(before)
        await noOverflow(page)
        if (process.env.MATCHES_SHOTS_DIR && how === 'double click') {
          for (const theme of ['light', 'dark'] as const) {
            await page.emulateMedia({ colorScheme: theme })
            await page.screenshot({ path: process.env.MATCHES_SHOTS_DIR + '/alerts-dismissed-' + size.width + '-' + theme + '.png' })
          }
        }
      })
    }
  })
}

// A further page loads by itself while scrolling: what is under the pointer stays there (ADR-0083, point 9).
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  for (const tab of ['suggestions', 'alerts'] as const) {
    test(`${tab}: a page that arrives moves no card, and a press takes the one under the pointer, ${size.width}`, async ({ page }) => {
      await page.setViewportSize(size)
      const { posts } = await stub(page)
      // The second page of alerts holds a kind that stands before the first page's, and another of the same kind.
      const row = (i: number) =>
        tab === 'suggestions'
          ? sug('n' + i, { object_id: 'c' + i })
          : { id: 'n' + i, kind: i >= 10 && i % 2 ? 'consent_expired' : 'consent_expiring', object_type: 'bank_connection', object_id: 'b' + i, facts: { days_left: '5' }, message: 'Notice ' + i + '.', model_text: null, state: 'open', created_at: now, closed_at: null, version: 1 }
      let release = () => {}
      const held = new Promise<void>((r) => (release = r))
      let asked = false
      await page.route(`**/api/v1/${tab}?*`, async (r) => {
        const from = Number(new URL(r.request().url()).searchParams.get('cursor') ?? 0)
        if (from > 0) {
          asked = true
          await held
        }
        await r.fulfill(json({ items: Array.from({ length: 10 }, (_, i) => row(from + i)), next_cursor: from ? null : '10' }))
      })
      await page.route(`**/api/v1/${tab}/*/*`, (r) => {
        const [id, action] = new URL(r.request().url()).pathname.split('/').slice(4)
        posts.push(id + ':' + action)
        return r.fulfill(json({ ...row(Number(id!.slice(1))), state: action === 'accept' ? 'accepted' : 'dismissed', version: 2 }))
      })
      await page.goto(tab === 'alerts' ? '/suggestions?tab=alerts' : '/suggestions')
      const cards = page.getByRole('article')
      await expect(cards).toHaveCount(10)
      const button = cards.nth(9).getByRole('button', { name: tab === 'alerts' ? /^Dismiss/ : /^Accept/ })
      await button.evaluate((e) => e.scrollIntoView({ block: 'center' }))
      await expect.poll(() => asked).toBe(true)
      const b = (await button.boundingBox())!
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
      release()
      await expect(cards).toHaveCount(20)
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
      await expect.poll(() => posts).toEqual(['n9:' + (tab === 'alerts' ? 'dismiss' : 'accept')])
    })
  }
}
