// The server for the offline main journey (U3): the real ledger binary, started with a throwaway database, next to a
// simulated Enable Banking API on loopback. Nothing here reaches the network, and no real credentials exist: the
// application key is generated on every start, the bank is invented, the password is a fixed test value.
//
// Usage (playwright.config.ts starts it): node journey-server.mjs <ledger-binary>
// The simulated bank also has a control surface the spec drives (POST /__control/<name>), so the journey can show a
// bank outage and a withdrawn consent without a live bank.

import { spawn, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startModelDouble } from './model-double.mjs'
import { BANK_PORT as DEFAULT_BANK_PORT, JOURNEY_PASSWORD, JOURNEY_USER, LEDGER_PORT as DEFAULT_LEDGER_PORT, deferralDates, incomeDates, journeyDates, monthsBack } from './journey-data.mjs'


// A second instance (the deferral journey, DF3) runs on its own ports with its own bank data, so the two journeys never share state.
const LEDGER_PORT = Number(process.env.JOURNEY_LEDGER_PORT ?? DEFAULT_LEDGER_PORT)
const BANK_PORT = Number(process.env.JOURNEY_BANK_PORT ?? DEFAULT_BANK_PORT)
const scenario = process.env.JOURNEY_SCENARIO ?? 'journey'
const bin = process.argv[2] ?? '../bin/ledger'
const dir = mkdtempSync(join(tmpdir(), 'ledger-journey-'))
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' })
const d = journeyDates()
// The application id the binary is configured with, and the kid the double must report for it (the adapter checks both).
const APP_ID = '0f6c3c1e-1b2a-4c3d-9e8f-123456789abc'

// ---- the simulated bank: synthetic data, shaped as the Enable Banking documentation describes ----

const eur = (amount) => ({ currency: 'EUR', amount })
const debit = (d, ref, day, amount, creditor, text) => ({
  entry_reference: ref, transaction_amount: eur(amount), credit_debit_indicator: 'DBIT', status: 'BOOK', booking_date: d.day(day), value_date: d.day(day),
  creditor: { name: creditor }, remittance_information: text,
})
const mainTransactions = (d) => [
  // Exactly the rent: Ledger confirms it on its own.
  debit(d, 'journey-rent', 2, '800.00', 'Example Landlord', ['RENT ' + d.prevMonth]),
  // Two identical payments for one hosting invoice: ambiguous, so only suggestions.
  debit(d, 'journey-host-1', 12, '20.00', 'Hosting Provider Ltd', ['HOSTING INVOICE ' + d.prevMonth]),
  debit(d, 'journey-host-2', 12, '20.00', 'Hosting Provider Ltd', ['HOSTING INVOICE ' + d.prevMonth]),
  // Unrelated: matches no commitment.
  debit(d, 'journey-shop', 9, '23.17', 'Example Shop Ltd', ['CARD PURCHASE']),
]
// The deferral journey (DF3): one booked payment of the gym membership dated on the date its deferral is carried to, which is in
// the future. Its due date is more than 7 days away, so only the plan's planned date (D-DF 7) can make it a match.
const dd = deferralDates()
const deferralTransactions = [
  { ...debit(d, 'deferral-gym', 1, '50.00', 'Example Fitness Ltd', ['GYM MEMBERSHIP']), booking_date: dd.carried, value_date: dd.carried },
]
// The spending scenario (e2e/spending.spec.ts): a year of invented payments ending today, with two monthly series that no
// commitment records yet (a transit pass and a video service).
// Amounts with no rhythm, so that only the fixed payments look like commitments.
const uneven = [40, 95, 61, 128, 52, 110, 44, 139, 73, 57, 118, 66]
const spendingTransactions = (now) => {
  const out = []
  let n = 0
  for (let back = 11; back >= 0; back--) {
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1))
    const date = (day) => {
      const at = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), day))
      return (at > now ? now : at).toISOString().slice(0, 10)
    }
    const pay = (day, amount, who) => out.push(booked('spend-' + ++n, date(day), amount, who, 'CARD PURCHASE ' + n))
    const reached = (day) => back > 0 || now.getUTCDate() >= day
    if (reached(1)) pay(1, '780.00', 'Maple Court Housing')
    if (reached(2)) pay(2, '28.00', 'City Tram')
    if (reached(5)) pay(5, '312.40', 'Northlease')
    // Always, today when the 8th is still ahead: the only payee without a category, so the spec's "No category" line needs it.
    pay(8, '12.99', 'Cinelo')
    pay(3, uneven[back] + '.35', 'Greenbasket')
    pay(14, uneven[(back + 5) % 12] + '.90', 'Cornerfield')
    pay(18, uneven[(back + 3) % 12] + '.60', 'Greenbasket')
    pay(12, uneven[(back + 7) % 12] + '.50', 'Noodle Yard')
    pay(21, uneven[(back + 2) % 12] + '.10', 'Voltra')
  }
  return out
}
// JOURNEY_BANK_FILE names a JSON file with more transactions of the same account; only site/scripts/screenshots.mjs sets it.
const more = process.env.JOURNEY_BANK_FILE ? JSON.parse(readFileSync(process.env.JOURNEY_BANK_FILE, 'utf8')) : []
const transactions = scenario === 'deferral' ? deferralTransactions : scenario === 'spending' ? [] : [...mainTransactions(d), ...more]

