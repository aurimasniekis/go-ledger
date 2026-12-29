import type { Page, Route } from '@playwright/test'
import { CATEGORIES, GROUPS, iconify, LABELS, LOGOS, ROWS, SHOPS, type By, type Look, type Row } from './readable-shops.mjs'

export { CATEGORIES, GROUPS, LABELS }

// Transactions as Ledger shows them (ADR-0121), stubbed in the browser with a small state: invented shops, people and
// amounts. Icons and logos are answered here too, so nothing is asked of another host.
export const NOW = '2026-12-28T10:20:00Z'
const FETCHED = '2026-12-28T08:20:00Z'

const slug = (s: string) => s.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0').replace(/U/g, 'V')
/** A stable, valid id for a key of the tables above. */
export const idOf = (kind: 'C' | 'L' | 'M' | 'A' | 'T', key: string) => ('01JD3Y4C8V' + kind + slug(key).padEnd(15, '0')).slice(0, 26)

const def = (kind: 'category' | 'label', prefix: 'C' | 'L') => ([key, [name, icon, color, parent]]: [string, Look]) => ({
  id: idOf(prefix, key), kind, name, color, icon: icon as string | null, parent_id: parent ? idOf('C', parent) : null, archived: false, archived_at: null, version: 1, created_at: NOW, updated_at: NOW, used_by: key.length * 3,
})
export type Def = ReturnType<ReturnType<typeof def>>

const account = (name: string, balance: string) => ({
  id: idOf('A', name), name, product: 'Current account', currency: 'EUR', identifier_hint: '4821', provider_account_type: 'CACC', purpose: 'day_to_day', purpose_source: 'provider',
  default_purpose: 'day_to_day', purpose_version: null, no_longer_reported: false, transactions_through: '2026-12-28', freshness: { state: 'fresh', stale: false, last_success_at: FETCHED, last_attempt_at: FETCHED, last_error: null, notice_code: null },
  balances: [{ type: 'booked', amount: { amount: balance, currency: 'EUR' }, reference_date: '2026-12-28', obtained_at: FETCHED }],
  connection_id: 'k1', provider: 'enable_banking', connection_status: 'active', institution: { id: 'i1', name: 'Example Bank', country: 'FI' }, first_seen_at: '2026-08-20T09:00:00Z', last_seen_at: FETCHED, as_of: NOW,
})
const ACCOUNTS = [account('Everyday', '2431.18'), account('Business', '864.20'), account('Savings', '12650.00')]

interface Origin { origin: string; source: string; inherited: boolean }
const RULE = 'If the shop is known, then set its category'
const from = (by: By): Origin => ({ origin: by === 'asked' || by === 'waiting' ? 'model' : by, source: by === 'rule' ? RULE : '', inherited: false })
const MINE: Origin = { origin: 'user', source: '', inherited: false }

