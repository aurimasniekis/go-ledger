import type { Locator, Page, Route } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'
import { expectFocusRing } from './focus-ring'
import { expectChipOutlines } from './reflow'

// The /matches screen (spec v2 6.5, S6) against the real embedded UI with the API stubbed in the browser (fake data, no
// database, no bank). The data is the v2 render's: a confirmed Rent match whose bank transaction is gone, two bank
// transactions competing for Server hosting, one suggestion for Electricity, and three recent decisions. It checks the
// S6 done-when: the needs_review match first with its three actions, the "hint, never proof" line always visible,
// J/K/C/X with visible buttons and the Saving… state, Toast with Undo (the unconfirm path), the competitor in the
// server's state after a confirmation, Undo kept apart from Unmatch (which asks first), reflow at 320 px and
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
  const state = { matches: renderData(), manual: [] as { id: string; occurrence_id: string; version: number; [k: string]: unknown }[], occVersion: 1,
    // The one decision the server would take back (ADR-0045): the person's latest, and only while nothing else changed.
    open: { ids: ['gym'], undo: 'unconfirm' } as { ids: string[]; undo: string } | null }
  const seen = (m: Fake) => {
    const undo = state.open?.ids.includes(m.id) ? state.open.undo : 'none'
    return { ...m, undo, undo_matches: undo === 'unreject_group' ? state.matches.filter((x) => state.open!.ids.includes(x.id)).map(({ id, version }) => ({ id, version })) : null }
  }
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
      if (state.matches.some((m) => m.occurrence_id === occ && state.open?.ids.includes(m.id))) state.open = null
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
    return json(r, { items: items.slice(0, Number(q.get('limit') ?? 50)).map(seen), next_cursor: null })
  })
  await page.route(/\/api\/v1\/payment-matches\/[a-z-]+$/, (r) => {
    const m = state.matches.find((x) => r.request().url().endsWith('/' + x.id))
    return m ? json(r, seen(m)) : json(r, { code: 'not_found', message: 'no such match', request_id: 'r1' }, 404)
  })
  // One decision on several matches, and its undo: all or none.
  await page.route(/\/api\/v1\/payment-matches\/(reject|unreject)-group$/, async (r) => {
    const back = r.request().url().endsWith('unreject-group')
    const refs = (r.request().postDataJSON() as { matches: { id: string; version: number }[] }).matches
    posts.push((back ? 'unreject-group:' : 'reject-group:') + refs.map((x) => x.id + '@' + x.version).join(','))
    if (o.delay) await new Promise((res) => setTimeout(res, o.delay))
    const next = back ? 'suggested' : 'rejected'
    state.matches = state.matches.map((m) => (refs.some((x) => x.id === m.id)
      ? { ...m, state: next, version: m.version + 1, decided_by: back ? null : me, decided_at: back ? null : now, updated_at: now, history: [...m.history, { action: back ? 'unrejected' : 'rejected', state: next, amount: m.amount, by: me, reason: null, at: now }] }
      : m))
    state.open = back ? null : { ids: refs.map((x) => x.id), undo: 'unreject_group' }
    return json(r, { occurrence_id: 'occ-host', occurrence_version: ++state.occVersion, matches: refs.map((x) => seen(state.matches.find((m) => m.id === x.id)!)) })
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
    const m = state.matches.find((x) => x.id === id)!
    // A correction changes the amount only: a suggestion stays one.
    const next = { confirm: 'confirmed', reject: 'rejected', unmatch: 'rejected', reverse: 'reversed', correct: m.state, unconfirm: 'suggested', unreject: 'suggested' }[action!]!
    const event = { action: action === 'unconfirm' ? 'unconfirmed' : action === 'unreject' ? 'unrejected' : action + 'ed', state: next, amount: m.amount, by: me, reason: null, at: now }
    const saved = { ...m, state: next, version: m.version + 1, counts_as_evidence: next === 'confirmed', needs_review: next === 'rejected' ? false : m.needs_review, decided_by: next === 'suggested' ? null : me, decided_at: now, updated_at: now, history: [...m.history, event] }
    state.matches = state.matches.map((x) => (x.id === id ? saved : x))
    state.open = m.state === 'suggested' && (action === 'confirm' || action === 'reject') ? { ids: [id!], undo: 'un' + action } : null
    return json(r, seen(saved))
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
/** Dismisses a notification and waits out the moment in which a press where it stood does nothing (lib/press-guard). */
async function dismissAndWait(page: Page, toast: ReturnType<Page['locator']>) {
  await toast.getByRole('button', { name: 'Dismiss notification' }).click()
  await expect(toast).toHaveCount(0)
  await page.waitForTimeout(1100)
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
      // A later decision ended the window of this rejection, and the server says so: no Undo.
      await expect(recent.locator('[data-recent="stream"]').getByRole('button')).toHaveCount(0)
      await expect(page.getByRole('region', { name: 'How matches become payments' })).toContainText('Only confirmed matches count as payment.')
      await shot(page, 'matches-1440-' + theme)
      await axe(page, 'matches, ' + theme)
      await noOverflow(page)
    })
  }

  test('J and K move between cards, ↑/↓ choose, C confirms with Saving… then a Toast, and Undo returns the match to To review', async ({ page }) => {
    const { posts } = await stub(page, { delay: 400 })
    page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 1500)) })
    page.on('pageerror', (e) => console.log('PAGEERR', e.message.slice(0, 500)))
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
    // The confirmed card stays in place and keeps the focus. The other transaction gets a card of its own at the end, in
    // the server's state: the occurrence is paid now, so Reject leads.
    const decided = queue(page).getByRole('article', { name: /^Confirmed: Server hosting/ })
    await expect(decided).toBeFocused()
    const other = queue(page).getByRole('listitem').last()
    await expect(other).toContainText('Another bank transaction already pays this occurrence')
    await expect(other.getByRole('radio')).toHaveCount(0)
    await clickInToast(page, done, 'Undo')
    await expect(toast(page, 'Undone: Server hosting is a suggestion again')).toBeVisible()
    expect(posts).toEqual(['confirm:a', 'unconfirm:a'])
    // Undone: each can be decided where it is.
    await expect(hosting.getByRole('button', { name: 'Confirm', exact: true })).toHaveCount(2)
    await expect(hosting.first()).toContainText('2 compete')
  })

  test('G then C on a focused card opens Commitments and decides nothing, also after a G held down', async ({ page }) => {
    const { posts } = await stub(page)
    for (const held of [false, true]) {
      await page.goto('/matches')
      const hosting = card(page, 'Server hosting')
      await expect(hosting.getByRole('button', { name: 'Confirm selected' })).toBeEnabled()
      await hosting.focus()
      await page.keyboard.down('g')
      if (held) for (let i = 0; i < 3; i++) await page.keyboard.down('g')
      await page.keyboard.up('g')
      await page.keyboard.press('c')
      await expect(page).toHaveURL(/\/commitments$/)
      expect(posts).toEqual([])
    }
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

  test('the lost match: Unmatch asks first and has no Undo; Keep records the payment with an Undo', async ({ page }) => {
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
    await expect(dialog).toContainText('There is no Undo')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect(posts).toEqual(['record:occ-rent if-match="1"', 'delete-record'])
    await lost.getByRole('button', { name: 'Unmatch…' }).click()
    await dialog.getByRole('button', { name: 'Unmatch now' }).click()
    await expect(toast(page, 'Unmatched: Rent, November 2026')).toBeVisible()
    expect(posts).toEqual(['record:occ-rent if-match="1"', 'delete-record', 'unmatch:lost'])
    await expect(queue(page).locator('[data-needs-review]')).toHaveCount(0)
    await expect(queue(page).getByRole('article', { name: /^Unmatched: Rent/ })).toBeFocused()
  })

  test('Confirmed: Undo (unconfirm) and Unmatch stay apart; a refused Undo says why and goes away', async ({ page }) => {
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
    await details.getByRole('button', { name: 'Unmatch…' }).click()
    await expect(details.getByRole('form', { name: 'Unmatch…' })).toContainText('There is no Undo')
    expect(posts.filter((p) => p.startsWith('unmatch'))).toEqual([])
    await details.getByRole('button', { name: 'Unmatch now' }).click()
    await expect(toast(page, 'Unmatched: Gym membership, November 2026')).toBeVisible()
    expect(posts).toEqual(['unmatch:gym'])
    await shot(page, 'matches-confirmed-1440')
  })

  test('a save refused as changed elsewhere gives its alert box the focus and the ring, on a review card and on a table card', async ({ page }) => {
    await stub(page)
    await page.route(/\/api\/v1\/payment-matches\/(e\/confirm|gym\/unmatch)$/, (r) =>
      r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'version_conflict', message: 'changed', request_id: 'r1' }) }))
    await page.goto('/matches')
    const elec = card(page, 'Electricity')
    await elec.getByRole('button', { name: 'Confirm', exact: true }).press('Enter')
    await expectFocusRing(page, elec.getByRole('alert'), 'match-alert-review')
    // The confirmed list is a table on a wide screen and cards on a narrow one; each opens its own card.
    for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size)
      await page.goto('/matches?view=confirmed')
      await page.locator('[data-match-row="gym"]').getByRole('button', { name: 'Details' }).press('Enter')
      const details = page.locator('article[data-match-id="gym"]')
      await details.getByRole('button', { name: 'Unmatch…' }).press('Enter')
      await details.getByRole('button', { name: 'Unmatch now' }).press('Enter')
      await expectFocusRing(page, details.getByRole('alert'), 'match-alert-table', [size])
    }
  })

  test('a refused Confirm by keyboard leaves the whole ring of its alert box on the screen, at 1440x900 without centring first', async ({ page }) => {
    await stub(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.route(/\/api\/v1\/payment-matches\/e\/confirm$/, (r) =>
      r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'version_conflict', message: 'changed', request_id: 'r1' }) }))
    await page.goto('/matches')
    const elec = card(page, 'Electricity')
    const confirm = elec.getByRole('button', { name: 'Confirm', exact: true })
    // First run: where the alert box lands in the document (the same layout on the second run, with a new page state).
    await confirm.focus()
    await page.keyboard.press('Enter')
    const alert = elec.getByRole('alert')
    await expect(alert).toBeFocused()
    const top = await alert.evaluate((e) => e.getBoundingClientRect().top + window.scrollY)
    // Second run: the box's top is 3 px under the top of the screen when the key press refuses it. The browser then sees the
    // box whole and does not scroll, so the ring (4 px outside the box) is cut unless the box keeps a scroll margin.
    await page.reload()
    await expect(elec).toBeVisible()
    await elec.getByRole('button', { name: 'Confirm', exact: true }).focus()
    await page.evaluate((y) => window.scrollTo(0, y), top - 3)
    await page.keyboard.press('Enter')
    const again = elec.getByRole('alert')
    await expect(again).toBeFocused()
    const ring = await again.evaluate((e) => {
      const b = e.getBoundingClientRect()
      return { top: b.top - 4, bottom: b.bottom + 4, viewport: window.innerHeight }
    })
    expect(ring.top, 'the ring above the box is on the screen').toBeGreaterThanOrEqual(0)
    expect(ring.bottom, 'the ring below the box is on the screen').toBeLessThanOrEqual(ring.viewport)
  })

  test('Closed: a rejected match, with no action on its card, says who closed it', async ({ page }) => {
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
      await card(page, 'Electricity').getByRole('button', { name: 'Confirm', exact: true }).click()
      await expect(card(page, /^Confirmed: Electricity/).getByRole('button', { name: 'Undo this confirmation' })).toBeVisible()
      await noOverflow(page)
      // With large text the notification covers the page's controls: close it, and let its spot come back to life.
      await dismissAndWait(page, toast(page, 'Payment confirmed'))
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

// A decided card keeps its place, so the second press of a double press never reaches another match (ADR-0101, point 12).
// The gaps are the thing under test: a double press, and one that a time limit of about a second would let through.
const independent = () =>
  [['p', 'occ-host'], ['q', 'occ-elec'], ['r', 'occ-gym'], ['s', 'occ-stream']].map(([id, occ]) =>
    match(id!, occ!, { id: '01JD40PRESS00000000000000' + id!.toUpperCase(), date: '2026-11-16', account: BILLS, counterparty: null, description: 'INVOICE ' + id!.toUpperCase(), amount: eur('-20.00') }))
const item = (page: Page, i: number) => queue(page).getByRole('listitem').nth(i).getByRole('article')
/** Where the button is now, mid-screen: the spot both presses go to. */
async function spot(button: ReturnType<Page['locator']>) {
  await button.evaluate((e) => e.scrollIntoView({ block: 'center' }))
  const b = (await button.boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
/** The rarer path: ⋯, then "Reject with a reason…". */
async function openReason(page: Page, i: number) {
  await item(page, i).getByRole('button', { name: 'More: reject with a reason' }).click()
  await item(page, i).getByRole('button', { name: 'Reject with a reason…' }).click()
  await expect(item(page, i).getByLabel('Reason (optional)')).toBeFocused()
}
const tops = (page: Page) => queue(page).locator(':scope > [role="listitem"]').evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().top + window.scrollY)))
const frames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))))
const addNotice = (page: Page, id: string) => page.evaluate((id) => {
  const block = document.createElement('div')
  block.id = id
  block.style.height = '80px'
  document.querySelector('[role="list"][aria-label="To review"]')!.before(block)
}, id)
// Presses the first card (its last line, no control) as the card to keep, without scroll anchoring from the browser, and
// says where it is on screen.
async function pressedCard(page: Page) {
  await page.addStyleTag({ content: '* { overflow-anchor: none !important }' })
  const card = queue(page).locator(':scope > [role="listitem"]').first()
  await card.dispatchEvent('pointerdown')
  return () => card.evaluate((e) => Math.round(e.getBoundingClientRect().top))
}
async function open(page: Page, delay?: number) {
  const fake = await stub(page, { delay })
  fake.state.matches = independent()
  await page.goto('/matches')
  await expect(queue(page).getByRole('article')).toHaveCount(4)
  await expect(queue(page)).toContainText('Electricity')
  await expect(queue(page)).toContainText('Gym membership')
  return fake
}

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe('a double press at ' + size.width + 'x' + size.height, () => {
    test.use({ viewport: size })

    for (const gap of [80, 1500]) {
      test('a second click ' + gap + ' ms later confirms nothing else; the next card still confirms at once', async ({ page }) => {
        const { posts } = await open(page)
        const confirm = item(page, 0).getByRole('button', { name: 'Confirm', exact: true })
        const at = await spot(confirm)
        const before = await tops(page)
        await page.mouse.click(at.x, at.y)
        await page.waitForTimeout(gap)
        await page.mouse.click(at.x, at.y, { clickCount: 2 })
        await expect(page.locator('[data-toast]').filter({ hasText: 'Payment confirmed' })).toHaveCount(1)
        expect(posts).toEqual(['confirm:p'])
        await expect(item(page, 0)).toContainText('Confirmed: Server hosting')
        // A third, separate press on the same spot (not part of a double click) hits nothing either.
        await page.mouse.click(at.x, at.y)
        expect(await tops(page)).toEqual(before)
        await item(page, 1).getByRole('button', { name: 'Confirm', exact: true }).click()
        await expect(item(page, 1)).toContainText('Confirmed: Electricity')
        expect(posts).toEqual(['confirm:p', 'confirm:q'])
      })

      test('a second C ' + gap + ' ms later confirms nothing; J then C confirms the next', async ({ page }) => {
        const { posts } = await open(page)
        await page.keyboard.press('j')
        await page.keyboard.press('c')
        await page.waitForTimeout(gap)
        await page.keyboard.press('c')
        await expect(page.locator('[data-toast]').filter({ hasText: 'Payment confirmed' })).toHaveCount(1)
        expect(posts).toEqual(['confirm:p'])
        await expect(item(page, 0)).toContainText('Confirmed: Server hosting')
        await expect(item(page, 0)).toBeFocused()
        await page.keyboard.press('c')
        await page.keyboard.press('x')
        await page.keyboard.press('j')
        await expect(item(page, 1)).toBeFocused()
        await page.keyboard.press('c')
        await expect(item(page, 1)).toContainText('Confirmed: Electricity')
        expect(posts).toEqual(['confirm:p', 'confirm:q'])
      })

      test('a second press ' + gap + ' ms after Reject rejects nothing else, by click and by key', async ({ page }) => {
        const { posts } = await open(page)
        const at = await spot(item(page, 0).getByRole('button', { name: 'Reject', exact: true }))
        await page.mouse.click(at.x, at.y)
        await page.waitForTimeout(gap)
        await page.mouse.click(at.x, at.y, { clickCount: 2 })
        await expect(item(page, 0)).toContainText('Rejected: Server hosting')
        await page.keyboard.press('x')
        await page.waitForTimeout(gap)
        await page.keyboard.press('x')
        expect(posts).toEqual(['reject:p'])
        await page.keyboard.press('j')
        await page.keyboard.press('x')
        await expect(item(page, 1)).toContainText('Rejected: Electricity')
        expect(posts).toEqual(['reject:p', 'reject:q'])
      })
    }

    test('a double click on the card\'s Undo does not confirm, and the card can be decided again in place', async ({ page }) => {
      const { posts } = await open(page)
      await item(page, 0).getByRole('button', { name: 'Confirm', exact: true }).click()
      const at = await spot(item(page, 0).getByRole('button', { name: 'Undo this confirmation' }))
      await page.mouse.click(at.x, at.y)
      await page.waitForTimeout(80)
      await page.mouse.click(at.x, at.y, { clickCount: 2 })
      await expect(item(page, 0).getByRole('button', { name: 'Confirm', exact: true })).toBeVisible()
      await page.mouse.click(at.x, at.y)
      await item(page, 0).getByRole('button', { name: 'Confirm', exact: true }).click()
      await expect(item(page, 0)).toContainText('Confirmed: Server hosting')
      expect(posts).toEqual(['confirm:p', 'unconfirm:p', 'confirm:p'])
    })

    // An undone card stays held while forms and failures open and close on it: it may grow, but never shrinks again.
    async function undone(page: Page) {
      const fake = await open(page)
      await item(page, 0).getByRole('button', { name: 'Confirm', exact: true }).click()
      await item(page, 0).getByRole('button', { name: 'Undo this confirmation' }).click()
      await expect(item(page, 0).getByRole('button', { name: 'Confirm', exact: true })).toBeVisible()
      return fake
    }
    /** Two separate presses on one spot; nothing more may be sent, and no card may be higher or lower afterwards. */
    async function pressTwice(page: Page, button: ReturnType<Page['locator']>, done: () => Promise<unknown>, posts: string[], sent: string[]) {
      const at = await spot(button)
      const before = await tops(page)
      await page.mouse.click(at.x, at.y)
      await done()
      await page.waitForTimeout(700)
      await page.mouse.click(at.x, at.y)
      await page.waitForTimeout(300)
      expect(posts).toEqual(sent)
      expect(await tops(page)).toEqual(before)
    }

    test('on an undone card, a second press on "Save correction" confirms nothing else', async ({ page }) => {
      const { posts } = await undone(page)
      await item(page, 0).getByRole('button', { name: 'Correct amount' }).click()
      await item(page, 0).getByLabel('Allocated amount (EUR)').fill('19.00')
      await pressTwice(page, item(page, 0).getByRole('button', { name: 'Save correction' }), () => expect(item(page, 0).getByRole('form')).toHaveCount(0), posts, ['confirm:p', 'unconfirm:p', 'correct:p'])
    })

    test('on an undone card, a second press on "Reject now" moves no card', async ({ page }) => {
      const { posts } = await undone(page)
      await openReason(page, 0)
      await pressTwice(page, item(page, 0).getByRole('button', { name: 'Reject now' }), () => expect(item(page, 0)).toContainText('Rejected: Server hosting'), posts, ['confirm:p', 'unconfirm:p', 'reject:p'])
    })

    test('on an undone card, a second press on "Try again" moves no card', async ({ page }) => {
      const { posts } = await undone(page)
      let failed = false
      await page.route(/\/payment-matches\/p\/confirm$/, (r) => {
        if (failed) return r.fallback()
        failed = true
        return r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'It failed.' } }) })
      })
      await item(page, 0).getByRole('button', { name: 'Confirm', exact: true }).click()
      await pressTwice(page, item(page, 0).getByRole('button', { name: 'Try again' }), () => expect(item(page, 0)).toContainText('Confirmed: Server hosting'), posts, ['confirm:p', 'unconfirm:p', 'confirm:p'])
    })