// The Home scenario (S1b, e2e/home.spec.ts and the design captures): one bank with six invented accounts in two
// currencies, so Home shows a day-to-day balance, savings, an emergency fund, a card that is owed, an account whose
// bank gives no type (counted as day-to-day) and a second currency. This month's transactions all sit on its first day
// (never after today) and last month's salary on the same day, so the "same point last month" comparison has data.
// Two transfers between the accounts form possible own-transfer pairs; the spec marks one of them.
const money = (amount, currency = 'EUR') => ({ currency, amount })
const booked = (ref, date, amount, party, text, { currency = 'EUR', credit = false, status = 'BOOK' } = {}) => ({
  entry_reference: ref, transaction_amount: money(amount, currency), credit_debit_indicator: credit ? 'CRDT' : 'DBIT', status, booking_date: date, value_date: date,
  ...(credit ? { debtor: { name: party } } : { creditor: { name: party } }), remittance_information: [text],
})
// Dated when the bank is first asked, not when this server starts: Ledger's "this month" is the real one at that moment,
// and in a full run the server starts long before e2e/home.spec.ts seeds it. A month that ended in between left this
// month empty.
const homeBank = (d) => {
  const cur = (n) => d.currentMonth + '-' + String(n).padStart(2, '0')
  return [
    { key: 'eur', details: 'Everyday account', product: 'Current account', type: 'CACC', balance: '1250.40', transactions: [
      ...mainTransactions(d),
      booked('home-salary-prev', d.day(1), '3342.00', 'Example Employer', 'SALARY', { credit: true }),
      booked('home-salary', cur(1), '3412.00', 'Example Employer', 'SALARY', { credit: true }),
      booked('home-grocer', cur(1), '86.45', 'Corner Grocer', 'CARD PURCHASE'),
      booked('home-to-savings', cur(1), '250.00', 'Rainy-day savings', 'OWN TRANSFER'),
      booked('home-to-emergency', cur(1), '100.00', 'Emergency fund', 'OWN TRANSFER'),
      booked('home-pending', cur(1), '23.40', 'Corner Grocer', 'CARD PURCHASE', { status: 'PDNG' }),
    ] },
    // The bank reports no account type: Ledger counts it as day-to-day and says so.
    { key: 'bills', details: 'Bills account', product: 'Current account', type: null, balance: '312.00', transactions: [] },
    { key: 'savings', details: 'Rainy-day savings', product: 'Savings account', type: 'SVGS', balance: '9590.55', transactions: [
      booked('home-from-everyday', cur(1), '250.00', 'Everyday account', 'OWN TRANSFER', { credit: true }),
    ] },
    { key: 'emergency', details: 'Emergency fund', product: 'Savings account', type: 'SVGS', balance: '5000.00', transactions: [
      booked('home-from-everyday-2', cur(1), '100.00', 'Everyday account', 'OWN TRANSFER', { credit: true }),
    ] },
    { key: 'card', details: 'Example card', product: 'Credit card', type: 'CARD', balance: '-412.37', transactions: [booked('home-card-shop', cur(1), '64.30', 'Example Shop Ltd', 'CARD PURCHASE')] },
    { key: 'gbp', details: 'Pounds', product: 'Current account', type: 'CACC', currency: 'GBP', balance: '1284.90', transactions: [
      booked('home-rail', cur(1), '118.40', 'Example Rail', 'TICKETS', { currency: 'GBP' }),
    ] },
  ]
}
// Choosing a payment by hand (e2e/choose-payment.spec.ts): a video service paid too far from its due date to be matched by
// Ledger itself, the two hosting payments, an insurance that got dearer and was paid three weeks late, a pending payment, and enough shopping around
// them that the list has a second page.
const chooseTransactions = () => [
  ...mainTransactions(d),
  booked('choose-video', d.day(19), '12.99', 'Cinelo', 'VIDEO SERVICE ' + d.prevMonth),
  booked('choose-insurance', d.day(26), '54.50', 'Northlease', 'POLICY 2210'),
  booked('choose-pending', d.day(15), '22.40', 'Corner Grocer', 'CARD PURCHASE', { status: 'PDNG' }),
  ...Array.from({ length: 44 }, (_, i) => booked('choose-shop-' + i, d.day((i % 28) + 1), (i % 3 ? 2 + (i % 6) : 71 + i) + '.' + (35 + i), ['Greenbasket', 'Noodle Yard', 'City Tram', 'Cornerfield'][i % 4], 'CARD PURCHASE ' + (100 + i))),
]

