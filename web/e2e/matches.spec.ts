import type { Page, Route } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'
import { expectChipOutlines } from './reflow'

// The /matches screen (spec v2 6.5, S6) against the real embedded UI with the API stubbed in the browser (fake data, no
// database, no bank). The data is the v2 render's: a confirmed Rent match whose bank transaction is gone, two bank
// transactions competing for Server hosting, one suggestion for Electricity, and three recent decisions. It checks the
// S6 done-when: the needs_review match first with its three actions, the "hint, never proof" line always visible,
// J/K/C/X with visible buttons and the Saving… state, Toast with Undo (the unconfirm path), the competitor in the
// server's state after a confirmation, Undo kept apart from the final Unmatch (which asks first), reflow at 320 px and
// 200 % text, and axe. MATCHES_SHOTS_DIR, when set, receives the captures for the side-by-side.
const now = '2026-11-18T07:42:00Z'
type M = { amount: string; currency: string }
const eur = (amount: string): M => ({ amount, currency: 'EUR' })
const gbp = (amount: string): M => ({ amount, currency: 'GBP' })
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']
const system = { kind: 'system', user_id: null, via: 'system' }
const me = { kind: 'user', user_id: 'u1', via: 'session' }
const BILLS = '01JD3Y4C8V9M2Q7W5R6T0XZA02'
const CARD = '01JD3Y4C8V9M2Q7W5R6T0XZA07'
const account = (id: string, name: string) => ({
  id, name, product: 'Current account', currency: 'EUR', identifier_hint: '0000', provider_account_type: 'CACC', purpose: 'day_to_day', purpose_source: 'provider', default_purpose: 'day_to_day',
  purpose_version: null, no_longer_reported: false, transactions_through: '2026-11-17', freshness: { state: 'fresh', stale: false, last_success_at: now, last_attempt_at: now, last_error: null, notice_code: null },
  balances: [], connection_id: 'k1', provider: 'enable_banking', connection_status: 'active', institution: { id: 'i1', name: 'Example Bank', country: 'FI' }, first_seen_at: now, last_seen_at: now, as_of: now,
})
const hostingRule = 'rule "Hosting" matched; automatic match not confirmed: several_transactions (2 candidate transactions for this occurrence); description similarity 62/100 (a hint only)'

type Fake = Record<string, unknown> & { id: string; state: string; version: number; occurrence_id: string; history: unknown[] }
function match(id: string, occ: string, tx: { id: string; date: string; account: string; counterparty: string | null; description: string; amount: M }, over: Record<string, unknown> = {}): Fake {
  return {
    id, occurrence_id: occ, transaction_id: tx.id, amount: { amount: tx.amount.amount.replace('-', ''), currency: tx.amount.currency }, origin: 'auto_rule', state: 'suggested',
    counts_as_evidence: false, needs_review: false, bank_text_redacted: false, created_by: system, decided_by: null, decided_at: null, reason: hostingRule,
    transaction: {
      source: 'bank', id: tx.id, account_id: tx.account, provider: 'enable_banking', booking_status: 'booked', amount: tx.amount, date: tx.date, booking_date: tx.date, value_date: null,
      description: tx.description, counterparty: tx.counterparty, no_longer_reported_at: null, superseded_by: null, countable: true,
    },
    history: [], version: 1, created_at: now, updated_at: now,
    ...over,
  }
}
const confirmedEvent = (by: unknown, at: string, amount: M) => ({ action: 'confirmed', state: 'confirmed', amount, by, reason: null, at })

