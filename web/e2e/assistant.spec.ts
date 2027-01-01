import type { Page, Route } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'

// The assistant's screens (ADR-0122, ADR-0123) against the real embedded UI with the API stubbed in the browser: made-up
// data, no database, no model. The page with its questions, what was done and the rules; one press that answers a question
// here and at the transaction; the notice after a correction, the rule with a limit that moves, the run with its count,
// stop and undo; the settings with the consent. ASSISTANT_SHOTS_DIR, when set, receives the captures for the side-by-side.
const now = '2026-12-21T09:30:00Z'
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']
type M = { amount: string; currency: string }
const eur = (amount: string): M => ({ amount, currency: 'EUR' })
const ALL = ['sorting:read', 'sorting:write', 'banking:read', 'connections:read', 'organisation:read', 'organisation:write', 'merchants:read', 'commitments:read', 'decisions:read', 'integrations:read', 'integrations:write', 'settings:read', 'settings:write']

const definition = (kind: string) => (id: string, name: string, color: string, icon: string | null = null) => ({ id, kind, name, color, icon, parent_id: null, archived: false, archived_at: null, version: 1, created_at: now, updated_at: now, used_by: 1 })
const category = definition('category')
const CATS = [
  category('food', 'Eating out', 'orange', 'lucide:utensils'), category('groceries', 'Groceries', 'green', 'lucide:shopping-basket'), category('snacks', 'Snacks and drinks', 'amber', 'lucide:cup-soda'),
  category('fuel', 'Fuel and charging', 'blue', 'lucide:fuel'), category('film', 'Film and music', 'violet', 'lucide:clapperboard'), category('gift', 'Gifts', 'pink', 'lucide:gift'),
  category('transport', 'Public transport', 'cyan', 'lucide:tram-front'), category('domains', 'Domains', 'teal', 'lucide:globe'), category('software', 'Software', 'slate', 'lucide:app-window'),
]
const LABELS = [definition('label')('work', 'work', 'blue'), definition('label')('party', 'new year party', 'pink')]

const t = (id: string, text: string, amount: string, title: string | null, merchant: string | null, cat: string | null, over: Record<string, unknown> = {}) => ({
  id, date: '2026-12-1' + (id.charCodeAt(1) % 10), text, amount: eur(amount), title, branch: null, kind: null, merchant_id: merchant && 'm-' + merchant.toLowerCase().replace(/ /g, '-'), merchant_name: merchant,
  category_id: cat, category_origin: null, label_ids: [] as string[], ...over,
})
const done = (over: { by: string } & Record<string, unknown>) => ({ rule_id: null, run_id: 'run1', said_category_id: null, said_by: null, new_merchant: false, new_label_ids: [], ...over })
const RESULTS = [
  { ...t('r1', 'CARD 4417 NOODLE YARD 0231 TALLINN EE', '-31.40', 'Dinner at Noodle Yard', 'Noodle Yard', 'food'), ...done({ by: 'assistant', new_merchant: true }) },
  { ...t('r2', 'CARD 4417 GREENBASKET 118 TALLINN', '-86.15', 'Groceries at Green Basket', 'Green Basket', 'groceries', { label_ids: ['party'] }), ...done({ by: 'assistant', new_label_ids: ['party'] }) },
  { ...t('r3', 'CARD 4417 VOLTRA RAPLA 4 RAPLA EE', '-6.75', 'Snacks at Voltra Rapla', 'Voltra', 'snacks'), ...done({ by: 'rule', rule_id: 'v1' }) },
  { ...t('r4', 'TIDEWAVE COM 8005550100', '-11.99', 'Tidewave subscription', 'Tidewave', 'film'), ...done({ by: 'rule', rule_id: 'tw' }) },
  { ...t('r5', 'DOTPANTRY RENEWAL EXAMPLE.ORG', '-14.30', 'Renewal of example.org', 'Dotpantry', 'domains'), ...done({ by: 'person', run_id: null, said_category_id: 'software', said_by: 'assistant' }) },
]
type Rule = { id: string; version: number } & Record<string, unknown>
const rule = (id: string, merchant: string, cat: string, used: number, match: Record<string, unknown> = {}, over: Record<string, unknown> = {}): Rule => ({
  id, enabled: true, match: { merchant_id: 'm-' + merchant.toLowerCase().replace(/ /g, '-'), words: null, direction: null, amount_from: null, amount_below: null, ...match }, set: { category_id: cat, label_ids: [], title: null, merchant_id: null },
  merchant_name: merchant, set_merchant_name: null, made_by: 'learned', used, version: 1, ...over,
})
const RULES = () => [
  rule('gb', 'Green Basket', 'groceries', 38), rule('v2', 'Voltra', 'fuel', 15, { amount_from: eur('15.00') }), rule('v1', 'Voltra', 'snacks', 9, { amount_below: eur('15.00') }),
  rule('dp', 'Dotpantry', 'domains', 3), rule('tw', 'Tidewave', 'film', 12), rule('w', '', 'gift', 2, { merchant_id: null, words: 'flower stall' }, { merchant_name: null, made_by: 'person' }),
]
const option = (type: string, id: string | null, name: string) => ({ type, id, name })
const QUESTIONS = () => [
  { transaction: t('q1', 'TRANSFER F TAMM FOR THE TICKETS', '45.00', 'Money from F. Tamm', null, null), question: 'The text says “for the tickets”. Was it a gift, or money paid back?', options: [option('category', 'gift', 'Gifts'), option('kind', 'refund', 'refund')], asked_at: now },
  { transaction: t('q2', 'CARD 4417 KIOSK 9 TALLINN', '-4.30', null, 'Kiosk 9', null), question: 'It sells drinks, and tram tickets too.', options: [option('category', 'snacks', 'Snacks and drinks'), option('category', 'transport', 'Public transport')], asked_at: now },
  { transaction: t('q3', 'PENHALL STATIONERS 22 LONDON', '-13.40', null, 'Penhall Stationers', null), question: 'Paper and pens. For work, or for you?', options: [option('label', 'work', 'work'), option('text', null, 'Private')], asked_at: now },
]
const run = (id: string, kind: string, over: Record<string, unknown> = {}): { id: string } & Record<string, unknown> => ({ id, kind, trigger: 'refresh', state: 'finished', reason: null, planned: 12, done: 12, changed: 9, started_at: '2026-12-21T07:30:00Z', ended_at: '2026-12-21T07:34:00Z', undone_at: null, ...over })