// Cancel closes a form that made the card taller: the next card must not come up under the pointer.
    for (const gap of [80, 700]) {
      test('a second press ' + gap + ' ms after "Cancel" opens nothing on the next card', async ({ page }) => {
        const { posts } = await open(page)
        await openReason(page, 0)
        const at = await spot(item(page, 0).getByRole('button', { name: 'Cancel' }))
        const before = await tops(page)
        await page.mouse.click(at.x, at.y)
        await page.waitForTimeout(gap)
        await page.mouse.click(at.x, at.y, { clickCount: gap < 500 ? 2 : 1 })
        await expect(queue(page).getByRole('form')).toHaveCount(0)
        expect(await tops(page)).toEqual(before)
        expect(await item(page, 0).evaluate((e) => e.contains(document.activeElement)), 'focus stays in the card').toBe(true)
        expect(posts).toEqual([])
      })
    }

    test('a replaced record, its Undo and a failed reject: a second press on "Try again" confirms nothing', async ({ page }) => {
      const { posts, state } = await open(page)
      state.manual.push({ id: 'mp1', occurrence_id: 'occ-host', version: 1, amount: eur('20.00'), paid_on: '2026-11-12', replaced_by_match_id: null, note: null, created_at: now })
      await page.route(/\/payment-matches\/p\/confirm-replacing$/, (r) => {
        posts.push('confirm-replacing:p')
        const m = state.matches.find((x) => x.id === 'p')!
        const saved = { ...m, state: 'confirmed', version: m.version + 1, counts_as_evidence: true, decided_by: me, decided_at: now,
          history: [{ action: 'confirmed', state: 'confirmed', amount: m.amount, by: me, reason: null, at: now, replaced_manual_payment_ids: ['mp1'] }] }
        state.matches = state.matches.map((x) => (x.id === 'p' ? saved : x))
        return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(saved) })
      })
      await page.reload()
      await item(page, 0).getByRole('button', { name: 'This is the payment I recorded' }).click()
      await item(page, 0).getByRole('button', { name: 'Confirm and replace my record' }).click()
      await queue(page).getByRole('listitem').first().getByRole('button', { name: 'Undo: bring my record back' }).click()
      await expect(item(page, 0).getByRole('button', { name: 'Reject', exact: true })).toBeVisible()
      let failed = false
      await page.route(/\/payment-matches\/p\/reject$/, (r) => {
        if (failed) return r.fallback()
        failed = true
        return r.abort('connectionfailed')
      })
      await item(page, 0).getByRole('button', { name: 'Reject', exact: true }).click()
      await pressTwice(page, item(page, 0).getByRole('button', { name: 'Try again' }), () => expect(item(page, 0)).toContainText('Rejected: Server hosting'), posts, ['confirm-replacing:p', 'unconfirm:p', 'reject:p'])
    })

    // Notices above the list, at the top of the page (where the browser does not hold the scroll position itself): the
    // card the person pressed on stays where it was, whatever appears, shrinks or disappears above it.
    const RUN = { candidates: 4, confirmed: 0, suggested: 3, dropped: 0, skipped: 0 }
    const complete = { ran: true, failed: false, at: now, run: { ...RUN, rules_incomplete: false, rules_incomplete_reasons: [] } }
    const unknown = { ran: false, failed: false, at: null, run: null }
    const incomplete = { ran: true, failed: false, at: now, run: { ...RUN, rules_incomplete: true, rules_incomplete_reasons: ['evaluation_budget', 'time_limit', 'cancelled', 'evaluation_errors', 'rules_skipped'] } }
    for (const n of [
      { name: 'the lost-match list failing (appears)', before: complete, after: complete, lost: ['ok', 'fail'] },
      { name: '"Rules incomplete" and the lost-match failure (two appear)', before: complete, after: incomplete, lost: ['ok', 'fail'] },
      { name: '"Last run not known yet" (disappears)', before: unknown, after: complete, lost: ['ok', 'ok'] },
      { name: '"Rules incomplete" (disappears)', before: incomplete, after: complete, lost: ['ok', 'ok'] },
      { name: '"Rules incomplete" for "not known yet" (shrinks)', before: incomplete, after: unknown, lost: ['ok', 'ok'] },
    ]) {
      test('a second press with a notice above the list: ' + n.name, async ({ page }) => {
        const fake = await stub(page)
        fake.state.matches = independent()
        let decided = 0
        await page.route('**/api/v1/payment-matching/runs/latest', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(decided ? n.after : n.before) }))
        await page.route(/\/api\/v1\/payment-matches\?.*needs_review/, (r) =>
          n.lost[decided ? 1 : 0] === 'fail' ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'It failed.' } }) }) : r.fallback())
        await page.route(/\/payment-matches\/[a-z]+\/confirm$/, (r) => {
          decided++
          return r.fallback()
        })
        await page.goto('/matches')
        await expect(queue(page).getByRole('article')).toHaveCount(4)
        await expect(queue(page)).toContainText('Gym membership')
        // No scroll anchoring from the browser, as in Safari: a phone has to scroll a little to reach the button at all.
        await page.addStyleTag({ content: '* { overflow-anchor: none !important }' })
        // The second card where its Confirm is on screen without scrolling, else the first.
        const second = (await item(page, 1).getByRole('button', { name: 'Confirm', exact: true }).boundingBox())!
        const i = second.y + second.height < size.height - 90 ? 1 : 0
        const confirm = item(page, i).getByRole('button', { name: 'Confirm', exact: true })
        await confirm.evaluate((e, limit) => window.scrollBy(0, Math.max(0, e.getBoundingClientRect().bottom - limit)), size.height - 90)
        const b = (await confirm.boundingBox())!
        const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
        const place = () => item(page, i).evaluate((e) => Math.round(e.getBoundingClientRect().top))
        const before = await place()
        await page.mouse.click(at.x, at.y)
        await expect(item(page, i)).toContainText('Confirmed:')
        // The failed list is tried again before it says so.
        if (n.lost[1] === 'fail') await expect(page.getByTestId('lost-state')).toContainText('Could not check', { timeout: 15_000 })
        await page.waitForTimeout(700)
        await page.mouse.click(at.x, at.y)
        await page.waitForTimeout(300)
        expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1)
        expect(fake.posts).toEqual(['confirm:' + 'pq'[i]])
      })
    }

    // The page's own scroll is reported a frame after it is made: a second notice in between must not move the card
    // either. The two blocks stand for notices, so that the frame each one arrives in is certain.
    for (const change of ['appear', 'disappear'] as const) {
      test('two notices that ' + change + ' in consecutive frames do not move the pressed card', async ({ page }) => {
        await open(page)
        const place = await pressedCard(page)
        if (change === 'disappear') {
          for (const id of ['n1', 'n2']) await addNotice(page, id)
          await frames(page)
        }
        const before = await place()
        await page.evaluate((change) => new Promise<void>((done) => {
          const step = (id: string) => {
            if (change === 'disappear') return document.getElementById(id)!.remove()
            const block = document.createElement('div')
            block.style.height = '80px'
            document.querySelector('[role="list"][aria-label="To review"]')!.before(block)
          }
          step('n1')
          // Made after the page's own observer, so it is told of the first notice after the page has scrolled for it. The
          // message then arrives before the next frame reports that scroll.
          const after = new ResizeObserver(() => {
            after.disconnect()
            const channel = new MessageChannel()
            channel.port1.onmessage = () => {
              step('n2')
              done()
            }
            channel.port2.postMessage(null)
          })
          after.observe(document.body)
        }), change)
        await frames(page)
        expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1)
      })
    }

    // Deciding starts the check again, so its notice changes in the moment the decided card takes the focus.
    for (const then of ['fails again', 'works'] as const) {
      test('matches decided while "Could not check" is showing stay in place; the check then ' + then, async ({ page }) => {
        const fake = await stub(page)
        fake.state.matches = independent()
        let broken = true
        // A 400, which the page does not try again (lib/query.ts), so it says at once that it could not check. The test
        // holds the check that a decision starts, so that the card is measured while it is in flight.
        let held = Promise.resolve()
        await page.route(/\/api\/v1\/payment-matches\?.*needs_review/, async (r) => {
          if (!broken) return r.fallback()
          await held
          await r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { code: 'invalid_request', message: 'It failed.' } }) })
        })
        await page.goto('/matches')
        await expect(queue(page)).toContainText('Gym membership')
        const note = page.getByTestId('lost-state')
        for (let i = 0; i < 3; i++) {
          broken = true
          // "works" takes the notice away for good, so it is brought back for the next card.
          if (then === 'works' && i > 0) {
            await page.reload()
            await expect(queue(page).getByRole('article')).toHaveCount(4 - i)
          }
          await expect(note).toContainText('Could not check')
          const card = queue(page).locator(':scope > [role="listitem"]').nth(then === 'works' ? 0 : i)
          const at = await spot(card.getByRole('button', { name: 'Confirm', exact: true }))
          const place = () => card.evaluate((e) => Math.round(e.getBoundingClientRect().top))
          const before = await place()
          broken = then === 'fails again'
          let answer = () => {}
          held = new Promise((resolve) => (answer = resolve))
          const again = broken ? page.waitForResponse(/\/api\/v1\/payment-matches\?.*needs_review/) : null
          await page.mouse.click(at.x, at.y)
          await expect(card).toContainText('Confirmed:')
          await frames(page)
          expect(Math.abs((await place()) - before), 'while it is checked again').toBeLessThanOrEqual(1)
          answer()
          await again
          if (broken) await expect(note).toContainText('Could not check')
          else await expect(note).toHaveCount(0)
          await frames(page)
          expect(Math.abs((await place()) - before), 'afterwards').toBeLessThanOrEqual(1)
          await page.mouse.click(at.x, at.y)
        }
        expect(fake.posts).toEqual(['confirm:p', 'confirm:q', 'confirm:r'])
      })
    }

    // The same moment without its race: the notice goes and the focus moves in one task, before the page is laid out.
    // Without the style of pressedCard, so the browser's own scroll anchoring must not make up for it a second time.
    for (const from of ['top', 'bottom'] as const) {
      test('a notice that goes as the focus moves inside the pressed card does not move it, at the ' + from + ' of the page', async ({ page }) => {
        await open(page)
        const card = queue(page).locator(':scope > [role="listitem"]').nth(from === 'top' ? 0 : 3)
        const place = () => card.evaluate((e) => Math.round(e.getBoundingClientRect().top))
        for (const id of ['n1', 'n2', 'n3']) await addNotice(page, id)
        await page.evaluate((y) => window.scrollTo(0, y), from === 'top' ? 0 : 1e6)
        await frames(page)
        await card.dispatchEvent('pointerdown')
        const before = await place()
        for (const id of ['n1', 'n2', 'n3']) {
          await card.evaluate((e, id) => {
            document.getElementById(id)!.remove()
            const article = e.querySelector('article')!
            if (article.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
            article.focus({ preventScroll: true })
          }, id)
          await frames(page)
          expect(Math.abs((await place()) - before), id).toBeLessThanOrEqual(1)
        }
        // And back again, now that the page has been scrolled.
        for (const id of ['n4', 'n5']) {
          await addNotice(page, id)
          await frames(page)
          expect(Math.abs((await place()) - before), id).toBeLessThanOrEqual(1)
        }
      })
    }

    test('room left above the list goes with a new window width', async ({ page }) => {
      await open(page)
      await addNotice(page, 'n1')
      const place = await pressedCard(page)
      const before = await place()
      await page.evaluate(() => document.getElementById('n1')!.remove())
      await frames(page)
      expect(Math.abs((await place()) - before), 'the card stays').toBeLessThanOrEqual(1)
      const room = () => queue(page).evaluate((e) => parseFloat(getComputedStyle(e).paddingTop))
      expect(await room(), 'by room above the list').toBeGreaterThan(40)
      await page.setViewportSize({ width: size.width + 60, height: size.height })
      await expect.poll(room).toBe(0)
    })

    for (const gap of [80, 1500]) {
      test('a second click ' + gap + ' ms after Undo on a rejected card decides nothing', async ({ page }) => {
        const { posts } = await open(page)
        await item(page, 0).getByRole('button', { name: 'Reject', exact: true }).click()
        const at = await spot(item(page, 0).getByRole('button', { name: 'Undo this rejection' }))
        const before = await tops(page)
        await page.mouse.click(at.x, at.y)
        await page.waitForTimeout(gap)
        await page.mouse.click(at.x, at.y, { clickCount: 2 })
        await expect(item(page, 0).getByRole('button', { name: 'Reject', exact: true })).toBeVisible()
        await page.mouse.click(at.x, at.y)
        expect(posts).toEqual(['reject:p', 'unreject:p'])
        expect(await tops(page)).toEqual(before)
      })
    }

    // A busy browser can take several frames to report a size: the card is back in place before anything else can run.
    test('a notice is made up for at once, not a frame later', async ({ page }) => {
      await open(page)
      const card = queue(page).locator(':scope > [role="listitem"]').first()
      await card.dispatchEvent('pointerdown')
      const moved = await card.evaluate(async (e) => {
        const top = () => e.getBoundingClientRect().top
        const before = top()
        const block = document.createElement('div')
        block.style.height = '80px'
        const out: number[] = []
        for (const change of [() => e.parentElement!.before(block), () => (block.style.height = '30px'), () => block.remove()]) {
          change()
          await Promise.resolve()
          out.push(Math.abs(Math.round(top() - before)))
        }
        return out
      })
      expect(moved).toEqual([0, 0, 0])
    })

    // Below lg the page goes to the notice instead, which does not stick to the top there.
    if (size.width >= 1024) test('the session ending makes up for its notice once', async ({ page }) => {
      await open(page)
      const card = queue(page).locator(':scope > [role="listitem"]').nth(1)
      await page.evaluate(() => window.scrollTo(0, 200))
      await frames(page)
      // The page is only kept for something typed on it.
      await openReason(page, 1)
      await item(page, 1).getByLabel('Reason (optional)').fill('Not this one')
      const before = await card.evaluate((e) => Math.round(e.getBoundingClientRect().top))
      await page.route('**/api/v1/**', (r) => r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ code: 'unauthenticated', message: 'Sign in.', request_id: 'req_e2e' }) }))
      await item(page, 1).getByRole('button', { name: 'Reject now' }).click()
      await expect(page.locator('[data-session-ended]')).toBeVisible()
      await frames(page)
      expect(Math.abs((await card.evaluate((e) => Math.round(e.getBoundingClientRect().top))) - before)).toBeLessThanOrEqual(1)
    })

    test('a person who scrolls away and back after a notice is followed, not pulled back', async ({ page }) => {
      await open(page)
      const place = await pressedCard(page)
      await addNotice(page, 'n1')
      await frames(page)
      // Where the page scrolled itself to for the first notice.
      const kept = await page.evaluate(() => window.scrollY)
      for (const y of [kept + 120, kept]) {
        await page.evaluate((y) => window.scrollTo(0, y), y)
        await frames(page)
      }
      expect(await page.evaluate(() => window.scrollY)).toBe(kept)
      const before = await place()
      await addNotice(page, 'n2')
      await frames(page)
      expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1)
    })

    test('what changes in the background moves no card: new suggestions go to the end', async ({ page }) => {
      const { state } = await open(page)
      await page.route('**/api/v1/payment-matching/runs', (r) => {
        // One suggestion disappears, one arrives that sorts first, and one competes with a card already shown.
        state.matches = [
          ...independent().map((m) => (m.id === 'r' ? { ...m, state: 'rejected' } : m)),
          match('t', 'occ-host', { id: '01JD40PRESS00000000000000T', date: '2026-11-17', account: BILLS, counterparty: null, description: 'INVOICE T', amount: eur('-20.00') }),
        ].reverse()
        return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ candidates: 1, confirmed: 0, suggested: 1, dropped: 1, skipped: 0, rules_incomplete: false, rules_incomplete_reasons: [] }) })
      })
      await expect(queue(page).getByRole('listitem')).toHaveCount(4)
      const before = await tops(page)
      await page.getByRole('button', { name: /Run matching/ }).click()
      await expect(queue(page).getByRole('listitem')).toHaveCount(5)
      await expect(item(page, 2)).toContainText('No longer waiting')
      await expect(item(page, 4)).toContainText('INVOICE T')
      await expect(item(page, 0)).toContainText('2 compete')
      // No card goes up. The notice about the run (the person's own press) pushes the whole list down; the "compete"
      // warning may add one line to the first card (a phone). No card moves otherwise.
      const after = (await tops(page)).slice(0, 4)
      const shifts = after.map((t, i) => t - before[i]!)
      expect(shifts[0]).toBeGreaterThanOrEqual(0)
      const line = shifts[1]! - shifts[0]!
      expect(line).toBeGreaterThanOrEqual(0)
      expect(line).toBeLessThan(40)
      expect(shifts.slice(1)).toEqual([shifts[1], shifts[1], shifts[1]])
    })
  })
}