// The pending scenario (e2e/pending-and-schedule.spec.ts): three payments the bank has not booked
// yet, which the specs then have booked with another amount, dropped and reported again; and one of a monthly
// commitment three months ago.
const pendingTransactions = () => [
  booked('pend-garden', d.day(15), control.another_amount ? '23.10' : '22.40', 'Fern and Spade', 'GARDEN CLUB', { status: control.another_amount ? 'BOOK' : 'PDNG' }),
  ...(control.dropped ? [] : [booked('pend-phone', d.day(20), '18.00', 'Talkline', 'PHONE PLAN', { status: 'PDNG' })]),
  booked('pend-books', d.day(4), '9.90', 'Paper Lantern Books', 'CARD PURCHASE', { status: 'PDNG' }),
  booked('pend-cloud', monthsBack().back(3) + '-01', '12.00', 'Cloud Attic', 'STORAGE'),
  booked('pend-shop', d.day(9), '61.35', 'Corner Grocer', 'CARD PURCHASE'),
]

// The income scenario (e2e/income.spec.ts): a monthly payer Ledger can offer as income, a salary that came today, and one
// that came in two parts, and one paid in two parts every month.
const incomeTransactions = () => {
  const { today, day, monthly, between } = incomeDates()
  return [
    ...monthly.map((date, n) => booked('income-juniper-' + n, date, ['1400.00', '1403.20', '1380.00', '1400.00'][n], 'Juniper Labs', 'SALARY', { credit: true })),
    ...monthly.map((date, n) => booked('income-meadow-a-' + n, date, '400.00', 'Meadow School', 'SALARY', { credit: true })),
    ...between.map((date, n) => booked('income-meadow-b-' + n, date, '1600.00', 'Meadow School', 'SALARY', { credit: true })),
    booked('income-harbour', today, '900.00', 'Harbour College', 'SALARY', { credit: true }),
    booked('income-workshop-1', day(-1), '350.00', 'Workshop Collective', 'FEE 1 OF 2', { credit: true }),
    booked('income-workshop-2', today, '350.00', 'Workshop Collective', 'FEE 2 OF 2', { credit: true }),
    // Booked with tomorrow's date, as banks do: neither in the balance's past nor an expected payment.
    booked('income-ahead', day(1), '12.34', 'Night Train', 'TICKET'),
    booked('income-shop', day(-2), '23.17', 'Corner Grocer', 'CARD PURCHASE'),
  ]
}
let homeData
const homeAccounts = () => (homeData ??= homeBank(journeyDates(new Date())))
const homeAccount = (uid) => homeAccounts().find((a) => uid.endsWith('-' + a.key))
const accountUids = (uid) => (scenario === 'home' ? homeAccounts().map((a) => uid + '-' + a.key) : [uid])
const control = { outage: false, revoked: false, another_amount: false, dropped: false }
const state = { sessions: new Map(), n: 0, redirectByState: new Map(), refreshes: 0 }

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}
const fail = (res, status, error) => json(res, status, { message: error, code: status, error })