// Nine payments under 15.00 were snacks, fifteen above it fuel; eight of the nine are sorted as fuel until now.
const UNDER = ['3.10', '4.20', '5.30', '6.75', '7.80', '8.40', '9.90', '12.60', '14.20']
const FROM = ['18.90', '39.80', '41.20', '44.30', '48.70', '49.90', '52.30', '55.00', '57.60', '58.20', '61.40', '62.35', '64.90', '66.05', '70.15']
function preview(rules: { match: { amount_from?: M | null; amount_below?: M | null }; set: { category_id?: string | null } }[]) {
  const items = [...UNDER, ...FROM].map((a, i) => {
    const n = Number(a)
    const at = rules.findIndex((r) => (!r.match.amount_from || n >= Number(r.match.amount_from.amount)) && (!r.match.amount_below || n < Number(r.match.amount_below.amount)))
    const chose = i < UNDER.length ? 'snacks' : 'fuel'
    const has = i > 0 && i < UNDER.length ? 'fuel' : chose
    const gives = at < 0 ? null : (rules[at]!.set.category_id ?? null)
    return { transaction: t('p' + i, 'CARD 4417 VOLTRA', '-' + a, null, 'Voltra', has, { category_origin: has === chose ? 'user' : 'rule' }), verdict: gives === has ? 'fits' : 'changes', rule: Math.max(at, 0), category_id: gives, differs: gives !== chose }
  })
  const changes = items.filter((i) => i.verdict === 'changes').length
  const limit = { at: eur('15.00'), below_category_id: 'snacks', from_category_id: 'fuel', rounder: { at: eur('20.00'), wrong: 1, example_amount: eur('18.90') } }
  return { changes, fits: items.length - changes, kept: 0, other_rule: 0, limit, items, truncated: false }
}