test.describe('decided cards', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('"Reject both" leaves one decided card; a confirmed group\'s other transaction moves to a card of its own at the end', async ({ page }) => {
    const { posts } = await stub(page)
    await page.goto('/matches')
    const items = queue(page).getByRole('listitem')
    await expect(items).toHaveCount(3)
    await item(page, 1).getByRole('button', { name: 'Confirm selected' }).click()
    await expect(items).toHaveCount(4)
    await expect(item(page, 1)).toContainText('Confirmed: Server hosting')
    await expect(item(page, 1)).toContainText('Another suggestion for this payment is further down the list.')
    await expect(item(page, 1).getByRole('button', { name: /Confirm|Reject/ }).filter({ hasNotText: 'Undo' })).toHaveCount(0)
    await expect(item(page, 3).getByTestId('already-paid')).toBeVisible()
    await axe(page, 'matches with a decided card')
    await shot(page, 'matches-decided-1440', true)
    expect(posts).toEqual(['confirm:a'])
  })

  test('"Reject both now" pressed twice rejects the two of its card only', async ({ page }) => {
    const { posts } = await stub(page)
    await page.goto('/matches')
    await item(page, 1).getByRole('button', { name: 'Reject both…' }).click()
    const at = await spot(item(page, 1).getByRole('button', { name: 'Reject both now' }))
    const before = await tops(page)
    await page.mouse.click(at.x, at.y)
    await page.waitForTimeout(80)
    await page.mouse.click(at.x, at.y, { clickCount: 2 })
    await expect(item(page, 1)).toContainText('Rejected: Server hosting')
    await page.mouse.click(at.x, at.y)
    expect(await tops(page)).toEqual(before)
    expect(posts).toEqual(['reject-group:a@1,b@1'])
  })
})

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  for (const theme of ['light', 'dark'] as const) {
    test('decided and open cards read apart, ' + size.width + ' ' + theme, async ({ page }) => {
      await page.setViewportSize(size)
      await page.emulateMedia({ colorScheme: theme })
      await open(page)
      await item(page, 0).getByRole('button', { name: 'Confirm', exact: true }).click()
      await item(page, 1).getByRole('button', { name: 'Reject', exact: true }).click()
      await expect(item(page, 1)).toContainText('Rejected: Electricity')
      // The toasts would cover the cards in the capture.
      await page.addStyleTag({ content: '[data-toast] { display: none !important }' })
      await noOverflow(page)
      await axe(page, 'decided cards ' + size.width + ' ' + theme)
      // A decided card is a border on the page's own ground, darker than an open card in the dark theme too.
      const ground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
      await expect(item(page, 0)).toHaveCSS('background-color', ground)
      await expect(item(page, 2)).not.toHaveCSS('background-color', ground)
      await expect(item(page, 0).getByTestId('cards-left')).toContainText('2 cards left to review below.')
      await expect(item(page, 0).getByText('goes to the next one.')).toBeVisible({ visible: size.width >= 1024 })
      await item(page, 0).evaluate((e) => e.scrollIntoView({ block: 'start' }))
      await shot(page, 'decided-' + size.width + '-' + theme)
    })
  }
}