function transaction([id, date, shop, title, category, labels, amount, acc, by, kind, branch, bank]: Row, defs: Def[]) {
  const c = category ? defs.find((d) => d.id === idOf('C', category)) : undefined
  const o = from(by)
  const waiting = by === 'waiting'
  return {
    source: 'bank', id: idOf('T', id), account_id: idOf('A', acc), connection_id: 'k1', booking_status: waiting ? 'pending' : 'booked', provider_status: waiting ? 'PDNG' : 'BOOK',
    amount: { amount, currency: 'EUR' }, instructed_amount: null, date, booking_date: waiting ? null : date, value_date: date, transaction_date: null,
    description: bank, counterparty: shop ? SHOPS[shop]!.toUpperCase() : null, bank_text_redacted: false, countable: !waiting, superseded_by: null,
    provenance: { provider: 'enable_banking', connection_id: 'k1', account_id: idOf('A', acc), key_kind: 'entry_reference', entry_reference: 'ref-' + id, provider_transaction_id: null, imported_at: FETCHED },
    freshness: { state: 'fresh', stale: false, account_last_success_at: FETCHED, last_seen_at: FETCHED, reported: true, no_longer_reported_at: null },
    match_state: 'unmatched', matches: [], matches_redacted: false, transfer_mark: null, possible_own_transfer: false, category: c ? { id: c.id, name: c.name } : null, category_redacted: false,
    links: { self: '/api/v1/transactions/' + idOf('T', id), payment_matches: '', merchant: '' },
    presentation: {
      redacted: false,
      title: waiting || by === 'asked' ? { value: title, origin: 'fallback', source: '', inherited: false } : { value: title, ...o },
      branch: branch ? { value: branch, ...o } : null,
      kind: waiting ? null : { value: kind, ...o },
      merchant: shop ? { id: idOf('M', shop), name: SHOPS[shop]!, logo_url: '/api/v1/merchants/' + idOf('M', shop) + '/logo', origin: 'lookup', source: 'local' } : null,
      category: c ? { id: c.id, name: c.name, parent_name: defs.find((d) => d.id === c.parent_id)?.name ?? null, color: c.color, icon: c.icon, ...o } : null,
      labels: labels.map((l) => ({ id: idOf('L', l), name: LABELS[l]![0], icon: LABELS[l]![1] as string | null, color: LABELS[l]![2], ...o })),
      fee_of: null as null | ({ id: string | null } & Origin),
      fees: [] as string[],
      reading: waiting ? 'waiting' : by === 'asked' ? 'asked' : by === 'model' ? 'read' : 'off',
      question: by === 'asked' ? { text: 'What was this for?', options: [] as unknown[] } : null,
    },
  }
}
export type Tx = ReturnType<typeof transaction>

export interface Options {
  grants?: string[]
  /** false: every request to the icon host fails, as without a network. */
  icons?: boolean
  /** /me says that icons are off. */
  iconsOff?: boolean
  change?: (txs: Tx[]) => Tx[]
  theme?: 'light' | 'dark'
}
const GRANTS = ['commitments:read', 'commitments:write', 'connections:read', 'connections:write', 'banking:read', 'settings:read', 'settings:write', 'integrations:read', 'integrations:write', 'merchants:read', 'merchants:write', 'organisation:read', 'organisation:write', 'rules:read', 'decisions:read']