const SENDS = ['bank_text', 'amount', 'date', 'current_values', 'category_names', 'label_names', 'merchant_names', 'earlier_transactions', 'corrections', 'commitments'].map((id) => ({ id, by_program: false })).concat(['account_email', 'system_info', 'directory_name'].map((id) => ({ id, by_program: true })))
const GROUP = {
  version: 4, updated_at: now, enabled: true, credential: 'api_key', api_key_set: true, api_key_set_at: now, api_key_source: 'api', api_key_state: 'ok', model: 'claude-opus-5-6', schedule: 'after_refresh',
  'allow.titles': true, 'allow.categories': true, 'allow.new_labels': true, 'allow.merchants': true, 'allow.commitments': true, send_counterparty: false, skip_transfers: false,
  'limits.daily': 400, 'limits.monthly_cost': '10.00', 'limits.session_cost': '0.50', 'limits.batch': 20, 'limits.turns': 12, 'limits.session_time': '5m', sources: { model: 'default', enabled: 'api', api_key: 'api' }, pinned: [], apply_state: { state: 'applied' },
}

interface Opts { grants?: string[]; assistant?: Record<string, unknown>; agreed?: boolean }
async function stub(page: Page, o: Opts = {}) {
  const json = (r: Route, body: unknown, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  const list = (r: Route, items: unknown[]) => json(r, { items, next_cursor: null })
  const s = { questions: QUESTIONS(), rules: RULES(), runs: [run('run1', 'assistant'), run('run0', 'rules', { planned: 6, done: 6, changed: 6, started_at: '2026-12-20T07:30:00Z' })], agreed: o.agreed ?? true, writes: [] as string[], own: null as string | null }
  const agreement = () => ({ sends: SENDS, text_version: 2, consent: s.agreed ? { fields: SENDS.map((x) => x.id), text_version: 2, granted_at: '2026-12-02T10:00:00Z' } : null, covers: s.agreed })
  await page.clock.setFixedTime(new Date(now))
  // Anything the test forgot would otherwise reach the real server, which answers 401 and signs the page out.
  await page.route('**/api/v1/**', (r) => json(r, { code: 'not_found', message: 'not stubbed', request_id: 'r' }, 404))
  await page.route('**/api/v1/auth/session', (r) =>
    json(r, { user_id: 'u1', csrf_token: 'x', recent_auth_until: '2026-12-21T10:30:00Z', two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: now, last_seen_at: now, authenticated_at: now, idle_expires_at: now, expires_at: now, user_agent: 'e2e', address: '192.0.2.1' } }))
  await page.route('**/api/v1/me', (r) => json(r, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', username: 'alice', display_name: 'Alice', reporting: { zone: 'UTC', timezone: 'UTC', currency: 'EUR', today: '2026-12-21' }, grants: o.grants ?? ALL }))
  await page.route('**/api/v1/attention', (r) => json(r, { as_of: '2026-12-21', matches: { suggested: 0, needs_review: 0, to_review: 0 }, suggestions_pending: 0, assistant_questions: s.questions.length, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null }))
  await page.route('**/api/v1/bank-accounts*', (r) =>
    list(r, [{ id: 'a1', name: 'Everyday', product: null, currency: 'EUR', identifier_hint: '4821', no_longer_reported: false, transactions_through: '2026-12-21', provider_account_type: 'CACC', purpose: 'day_to_day', purpose_source: 'provider', default_purpose: 'day_to_day', purpose_version: null,
      freshness: { state: 'fresh', stale: false, last_success_at: now, last_attempt_at: now, last_error: null, notice_code: null }, balances: [], connection_id: 'k1', provider: 'enable_banking', connection_status: 'active', institution: { id: 'i1', name: 'Example Bank', country: 'EE' }, first_seen_at: now, last_seen_at: now, as_of: now }]))
  await page.route('**/api/v1/categories*', (r) => list(r, CATS))
  await page.route('**/api/v1/labels*', (r) => list(r, LABELS))
  await page.route('**/api/v1/assistant', (r) =>
    json(r, { enabled: true, reason: s.agreed ? 'ready' : 'no_consent', until: null, model: 'claude-opus-5-6', credential: 'api_key', key_set: true, token_set: false, after_refresh: true, program: { version: '2.1.346', state: 'ready' },
      waiting: { new: 1, old: 214 }, usage: { today: 12, daily_limit: 300, month: 52, monthly_cost: '1.84', monthly_cost_limit: '10' }, run: s.runs[0], ...o.assistant }))
  await page.route('**/api/v1/assistant/questions*', (r) => list(r, s.questions))
  await page.route('**/api/v1/assistant/consent', (r) => {
    if (r.request().method() === 'POST') {
      s.writes.push('agree ' + (r.request().postDataJSON() as { fields: string[] }).fields.length)
      s.agreed = true
    }
    return json(r, agreement())
  })
  await page.route('**/api/v1/assistant/consent/revoke', (r) => {
    s.writes.push('revoke')
    s.agreed = false
    return json(r, agreement())
  })
  await page.route('**/api/v1/transactions/*/question/answer', (r) => {
    const id = new URL(r.request().url()).pathname.split('/')[4]!
    const q = s.questions.find((x) => x.transaction.id === id)
    if (!q) return json(r, { code: 'question_answered', message: 'the question is answered already', request_id: 'r' }, 409)
    const option = q.options[(r.request().postDataJSON() as { option: number }).option]!
    s.writes.push('answer ' + id + ' ' + option.name)
    s.questions = s.questions.filter((x) => x !== q)
    return json(r, { option, remembered: option.type === 'category' && q.transaction.merchant_id ? { rule: rule('new', q.transaction.merchant_name!, option.id!, 1), proposed: [], limit: null, replaces: [] } : null })
  })
  await page.route('**/api/v1/sorting-results*', (r) => {
    const url = new URL(r.request().url())
    const by = url.searchParams.get('by')
    return json(r, { month: '2026-12', counts: { transactions: 52, rules: 21, assistant: 24, person: 2, asked: s.questions.length }, items: url.searchParams.has('cursor') ? [] : RESULTS.filter((x) => !by || x.by === by), next_cursor: by || url.searchParams.has('cursor') ? null : 'more' })
  })
  await page.route('**/api/v1/sorting-runs*', (r) => {
    if (r.request().method() === 'GET') return list(r, s.runs)
    const body = r.request().postDataJSON() as { kind: string; confirmed: number }
    s.writes.push('run ' + JSON.stringify(body))
    s.runs = [run('run2', body.kind, { state: 'running', planned: body.confirmed, done: 80, changed: 61, started_at: now, ended_at: null }), ...s.runs]
    return json(r, s.runs[0], 201)
  })
  await page.route('**/api/v1/sorting-runs/preview', (r) => json(r, (r.request().postDataJSON() as { from?: string }).from ? { transactions: 63, today: 63 } : { transactions: 412, today: 288 }))
  await page.route('**/api/v1/sorting-runs/*/*', (r) => {
    const [id, what] = new URL(r.request().url()).pathname.split('/').slice(4)
    s.writes.push(what + ' ' + id + ' ' + r.request().postData())
    if (what === 'stop') {
      s.runs = s.runs.map((x) => (x.id === id ? { ...x, state: 'stopped', reason: 'person', ended_at: now } : x))
      return json(r, s.runs.find((x) => x.id === id))
    }
    if (r.request().postData() === '{}') s.runs = s.runs.map((x) => (x.id === id ? { ...x, undone_at: now } : x))
    return json(r, { restored: 9, left: 1, removed: 1, kept: 0 })
  })
  await page.route('**/api/v1/sorting-rules*', (r) => {
    if (r.request().method() === 'GET') return list(r, s.rules)
    const body = r.request().postDataJSON() as { rules: { match: object; set: { category_id: string } }[]; replaces: string[] }
    s.writes.push('rules ' + JSON.stringify(body))
    const made = body.rules.map((x, i) => ({ ...rule('made' + i, 'Voltra', x.set.category_id, 0), ...x }))
    s.rules = [...s.rules.filter((x) => !body.replaces.includes(x.id)), ...made]
    return json(r, { items: made }, 201)
  })
  await page.route('**/api/v1/sorting-rules/proposals', (r) => json(r, { items: [{ match: { merchant_id: 'm-kiosk-9' }, set: { category_id: 'snacks' }, merchant_name: 'Kiosk 9', choices: 3 }] }))
  await page.route('**/api/v1/sorting-rules/preview', (r) => json(r, preview((r.request().postDataJSON() as { rules: Parameters<typeof preview>[0] }).rules)))
  await page.route(/\/api\/v1\/sorting-rules\/(?!proposals|preview)[^/]+$/, (r) => {
    const id = r.request().url().split('/').pop()!
    s.writes.push(r.request().method() + ' ' + id + ' ' + (r.request().headers()['if-match'] ?? '') + ' ' + (r.request().postData() ?? ''))
    if (r.request().method() === 'DELETE') {
      s.rules = s.rules.filter((x) => x.id !== id)
      return r.fulfill({ status: 204 })
    }
    s.rules = s.rules.map((x) => (x.id === id ? { ...x, ...(r.request().postDataJSON() as object), version: x.version + 1 } : x))
    return json(r, s.rules.find((x) => x.id === id))
  })
  await page.route('**/api/v1/settings/assistant', (r) => json(r, GROUP))
  await page.route('**/api/v1/settings/learning', (r) => json(r, { version: 1, updated_at: null, mode: 'automatic', sources: { mode: 'default' }, pinned: [], apply_state: { state: 'applied' } }))
  // The transactions with a question, and one that waits, as the list and the panel show them.
  const mine = { origin: 'user', source: '', inherited: false }
  const listed = (q: ReturnType<typeof QUESTIONS>[number]) => {
    const { id, amount, date, text, title, merchant_id, merchant_name } = q.transaction
    const open = s.questions.some((x) => x.transaction.id === id)
    const own = id === 'q2' && s.own ? CATS.find((c) => c.id === s.own)! : null
    return {
      source: 'bank', id, account_id: 'a1', connection_id: 'k1', booking_status: 'booked', provider_status: 'BOOK', amount, instructed_amount: null, date, booking_date: date, value_date: null, transaction_date: null,
      description: text, counterparty: null, bank_text_redacted: false, countable: true, superseded_by: null,
      provenance: { provider: 'enable_banking', connection_id: 'k1', account_id: 'a1', key_kind: 'entry_reference', entry_reference: 'ref', provider_transaction_id: null, imported_at: now },
      freshness: { state: 'fresh', stale: false, account_last_success_at: now, last_seen_at: now, reported: true, no_longer_reported_at: null }, match_state: 'unmatched', matches: [], matches_redacted: false, transfer_mark: null, possible_own_transfer: false,
      category: own && { id: own.id, name: own.name }, category_redacted: false, links: { self: '', payment_matches: '', merchant: '' },
      presentation: {
        redacted: false, title: { value: title ?? merchant_name ?? text, origin: 'model', source: '', inherited: false }, branch: null, kind: null,
        merchant: merchant_id ? { id: merchant_id, name: merchant_name, logo_url: null, origin: 'model', source: '', inherited: false } : null,
        category: own && { id: own.id, name: own.name, parent_name: null, color: own.color, icon: null, ...mine }, labels: [], fee_of: null, fees: [], reading: id === 'waits' ? 'waiting' : open ? 'asked' : 'read',
        question: open ? { text: q.question, options: q.options.map((o) => (o.type === 'category' ? { category_id: o.id, name: o.name } : o.type === 'label' ? { label_id: o.id, name: o.name } : o.type === 'kind' ? { kind: o.id ?? 'refund' } : { text: o.name })) } : null,
      },
    }
  }
  const third = QUESTIONS()[2]!
  const WAITS = { ...third, transaction: { ...third.transaction, id: 'waits', text: 'ORNVIK STUDIO 44', merchant_id: null, merchant_name: null, title: 'Ornvik Studio 44' } }
  const rows = () => [WAITS, ...QUESTIONS()].map(listed).sort((a, b) => b.date.localeCompare(a.date))
  await page.route(/\/api\/v1\/transactions(\?.*)?$/, (r) => list(r, rows()))
  await page.route(/\/api\/v1\/transactions\/counts/, (r) => json(r, { total: 4, pending: 0, suggested: 0, unmatched: 4, matches_redacted: false, own_transfer: 0, own_transfer_left_out: 0, possible_own_transfer: 0 }))
  await page.route(/\/api\/v1\/transactions\/(q\d|waits)$/, (r) => json(r, rows().find((x) => r.request().url().endsWith('/' + x.id))))
  await page.route('**/api/v1/transactions/q2/*', (r) => (r.request().url().endsWith('/answer') ? r.fallback() : json(r, { code: 'not_found', message: 'none', request_id: 'r' }, 404)))
  const organised = () => ({ object_type: 'transaction', object_id: 'q2', category: s.own ? { category: CATS.find((c) => c.id === s.own), origin: 'user', source: null, by: { kind: 'user', user_id: 'u1', via: 'session' }, at: now, inherited: false } : null, labels: [], removed_labels: [], buckets: [] })
  await page.route(/\/api\/v1\/organisation\/transaction\/q2(\/category)?$/, (r) => {
    const m = r.request().method()
    if (m === 'GET') return json(r, organised())
    s.own = m === 'DELETE' ? null : (r.request().postDataJSON() as { category_id: string | null }).category_id
    s.writes.push(m + ' category ' + s.own)
    return json(r, { ...organised(), remembered: s.own ? { rule: rule('new', 'Kiosk 9', s.own, 1), proposed: [], limit: null, replaces: [] } : null })
  })
  return s
}

const noOverflow = async (page: Page) => {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, 'no horizontal scrolling').toBeLessThanOrEqual(client)
}
async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(results.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')), label + ': axe violations').toEqual([])
}
const shot = async (page: Page, name: string, fullPage = true) => {
  const dir = process.env.ASSISTANT_SHOTS_DIR
  if (!dir) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: dir + '/' + name + '.png', fullPage })
}
const toast = (page: Page, text: string | RegExp) => page.locator('[data-toast]').filter({ hasText: text })
const questions = (page: Page) => page.getByRole('region', { name: /questions? for you/ })