test.describe('the foot, Undo and J on a decided card', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('the foot counts the open cards below, and says nothing of J where no open card follows', async ({ page }) => {
    await open(page)
    const press = (i: number) => item(page, i).getByRole('button', { name: 'Confirm', exact: true }).click()
    await press(3)
    await expect(item(page, 3)).toContainText('Confirmed: Streaming service')
    await expect(item(page, 3).getByTestId('cards-left')).toHaveCount(0)
    await press(0)
    await expect(item(page, 0).getByTestId('cards-left')).toContainText('2 cards left to review below. J goes to the next one.')
    await press(1)
    await expect(item(page, 0).getByTestId('cards-left')).toContainText('1 card left to review below.')
    await page.keyboard.press('j')
    await expect(item(page, 2)).toBeFocused()
    await page.keyboard.press('c')
    await expect(item(page, 2)).toContainText('Confirmed: Gym membership')
    await expect(page.getByTestId('cards-left')).toHaveCount(0)
  })

  for (const [button, done] of [['Confirm', 'Payment confirmed'], ['Reject', 'Rejected: Server hosting']] as const) {
    test('Undo on the card after ' + button + ' closes the notification that offered the same Undo', async ({ page }) => {
      const { posts } = await open(page)
      await item(page, 0).getByRole('button', { name: button, exact: true }).click()
      await expect(toast(page, done)).toBeVisible()
      await item(page, 0).getByRole('button', { name: /^Undo/ }).click()
      await expect(toast(page, 'Undone: Server hosting is a suggestion again')).toBeVisible()
      await expect(toast(page, done)).toHaveCount(0)
      await expect(page.locator('[data-toast]')).toHaveCount(1)
      expect(posts).toHaveLength(2)
    })
  }

  test('an Undo refused by the server leaves the keyboard focus on its card', async ({ page }) => {
    await open(page)
    await page.route(/\/payment-matches\/p\/unconfirm$/, (r) =>
      r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'match_undo_window_closed', message: 'raw', request_id: 'r1' }) }))
    await page.keyboard.press('j')
    await page.keyboard.press('c')
    await expect(item(page, 0)).toContainText('Confirmed: Server hosting')
    await item(page, 0).getByRole('button', { name: /^Undo/ }).focus()
    await page.keyboard.press('Enter')
    await expect(toast(page, 'Not undone: Server hosting')).toBeVisible()
    await expect(item(page, 0).getByRole('button', { name: /^Undo/ })).toHaveCount(0)
    await expect(item(page, 0)).toBeFocused()
    await page.waitForTimeout(500)
    await expect(item(page, 0)).toBeFocused()
    await page.keyboard.press('j')
    await expect(item(page, 1)).toBeFocused()
  })

  for (const height of [900, 600]) {
    test('at 200 % text in a window ' + height + ' px high, J shows a card from its top', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height })
      await stub(page)
      await page.goto('/matches')
      await expect(queue(page).getByRole('article')).toHaveCount(3)
      await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
      for (const i of [0, 1, 2]) {
        await page.keyboard.press('j')
        await expect(item(page, i)).toBeFocused()
        const b = (await item(page, i).boundingBox())!
        expect(b.y, 'card ' + i + ' shows its top').toBeGreaterThanOrEqual(0)
        if (b.height > height) expect(b.y, 'card ' + i + ' starts at the top').toBeLessThanOrEqual(40)
      }
      await shot(page, 'j-200-' + height)
    })
  }
})

// A decided card keeps the height it had while it was open, so nothing moves under a second press. The room closes once
// the card is off the screen and the page stands still; nothing on the screen moves then (ADR-0101, point 12).
const queueOf = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const id = 'room' + String.fromCharCode(97 + i)
    OCC['occ-' + id] = { name: 'Commitment ' + (i + 1), kind: 'service', due: '2026-11-22', amount: eur('20.00') }
    return match(id, 'occ-' + id, { id: '01JD40R00M00000000000000' + String(i).padStart(2, '0'), date: '2026-11-16', account: BILLS, counterparty: null, description: 'INVOICE ' + (i + 1), amount: eur('-20.00') })
  })
const heights = (page: Page) => queue(page).locator(':scope > [role="listitem"]').evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().height)))
/** Scrolls so that the card is at the top of the screen, and says where every card on the screen is in that same moment. */
const scrollToCard = (page: Page, i: number) => queue(page).locator(':scope > [role="listitem"]').evaluateAll((all, i) => {
  all[i]!.scrollIntoView({ block: 'start', behavior: 'instant' })
  return all.map((e) => Math.round(e.getBoundingClientRect().top))
}, i)
const onScreen = (page: Page) => queue(page).locator(':scope > [role="listitem"]').evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().top)))
async function openRoom(page: Page) {
  const fake = await stub(page)
  fake.state.matches = queueOf(14)
  await page.goto('/matches')
  await expect(queue(page).getByRole('article')).toHaveCount(14)
  await expect(queue(page)).toContainText('Commitment 14')
  return fake
}
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  for (const theme of ['light', 'dark'] as const) {
    for (const motion of ['no-preference', 'reduce'] as const) {
      const at = size.width + '-' + theme + (motion === 'reduce' ? '-reduced' : '')
      test('the room of decided cards closes off the screen and moves nothing on it, ' + at, async ({ page }) => {
        await page.setViewportSize(size)
        await page.emulateMedia({ colorScheme: theme, reducedMotion: motion })
        const { posts } = await openRoom(page)
        await page.addStyleTag({ content: '[data-toast] { display: none !important }' })
        const before = await tops(page)
        const held = await heights(page)
        const decide = async (i: number) => {
          await item(page, i).getByRole('button', { name: 'Confirm', exact: true }).click()
          await expect(item(page, i)).toContainText('Confirmed: Commitment ' + (i + 1))
        }
        await decide(0)
        // On a phone two cards fit, on a desktop window all three.
        if (size.width > 1000) for (const i of [1, 2]) await decide(i)
        await scrollToCard(page, 0)
        await page.waitForTimeout(600)
        expect(await tops(page), 'a decided card on the screen keeps its room').toEqual(before)
        await shot(page, 'room-held-' + at)
        if (size.width < 1000) for (const i of [1, 2]) await decide(i)

        // Card 9 is under the pointer; the three decided ones are far above.
        await page.mouse.move(size.width / 3, 120)
        const seen = await scrollToCard(page, 8)
        await expect.poll(async () => (await heights(page)).slice(0, 3).every((h, i) => h < held[i]! - 20), { message: 'the room closed' }).toBe(true)
        const now = await onScreen(page)
        for (const i of [8, 9, 10]) expect(Math.abs(now[i]! - seen[i]!), 'card ' + (i + 1) + ' stays where it was').toBeLessThanOrEqual(1)
        expect((await heights(page)).slice(3), 'open cards keep their height').toEqual(held.slice(3))
        await item(page, 8).getByRole('button', { name: 'Confirm', exact: true }).click()
        await expect(item(page, 8)).toContainText('Confirmed: Commitment 9')
        expect(posts.at(-1)).toBe('confirm:roomi')

        // Back up: the decided cards are only as tall as what they say, and stay so.
        await scrollToCard(page, 0)
        await page.waitForTimeout(400)
        await noOverflow(page)
        await shot(page, 'room-closed-' + at)
        // A decision below the screen closes as well, without a scroll.
        expect((await heights(page))[8]).toBeLessThan(held[8]! - 20)
      })
    }

    test('J moves on while the room above closes: the focused card stays still, ' + size.width + ' ' + theme, async ({ page }) => {
      await page.setViewportSize(size)
      await page.emulateMedia({ colorScheme: theme })
      const { posts } = await openRoom(page)
      const held = await heights(page)
      for (let i = 0; i < 10; i++) {
        await page.keyboard.press('j')
        await expect(item(page, i)).toBeFocused()
        const top = (await item(page, i).boundingBox())!.y
        await page.waitForTimeout(350)
        expect(Math.abs((await item(page, i).boundingBox())!.y - top), 'card ' + (i + 1)).toBeLessThanOrEqual(1)
        await page.keyboard.press('c')
        await expect(item(page, i)).toContainText('Confirmed: Commitment ' + (i + 1))
        await expect(item(page, i)).toBeFocused()
        expect(Math.abs((await item(page, i).boundingBox())!.y - top), 'card ' + (i + 1) + ' once decided').toBeLessThanOrEqual(1)
      }
      expect(posts).toHaveLength(10)
      await page.keyboard.press('j')
      await expect.poll(async () => (await heights(page))[0]!).toBeLessThan(held[0]! - 20)
      // The one decision that can still be undone comes back in place, at its full height.
      await item(page, 9).getByRole('button', { name: /^Undo/ }).click()
      await expect(item(page, 9).getByRole('button', { name: 'Confirm', exact: true })).toBeVisible()
    })
  }
}