const bank = createServer((req, res) => {
  const url = new URL(req.url, 'http://bank.invalid')
  const path = url.pathname
  // The page the user is sent to for consent: approving sends the browser back to Ledger with a code.
  if (req.method === 'GET' && path === '/authorize') {
    const back = state.redirectByState.get(url.searchParams.get('state') ?? '')
    if (!back) return fail(res, 404, 'UNKNOWN_STATE')
    res.writeHead(302, { Location: back + '?state=' + encodeURIComponent(url.searchParams.get('state')) + '&code=synthetic-authorization-code' })
    return res.end()
  }
  if (req.method === 'POST' && path.startsWith('/__control/')) {
    const name = path.slice('/__control/'.length)
    // A commitment recorded now with due dates in the past is "not recorded" there, never overdue: a spec that needs an
    // overdue one sets the day it was recorded on.
    if (name === 'backdate') {
      const db = new DatabaseSync(join(dir, 'ledger.db'))
      db.exec('PRAGMA busy_timeout = 5000')
      const { changes } = db.prepare('UPDATE commitments SET created_at = ? WHERE id = ?').run(url.searchParams.get('at') + 'T08:00:00.000000000Z', url.searchParams.get('id'))
      db.close()
      return json(res, changes === 1 ? 200 : 404, {})
    }
    if (!(name in control)) return fail(res, 404, 'UNKNOWN_CONTROL')
    control[name] = url.searchParams.get('on') !== 'false'
    return json(res, 200, control)
  }
  if (!(req.headers.authorization ?? '').startsWith('Bearer ')) return fail(res, 401, 'UNAUTHORIZED_ACCESS')
  let raw = ''
  req.on('data', (c) => (raw += c))
  req.on('end', () => {
    let body
    try {
      body = raw ? JSON.parse(raw) : {}
    } catch {
      return fail(res, 400, 'MALFORMED_JSON')
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return fail(res, 400, 'BODY_NOT_AN_OBJECT')
    const account = (uid) => {
      const h = scenario === 'home' ? homeAccount(uid) : undefined
      if (!h) {
        return {
          account_id: { iban: 'XX00JOURNEY0000000001' }, name: 'Journey Holder', details: 'Everyday account', product: 'Current account', currency: 'EUR',
          cash_account_type: 'CACC', uid, identification_hash: 'journey-hash-eur', identification_hashes: ['journey-hash-eur'],
        }
      }
      const n = homeAccounts().indexOf(h) + 1
      return {
        account_id: { iban: 'XX00JOURNEY000000000' + n }, name: 'Journey Holder', details: h.details, product: h.product, currency: h.currency ?? 'EUR',
        ...(h.type ? { cash_account_type: h.type } : {}), uid, identification_hash: 'journey-hash-' + h.key, identification_hashes: ['journey-hash-' + h.key],
      }
    }
    const hash = (uid) => account(uid).identification_hash
    if (req.method === 'GET' && path === '/application') {
      return json(res, 200, { name: 'Journey application', kid: APP_ID, environment: 'SANDBOX', redirect_urls: [], active: true, countries: ['FI'], services: ['AIS'] })
    }
    if (req.method === 'GET' && path === '/aspsps') {
      return json(res, 200, { aspsps: [{ name: 'Example Bank', country: 'FI', psu_types: ['personal'], auth_methods: [{ name: 'redirect', approach: 'REDIRECT', hidden_method: false, psu_type: 'personal' }], maximum_consent_validity: 15552000, beta: false }] })
    }
    if (req.method === 'POST' && path === '/auth') {
      const id = 'journey-auth-' + ++state.n
      state.redirectByState.set(body.state, body.redirect_url)
      return json(res, 200, { url: 'http://127.0.0.1:' + BANK_PORT + '/authorize?state=' + encodeURIComponent(body.state), authorization_id: id, psu_id_hash: 'journey-psu' })
    }
    if (req.method === 'POST' && path === '/sessions') {
      if (body.code !== 'synthetic-authorization-code') return fail(res, 422, 'WRONG_CODE')
      const id = '00000000-0000-4000-9000-' + String(++state.n).padStart(12, '0')
      const uid = 'journey-uid-' + state.n
      state.sessions.set(id, { uid })
      const validUntil = new Date(Date.now() + 90 * 864e5).toISOString()
      return json(res, 200, { session_id: id, accounts: accountUids(uid).map(account), aspsp: { name: 'Example Bank', country: 'FI' }, psu_type: 'personal', access: { valid_until: validUntil } })
    }
    const sm = /^\/sessions\/([^/]+)$/.exec(path)
    if (sm) {
      const s = state.sessions.get(sm[1])
      if (!s) return fail(res, 404, 'SESSION_DOES_NOT_EXIST')
      if (req.method === 'DELETE') return json(res, 200, { message: 'OK' })
      const validUntil = new Date(Date.now() + 90 * 864e5).toISOString()
      const uids = accountUids(s.uid)
      return json(res, 200, { status: control.revoked ? 'REVOKED' : 'AUTHORIZED', accounts: uids, accounts_data: uids.map((u) => ({ uid: u, identification_hash: hash(u), identification_hashes: [hash(u)] })), aspsp: { name: 'Example Bank', country: 'FI' }, psu_type: 'personal', psu_id_hash: 'journey-psu', created: new Date().toISOString(), access: { valid_until: validUntil } })
    }
    const am = /^\/accounts\/([^/]+)\/(details|balances|transactions)$/.exec(path)
    if (req.method === 'GET' && am) {
      if (control.revoked) return fail(res, 401, 'REVOKED_SESSION')
      if (control.outage) return fail(res, 503, 'ASPSP_ERROR')
      if (am[2] === 'details') return json(res, 200, account(am[1]))
      if (am[2] === 'balances') {
        // The balance is as of the first day of the previous month: payments recorded since are not in it.
        // JOURNEY_BALANCE_DATE (YYYY-MM-DD) overrides it; only site/scripts/screenshots.mjs sets it.
        const h = scenario === 'home' ? homeAccount(am[1]) : undefined
        const amount = h ? money(h.balance, h.currency ?? 'EUR') : eur(scenario === 'income' ? '640.00' : '1250.40')
        return json(res, 200, { balances: [{ name: 'Closing booked', balance_amount: amount, balance_type: 'CLBD', reference_date: process.env.JOURNEY_BALANCE_DATE || (scenario === 'income' ? incomeDates().today : d.day(1)) }] })
      }
      // One page, then done: the first request has no continuation key.
      const list = scenario === 'home' ? (homeAccount(am[1])?.transactions ?? []) : scenario === 'spending' ? spendingTransactions(new Date()) : scenario === 'income' ? incomeTransactions() : scenario === 'choose' ? chooseTransactions() : scenario === 'pending' ? pendingTransactions() : transactions
      return json(res, 200, { transactions: url.searchParams.get('continuation_key') ? [] : list, continuation_key: null })
    }
    return fail(res, 404, 'WRONG_REQUEST_PARAMETERS')
  })
})
await new Promise((resolve) => bank.listen(BANK_PORT, '127.0.0.1', resolve))

// ---- the real binary: a throwaway database and a user, then serve ----

const env = {
  ...process.env,
  LEDGER_HTTP_LISTEN: '127.0.0.1:' + LEDGER_PORT,
  LEDGER_HTTP_MANAGEMENT_LISTEN: '127.0.0.1:' + (LEDGER_PORT + 10),
  LEDGER_KEK_VALUE: 'journey-only-not-a-secret-0123456789abcdef',
  LEDGER_DATABASE_PATH: join(dir, 'ledger.db'),
  LEDGER_BANKING_REDIRECT_URL: 'http://127.0.0.1:' + LEDGER_PORT + '/connections/callback',
  LEDGER_BANKING_REFRESH_ENABLED: 'false',
  // The journey refreshes the same connection again within seconds (failure, revoked consent, reconnect): the 5 minute
  // cooldown on requests (D-B6c) would refuse that. The cooldown is covered by Go and UI tests.
  LEDGER_BANKING_REFRESH_REQUEST_COOLDOWN: '0s',
  LEDGER_BANKING_ENABLE_BANKING_BASE_URL: 'http://127.0.0.1:' + BANK_PORT,
  LEDGER_BANKING_ENABLE_BANKING_APP_ENABLED: 'true',
  LEDGER_BANKING_ENABLE_BANKING_APP_APP_ID: APP_ID,
  LEDGER_BANKING_ENABLE_BANKING_APP_ENVIRONMENT: 'sandbox',
  LEDGER_BANKING_ENABLE_BANKING_APP_PRIVATE_KEY: keyPem,
  LEDGER_LOG_LEVEL: 'warn',
  LEDGER_RATES_ENABLED: 'false',
  // Due dates and monthly views are classified in UTC, the zone journey-data.mjs computes the months in.
  LEDGER_REPORTING_TIMEZONE: 'UTC',
  // The "Ask for suggestions" journey (ask.spec.ts): one task on, with a model double in the provider's place.
  ...(scenario === 'ask' ? await startModelDouble(dir, BANK_PORT + 1) : {}),
}
const made = spawnSync(bin, ['auth', 'set-password', '--create', 'administrator', JOURNEY_USER], { env, input: JOURNEY_PASSWORD + '\n', encoding: 'utf8' })
if (made.status !== 0) {
  console.error('could not create the journey user:', made.stderr)
  process.exit(1)
}
// A second person, for the specs that need one (another-person.spec.ts, home.spec.ts): same password, an administrator
// unless JOURNEY_SECOND_ROLE says otherwise.
if (process.env.JOURNEY_SECOND_USER) {
  const second = spawnSync(bin, ['auth', 'set-password', '--create', process.env.JOURNEY_SECOND_ROLE ?? 'administrator', process.env.JOURNEY_SECOND_USER], { env, input: JOURNEY_PASSWORD + '\n', encoding: 'utf8' })
  if (second.status !== 0) {
    console.error('could not create the second user:', second.stderr)
    process.exit(1)
  }
}
const serve = () => {
  const child = spawn(bin, ['serve'], { env, stdio: 'inherit' })
  child.on('exit', (code) => process.exit(code ?? 0))
  return child
}
let server = serve()
// SIGUSR2 takes the bank application out of the configuration and restarts Ledger on the same database
// (delete-bank-journey.spec.ts).
process.on('SIGUSR2', () => {
  server.removeAllListeners('exit')
  server.on('exit', () => {
    for (const name of Object.keys(env)) if (name.startsWith('LEDGER_BANKING_ENABLE_BANKING_APP_')) delete env[name]
    server = serve()
  })
  server.kill('SIGTERM')
})
const stop = () => {
  server.kill('SIGTERM')
  bank.close()
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