const renderData = (): Fake[] => [
  match('lost', 'occ-rent', { id: '01JD40RENT00000000000002211', date: '2026-11-03', account: BILLS, counterparty: null, description: 'RENT NOVEMBER REF 2211', amount: eur('-950.00') }, {
    state: 'confirmed', needs_review: true, reason: null, decided_by: system, decided_at: '2026-11-04T06:00:00Z', version: 3, updated_at: '2026-11-17T13:00:00Z',
    history: [confirmedEvent(system, '2026-11-04T06:00:00Z', eur('950.00'))],
    transaction: { source: 'bank', id: '01JD40RENT00000000000002211', account_id: BILLS, provider: 'enable_banking', booking_status: 'booked', amount: eur('-950.00'), date: '2026-11-03', booking_date: '2026-11-03', value_date: null, description: 'RENT NOVEMBER REF 2211', counterparty: null, no_longer_reported_at: '2026-11-17T13:00:00Z', superseded_by: null, countable: false },
  }),
  match('a', 'occ-host', { id: '01JD40H0ST0000000000000A7VC', date: '2026-11-17', account: BILLS, counterparty: null, description: 'HOSTING INVOICE 11/2026', amount: eur('-20.00') }),
  match('b', 'occ-host', { id: '01JD40H0ST0000000000000B7VD', date: '2026-11-11', account: CARD, counterparty: null, description: 'CARD 9917 HOSTINGPRO', amount: eur('-20.00') }),
  match('e', 'occ-elec', { id: '01JD40GR1D00000000000000081A', date: '2026-11-16', account: BILLS, counterparty: null, description: 'DIRECT DEBIT GRIDPOWER', amount: eur('-64.30') }, {
    reason: 'automatic match not confirmed: date_outside_window (6 days from the due date; at most 3); description similarity 40/100 (a hint only)',
  }),
  match('gym', 'occ-gym', { id: '01JD40GYM00000000000000000G1', date: '2026-11-17', account: BILLS, counterparty: 'GYM CLUB LONDON', description: 'CARD 9917 GYM', amount: gbp('-34.00') }, {
    state: 'confirmed', counts_as_evidence: true, reason: null, decided_by: me, decided_at: '2026-11-18T07:41:30Z', version: 2, updated_at: '2026-11-18T07:41:30Z',
    history: [confirmedEvent(me, '2026-11-18T07:41:30Z', gbp('34.00'))],
  }),
  match('stream', 'occ-stream', { id: '01JD40STREAM0000000000000S1', date: '2026-11-14', account: CARD, counterparty: 'STREAMFLIX', description: 'CARD 9917 STREAMFLIX', amount: eur('-12.99') }, {
    state: 'rejected', reason: 'not this one', decided_by: me, decided_at: '2026-11-18T05:40:00Z', version: 2, updated_at: '2026-11-18T05:40:00Z',
    history: [{ action: 'rejected', state: 'rejected', amount: eur('12.99'), by: me, reason: 'not this one', at: '2026-11-18T05:40:00Z' }],
  }),
  match('rent-oct', 'occ-rent-oct', { id: '01JD40RENT0CT000000000000R1', date: '2026-10-03', account: BILLS, counterparty: null, description: 'RENT OCTOBER', amount: eur('-950.00') }, {
    state: 'confirmed', counts_as_evidence: true, reason: null, decided_by: system, decided_at: '2026-11-04T06:00:00Z', version: 2, updated_at: '2026-11-04T06:00:00Z',
    history: [confirmedEvent(system, '2026-11-04T06:00:00Z', eur('950.00'))],
  }),
]
const OCC: Record<string, { name: string; kind: string; due: string; amount: M; month?: string }> = {
  'occ-rent': { name: 'Rent', kind: 'debt_repayment', due: '2026-11-01', amount: eur('950.00') },
  'occ-host': { name: 'Server hosting', kind: 'server', due: '2026-11-12', amount: eur('20.00') },
  'occ-elec': { name: 'Electricity', kind: 'service', due: '2026-11-22', amount: eur('64.30') },
  'occ-gym': { name: 'Gym membership', kind: 'subscription', due: '2026-11-15', amount: gbp('34.00') },
  'occ-stream': { name: 'Streaming service', kind: 'subscription', due: '2026-11-14', amount: eur('12.99') },
  'occ-rent-oct': { name: 'Rent', kind: 'debt_repayment', due: '2026-10-01', amount: eur('950.00'), month: '2026-10' },
}