for (const [size, viewport] of [['1440', { width: 1440, height: 900 }], ['390', { width: 390, height: 844 }]] as const)
  for (const theme of ['light', 'dark'] as const)
    test(`the screens at ${size} in ${theme}: no overflow, no axe violation, ghost mode hides the amounts`, async ({ page }) => {
      test.slow()
      await page.setViewportSize(viewport)
      await page.addInitScript((x) => localStorage.setItem('ledger.theme', x), theme)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const s = await stub(page)
      const look = async (name: string, fullPage = true) => {
        await noOverflow(page)
        await axe(page, name)
        await shot(page, name + '-' + size + '-' + theme, fullPage)
      }
      await page.goto('/assistant')
      await expect(questions(page).locator('[data-question]')).toHaveCount(3)
      await expect(page.locator('[data-result]')).toHaveCount(5)
      await expect(page.getByText('47 of 52')).toBeVisible()
      await look('assistant')
      await page.getByRole('button', { name: 'Sort now…' }).click()
      await expect(page.getByTestId('sort-count')).toContainText('63 transactions to read.')
      await look('sort-dialog', false)
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: /^Change the rule for Voltra/ }).first().click()
      const editor = page.getByRole('dialog', { name: 'Always do this for Voltra' })
      await expect(editor.getByTestId('rule-effect')).toContainText('Also change the 8 earlier payments')
      await look('rule-editor', false)
      await page.keyboard.press('Escape')
      await expect(editor).toHaveCount(0)
      await page.goto('/assistant/rules')
      await expect(page.locator('[data-rule]')).toHaveCount(6)
      await look('rules')
      await page.goto('/admin/settings/assistant')
      await expect(page.getByTestId('assistant-state')).toContainText('The assistant is on')
      await expect(page.getByText('Your earlier transactions', { exact: false }).or(page.getByText('Your corrections, as examples'))).toBeVisible()
      await look('settings-assistant')
      await page.goto('/admin/settings/learning')
      await expect(page.getByLabel('After you set a category')).toHaveValue('automatic')
      await look('settings-learning')
      await page.goto('/transactions')
      await expect(page.getByTestId('row-answers')).toHaveCount(3)
      await expect(page.getByTestId('sorted-notice')).toContainText('45 of 52 sorted without you this month. 3 need your answer. 1 waits for the next bank refresh.')
      await look('transactions')
      await page.goto('/transactions/q2')
      await expect(page.getByTestId('transaction-question')).toBeVisible()
      await look('transaction')
      await page.evaluate(() => localStorage.setItem('ledger.ghost', 'on'))
      await page.goto('/assistant')
      await expect(page.locator('[data-result]')).toHaveCount(5)
      await expect(page.locator('main')).not.toContainText(/31\.40|86\.15|45\.00|15\.00/)
      await look('assistant-ghost')
      expect(s.writes).toEqual([])
    })

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('one press answers a question on the page and at the transaction; it is gone in both places', async ({ page }) => {
    const s = await stub(page)
    await page.goto('/assistant')
    const kiosk = questions(page).locator('[data-question]').filter({ hasText: 'Kiosk 9' })
    await kiosk.getByRole('button', { name: 'Snacks and drinks' }).click()
    await expect(toast(page, 'Kiosk 9 is Snacks and drinks from now on')).toBeVisible()
    await expect(kiosk).toHaveCount(0)
    expect(s.writes).toEqual(['answer q2 Snacks and drinks'])
    await expect(page.getByRole('heading', { name: '2 questions for you' })).toBeVisible()
    await page.goto('/transactions/q2')
    await expect(page.getByTestId('transaction-panel')).toBeVisible()
    await expect(page.getByTestId('transaction-question')).toHaveCount(0)
  })

  test('the question stands at the transaction too, and is answered there', async ({ page }) => {
    const s = await stub(page)
    await page.goto('/transactions/q2')
    await page.getByTestId('transaction-question').getByRole('button', { name: 'Public transport' }).click()
    await expect(page.getByTestId('transaction-question')).toHaveCount(0)
    expect(s.writes).toEqual(['answer q2 Public transport'])
    await page.goto('/assistant')
    await expect(questions(page).locator('[data-question]')).toHaveCount(2)
  })

  for (const width of [1440, 390])
    test(`at ${width} a question is answered in its row, without opening it, and is gone there and on the page`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      const s = await stub(page)
      await page.goto('/transactions')
      const row = page.locator('[data-transaction-id=q2]')
      await expect(row).toContainText('It sells drinks, and tram tickets too.')
      await expect(page.locator('[data-transaction-id=waits]')).toContainText('Waiting for the assistant')
      await row.getByRole('button', { name: 'Public transport' }).click()
      await expect(toast(page, 'Kiosk 9 is Public transport from now on')).toBeVisible()
      await expect(row.getByTestId('row-answers')).toHaveCount(0)
      expect(new URL(page.url()).pathname).toBe('/transactions')
      expect(s.writes).toEqual(['answer q2 Public transport'])
      await expect(page.getByTestId('sorted-notice')).toContainText('2 need your answer')
      await page.goto('/assistant')
      await expect(questions(page).locator('[data-question]')).toHaveCount(2)
    })

  test('a corrected category says what it means for later payments; Only this one takes the rule back, Undo both', async ({ page }) => {
    const s = await stub(page)
    await page.goto('/transactions/q2')
    const choose = async () => {
      await page.getByTestId('transaction-panel').locator('[data-edit=category]').click()
      await page.locator('li[role=option]').filter({ hasText: 'Snacks and drinks' }).click()
      await expect(toast(page, 'Kiosk 9 is Snacks and drinks from now on')).toBeVisible()
    }
    await choose()
    await toast(page, 'from now on').getByRole('button', { name: 'Only this one' }).click()
    await expect.poll(() => s.writes).toEqual(['PUT category snacks', 'DELETE new "1" '])
    s.own = null
    s.writes.length = 0
    await page.reload()
    await choose()
    await toast(page, 'from now on').getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(() => s.writes).toEqual(['PUT category snacks', 'DELETE category null', 'DELETE new "1" '])
  })

  test('the limit moves: the counts follow, a payment that differs is named, and saving changes what was shown', async ({ page }) => {
    const s = await stub(page)
    await page.goto('/assistant')
    await page.getByRole('button', { name: /^Change the rule for Voltra/ }).first().click()
    const editor = page.getByRole('dialog', { name: 'Always do this for Voltra' })
    await expect(editor.getByRole('button', { name: 'Save and change 8' })).toBeVisible()
    await expect(editor).toContainText('This limit fits what you chose at every payment.')
    const limit = editor.getByLabel('Sort by the amount, with the limit at')
    await limit.fill('20.00')
    await expect(editor).toContainText('With this limit 1 payment differs from what you chose.')
    await expect(editor.getByRole('button', { name: 'Save and change 9' })).toBeVisible()
    await editor.getByRole('button', { name: /^Use .*which fits/ }).click()
    await expect(limit).toHaveValue('15.00')
    await editor.getByRole('button', { name: 'Save and change 8' }).click()
    await expect(toast(page, 'Rule saved')).toContainText('8 earlier payments are sorted by it.')
    expect(s.writes[0]).toContain('"replaces":["')
    expect(s.writes[0]).toContain('"amount_below":{"amount":"15.00","currency":"EUR"}')
    expect(s.writes[1]).toBe('run {"kind":"rules","rule_ids":["made0","made1"],"confirmed":8}')
    await toast(page, 'Rule saved').getByRole('button', { name: 'Undo the earlier payments' }).click()
    await expect.poll(() => s.writes[2]).toBe('undo run2 {}')
  })

  test('sort old transactions: the count and the limit first, then progress, stop and undo', async ({ page }) => {
    const s = await stub(page)
    await page.goto('/assistant')
    await page.getByRole('button', { name: 'Sort now…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Sort transactions' })
    await dialog.getByRole('radio', { name: 'Everything' }).check()
    await expect(dialog).toContainText('412 transactions to read.')
    await expect(dialog).toContainText('Today’s limit leaves 288 transactions')
    expect(s.writes).toEqual([])
    await dialog.getByRole('button', { name: 'Sort 288 transactions' }).click()
    await expect(dialog).toHaveCount(0)
    expect(s.writes).toEqual(['run {"kind":"assistant","confirmed":412}'])
    const runs = page.getByRole('region', { name: 'Last runs' })
    await expect(runs.getByRole('progressbar')).toBeVisible()
    await runs.getByRole('button', { name: 'Stop' }).click()
    await expect(runs).toContainText('You stopped it: 80 of 412 done, 61 transactions changed.')
    await runs.getByRole('button', { name: 'Undo the run of the assistant' }).first().click()
    await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: 'Undo the run' }).click()
    await expect(toast(page, 'Run undone')).toContainText('9 values put back. 1 value changed since stay')
    expect(s.writes.at(-1)).toBe('undo run2 {}')
    await expect(runs).toContainText('Undone')
  })

  test('a rule is switched off, deleted, and offered from earlier choices', async ({ page }) => {
    const s = await stub(page)
    await page.goto('/assistant/rules')
    const tidewave = page.locator('[data-rule="tw"]')
    await tidewave.getByRole('switch').click()
    await expect(tidewave).toContainText('Switched off')
    await tidewave.getByRole('button', { name: /^Delete the rule/ }).click()
    await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(tidewave).toHaveCount(0)
    expect(s.writes).toEqual(['PATCH tw "1" {"enabled":false}', 'DELETE tw "2" '])
    await page.getByRole('button', { name: 'Always do this…' }).click()
    await expect(page.getByRole('dialog', { name: 'Always do this for Kiosk 9' })).toBeVisible()
  })

  test('without an agreement nothing is read; the settings say what is sent and take it back', async ({ page }) => {
    const s = await stub(page, { agreed: false })
    await page.goto('/assistant')
    await expect(page.getByText('Nobody has agreed to what it sends, so it sends nothing.')).toBeVisible()
    await page.getByRole('link', { name: 'Open its settings' }).click()
    const card = page.getByRole('region', { name: 'What leaves Ledger' })
    await expect(card).toContainText('Nobody has agreed yet')
    await expect(card).toContainText('Added by Claude Code itself')
    await card.getByRole('button', { name: 'Agree to send this' }).click()
    await expect(card).toContainText('You agreed on 2026-12-02')
    await card.getByRole('button', { name: 'Take it back' }).click()
    await expect(card).toContainText('nothing is sent')
    expect(s.writes).toEqual(['agree 13', 'revoke'])
  })

  test('a viewer sees everything and changes nothing', async ({ page }) => {
    await stub(page, { grants: ['sorting:read', 'banking:read', 'organisation:read'] })
    await page.goto('/assistant')
    await expect(questions(page).getByRole('button', { name: 'Gifts' })).toBeDisabled()
    await expect(page.getByRole('button', { name: /Sort now|Undo|Change the rule/ })).toHaveCount(0)
  })
})

// A further page loads by itself while scrolling: what is under the pointer stays there (ADR-0083, point 9).
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`what it did: a page that arrives moves no row, ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size)
    await stub(page)
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    let asked = false
    await page.route('**/api/v1/sorting-results*', async (r) => {
      const from = Number(new URL(r.request().url()).searchParams.get('cursor') ?? 0)
      if (from > 0) {
        asked = true
        await held
      }
      const items = Array.from({ length: 10 }, (_, i) => ({ ...RESULTS[i % RESULTS.length]!, id: 'm' + (from + i) }))
      await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ month: '2026-12', counts: { transactions: 20, rules: 8, assistant: 10, person: 2, asked: 0 }, items, next_cursor: from ? null : '10' }) })
    })
    await page.goto('/assistant')
    const rows = page.locator('li[data-result]')
    await expect(rows).toHaveCount(10)
    await rows.nth(9).evaluate((e) => e.scrollIntoView({ block: 'center' }))
    await expect.poll(() => asked).toBe(true)
    const before = (await rows.nth(9).boundingBox())!
    release()
    await expect(rows).toHaveCount(20)
    const after = (await rows.nth(9).boundingBox())!
    expect(Math.abs(after.y - before.y)).toBeLessThan(2)
  })
}