export async function stubReadable(page: Page, o: Options = {}) {
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  const items = (route: Route, list: unknown[]) => json(route, { items: list, next_cursor: null })
  const missing = (route: Route) => json(route, { code: 'not_found', message: 'none', request_id: 'r' }, 404)
  const categories = [...Object.entries(GROUPS), ...Object.entries(CATEGORIES)].map(def('category', 'C'))
  const labels = Object.entries(LABELS).map(def('label', 'L'))
  let txs = ROWS.map((r) => transaction(r, categories))
  const payment = txs.find((t) => t.id === idOf('T', 't07'))!
  const fee = txs.find((t) => t.id === idOf('T', 't08'))!
  fee.presentation.fee_of = { id: payment.id, origin: 'model', source: '', inherited: false }
  payment.presentation.fees = [fee.id]
  if (o.change) txs = o.change(txs)
  // What a value was before a person changed it, to give it back.
  const before = new Map(txs.map((t) => [t.id, structuredClone(t.presentation)]))
  const writes: { method: string; path: string; body: unknown }[] = []
  /** Every request to a host other than the page's own. */
  const outside: string[] = []
  const merchants = Object.entries(SHOPS).map(([key, name]) => ({
    id: idOf('M', key), display_name: name, domain: key + '.example' as string | null, domain_origin: 'model' as string | null, logo_url: '/api/v1/merchants/' + idOf('M', key) + '/logo' as string | null,
    aliases: [{ id: idOf('A', key), name, key: name.toLowerCase(), origin: 'user', created_at: NOW }], archived: false, archived_at: null, merged_into: null, version: 1, created_at: NOW, updated_at: NOW,
    usage: { transactions: txs.filter((t) => t.presentation.merchant?.name === name).length, decisions: 0, assignments: 0, merged_merchants: 0 }, category: null, labels: [], organisation_redacted: false,
  }))

  await page.clock.setFixedTime(new Date(NOW))
  if (o.theme) await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), o.theme)
  page.on('request', (r) => {
    const host = new URL(r.url()).hostname
    if (host !== '127.0.0.1' && host !== 'localhost') outside.push(r.url())
  })
  await page.route('https://api.iconify.design/**', (r) => {
    if (o.icons === false) return r.abort()
    return json(r, iconify(r.request().url()))
  })

  await page.route('**/api/v1/**', (r) => missing(r))
  await page.route('**/api/v1/auth/session', (r) =>
    json(r, { user_id: 'u1', csrf_token: 'x', recent_auth_until: NOW, two_factor: { enabled: false, required: false, enrollment_required: false },
      session: { id: 's1', current: true, created_at: NOW, last_seen_at: NOW, authenticated_at: NOW, idle_expires_at: NOW, expires_at: NOW, user_agent: 'e2e', address: '192.0.2.1' } }))
  await page.route('**/api/v1/me', (r) =>
    json(r, { kind: 'user', user_id: 'u1', token_id: null, role: 'administrator', grants: o.grants ?? GRANTS, username: 'alice', display_name: 'Alice', reporting: { timezone: 'UTC', currency: 'EUR', today: '2026-12-28' }, appearance: { icons: !o.iconsOff } }))
  await page.route('**/api/v1/attention', (r) => json(r, { as_of: '2026-12-28', matches: { suggested: 0, needs_review: 0, to_review: 0 }, suggestions_pending: 0, alerts_open: [], connections: null, unmatched_outgoing: null, overdue: null }))
  await page.route(/\/api\/v1\/bank-accounts(\?.*)?$/, (r) => items(r, ACCOUNTS))
  await page.route('**/api/v1/bank-connections*', (r) =>
    items(r, [{ id: 'k1', provider: 'enable_banking', application: 'app', mode: 'app', environment: 'production', account_access: 'all', institution: ACCOUNTS[0]!.institution, status: 'active', needs_reconnect: false, freshness: 'fresh',
      consent_granted_at: '2026-09-03T10:00:00Z', consent_valid_until: '2027-03-01T10:00:00Z', consent_expires_soon: false, last_error: null, accounts: ACCOUNTS,
      last_refresh_run: { id: 'r1', started_at: FETCHED, finished_at: FETCHED, outcome: 'succeeded', error: null, accounts_failed: 0, transactions_inserted: 0, transactions_rejected: 0 },
      refresh_running: false, refresh_available_at: null, schedule: null, as_of: NOW, version: 1, created_at: '2026-09-03T10:00:00Z', updated_at: FETCHED }]))
  await page.route('**/api/v1/bank-account-purposes', (r) => items(r, []))

  // ---- transactions ----
  const found = (url: string) => {
    const q = new URL(url).searchParams
    const is = (name: string, test: (t: Tx, v: string) => boolean) => (list: Tx[]) => (q.get(name) ? list.filter((t) => test(t, q.get(name)!)) : list)
    const filters = [
      is('status', (t, v) => t.booking_status === v), is('merchant_id', (t, v) => t.presentation.merchant?.id === v),
      is('category_id', (t, v) => (v === 'none' ? !t.presentation.category : t.presentation.category?.id === v)), is('label_id', (t, v) => t.presentation.labels.some((l) => l.id === v)),
      is('kind', (t, v) => t.presentation.kind?.value === v), is('direction', (t, v) => t.amount.amount.startsWith('-') === (v === 'out')), is('account_id', (t, v) => t.account_id === v),
      is('q', (t, v) => [t.presentation.title.value, t.description, t.presentation.merchant?.name].join(' ').toLowerCase().includes(v.toLowerCase())),
    ]
    const list = filters.reduce((l, f) => f(l), txs)
    const order = q.get('order')
    if (order === 'oldest') return [...list].reverse()
    if (order?.startsWith('amount')) return [...list].sort((a, b) => (order === 'amount_asc' ? 1 : -1) * (Number(a.amount.amount) - Number(b.amount.amount)))
    return list
  }
  await page.route(/\/api\/v1\/transactions(\?.*)?$/, (r) => items(r, found(r.request().url())))
  await page.route(/\/api\/v1\/transactions\/counts(\?.*)?$/, (r) => {
    const list = found(r.request().url())
    return json(r, { total: list.length, pending: list.filter((t) => t.booking_status === 'pending').length, suggested: 0, unmatched: list.length, matches_redacted: false, own_transfer: 0, own_transfer_left_out: 0, possible_own_transfer: 0 })
  })
  const one = (r: Route, at: number) => txs.find((t) => t.id === new URL(r.request().url()).pathname.split('/')[at])
  const note = (r: Route) => writes.push({ method: r.request().method(), path: new URL(r.request().url()).pathname, body: r.request().postDataJSON() })
  await page.route(/\/api\/v1\/transactions\/01[^/]+$/, (r) => (one(r, 4) ? json(r, one(r, 4)) : missing(r)))
  await page.route(/\/api\/v1\/transactions\/[^/]+\/merchant$/, (r) => {
    const m = one(r, 4)?.presentation.merchant
    return json(r, { transaction_id: one(r, 4)?.id, state: m ? 'reliable' : 'none', merchant_id: m?.id ?? null, name: m?.name ?? null, logo_ref: null, identity_source: m ? 'local' : null, fallback: !m, needs_review: false, confirmation_outdated: false, review_inherited: false, enrichment: null, review: null })
  })
  await page.route(/\/api\/v1\/transactions\/[^/]+\/(details\/(title|branch|kind)|fee-of)$/, (r) => {
    note(r)
    const t = one(r, 4)!
    const field = new URL(r.request().url()).pathname.split('/').pop()! as 'title' | 'branch' | 'kind' | 'fee-of'
    const was = before.get(t.id)!
    const body = r.request().method() === 'PUT' ? (r.request().postDataJSON() as { value: string; payment_id: string | null }) : undefined
    if (field === 'fee-of') {
      for (const p of txs) p.presentation.fees = p.presentation.fees.filter((id) => id !== t.id)
      t.presentation.fee_of = body ? { id: body.payment_id, ...MINE } : null
      if (body?.payment_id) txs.find((p) => p.id === body.payment_id)!.presentation.fees.push(t.id)
    } else if (body) t.presentation[field] = { value: body.value, ...MINE }
    else if (field === 'title') t.presentation.title = was.title
    else t.presentation[field] = was[field]
    return json(r, { transaction_id: t.id, presentation: t.presentation })
  })

  // ---- categories and labels ----
  for (const [path, list] of [['categories', categories], ['labels', labels]] as const) {
    await page.route(new RegExp('/api/v1/' + path + '(\\?.*)?$'), (r) => {
      if (r.request().method() !== 'POST') return items(r, list)
      note(r)
      const body = r.request().postDataJSON() as { name: string; color?: string; icon?: string }
      const made = def(path === 'labels' ? 'label' : 'category', path === 'labels' ? 'L' : 'C')([body.name, [body.name, body.icon ?? '', body.color ?? 'teal']])
      list.push(made)
      return json(r, made, 201)
    })
    await page.route(new RegExp('/api/v1/' + path + '/01[^/]+$'), (r) => {
      const d = list.find((x) => x.id === new URL(r.request().url()).pathname.split('/').pop())!
      if (r.request().method() === 'PATCH') {
        note(r)
        Object.assign(d, r.request().postDataJSON(), { version: d.version + 1 })
        for (const t of txs) for (const x of [t.presentation.category, ...t.presentation.labels]) if (x?.id === d.id) Object.assign(x, { name: d.name, color: d.color, icon: d.icon })
      }
      return json(r, d)
    })
  }
  await page.route('**/api/v1/buckets*', (r) => items(r, []))
  await page.route(/\/api\/v1\/organisation\/transaction\/[^/]+/, (r) => {
    const [, , , , , id, what, label] = new URL(r.request().url()).pathname.split('/')
    const t = txs.find((x) => x.id === id)!
    const method = r.request().method()
    if (method !== 'GET') note(r)
    if (what === 'category') {
      const to = method === 'PUT' ? (r.request().postDataJSON() as { category_id: string | null }).category_id : undefined
      const c = categories.find((x) => x.id === to)
      // As the server: taking the person's choice back brings the automatic one it replaced; taking off an automatic one leaves none.
      const replaced = before.get(t.id)!.category
      const back = t.presentation.category?.origin !== 'user' && t.presentation.category ? null : replaced?.origin === 'user' ? null : replaced
      t.presentation.category = c ? { id: c.id, name: c.name, parent_name: null, color: c.color, icon: c.icon, ...MINE } : method === 'DELETE' ? back : null
    }
    if (what === 'labels') {
      const l = labels.find((x) => x.id === label)!
      const rest = t.presentation.labels.filter((x) => x.id !== label)
      const replaced = new URL(r.request().url()).searchParams.get('restore') === 'true' ? before.get(t.id)!.labels.find((x) => x.id === label) : undefined
      t.presentation.labels = method === 'PUT' ? [...rest, replaced ?? { id: l.id, name: l.name, color: l.color, icon: l.icon, ...MINE }] : rest
    }
    return json(r, { object_type: 'transaction', object_id: id, category: null, labels: [], removed_labels: [], buckets: [] })
  })

  // ---- merchants ----
  await page.route(/\/api\/v1\/merchants(\?.*)?$/, (r) => items(r, merchants))
  await page.route(/\/api\/v1\/merchants\/01[^/]+$/, (r) => {
    const m = merchants.find((x) => x.id === new URL(r.request().url()).pathname.split('/').pop())!
    if (r.request().method() === 'PATCH') {
      note(r)
      Object.assign(m, r.request().postDataJSON(), { version: m.version + 1 })
    }
    return json(r, m)
  })
  await page.route(/\/api\/v1\/merchants\/[^/]+\/logo$/, (r) => {
    const id = new URL(r.request().url()).pathname.split('/')[4]
    const key = Object.keys(LOGOS).find((k) => idOf('M', k) === id)
    return key ? r.fulfill({ contentType: 'image/svg+xml', body: LOGOS[key] }) : missing(r)
  })
  await page.route('**/api/v1/merchants/sources', (r) =>
    json(r, { sources: [
      { name: 'local', kind: 'local', enabled: true, description: 'Your own merchants and their aliases.', sends_off_machine: [], attribution: null, stores_logo_ref: false, retention_hours: null, paused: null, paused_until: null },
      { name: 'logo.dev', kind: 'remote', enabled: true, description: 'Logos of merchants that have a website.', sends_off_machine: ['the website of a merchant'], attribution: 'Logos provided by Logo.dev', stores_logo_ref: false, retention_hours: null, paused: 'out_of_credits', paused_until: '2027-01-01T00:00:00Z' },
    ] }))
  await page.route(/\/api\/v1\/organisation\/merchant\/[^/]+$/, (r) => json(r, { object_type: 'merchant', object_id: 'm', category: { category: categories.find((c) => c.name === 'Fuel and charging'), origin: 'rule', source: null, by: { kind: 'system', user_id: null, via: null }, at: NOW, inherited: false }, labels: [{ label: labels[6], origin: 'user', source: null, by: { kind: 'user', user_id: 'u1', via: 'session' }, at: NOW, inherited: false }], removed_labels: [], buckets: [] }))
  return { txs, writes, outside, categories, labels, merchants }
}