// Near the end of the page a shorter card makes the page shorter than the scroll: the browser pulls the scroll back by
// itself, and that must not be made up for a second time.
for (const size of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test('the room of decided cards closing at the end of the page moves nothing, ' + size.width, async ({ page }) => {
    await page.setViewportSize(size)
    const { posts } = await openRoom(page)
    await page.addStyleTag({ content: '[data-toast] { display: none !important }' })
    const held = await heights(page)
    for (const i of [0, 1]) {
      await item(page, i).getByRole('button', { name: 'Confirm', exact: true }).click()
      await expect(item(page, i)).toContainText('Confirmed: Commitment ' + (i + 1))
    }
    await page.mouse.move(size.width / 3, 120)
    const seen = await queue(page).locator(':scope > [role="listitem"]').evaluateAll((all) => {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
      return all.map((e) => Math.round(e.getBoundingClientRect().top))
    })
    const confirm = (await item(page, 13).getByRole('button', { name: 'Confirm', exact: true }).boundingBox())!
    await expect.poll(async () => (await heights(page)).slice(0, 2).every((h, i) => h < held[i]! - 20), { message: 'the room closed' }).toBe(true)
    const now = await onScreen(page)
    for (const i of [11, 12, 13]) expect(Math.abs(now[i]! - seen[i]!), 'card ' + (i + 1) + ' stays where it was').toBeLessThanOrEqual(1)
    await page.mouse.click(confirm.x + confirm.width / 2, confirm.y + confirm.height / 2)
    await expect(item(page, 13)).toContainText('Confirmed: Commitment 14')
    expect(posts.at(-1)).toBe('confirm:roomn')
  })
}

// Undo of a rejection (D-REJECT-UNDO), wherever the page offers it. The real server's side is in journey.spec.ts.
const RULE = 'You can undo this until you decide another match or something else changes this occurrence.'
const refuse = (page: Page) => page.route(/\/payment-matches\/e\/unreject$/, (r) =>
  r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'match_undo_window_closed', message: 'raw server text', request_id: 'r1' }) }))