interface Opts { delay?: number; grants?: string[] }
async function stub(page: Page, o: Opts = {}) {
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  // occVersion: every manual record and its deletion move the occurrence's version on, as the server does.
  const state = { matches: renderData(), manual: [] as { id: string; occurrence_id: string; version: number }[], occVersion: 1 }
  const posts: string[] = []
  await page.clock.setFixedTime(new Date(now))
  await page.route('**/api/v1/auth/session', (r) =>
    json(r, { user_id: 'u1', csrf_token: 'x', recent_auth_until: now, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } }))
  await page.route('**/api/v1/me', (r) => json(r, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', username: 'alice', display_name: 'Alice Lindqvist', reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-11-18' },
    grants: o.grants ?? ['commitments:read', 'commitments:write', 'banking:read', 'connections:read', 'decisions:read'] }))
  await page.route('**/api/v1/attention', (r) => json(r, { as_of: '2026-11-18', matches: { suggested: 3, needs_review: 1, to_review: 4 }, suggestions_pending: 1, alerts_open: [{ kind: 'consent_expiring', count: 2 }], connections: null, unmatched_outgoing: null, overdue: null }))
  await page.route(/\/api\/v1\/bank-accounts(\?.*)?$/, (r) => json(r, { items: [account(BILLS, 'Bills account'), account(CARD, 'Example card')], next_cursor: null }))
  await page.route('**/api/v1/bank-connections*', (r) => json(r, { items: [], next_cursor: null }))
  await page.route('**/api/v1/payment-matching/runs/latest', (r) => json(r, { ran: true, failed: false, at: now, run: { candidates: 4, confirmed: 0, suggested: 3, dropped: 0, skipped: 0, rules_incomplete: false, rules_incomplete_reasons: [] } }))
  await page.route(/\/api\/v1\/occurrences\/occ-[a-z-]+$/, (r) => {
    const id = new URL(r.request().url()).pathname.split('/').pop()!
    const o = OCC[id]!
    const bank = state.matches.filter((m) => m.occurrence_id === id && m.state === 'confirmed' && m.counts_as_evidence).length
    const manual = state.manual.filter((p) => p.occurrence_id === id).length
    return json(r, { id, commitment_id: 'c-' + id, month: o.month ?? '2026-11', due_date: o.due, amount: o.amount, version: state.occVersion, cancelled_at: null,
      payment: { status: bank + manual > 0 ? 'paid' : 'unpaid', bank_evidence_count: bank, manual_evidence_count: manual, override: null } })
  })
  await page.route(/\/api\/v1\/occurrences\/occ-[a-z-]+\/manual-payments(\?.*)?$/, (r) => {
    const occ = new URL(r.request().url()).pathname.split('/')[4]!
    if (r.request().method() === 'POST') {
      const p = { id: 'mp1', occurrence_id: occ, version: 1, amount: eur('950.00'), paid_on: '2026-11-03', replaced_by_match_id: null, created_at: now }
      state.manual.push(p)
      state.occVersion++
      posts.push('record:' + occ + ' if-match=' + (r.request().headers()['if-match'] ?? ''))
      return json(r, p, 201)
    }
    return json(r, { items: state.manual.filter((p) => p.occurrence_id === occ), next_cursor: null })
  })
  await page.route(/\/api\/v1\/occurrences\/occ-[a-z-]+\/manual-payments\/[^/]+$/, (r) => {
    state.manual = []
    state.occVersion++
    posts.push('delete-record')
    return r.fulfill({ status: 204 })
  })
  await page.route(/\/api\/v1\/commitments\/c-occ-[a-z-]+$/, (r) => {
    const id = new URL(r.request().url()).pathname.split('/').pop()!.slice(2)
    return json(r, { id: 'c-' + id, name: OCC[id]!.name, kind: OCC[id]!.kind })
  })
  await page.route(/\/api\/v1\/payment-matches(\?.*)?$/, (r) => {
    const q = new URL(r.request().url()).searchParams
    const states = q.getAll('state')
    let items = state.matches.filter((m) => states.length === 0 || states.includes(m.state))
    if (q.get('needs_review')) items = items.filter((m) => String(m.needs_review) === q.get('needs_review'))
    if (q.get('occurrence_id')) items = items.filter((m) => m.occurrence_id === q.get('occurrence_id'))
    if (q.get('origin')) items = items.filter((m) => m.origin === q.get('origin'))
    if (q.get('order') === '-updated_at') items = [...items].sort((x, y) => String(y.updated_at).localeCompare(String(x.updated_at)))
    return json(r, { items: items.slice(0, Number(q.get('limit') ?? 50)), next_cursor: null })
  })
  // GET /payment-matches/counts (#308), from the same state: to_review counts each match once.
  await page.route(/\/api\/v1\/payment-matches\/counts$/, (r) =>
    json(r, {
      to_review: state.matches.filter((m) => m.state === 'suggested' || (m.state === 'confirmed' && m.needs_review)).length,
      confirmed: state.matches.filter((m) => m.state === 'confirmed').length,
      closed: state.matches.filter((m) => m.state === 'rejected' || m.state === 'reversed').length,
    }))
  await page.route(/\/api\/v1\/payment-matches\/[a-z-]+\/(confirm|reject|unmatch|correct|reverse|unconfirm|unreject)$/, async (r) => {
    const [, id, action] = /payment-matches\/([a-z-]+)\/([a-z]+)$/.exec(r.request().url())!
    posts.push(action + ':' + id)
    if (o.delay) await new Promise((res) => setTimeout(res, o.delay))
    const next = { confirm: 'confirmed', reject: 'rejected', unmatch: 'rejected', reverse: 'reversed', correct: 'confirmed', unconfirm: 'suggested', unreject: 'suggested' }[action!]!
    const m = state.matches.find((x) => x.id === id)!
    const event = { action: action === 'unconfirm' ? 'unconfirmed' : action === 'unreject' ? 'unrejected' : action + 'ed', state: next, amount: m.amount, by: me, reason: null, at: now }
    const saved = { ...m, state: next, version: m.version + 1, counts_as_evidence: next === 'confirmed', needs_review: next === 'rejected' ? false : m.needs_review, decided_by: next === 'suggested' ? null : me, decided_at: now, updated_at: now, history: [...m.history, event] }
    state.matches = state.matches.map((x) => (x.id === id ? saved : x))
    return json(r, saved)
  })
  return { posts, state }
}