/** Every part of it is on the screen and is what a press there would reach. */
async function reachable(button: ReturnType<Page['locator']>, what: string) {
  await expect(button, what).toBeInViewport({ ratio: 1 })
  expect(await button.evaluate((e) => {
    const b = e.getBoundingClientRect()
    return e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
  }), what + ' can be pressed').toBe(true)
}
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  for (const theme of ['light', 'dark'] as const) {
    const at = size.width + '-' + theme
    test.describe('undo a rejection, ' + at, () => {
      test.use({ viewport: size, colorScheme: theme, deviceScaleFactor: size.width < 500 ? 2 : 1 })

      test('Reject takes one step; the card and the toast offer Undo, and Undo on the card brings the suggestion back in place', async ({ page }) => {
        const { posts } = await stub(page)
        await page.goto('/matches')
        await expect(queue(page).getByRole('article')).toHaveCount(3)
        const reject = item(page, 2).getByRole('button', { name: 'Reject', exact: true })
        if (size.width < 500) expect((await reject.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        await reject.click()
        await expect(item(page, 2)).toContainText('Rejected: Electricity')
        await expect(toast(page, 'Rejected: Electricity, November 2026')).toContainText(RULE)
        const undo = item(page, 2).getByRole('button', { name: 'Undo this rejection' })
        await expect(undo).toBeVisible()
        await noOverflow(page)
        await shot(page, 'undo-rejected-' + at)
        await axe(page, 'a rejected card ' + at)
        await undo.click()
        await expect(toast(page, 'Undone: Electricity is a suggestion again')).toBeVisible()
        await expect(toast(page, 'Rejected: Electricity')).toHaveCount(0)
        await expect(item(page, 2).getByRole('button', { name: 'Confirm', exact: true })).toBeVisible()
        expect(posts).toEqual(['reject:e', 'unreject:e'])
        await shot(page, 'undo-undone-' + at)
      })

      test('Undo in the toast; a refused one says why and goes away', async ({ page }) => {
        const { posts } = await stub(page)
        await page.goto('/matches')
        const reject = item(page, 2).getByRole('button', { name: 'Reject', exact: true })
        await reject.click()
        const done = toast(page, 'Rejected: Electricity, November 2026')
        await clickInToast(page, done, 'Undo')
        await expect(toast(page, 'Undone: Electricity is a suggestion again')).toBeVisible()
        expect(posts).toEqual(['reject:e', 'unreject:e'])
        await refuse(page)
        await reject.click()
        await clickInToast(page, done, 'Undo')
        await expect(done).toContainText('Not undone. Another match was decided or corrected since, or this occurrence changed. It stays rejected.')
        await expect(done).not.toContainText('raw server text')
        await expect(done).not.toContainText('You can undo this')
        await expect(done.getByRole('button', { name: 'Undo' })).toHaveCount(0)
        await expect(done.getByRole('button', { name: 'Dismiss notification' })).toBeFocused()
        await shot(page, 'undo-refused-' + at)
      })

      test('a refused Undo on the card stays until it is dismissed and names the match', async ({ page }) => {
        await stub(page)
        await refuse(page)
        await page.goto('/matches')
        await item(page, 2).getByRole('button', { name: 'Reject', exact: true }).click()
        await item(page, 2).getByRole('button', { name: 'Undo this rejection' }).click()
        const refused = toast(page, 'Not undone: Electricity, November 2026')
        await expect(refused).toContainText('It stays rejected.')
        await expect(toast(page, 'Rejected: Electricity')).toHaveCount(0)
        await page.mouse.move(5, 5)
        await page.waitForTimeout(5500)
        await expect(refused).toBeVisible()
        await shot(page, 'undo-card-refused-' + at)
      })
      test('a refused Undo after a match of another commitment was decided since says so, and what stands', async ({ page }) => {
        const { posts } = await stub(page)
        await refuse(page)
        await page.goto('/matches')
        await item(page, 2).getByRole('button', { name: 'Reject', exact: true }).click()
        await expect(item(page, 2)).toContainText('Rejected: Electricity')
        // Another commitment's suggestion is decided in another tab: this page does not know of it, the server does.
        const other = await page.context().newPage()
        const { posts: otherPosts } = await stub(other)
        await other.goto('/matches')
        await card(other, 'Server hosting').getByRole('button', { name: 'Reject both…' }).click()
        await card(other, 'Server hosting').getByRole('button', { name: 'Reject both now' }).click()
        await expect(toast(other, 'Rejected 2 suggestions for Server hosting')).toBeVisible()
        expect(otherPosts.filter((p) => p.startsWith('reject-group:'))).toHaveLength(1)
        const done = toast(page, 'Rejected: Electricity, November 2026')
        await clickInToast(page, done, 'Undo')
        await expect(done).toContainText('Not undone. Another match was decided or corrected since, or this occurrence changed. It stays rejected.')
        const refused = done
        await expect(refused).not.toContainText('raw server text')
        await expect(item(page, 2)).toContainText('Rejected: Electricity')
        expect(posts).toEqual(['reject:e'])
      })

      test('a payment recorded by hand on the same occurrence ends the Undo of its rejection', async ({ page }) => {
        const fake = await stub(page)
        // A second suggestion for the Rent occurrence whose confirmed match lost its bank transaction.
        fake.state.matches.push(match('x', 'occ-rent', { id: '01JD40RENT00000000000009999', date: '2026-11-16', account: BILLS, counterparty: null, description: 'RENT AGAIN', amount: eur('-950.00') }))
        await page.goto('/matches')
        await queue(page).getByRole('article').filter({ hasText: 'RENT AGAIN' }).getByRole('button', { name: 'Reject', exact: true }).click()
        await expect(toast(page, 'Rejected: Rent')).toBeVisible()
        const undo = page.getByRole('main').getByRole('button', { name: 'Undo this rejection' })
        await expect(undo.first()).toBeVisible()
        await page.getByRole('button', { name: 'Keep, it was paid' }).click()
        await expect(toast(page, 'Payment recorded')).toBeVisible()
        await expect(toast(page, 'Rejected: Rent')).toHaveCount(0)
        await expect(undo).toHaveCount(0)
      })

      test('the next decision ends the Undo of the one before: one toast, one card that offers it', async ({ page }) => {
        const { posts } = await open(page)
        await item(page, 0).getByRole('button', { name: 'Reject', exact: true }).click()
        await expect(item(page, 0).getByRole('button', { name: 'Undo this rejection' })).toBeVisible()
        await item(page, 1).getByRole('button', { name: 'Reject', exact: true }).click()
        await expect(toast(page, 'Rejected: Electricity')).toBeVisible()
        await expect(toast(page, 'Rejected: Server hosting')).toHaveCount(0)
        await expect(item(page, 0).getByRole('button')).toHaveCount(0)
        await expect(item(page, 1).getByRole('button', { name: 'Undo this rejection' })).toBeVisible()
        expect(posts).toEqual(['reject:p', 'reject:q'])
        await shot(page, 'undo-two-rejects-' + at)
      })

      test('Reject both is one request, and Undo both on the card or under Recently decided brings both back', async ({ page }) => {
        const { posts } = await stub(page)
        await page.goto('/matches')
        const both = async () => {
          await item(page, 1).getByRole('button', { name: 'Reject both…' }).click()
          await expect(item(page, 1).getByLabel('Reason (optional)')).toBeFocused()
        }
        await both()
        await expect(item(page, 1).getByRole('form', { name: 'Reject both' })).toContainText(RULE)
        await item(page, 1).getByRole('button', { name: 'Reject both now' }).scrollIntoViewIfNeeded()
        await noOverflow(page)
        await shot(page, 'undo-both-form-' + at)
        await item(page, 1).getByRole('button', { name: 'Reject both now' }).click()
        await expect(toast(page, 'Rejected 2 suggestions for Server hosting')).toContainText(RULE)
        await expect(toast(page, 'Rejected 2 suggestions').getByRole('button', { name: 'Undo both', exact: true })).toBeVisible()
        const undo = item(page, 1).getByRole('button', { name: 'Undo both rejections' })
        await expect(undo).toBeVisible()
        await shot(page, 'undo-both-' + at)
        await undo.click()
        await expect(item(page, 1).getByRole('radio')).toHaveCount(2)
        await both()
        await item(page, 1).getByRole('button', { name: 'Reject both now' }).click()
        const recent = page.getByRole('region', { name: 'Recently decided' })
        await expect(recent.getByRole('button', { name: 'Undo both rejections' })).toHaveCount(2)
        await expect(recent.locator('[data-recent="gym"]').getByRole('button')).toHaveCount(0)
        // Two decisions on one occurrence read alike without the bank's words.
        await expect(recent.locator('[data-recent="a"]')).toContainText('HOSTING INVOICE 11/2026')
        await expect(recent.locator('[data-recent="b"]')).toContainText('CARD 9917 HOSTINGPRO')
        await recent.scrollIntoViewIfNeeded()
        await noOverflow(page)
        await axe(page, 'recently decided ' + at)
        await shot(page, 'undo-recent-' + at)
        await recent.locator('[data-recent="a"]').getByRole('button', { name: 'Undo both rejections' }).click()
        await expect(item(page, 1).getByRole('radio')).toHaveCount(2)
        await expect(recent.getByRole('button', { name: /^Undo/ })).toHaveCount(0)
        expect(posts).toEqual(['reject-group:a@1,b@1', 'unreject-group:a@2,b@2', 'reject-group:a@3,b@3', 'unreject-group:a@4,b@4'])
      })

      test('Closed offers Undo on the latest rejection only', async ({ page }) => {
        const { posts } = await stub(page)
        await page.goto('/matches')
        await item(page, 1).getByRole('button', { name: 'Reject both…' }).click()
        await item(page, 1).getByRole('button', { name: 'Reject both now' }).click()
        await toast(page, 'Rejected 2 suggestions').getByRole('button', { name: 'Dismiss notification' }).click()
        await page.getByRole('button', { name: /^Closed( \d+)?$/ }).click()
        const closed = page.getByTestId('closed-list')
        await expect(closed).toContainText('You can undo your latest rejection')
        await expect(closed.getByRole('button', { name: 'Undo both rejections' })).toHaveCount(2)
        await expect(closed.locator('[data-match-row="stream"]').getByRole('button', { name: /^Undo/ })).toHaveCount(0)
        await noOverflow(page)
        await axe(page, 'closed ' + at)
        await shot(page, 'undo-closed-' + at)
        await closed.locator('[data-match-row="b"]').getByRole('button', { name: 'Undo both rejections' }).click()
        await expect(toast(page, 'Undone: 2 suggestions for Server hosting, November 2026 are back')).toBeVisible()
        await expect(closed.getByRole('button', { name: /^Undo/ })).toHaveCount(0)
        expect(posts).toEqual(['reject-group:a@1,b@1', 'unreject-group:a@2,b@2'])
      })

      test('⋯ offers Reject with a reason, whose field takes every key, with the same Undo', async ({ page }) => {
        const { posts } = await stub(page)
        await page.goto('/matches')
        await openReason(page, 2)
        const reason = item(page, 2).getByLabel('Reason (optional)')
        await page.keyboard.type('jkcx')
        await expect(reason).toHaveValue('jkcx')
        await expect(item(page, 2).getByRole('button', { name: 'Reject with a reason…' })).toHaveCount(0)
        await expect(item(page, 2).locator('[id$="-more"]'), 'no empty box under the form').toBeHidden()
        await item(page, 2).getByRole('button', { name: 'Reject now' }).scrollIntoViewIfNeeded()
        await noOverflow(page)
        await shot(page, 'undo-reason-form-' + at)
        await page.keyboard.press('Escape')
        await expect(item(page, 2).getByRole('button', { name: 'Reject with a reason…' })).toBeFocused()
        expect(posts).toEqual([])
        await page.keyboard.press('Enter')
        await reason.fill('wrong month')
        await item(page, 2).getByRole('button', { name: 'Reject now' }).click()
        await expect(item(page, 2).getByRole('button', { name: 'Undo this rejection' })).toBeVisible()
        expect(posts).toEqual(['reject:e'])
      })
    })
  }
}

// Larger text must not push the toast's buttons off the screen: they were above its top edge once.
for (const size of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  for (const theme of ['light', 'dark'] as const) {
    const at = size.width + '-t200-' + theme
    test('200 % text at ' + size.width + ' px: Undo and Dismiss of the toast stay on the screen, also once refused, ' + theme, async ({ page }) => {
      await page.setViewportSize(size)
      await page.emulateMedia({ colorScheme: theme })
      await stub(page)
      await refuse(page)
      await page.goto('/matches')
      await page.addStyleTag({ content: 'html { font-size: 200% }' })
      await expect(queue(page).getByRole('article')).toHaveCount(3)
      await item(page, 2).getByRole('button', { name: 'Reject', exact: true }).click()
      const done = toast(page, 'Rejected: Electricity, November 2026')
      await reachable(done.getByRole('button', { name: 'Undo', exact: true }), 'Undo')
      await reachable(done.getByRole('button', { name: 'Dismiss notification' }), 'Dismiss')
      await noOverflow(page)
      await shot(page, 'undo-toast-' + at)
      await clickInToast(page, done, 'Undo')
      await expect(done).toContainText('It stays rejected.')
      await reachable(done.getByRole('button', { name: 'Dismiss notification' }), 'Dismiss after a refusal')
      await shot(page, 'undo-toast-refused-' + at)
      await dismissAndWait(page, done)
      await item(page, 1).getByRole('button', { name: 'Reject both…' }).click()
      await item(page, 1).getByRole('button', { name: 'Reject both now' }).click()
      await dismissAndWait(page, toast(page, 'Rejected 2 suggestions'))
      // Recently decided: Undo goes under the words rather than squeeze them to a letter a line.
      const recent = page.getByRole('region', { name: 'Recently decided' })
      for (const id of ['a', 'b']) {
        const row = recent.locator('[data-recent="' + id + '"]')
        await row.scrollIntoViewIfNeeded()
        expect((await row.locator('p').first().boundingBox())!.width, 'the name has room').toBeGreaterThan(120)
      }
      await noOverflow(page)
      await shot(page, 'undo-recent-' + at)
      await item(page, 1).getByRole('button', { name: 'Undo both rejections' }).scrollIntoViewIfNeeded()
      await noOverflow(page)
      await shot(page, 'undo-card-' + at)
      if (size.width !== 320) return
      await page.getByRole('button', { name: /^Closed( \d+)?$/ }).click()
      const undo = page.locator('[data-match-row="a"]').getByRole('button', { name: 'Undo both rejections' })
      expect((await page.locator('[data-match-row="a"] p').first().boundingBox())!.width, 'the facts have room').toBeGreaterThan(120)
      await undo.scrollIntoViewIfNeeded()
      await noOverflow(page)
      await shot(page, 'undo-closed-' + at)
    })
  }
}

// A notification with an action can go while a press is on its way to it. That press must not reach a button behind,
// which here decides a match in one step ("Confirm as a separate payment").
for (const size of [{ width: 360, height: 780 }, { width: 375, height: 812 }, { width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test.describe('a press where a notification just stood, ' + size.width, () => {
    test.use({ viewport: size })

    /** Six suggestions; every occurrence but the first two already has a manual record. */
    async function paidByHand(page: Page) {
      const fake = await stub(page)
      const occurrences = ['occ-host', 'occ-elec', 'occ-gym', 'occ-stream', 'occ-rent', 'occ-rent-oct']
      fake.state.matches = occurrences.map((occ, i) => match('abcdef'[i]!, occ, { id: '01JD40PRESS0000000000000' + i, date: '2026-11-16', account: BILLS, counterparty: null, description: 'INVOICE ' + i, amount: eur('-20.00') }))
      for (const occ of occurrences.slice(2)) fake.state.manual.push({ id: 'mp-' + occ, occurrence_id: occ, version: 1, amount: eur('20.00'), paid_on: '2026-11-12', replaced_by_match_id: null, note: null, created_at: now })
      await page.goto('/matches')
      await expect(queue(page).getByRole('article')).toHaveCount(6)
      // Counts the presses that reach the page.
      // A notification shown in the same place may take the press: it is not the page behind.
      await page.evaluate(() => document.body.addEventListener('click', (e) => {
        if (!(e.target as Element).closest('[data-toast]')) document.body.dataset.presses = String(Number(document.body.dataset.presses ?? 0) + 1)
      }))
      return fake
    }
    const presses = (page: Page) => page.evaluate(() => Number(document.body.dataset.presses ?? 0))
    /** The middle of the notification's Undo, with a one-step Confirm of another card scrolled behind it. */
    async function spotOfUndo(page: Page) {
      const button = page.locator('[data-toast]').getByRole('button', { name: 'Undo', exact: true })
      await expect(button).toBeVisible()
      const b = (await button.boundingBox())!
      const target = item(page, 3).getByRole('button', { name: 'Confirm as a separate payment' })
      const t = (await target.boundingBox())!
      // Where the two columns overlap (phones), press inside both.
      const left = Math.max(b.x, t.x)
      const right = Math.min(b.x + b.width, t.x + t.width)
      const at = { x: right - left > 4 ? (left + right) / 2 : b.x + b.width / 2, y: b.y + b.height / 2 }
      await page.evaluate((d) => window.scrollBy({ top: d, behavior: 'instant' }), t.y + t.height / 2 - at.y)
      return { at, target, behind: right - left > 4 }
    }

    for (const decision of ['Reject', 'Confirm'] as const) {
      test('after the notification of a ' + decision + ' has timed out, a press there does nothing for a moment', async ({ page }) => {
        const { posts } = await paidByHand(page)
        await item(page, 0).getByRole('button', { name: decision, exact: true }).click()
        const { at, behind } = await spotOfUndo(page)
        // Phones put a deciding button in the Undo's column: the check below is then about a real decision.
        if (size.width < 500) expect(behind).toBe(true)
        await page.mouse.move(5, 5)
        // Looked for every frame: the press has to follow the closing closely.
        await page.waitForFunction(() => !document.querySelector('[data-toast]'), undefined, { polling: 'raf', timeout: 15_000 })
        const before = await presses(page)
        await page.mouse.click(at.x, at.y)
        expect(await presses(page), 'the press reached the page').toBe(before)
        expect(posts).toEqual([decision.toLowerCase() + ':a'])
        // Scrolling over the spot still works.
        const y = await page.evaluate(() => scrollY)
        await page.mouse.wheel(0, 40)
        await expect.poll(() => page.evaluate(() => scrollY)).not.toBe(y)
        await page.mouse.wheel(0, -40)
        await expect.poll(() => page.evaluate(() => scrollY)).toBe(y)
        // And a moment later the spot is an ordinary one again.
        await page.waitForTimeout(1100)
        await page.mouse.click(at.x, at.y)
        await expect.poll(() => presses(page)).toBe(before + 1)
        if (behind) await expect.poll(() => posts).toEqual([decision.toLowerCase() + ':a', 'confirm:d'])
      })
    }

    test('a notification closed from elsewhere leaves the same dead spot', async ({ page }) => {
      const { posts } = await paidByHand(page)
      await item(page, 0).getByRole('button', { name: 'Reject', exact: true }).click()
      const { at } = await spotOfUndo(page)
      // Undo on the card, pressed by script: the spot stays where the notification's Undo was.
      await item(page, 0).getByRole('button', { name: 'Undo this rejection' }).evaluate((e) => (e as HTMLElement).click())
      await page.waitForFunction(() => ![...document.querySelectorAll('[data-toast] button')].some((b) => b.textContent?.includes('Undo')), undefined, { polling: 'raf' })
      const before = await presses(page)
      await page.mouse.click(at.x, at.y)
      expect(await presses(page), 'the press reached the page').toBe(before)
      expect(posts).toEqual(['reject:a', 'unreject:a'])
    })

    test('a second press after Undo does nothing; the keyboard and a press elsewhere still work', async ({ page }) => {
      const { posts } = await paidByHand(page)
      await item(page, 0).getByRole('button', { name: 'Reject', exact: true }).click()
      const { at, target } = await spotOfUndo(page)
      await page.mouse.click(at.x, at.y)
      await page.waitForFunction(() => ![...document.querySelectorAll('[data-toast] button')].some((b) => b.textContent?.includes('Undo')), undefined, { polling: 'raf' })
      const before = await presses(page)
      await page.mouse.click(at.x, at.y)
      expect(await presses(page), 'the press reached the page').toBe(before)
      await page.mouse.click(2, size.height / 2)
      expect(await presses(page)).toBe(before + 1)
      expect(posts).toEqual(['reject:a', 'unreject:a'])
      await target.press('Enter')
      await expect.poll(() => posts).toEqual(['reject:a', 'unreject:a', 'confirm:d'])
    })
  })
}

// A finger can be on the notification's Undo when its time runs out: the browser then gives the click to what is behind.
for (const size of [{ width: 360, height: 780 }, { width: 375, height: 812 }, { width: 390, height: 844 }]) {
  test.describe('a touch under way when a notification goes, ' + size.width, () => {
    test.use({ viewport: size, hasTouch: true })

    for (const decision of ['Reject', 'Confirm'] as const) {
      test('a finger on the Undo of a ' + decision + ' as its time runs out decides nothing', async ({ page }) => {
        // The page's timers are ours, so the notification goes exactly while the finger is down.
        await page.clock.install({ time: new Date(now) })
        const { posts } = await stub(page)
        await page.goto('/matches')
        await expect(queue(page).getByRole('article')).toHaveCount(3)
        await item(page, 2).getByRole('button', { name: decision, exact: true }).click()
        const undo = page.locator('[data-toast]').getByRole('button', { name: 'Undo', exact: true })
        await expect(undo).toBeVisible()
        const b = (await undo.boundingBox())!
        const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
        // Behind it: a button of the page that would note the press (which one does not matter).
        await page.evaluate(() => {
          document.body.addEventListener('click', (e) => {
            if (!(e.target as Element).closest('[data-toast]')) document.body.dataset.pressed = 'yes'
          })
        })
        // The pointer of the decision's click must not rest on the notification: that would stop its timer.
        await page.mouse.move(2, 2)
        const touch = await page.context().newCDPSession(page)
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
        await expect(undo, 'the finger went down in time').toBeVisible()
        await page.clock.runFor(8100)
        await expect(page.locator('[data-toast]')).toHaveCount(0)
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        // The click of a tap follows its end at once; give it a moment to arrive.
        await page.waitForTimeout(300)
        expect(await page.evaluate(() => document.body.dataset.pressed), 'the press reached the page').toBeUndefined()
        expect(posts).toEqual([decision.toLowerCase() + ':e'])
      })
    }
  })
}

// A decision that is out or unanswered (ADR-0116): the list is read again while the request is out (the window gets the
// focus), and the answer is then lost, after the server stored the decision or not.
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe('a lost answer to a decision, ' + size.width, () => {
    test.use({ viewport: size, deviceScaleFactor: size.width < 500 ? 2 : 1 })

    type State = Awaited<ReturnType<typeof stub>>['state']
    const decide = (state: State, ids: string[], next: 'confirmed' | 'rejected') => {
      state.matches = state.matches.map((m) => (ids.includes(m.id)
        ? { ...m, state: next, version: m.version + 1, counts_as_evidence: next === 'confirmed', decided_by: me, decided_at: now, updated_at: now }
        : m))
    }
    /** Holds the request until `lose`, which drops the connection without an answer. `store` is what the server did by then. */
    async function hold(page: Page, url: RegExp, store?: () => void) {
      let lose!: () => void
      const gate = new Promise<void>((r) => (lose = r))
      const sent: string[] = []
      await page.route(url, async (r) => {
        sent.push(r.request().url())
        store?.()
        await gate
        await r.abort('connectionreset')
      })
      return { sent, lose: () => lose() }
    }
    /** The window gets the focus again: the lists are read, and the page has the answer before this returns. */
    async function focusRead(page: Page) {
      const read = page.waitForResponse((r) => r.url().includes('/payment-matches?') && r.url().includes('state=suggested'))
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
      await (await read).finished()
      await page.waitForTimeout(200)
    }
    const check = async (page: Page, at: Locator, name: string) => {
      await expect(queue(page)).not.toContainText('Nothing was done')
      await noOverflow(page)
      await axe(page, name)
      // What the state is about stands in the middle of the capture.
      await at.evaluate((e) => e.scrollIntoView({ block: 'center' }))
      await shot(page, name)
    }

    for (const theme of ['light', 'dark'] as const) {
      const tag = size.width + '-' + theme
      const open = async (page: Page) => {
        const stubbed = await stub(page)
        await page.emulateMedia({ colorScheme: theme })
        await page.goto('/matches')
        await expect(card(page, /Server hosting/).getByRole('button', { name: 'Confirm selected' })).toBeVisible()
        return stubbed
      }

      test('Confirm selected, stored: the card stays, names the lost confirmation and offers no second one, ' + theme, async ({ page }) => {
        const { state } = await open(page)
        const req = await hold(page, /payment-matches\/a\/confirm$/, () => decide(state, ['a'], 'confirmed'))
        const hosting = card(page, /Server hosting/)
        await hosting.getByRole('button', { name: 'Confirm selected' }).click()
        await expect.poll(() => req.sent.length).toBe(1)
        await focusRead(page)
        await expect(hosting.getByRole('radio')).toHaveCount(2)
        await expect(hosting.getByRole('radio').first()).toBeChecked()
        await expect(hosting).toContainText('Not confirmed yet')
        await expect(hosting).not.toContainText('No longer in this list')
        await expect(hosting).not.toContainText('Already paid')
        await check(page, hosting.getByText('Not confirmed yet', { exact: true }), 'lost-confirm-out-' + tag)
        req.lose()
        const alert = hosting.getByRole('alert')
        await expect(alert).toContainText('No answer to your confirmation came back. The match is confirmed now, perhaps by your press.')
        await expect(alert.getByText('No answer', { exact: true })).toBeVisible()
        await expect(alert).not.toContainText(/Not confirmed|Cannot reach/)
        await expect(alert.getByRole('button', { name: 'Try again' })).toHaveCount(0)
        await expect(hosting.getByRole('button', { name: 'Confirm selected' })).toHaveCount(0)
        await check(page, alert, 'lost-confirm-stored-' + tag)
        // Choosing the other transaction keeps the lost confirmation on the card.
        await hosting.getByRole('radio').nth(1).check()
        const note = hosting.locator('[data-asked="a"]')
        await expect(note).toContainText('No answer to your confirmation of HOSTING INVOICE 11/2026')
        await expect(note).toContainText('came back. The match is confirmed now, perhaps by your press.')
        await check(page, note, 'lost-confirm-competitor-' + tag)
        expect(req.sent).toHaveLength(1)
      })

      test('Confirm selected, not stored: the card says that the server still shows a suggestion, ' + theme, async ({ page }) => {
        await open(page)
        const req = await hold(page, /payment-matches\/a\/confirm$/)
        const hosting = card(page, /Server hosting/)
        await hosting.getByRole('button', { name: 'Confirm selected' }).click()
        await expect.poll(() => req.sent.length).toBe(1)
        await focusRead(page)
        req.lose()
        const alert = hosting.getByRole('alert')
        await expect(alert).toContainText('The server still shows it as a suggestion. It may be saved: check before you try again.')
        await expect(alert.getByRole('button', { name: 'Try again' })).toBeVisible()
        await check(page, alert, 'lost-confirm-not-stored-' + tag)
        expect(req.sent).toHaveLength(1)
      })

      for (const stored of [true, false]) {
        test('Reject both, ' + (stored ? 'stored' : 'not stored') + ': never said to have done nothing, ' + theme, async ({ page }) => {
          const { state } = await open(page)
          const req = await hold(page, /payment-matches\/reject-group$/, stored ? () => decide(state, ['a', 'b'], 'rejected') : undefined)
          const hosting = card(page, /Server hosting/)
          await hosting.getByRole('button', { name: 'Reject both…' }).click()
          await hosting.getByRole('button', { name: 'Reject both now' }).click()
          await expect.poll(() => req.sent.length).toBe(1)
          await focusRead(page)
          await expect(hosting.getByRole('form', { name: 'Reject both' })).toBeVisible()
          await expect(hosting).not.toContainText('No longer in this list')
          await check(page, hosting.getByRole('form', { name: 'Reject both' }), 'lost-reject-both-out-' + (stored ? 'stored-' : '') + tag)
          req.lose()
          if (stored) {
            const gone = card(page, /^No answer: Server hosting/)
            await expect(gone.getByRole('status')).toHaveCount(1)
            await expect(gone.getByRole('status')).toContainText('No answer to your rejection of both came back. Both matches are rejected now, perhaps by your press.')
            await expect(gone).not.toContainText(/Not rejected|Cannot reach/)
            await check(page, gone.getByRole('status'), 'lost-reject-both-stored-' + tag)
          } else {
            await expect(hosting.getByRole('alert')).toContainText('The server still shows these as suggestions. It may be saved: check before you try again.')
            await expect(hosting.getByRole('alert')).toContainText('Not rejected')
            await expect(hosting.locator('[data-asked]')).toHaveCount(1)
            await check(page, hosting.getByRole('alert'), 'lost-reject-both-not-stored-' + tag)
          }
          expect(req.sent).toHaveLength(1)
        })
      }

      for (const stored of [true, false]) {
        test('Confirm of the only transaction, ' + (stored ? 'stored' : 'not stored') + ', ' + theme, async ({ page }) => {
          const { state } = await open(page)
          const req = await hold(page, /payment-matches\/e\/confirm$/, stored ? () => decide(state, ['e'], 'confirmed') : undefined)
          const electricity = card(page, /Electricity/)
          await electricity.getByRole('button', { name: 'Confirm', exact: true }).click()
          await expect.poll(() => req.sent.length).toBe(1)
          await focusRead(page)
          await expect(electricity).toContainText('Not confirmed yet')
          await expect(queue(page)).not.toContainText('Nothing was done')
          req.lose()
          await expect(electricity.getByRole('alert')).toContainText(stored ? 'The match is confirmed now, perhaps by your press.' : 'The server still shows it as a suggestion.')
          await expect(electricity.getByRole('button', { name: 'Try again' })).toHaveCount(stored ? 0 : 1)
          await expect(queue(page)).not.toContainText('Nothing was done')
          expect(req.sent).toHaveLength(1)
        })
      }

      for (const by of ['this person', 'another person']) {
        test('Correct amount tried again after a lost answer, corrected by ' + by + ', ' + theme, async ({ page }) => {
          const { state } = await open(page)
          const amount = { amount: '7.50', currency: 'EUR' }
          const actor = by === 'this person' ? me : { ...me, user_id: 'u-other' }
          let tries = 0
          await page.route(/payment-matches\/e\/correct$/, async (r) => {
            if (++tries === 1) {
              // Stored by this press, or somebody else's correction while it got no answer.
              state.matches = state.matches.map((m) => (m.id === 'e' ? { ...m, amount, version: m.version + 1, history: [...m.history, { action: 'corrected', state: m.state, amount, by: actor, reason: null, at: now }] } : m))
              return r.abort('connectionreset')
            }
            const current = state.matches.find((m) => m.id === 'e')!
            return r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'version_conflict', message: 'the object was changed', request_id: 'req_e2e', reconciliation: { current_version: current.version, current } }) })
          })
          const electricity = card(page, /Electricity/)
          await electricity.getByRole('button', { name: 'Correct amount' }).click()
          await electricity.getByLabel(/Allocated amount/).fill('7.5')
          await electricity.getByRole('button', { name: 'Save correction' }).click()
          await electricity.getByRole('button', { name: 'Try again' }).click()
          const alert = electricity.getByRole('alert')
          if (by === 'this person') {
            await expect(alert).toContainText(/Your first try was not confirmed as saved, and it may have been stored: the amount is 7\.50 EUR.* now\./)
            await expect(alert).not.toContainText('elsewhere')
          } else {
            await expect(alert).toContainText('This match changed elsewhere')
            await expect(alert).toContainText('Your first try was not confirmed as saved.')
          }
          await check(page, alert, 'lost-correction-' + by.replace(' ', '-') + '-' + tag)
          expect(tries).toBe(2)
        })
      }

      const rejectBoth = async (hosting: Locator) => {
        await hosting.getByRole('button', { name: 'Reject both…' }).click()
        await hosting.getByRole('button', { name: 'Reject both now' }).click()
      }

      test('Reject both lost, one confirmed by the engine meanwhile: both are said, ' + theme, async ({ page }) => {
        const { state } = await open(page)
        const req = await hold(page, /payment-matches\/reject-group$/, () => {
          decide(state, ['a'], 'confirmed')
          state.matches = state.matches.map((m) => (m.id === 'a' ? { ...m, decided_by: system } : m))
        })
        const hosting = card(page, /Server hosting/)
        await rejectBoth(hosting)
        await expect.poll(() => req.sent.length).toBe(1)
        await focusRead(page)
        req.lose()
        await expect(hosting.getByRole('radio')).toHaveCount(0)
        await expect(hosting).toContainText('The match is confirmed now, decided by the matching engine.')
        await expect(hosting).toContainText('The server still shows it as a suggestion.')
        await expect(hosting).toBeFocused()
        await check(page, hosting.locator('[data-asked="a"]'), 'lost-reject-both-one-confirmed-' + tag)
      })

      test('Reject both pressed again after a stored first try: no notice that none was rejected, ' + theme, async ({ page }) => {
        const { state } = await open(page)
        const req = await hold(page, /payment-matches\/reject-group$/)
        const hosting = card(page, /Server hosting/)
        await rejectBoth(hosting)
        await expect.poll(() => req.sent.length).toBe(1)
        req.lose()
        await expect(hosting.getByRole('alert')).toContainText('Not rejected')
        // The server stored the first try after the list was read: it refuses the second one.
        await page.unroute(/payment-matches\/reject-group$/)
        await page.route(/payment-matches\/reject-group$/, (r) => {
          decide(state, ['a', 'b'], 'rejected')
          return r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'version_conflict', message: 'The match changed since you read it.', request_id: 'r1' }) })
        })
        await hosting.getByRole('button', { name: 'Reject both now' }).click()
        await expect(toast(page, 'Your first try was not confirmed as saved, and these suggestions changed since, perhaps by it.')).toBeVisible()
        await expect(card(page, /^No answer: Server hosting/)).toContainText('Both matches are rejected now, perhaps by your press.')
        await expect(page.locator('body')).not.toContainText(/none was rejected|Not rejected/)
        await check(page, card(page, /^No answer: Server hosting/).getByRole('status'), 'lost-reject-both-again-' + tag)
      })

      test('a second try refused after a stored first one says what the server shows, ' + theme, async ({ page }) => {
        const { state } = await open(page)
        const req = await hold(page, /payment-matches\/e\/confirm$/)
        const electricity = card(page, /Electricity/)
        await electricity.getByRole('button', { name: 'Confirm', exact: true }).click()
        await expect.poll(() => req.sent.length).toBe(1)
        req.lose()
        await expect(electricity.getByRole('alert')).toContainText('The server still shows it as a suggestion.')
        await page.unroute(/payment-matches\/e\/confirm$/)
        await page.route(/payment-matches\/e\/confirm$/, (r) => {
          decide(state, ['e'], 'confirmed')
          return r.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ code: 'rate_limited', message: 'Too many requests.', request_id: 'r1' }) })
        })
        await electricity.getByRole('button', { name: 'Try again' }).click()
        const alert = electricity.getByRole('alert')
        await expect(alert).toContainText('Too many requests. This try was refused. No answer to your first confirmation came back. The match is confirmed now, perhaps by your press.')
        await expect(electricity).not.toContainText(/unchanged|Nothing was saved|Not saved/)
        await check(page, alert, 'lost-second-try-refused-' + tag)
      })

      test('"This is the payment I recorded", not stored: said once, by the form, ' + theme, async ({ page }) => {
        const { state } = await stub(page)
        state.manual.push({ id: 'mp1', occurrence_id: 'occ-elec', version: 1, amount: eur('64.30'), paid_on: '2026-11-17', note: null, replaced_by_match_id: null, created_at: now })
        await page.emulateMedia({ colorScheme: theme })
        await page.goto('/matches')
        const req = await hold(page, /payment-matches\/e\/confirm-replacing$/)
        const electricity = card(page, /Electricity/)
        await electricity.getByRole('button', { name: 'This is the payment I recorded' }).click()
        await electricity.getByRole('button', { name: 'Confirm and replace my record' }).click()
        await expect.poll(() => req.sent.length).toBe(1)
        await focusRead(page)
        await expect(electricity.getByText('Not confirmed yet', { exact: true })).toHaveCount(1)
        await check(page, electricity.getByText('Not confirmed yet', { exact: true }), 'lost-replace-out-' + tag)
        req.lose()
        await expect(electricity.getByRole('alert')).toContainText('The server still shows it as a suggestion.')
        await expect(electricity.getByText('Not confirmed', { exact: true })).toHaveCount(1)
        await expect(electricity.getByRole('button', { name: 'Dismiss' })).toHaveCount(1)
        await check(page, electricity.getByRole('alert'), 'lost-replace-not-stored-' + tag)
      })

      for (const refused of [false, true]) {
        test('"This is the payment I recorded", Dismiss after ' + (refused ? 'a refusal' : 'a lost answer, not stored') + ' sends nothing, ' + theme, async ({ page }) => {
          const { state } = await stub(page)
          state.manual.push({ id: 'mp1', occurrence_id: 'occ-elec', version: 1, amount: eur('64.30'), paid_on: '2026-11-17', note: null, replaced_by_match_id: null, created_at: now })
          await page.emulateMedia({ colorScheme: theme })
          await page.goto('/matches')
          const sent: string[] = []
          await page.route(/payment-matches\/e\/confirm-replacing$/, (r) => {
            sent.push(r.request().url())
            return refused
              ? r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ code: 'forbidden', message: 'You are not allowed to do this.', request_id: 'r1' }) })
              : r.abort('connectionreset')
          })
          const electricity = card(page, /Electricity/)
          await electricity.getByRole('button', { name: 'This is the payment I recorded' }).click()
          await electricity.getByRole('button', { name: 'Confirm and replace my record' }).click()
          await expect(electricity.getByRole('alert')).toBeVisible()
          await electricity.getByRole('button', { name: 'Dismiss' }).click()
          await expect(electricity.getByRole('alert')).toHaveCount(0)
          await page.waitForTimeout(300)
          expect(sent).toHaveLength(1)
          await expect(electricity.getByRole('button', { name: 'Dismiss' })).toHaveCount(0)
          await expect(electricity.getByRole('checkbox')).toBeFocused()
        })
      }

      test('Confirm, stored and undone since, the answer lost: said as undone, ' + theme, async ({ page }) => {
        const { state } = await open(page)
        const req = await hold(page, /payment-matches\/e\/confirm$/, () => {
          state.matches = state.matches.map((m) => (m.id === 'e' ? { ...m, version: m.version + 2, history: [{ action: 'unconfirmed', state: 'suggested', amount: m.amount, by: me, reason: null, at: now }] } : m))
        })
        const electricity = card(page, /Electricity/)
        await electricity.getByRole('button', { name: 'Confirm', exact: true }).click()
        await expect.poll(() => req.sent.length).toBe(1)
        req.lose()
        await expect(electricity.getByRole('alert')).toContainText('No answer to your confirmation came back. You have undone it since: the match is a suggestion now.')
        await expect(electricity).not.toContainText(/not confirmed as saved|may be saved/)
        await check(page, electricity.getByRole('alert'), 'lost-undone-' + tag)
      })

      for (const button of ['Confirm', 'Reject']) {
        test(button + ' by keyboard, stored: focus goes to the message, ' + theme, async ({ page }) => {
          const { state } = await open(page)
          const req = await hold(page, new RegExp('payment-matches/e/' + button.toLowerCase() + '$'), () => decide(state, ['e'], button === 'Confirm' ? 'confirmed' : 'rejected'))
          const electricity = card(page, /Electricity/)
          await electricity.getByRole('button', { name: button, exact: true }).focus()
          await page.keyboard.press('Enter')
          await expect.poll(() => req.sent.length).toBe(1)
          req.lose()
          await expect(electricity.getByRole('button', { name: button, exact: true })).toHaveCount(0)
          await expect(electricity.getByRole('alert')).toBeFocused()
          await check(page, electricity.getByRole('alert'), 'lost-focus-' + button.toLowerCase() + '-' + tag)
        })
      }
    }
  })
}