const noOverflow = async (page: Page) => {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  const wide = scroll <= client ? '' : await page.evaluate((w) => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > w && !e.closest('nav ul')).map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 50) + ' right=' + Math.round(e.getBoundingClientRect().right)).slice(0, 8).join('; '), client)
  expect(scroll, 'no horizontal scrolling, scroll=' + scroll + ' client=' + client + (wide ? ' (' + wide + ')' : '')).toBeLessThanOrEqual(client)
}
async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(results.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')), label + ': axe violations').toEqual([])
}
const shot = async (page: Page, name: string, fullPage = false) => {
  const dir = process.env.MATCHES_SHOTS_DIR
  // Let colour transitions settle (the theme class lands after the first paint).
  if (dir) await page.waitForTimeout(300)
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png', fullPage })
}
/** A Toast's button, once the page accepts pointer events again (a closing Sheet or dialog leaves them off for a moment). */
async function clickInToast(page: Page, toast: ReturnType<Page['locator']>, name: string) {
  await expect(page.locator('body')).not.toHaveCSS('pointer-events', 'none')
  const button = toast.getByRole('button', { name, exact: true })
  await expect(button).toBeVisible()
  await button.click()
}
const toast = (page: Page, text: string | RegExp) => page.locator('[data-toast]').filter({ hasText: text })
const queue = (page: Page) => page.getByRole('list', { name: 'To review' })
const card = (page: Page, name: string | RegExp) => queue(page).getByRole('article', { name })

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  for (const theme of ['light', 'dark'] as const) {
    test('the queue as in the render: the lost Rent match first, competing transactions, the hint line, keys and the right column (' + theme + ')', async ({ page }) => {
      await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/matches')
      await expect(page.getByRole('heading', { level: 1, name: 'Payment matches' })).toBeVisible()
      await expect(page.getByTestId('hint-line')).toHaveText('A suggestion is a proposal: a similar description or amount is a hint, never proof.')
      await expect(page.getByTestId('hint-line')).toBeInViewport()
      const cards = queue(page).getByRole('article')
      await expect(cards).toHaveCount(3)
      // Integrity first: the needs_review confirmed match leads, in the error tone, with its three actions.
      const lost = cards.first()
      await expect(lost).toHaveAttribute('data-needs-review', '')
      await expect(lost.getByRole('heading', { level: 2 })).toHaveText('Rent · confirmed match lost its bank transaction')
      await expect(lost).toContainText('The bank no longer reports RENT NOVEMBER REF 2211')
      await expect(lost).toContainText('This match no longer counts as payment')
      await expect(lost.getByRole('link', { name: 'Open transaction' })).toBeVisible()
      await expect(lost.getByRole('button', { name: 'Unmatch…' })).toBeVisible()
      await expect(lost.getByRole('button', { name: 'Keep, it was paid' })).toBeVisible()
      const hosting = card(page, 'Server hosting')
      await expect(hosting).toContainText('2 compete')
      await expect(hosting.getByRole('radio')).toHaveCount(2)
      await expect(hosting.getByRole('radio').first()).toBeChecked()
      await expect(hosting).toContainText('Offered by your matching rule "Hosting"')
      await expect(hosting).toContainText('The description looks 62% similar. That is a hint, not proof.')
      await expect(hosting.getByRole('button', { name: 'Confirm selected' })).toHaveAttribute('aria-keyshortcuts', 'C')
      await expect(hosting.getByRole('button', { name: 'Reject both…' })).toHaveAttribute('aria-keyshortcuts', 'X')
      const elec = card(page, 'Electricity')
      await expect(elec.getByRole('radio')).toHaveCount(0)
      await expect(elec.getByRole('button', { name: 'Confirm', exact: true })).toBeVisible()
      await expect(elec.getByRole('button', { name: 'Reject', exact: true })).toBeVisible()
      // Density (design review R1): the third card's actions are above the fold at 1440x900, as in the render.
      expect((await elec.getByRole('button', { name: 'Confirm', exact: true }).boundingBox())!.y + 32).toBeLessThanOrEqual(900)
      // One action order on every card: Confirm, Reject, Correct amount, then ⋯.
      const order = async (c: ReturnType<typeof card>) => (await c.locator('[data-match-id] button:not(form button)').allInnerTexts()).map((t) => t.replace(/\s+[CX]$/, '').trim())
      expect((await order(hosting)).slice(0, 3)).toEqual(['Confirm selected', 'Reject both…', 'Correct amount'])
      expect((await order(elec)).slice(0, 3)).toEqual(['Confirm', 'Reject', 'Correct amount'])
      // Recently decided tells two Rent decisions apart by the occurrence's month.
      await expect(page.locator('[data-recent="rent-oct"]')).toContainText('Rent · Oct 2026')
      await expect(page.getByText('move').first()).toBeVisible()
      const pills = page.getByRole('group', { name: 'Show' })
      await expect(pills.getByRole('button', { name: 'To review 4' })).toHaveAttribute('aria-pressed', 'true')
      // Every pill has the server's count now (GET /payment-matches/counts, #308).
      await expect(pills.getByRole('button', { name: 'Confirmed 3' })).toBeVisible()
      await expect(pills.getByRole('button', { name: 'Closed 1' })).toBeVisible()
      const recent = page.getByRole('region', { name: 'Recently decided' })
      await expect(recent.locator('[data-recent="gym"]')).toContainText('Confirmed by you')
      await expect(recent.locator('[data-recent="gym"]').getByRole('button', { name: 'Undo this confirmation' })).toBeVisible()
      // The server does not say yet which rejects it would take back: no Undo beside one (its toast has it).
      await expect(recent.locator('[data-recent="stream"]').getByRole('button')).toHaveCount(0)
      await expect(page.getByRole('region', { name: 'How matches become payments' })).toContainText('Only confirmed matches count as payment.')
      await shot(page, 'matches-1440-' + theme)
      await axe(page, 'matches, ' + theme)
      await noOverflow(page)
    })
  }

  test('J and K move between cards, ↑/↓ choose, C confirms with Saving… then a Toast, and Undo returns the match to To review', async ({ page }) => {
    const { posts } = await stub(page, { delay: 400 })
    await page.goto('/matches')
    const hosting = card(page, 'Server hosting')
    await expect(hosting).toBeVisible()
    await page.keyboard.press('j')
    await expect(queue(page).getByRole('article').first()).toBeFocused()
    await expect(queue(page).getByRole('article').first()).toHaveAttribute('aria-current', 'true')
    // C does nothing on the lost card: it has no Confirm.
    await page.keyboard.press('c')
    expect(posts).toEqual([])
    await page.keyboard.press('j')
    await expect(hosting).toBeFocused()
    await expect(hosting).toHaveAttribute('aria-current', 'true')
    await page.keyboard.press('ArrowDown')
    await expect(hosting.getByRole('radio').nth(1)).toBeChecked()
    await page.keyboard.press('ArrowUp')
    await expect(hosting.getByRole('radio').first()).toBeChecked()
    await page.keyboard.press('c')
    await expect(hosting.getByRole('button', { name: 'Saving…' })).toHaveAttribute('aria-disabled', 'true')
    // A second C on the pending card does nothing.
    await page.keyboard.press('c')
    const done = toast(page, 'Server hosting paid by')
    await expect(done).toContainText('Payment confirmed')
    await expect(done).toContainText('HOSTING INVOICE 11/2026, −20.00 EUR')
    expect(posts).toEqual(['confirm:a'])
    // The other card shows the server's state: the occurrence is paid now, so Reject leads.
    await expect(hosting).toContainText('Another bank transaction already pays this occurrence')
    await expect(hosting.getByRole('radio')).toHaveCount(0)
    await clickInToast(page, done, 'Undo')
    await expect(toast(page, 'Undone: Server hosting is a suggestion again')).toBeVisible()
    expect(posts).toEqual(['confirm:a', 'unconfirm:a'])
    await expect(hosting.getByRole('radio')).toHaveCount(2)
    await expect(hosting).toContainText('2 compete')
  })

  test('a pending card is inert: Reject both, X and ↑/↓ do nothing while Confirm selected is saving (C-UI-S6-2)', async ({ page }) => {
    const { posts } = await stub(page)
    // The confirm is held until the checks below are done; then it reaches the stub as usual.
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    await page.route(/\/api\/v1\/payment-matches\/a\/confirm$/, async (r) => {
      await held
      await r.fallback()
    })
    await page.goto('/matches')
    const hosting = card(page, 'Server hosting')
    await hosting.getByRole('button', { name: 'Confirm selected' }).click()
    await expect(hosting.getByRole('button', { name: 'Saving…' })).toHaveAttribute('aria-disabled', 'true')
    await expect(hosting).toHaveAttribute('aria-busy', 'true')
    const rejectBoth = hosting.getByRole('button', { name: 'Reject both…' })
    await expect(rejectBoth).toHaveAttribute('aria-disabled', 'true')
    // force: Playwright waits for an aria-disabled button to become enabled; the press itself must do nothing.
    await rejectBoth.click({ force: true })
    await expect(hosting.getByRole('form', { name: 'Reject both' })).toHaveCount(0)
    await hosting.focus()
    await page.keyboard.press('x')
    await page.keyboard.press('ArrowDown')
    await expect(hosting.getByRole('form', { name: 'Reject both' })).toHaveCount(0)
    await expect(hosting.getByRole('radio').first()).toBeChecked()
    await expect(hosting.getByRole('radio').nth(1)).toBeDisabled()
    expect(posts).toEqual([])
    release()
    await expect(toast(page, 'Server hosting paid by')).toBeVisible()
    expect(posts).toEqual(['confirm:a'])
  })

  for (const theme of ['light', 'dark'] as const) {
    test('X rejects the focused card in one step; Undo in the toast brings the suggestion back (' + theme + ')', async ({ page }) => {
      const { posts } = await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/matches')
      const elec = card(page, 'Electricity')
      await expect(elec).toBeVisible()
      for (let i = 0; i < 3; i++) await page.keyboard.press('j')
      await expect(elec).toBeFocused()
      await page.keyboard.press('x')
      const done = toast(page, 'Rejected: Electricity, November 2026')
      await expect(done).toContainText('You can undo this for as long as nothing later depends on it.')
      await expect(elec).toHaveCount(0)
      expect(posts).toEqual(['reject:e'])
      await shot(page, 'matches-rejected-1440-' + theme)
      await axe(page, 'matches after a reject, ' + theme)
      await clickInToast(page, done, 'Undo')
      await expect(toast(page, 'Undone: Electricity is a suggestion again')).toBeVisible()
      await expect(elec.getByRole('button', { name: 'Confirm', exact: true })).toBeVisible()
      expect(posts).toEqual(['reject:e', 'unreject:e'])
      await shot(page, 'matches-reject-undone-1440-' + theme)
    })

    test('Undo of a reject the server refuses: the toast says why and drops its Undo, the suggestion stays rejected (' + theme + ')', async ({ page }) => {
      await stub(page)
      await page.route(/\/api\/v1\/payment-matches\/e\/unreject$/, (r) =>
        r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'match_undo_window_closed', message: 'raw server text', request_id: 'r1' }) }))
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/matches')
      const elec = card(page, 'Electricity')
      await elec.getByRole('button', { name: 'Reject', exact: true }).click()
      const done = toast(page, 'Rejected: Electricity, November 2026')
      await clickInToast(page, done, 'Undo')
      await expect(done).toContainText('Undo is no longer possible: you decided another match since, or something else changed this occurrence. The suggestion stays rejected.')
      await expect(done).not.toContainText('raw server text')
      await expect(done).not.toContainText('You can undo this')
      await expect(done.getByRole('button', { name: 'Undo' })).toHaveCount(0)
      await expect(elec).toHaveCount(0)
      await shot(page, 'matches-undo-refused-1440-' + theme)
    })

    test('⋯ offers Reject with a reason, whose field takes every key, with the same Undo (' + theme + ')', async ({ page }) => {
      const { posts } = await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/matches')
      const elec = card(page, 'Electricity')
      await elec.getByRole('button', { name: 'More: reject with a reason' }).click()
      await elec.getByRole('button', { name: 'Reject with a reason…' }).click()
      const reason = elec.getByLabel('Reason (optional)')
      await expect(reason).toBeFocused()
      await page.keyboard.type('jkcx')
      await expect(reason).toHaveValue('jkcx')
      await shot(page, 'matches-reject-reason-1440-' + theme)
      await page.keyboard.press('Escape')
      await expect(elec.getByRole('button', { name: 'Reject with a reason…' })).toBeFocused()
      expect(posts).toEqual([])
      await page.keyboard.press('Enter')
      await reason.fill('wrong month')
      await elec.getByRole('button', { name: 'Reject now' }).click()
      await expect(toast(page, 'Rejected: Electricity, November 2026').getByRole('button', { name: 'Undo' })).toBeVisible()
      expect(posts).toEqual(['reject:e'])
    })
  }

  test('Reject both rejects every competing transaction after its own step', async ({ page }) => {
    const { posts } = await stub(page)
    await page.goto('/matches')
    const hosting = card(page, 'Server hosting')
    await hosting.getByRole('button', { name: 'Reject both…' }).click()
    await expect(hosting.getByLabel('Reason (optional)')).toBeFocused()
    // Each reject closes the undo window of the one before it, so the form and the toast say there is no Undo yet.
    await expect(hosting.getByRole('form', { name: 'Reject both' })).toContainText('cannot be undone here yet')
    if (process.env.MATCHES_SHOTS_DIR) {
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme })
        for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
          await page.setViewportSize(size)
          await hosting.getByLabel('Reason (optional)').scrollIntoViewIfNeeded()
          await shot(page, 'matches-reject-both-' + size.width + '-' + theme)
        }
      }
    }
    await hosting.getByRole('button', { name: 'Reject both now' }).click()
    const done = toast(page, 'Rejected 2 suggestions for Server hosting')
    await expect(done).toContainText('cannot be undone here yet')
    await expect(done.getByRole('button', { name: 'Undo' })).toHaveCount(0)
    expect(posts).toEqual(['reject:a', 'reject:b'])
    await expect(hosting).toHaveCount(0)
  })

  test('the lost match: Unmatch asks first and is final; Keep records the payment with an Undo', async ({ page }) => {
    const { posts } = await stub(page)
    await page.goto('/matches')
    const lost = queue(page).getByRole('article').first()
    await lost.getByRole('button', { name: 'Keep, it was paid' }).click()
    const kept = toast(page, 'Rent, November 2026 paid 950.00 EUR on 2026-11-03')
    await expect(kept).toBeVisible()
    await expect(kept).toContainText('Payment recorded')
    // The record names the occurrence version it is based on, so the server refuses a second one (C-UI-S6-2).
    expect(posts).toEqual(['record:occ-rent if-match="1"'])
    await expect(lost).toContainText('your manual record of the payment does')
    await expect(lost.getByRole('button', { name: 'Keep, it was paid' })).toHaveCount(0)
    await clickInToast(page, kept, 'Undo')
    await expect(lost.getByRole('button', { name: 'Keep, it was paid' })).toBeVisible()
    expect(posts).toEqual(['record:occ-rent if-match="1"', 'delete-record'])
    await lost.getByRole('button', { name: 'Unmatch…' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Unmatch Rent?' })
    await expect(dialog).toContainText('This is final.')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect(posts).toEqual(['record:occ-rent if-match="1"', 'delete-record'])
    await lost.getByRole('button', { name: 'Unmatch…' }).click()
    await dialog.getByRole('button', { name: 'Unmatch now' }).click()
    await expect(toast(page, 'Unmatched: Rent, November 2026')).toBeVisible()
    expect(posts).toEqual(['record:occ-rent if-match="1"', 'delete-record', 'unmatch:lost'])
    await expect(queue(page).locator('[data-needs-review]')).toHaveCount(0)
  })

  test('Confirmed: Undo (unconfirm) and the final Unmatch stay apart; a refused Undo says why and goes away', async ({ page }) => {
    const { posts } = await stub(page)
    await page.route(/\/api\/v1\/payment-matches\/gym\/unconfirm$/, (r) =>
      r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'match_undo_window_closed', message: 'closed', request_id: 'r1' }) }))
    await page.goto('/matches?view=confirmed')
    const table = page.getByRole('table', { name: 'Confirmed' })
    const gym = table.locator('[data-match-row="gym"]')
    await expect(gym).toContainText('Gym membership')
    // The engine's own confirmation offers no Undo: only the person who confirmed it here can undo.
    await expect(table.locator('[data-match-row="rent-oct"]').getByRole('button', { name: 'Undo this confirmation' })).toHaveCount(0)
    await gym.getByRole('button', { name: 'Undo this confirmation' }).click()
    await expect(toast(page, 'Not undone')).toContainText('Undo is no longer possible')
    await gym.getByRole('button', { name: 'Details' }).click()
    const details = table.locator('article[data-match-id="gym"]')
    await expect(details.getByTestId('decision')).toHaveText('Confirmed by you.')
    await details.getByRole('button', { name: 'Unmatch (final)' }).click()
    await expect(details.getByRole('form', { name: 'Unmatch (final)' })).toContainText('This is final for now')
    expect(posts.filter((p) => p.startsWith('unmatch'))).toEqual([])
    await details.getByRole('button', { name: 'Unmatch now' }).click()
    await expect(toast(page, 'Unmatched: Gym membership, November 2026')).toBeVisible()
    expect(posts).toEqual(['unmatch:gym'])
    await shot(page, 'matches-confirmed-1440')
  })

  test('Closed: a rejected match, read only, says who closed it', async ({ page }) => {
    await stub(page)
    await page.goto('/matches?view=closed')
    const closed = page.getByTestId('closed-list')
    const row = closed.locator('[data-match-row="stream"]')
    await expect(row).toContainText('Streaming service')
    await row.getByRole('button', { name: 'Details' }).click()
    const details = closed.locator('article[data-match-id="stream"]')
    await expect(details.getByTestId('decision')).toContainText('Rejected by you.')
    await expect(details.getByRole('button', { name: /Confirm|Reject|Unmatch|Correct|Reverse/ })).toHaveCount(0)
    await closed.getByLabel('Outcome').selectOption('reversed')
    await expect(closed.getByText('No closed matches fit these filters.')).toBeVisible()
    await closed.getByLabel('Outcome').selectOption('both')
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      await shot(page, 'matches-closed-1440-' + theme)
    }
  })
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  for (const theme of ['light', 'dark'] as const) {
    test('cards stack, no key hints, 44 px actions, the hint line under the title (' + theme + ')', async ({ page }) => {
      await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/matches')
      await expect(queue(page).getByRole('article')).toHaveCount(3)
      await expect(page.getByTestId('hint-line')).toBeInViewport()
      await expect(page.getByText('move', { exact: false }).filter({ visible: true })).toHaveCount(0)
      const confirm = card(page, 'Server hosting').getByRole('button', { name: 'Confirm selected' })
      expect((await confirm.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await noOverflow(page)
      await shot(page, 'matches-390-' + theme)
      await shot(page, 'matches-390-' + theme + '-full', true)
      await axe(page, 'matches phone, ' + theme)
    })

    test('phone: reject and Undo, a refused Undo and Reject with a reason (' + theme + ')', async ({ page }) => {
      const { posts } = await stub(page)
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/matches')
      const elec = card(page, 'Electricity')
      await elec.getByRole('button', { name: 'More: reject with a reason' }).click()
      await elec.getByRole('button', { name: 'Reject with a reason…' }).click()
      await expect(elec.getByLabel('Reason (optional)')).toBeFocused()
      await noOverflow(page)
      await shot(page, 'matches-reject-reason-390-' + theme)
      await elec.getByRole('button', { name: 'Cancel' }).click()
      const reject = elec.getByRole('button', { name: 'Reject', exact: true })
      expect((await reject.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await reject.click()
      const done = toast(page, 'Rejected: Electricity, November 2026')
      const undo = done.getByRole('button', { name: 'Undo', exact: true })
      await expect(undo).toBeVisible()
      expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await noOverflow(page)
      await shot(page, 'matches-rejected-390-' + theme)
      await clickInToast(page, done, 'Undo')
      await expect(toast(page, 'Undone: Electricity is a suggestion again')).toBeVisible()
      expect(posts).toEqual(['reject:e', 'unreject:e'])
      await page.route(/\/api\/v1\/payment-matches\/e\/unreject$/, (r) =>
        r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'match_undo_window_closed', message: 'closed', request_id: 'r1' }) }))
      await reject.click()
      await clickInToast(page, done, 'Undo')
      await expect(done).toContainText('Undo is no longer possible')
      await noOverflow(page)
      await shot(page, 'matches-undo-refused-390-' + theme)
      await page.getByRole('button', { name: /^Closed( \d+)?$/ }).click()
      await expect(page.getByTestId('closed-list')).toBeVisible()
      await page.getByRole('button', { name: 'Dismiss notification' }).first().click()
      await shot(page, 'matches-closed-390-' + theme)
    })
  }
})