// A further page loads by itself while scrolling: cards that are only added move neither the focus nor the page, so a
// press takes the payment that was under the pointer (ADR-0083, point 9).
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe('a page that arrives under the pointer, ' + size.width, () => {
    test.use({ viewport: size })

    test('Confirm takes the payment it was aimed at, also after a card had the focus', async ({ page }) => {
      const fake = await stub(page)
      fake.state.matches = queueOf(20)
      let release = () => {}
      const held = new Promise<void>((r) => (release = r))
      let asked = false
      await page.route(/\/api\/v1\/payment-matches\?.*state=suggested/, async (r) => {
        const from = Number(new URL(r.request().url()).searchParams.get('cursor') ?? 0)
        if (from > 0) {
          asked = true
          await held
        }
        const items = fake.state.matches.slice(from, from + 10).map((m) => ({ ...m, undo: 'none', undo_matches: null }))
        await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items, next_cursor: from + 10 < fake.state.matches.length ? String(from + 10) : null }) })
      })
      await page.goto('/matches')
      await expect(queue(page).getByRole('article')).toHaveCount(10)
      await expect(queue(page)).toContainText('Commitment 10')
      // A card had the focus, and then nothing has it, as after a press on an empty spot beside the page.
      await item(page, 0).focus()
      await page.evaluate(() => (document.activeElement as HTMLElement).blur())
      const at = await spot(item(page, 9).getByRole('button', { name: /^Confirm/ }))
      await page.mouse.move(at.x, at.y)
      await expect.poll(() => asked).toBe(true)
      await frames(page)
      const y = await page.evaluate(() => window.scrollY)
      release()
      await expect(queue(page).getByRole('article')).toHaveCount(20)
      await frames(page)
      expect(await page.evaluate(() => window.scrollY)).toBe(y)
      expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement?.id === 'main')).toBe(true)
      await page.mouse.click(at.x, at.y)
      await expect.poll(() => fake.posts).toEqual(['confirm:roomj'])
    })
  })
}