const sizes = [
  { name: '320 CSS px wide', viewport: { width: 320, height: 640 }, textScale: false },
  { name: '200% page zoom (1280 px at 200% is 640 CSS px)', viewport: { width: 640, height: 360 }, textScale: false },
  { name: '320 CSS px wide with 200% text size', viewport: { width: 320, height: 640 }, textScale: true },
]
for (const s of sizes) {
  test.describe('/matches at ' + s.name, () => {
    test.use({ viewport: s.viewport })
    test('the queue, an open form and both tables reflow: nothing scrolls sideways or leaves the viewport', async ({ page }) => {
      await stub(page)
      await page.goto('/matches')
      if (s.textScale) await page.addStyleTag({ content: 'html { font-size: 200% }' })
      await expect(queue(page).getByRole('article')).toHaveCount(3)
      await noOverflow(page)
      await expectChipOutlines(page, '/matches at ' + s.name)
      if (s.viewport.width === 320 && !s.textScale) await shot(page, 'matches-320', true)
      const pills = page.getByRole('group', { name: 'Show' }).getByRole('button')
      await expect(pills).toHaveCount(3)
      for (const b of await pills.all()) {
        const { scroll, client } = await b.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
        expect(scroll, 'label fits its pill').toBeLessThanOrEqual(client)
      }
      await card(page, 'Electricity').getByRole('button', { name: 'More: reject with a reason' }).click()
      await card(page, 'Electricity').getByRole('button', { name: 'Reject with a reason…' }).click()
      await expect(page.getByLabel('Reason (optional)')).toBeVisible()
      await noOverflow(page)
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.getByRole('button', { name: /^Closed( \d+)?$/ }).click()
      await page.locator('[data-match-row="stream"]').getByRole('button', { name: 'Details' }).click()
      await expect(page.locator('article[data-match-id="stream"]')).toBeVisible()
      await noOverflow(page)
      await page.getByRole('button', { name: /^Confirmed/ }).click()
      await page.locator('[data-match-row="rent-oct"]').getByRole('button', { name: 'Details' }).click()
      await page.locator('article[data-match-id="rent-oct"]').getByRole('button', { name: 'Correct amount' }).click()
      await expect(page.getByLabel(/Allocated amount/)).toBeVisible()
      await noOverflow(page)
      for (const b of await page.getByRole('main').getByRole('button').all()) {
        const box = await b.boundingBox()
        if (!box) continue
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(s.viewport.width)
      }
    })
  })
}
