#!/usr/bin/env node
// Seeds a database that demo/build.mjs has just built: connects the demo bank,
// records the commitments, payments and matches of the demo, and checks them.
//
//   node demo/seed.mjs --ledger <ledger binary> --bank-dir <new folder> [--bank-port <port>] [--user <name>] <database>
//
// It takes a database file and no Ledger address: it starts its own "ledger
// serve" on that file, on a free loopback port it reads from that process. It
// refuses a database that is not freshly built: one in write-ahead-log mode (as
// every database Ledger has served is) or with any row in a table that
// demo/tables.json leaves out (bank data, commitments, the audit log, ...).
//
// It needs the key-encryption key (LEDGER_KEK_VALUE or LEDGER_KEK_FILE) and
// loopback only. It hosts the demo bank itself while it runs: <new folder>
// becomes that bank's state folder, so start demo/bank.mjs on it afterwards,
// with the same port (default 8787).
//
// It changes everything through Ledger's API, except the creation dates of the
// demo commitments, which it sets back in the database while Ledger is stopped:
// otherwise Ledger shows past bills as "not recorded". It signs in with a root
// API token that expires after 30 minutes and is revoked at the end, also after
// a failure, a signal or a closed output pipe.
//
// It ends with a check: counts of what it expects and what Ledger's API
// returns. Exit status: 0 done, 1 the check found a difference, 2 refused or
// failed. After 1 or 2, throw the database and the bank folder away and build
// again: nothing is repaired.

import { spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { addDays, createBank, data, dayOfMonth, payments, settings } from './bank.mjs'
import { tables } from './build.mjs'

export class Refusal extends Error {}

export const APPLICATION = 'demo-bank'
const APP_ID = '00000000-0000-4000-8000-00000000de30'
const TOKEN_NAME = 'demo-seed'
const HISTORY = 80 // days of paid history: Ledger's first import reaches back 90
const REQUEST_TIMEOUT = 60_000

// ---- what the demo holds, all following from the build day

const STATES = ['paid', 'upcoming', 'due', 'overdue', 'partially_paid', 'not_recorded', 'cancelled']

const kindOf = (bill) => bill.kind ?? 'service'

// commitments lists the demo commitments of bank-data.json with their dates.
export function commitments(build) {
  return data.bills.map((bill) => {
    const c = { bill, name: bill.name, amount: bill.amount, currency: bill.currency, every: 0 }
    const monthly = (start) => Object.assign(c, { start, every: 1, day: bill.day })
    const once = (date) => Object.assign(c, { start: date, end: date, every: 1, day: Number(date.slice(8)) })
    switch (bill.state) {
      case 'paid': {
        const from = addDays(build, -HISTORY)
        const first = dayOfMonth(from, 0, bill.day)
        monthly(first >= from ? first : dayOfMonth(from, 1, bill.day))
        break
      }
      // From the newest due date the bank has already paid: one to review.
      case 'late':
        monthly([0, -1, -2].map((m) => dayOfMonth(build, m, bill.day)).find((d) => addDays(d, bill.payment.lagDays) <= build))
        break
      case 'yearly':
        Object.assign(c, { start: dayOfMonth(build, bill.payment.yearlyFromMonth, bill.day), every: 12, day: bill.day })
        break
      case 'pair':
        once(addDays(build, -bill.payment.daysBeforeBuild))
        break
      case 'manual':
        once(addDays(build, -12))
        break
      case 'partly':
        once(addDays(build, -4))
        break
      case 'delayed':
        once(addDays(build, -3))
        break
      case 'overdue':
        once(bill.monthsAfterBuild === 0 ? addDays(build, -7) : dayOfMonth(build, bill.monthsAfterBuild, 1))
        break
      default:
        throw new Error('bank-data.json has a bill in an unknown state: ' + bill.state)
    }
    return c
  })
}

// months are the months the check reads: all with history and the next ones.
export function months(build, today) {
  const out = []
  const last = [dayOfMonth(build, 3, 1), dayOfMonth(today, 1, 1)].sort()[1].slice(0, 7)
  for (let m = -3; ; m++) {
    const month = dayOfMonth(build, m, 1).slice(0, 7)
    out.push(month)
    if (month === last) return out
  }
}

// expected says what Ledger should show on a day: the state of every
// occurrence in months(), and the payment matches waiting for a person.
// "today" is the date in Ledger's reporting zone, "bankToday" the demo bank's
// (UTC).
export function expected(build, today, bankToday = today) {
  const read = months(build, today)
  // Ledger imports up to today's UTC date, which is the bank's date, also when
  // its reporting zone is behind.
  const paidOn = new Set(payments(build, bankToday).map((p) => p.ref.split(':').slice(1, 3).join(' ')))
  const occurrences = new Map()
  let confirmed = 0
  let review = 0
  for (const c of commitments(build)) {
    for (let m = 0; ; m += c.every) {
      const due = m === 0 ? c.start : dayOfMonth(c.start, m, c.day)
      if (due.slice(0, 7) > read.at(-1) || (c.end && due > c.end)) break
      const open = due > today ? 'upcoming' : due === today ? 'due' : 'overdue'
      let state = open
      switch (c.bill.state) {
        case 'paid':
        case 'yearly':
          // Bills the bank pays on the due date.
          if (paidOn.has(c.bill.id + ' ' + due)) {
            state = 'paid'
            confirmed++
          }
          break
        case 'late':
          if (paidOn.has(c.bill.id + ' ' + addDays(due, c.bill.payment.lagDays))) review++
          break
        case 'pair':
          review += c.bill.payment.copies
          break
        case 'manual':
          state = 'paid'
          break
        case 'partly':
          state = 'partially_paid'
          break
      }
      occurrences.set(c.name + ' ' + due, state)
    }
  }
  return { occurrences, confirmed, review }
}

// ledgerToday is today's date in Ledger's reporting zone.
export async function ledgerToday(get, now = new Date()) {
  const { timezone } = await get('/settings/reporting')
  if (!timezone) throw new Error('Ledger names no reporting time zone')
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

async function listAll(get, path) {
  const items = []
  let cursor = null
  do {
    const page = await get(path + (path.includes('?') ? '&' : '?') + 'limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''))
    items.push(...page.items)
    cursor = page.next_cursor
  } while (cursor)
  return items
}

// ---- the check

// verify compares what Ledger's API returns with what the demo should show. It
// reads only. "get" takes an API path and returns the parsed answer.
export async function verify({ get, build, today, bankToday }) {
  const list = (path) => listAll(get, path)
  const counts = [] // [what, expected, found]
  const differences = []
  const count = (what, want, found) => counts.push([what, want, found])

  const want = expected(build, today, bankToday)
  const found = new Map()
  let planned = 0
  for (const month of months(build, today)) {
    for (const o of (await get('/occurrences/summary?month=' + month)).items) {
      found.set(o.commitment_name + ' ' + o.due_date, o.payment.status)
      if (o.deferral) planned++
    }
  }
  for (const state of STATES) {
    const n = (map) => [...map.values()].filter((v) => v === state).length
    count('occurrences ' + state, n(want.occurrences), n(found))
  }
  for (const key of new Set([...want.occurrences.keys(), ...found.keys()])) {
    const a = want.occurrences.get(key) ?? 'absent'
    const b = found.get(key) ?? 'absent'
    if (a !== b) differences.push(key + ': expected ' + a + ', found ' + b)
  }
  count('occurrences with a delay plan', 1, planned)

  const matches = await list('/payment-matches')
  count('payments Ledger confirmed itself', want.confirmed, matches.filter((m) => m.state === 'confirmed' && m.origin === 'auto_rule').length)
  count('payment matches to review', want.review, matches.filter((m) => m.state === 'suggested').length)

  const connections = await list('/bank-connections')
  count('banks connected', 2, connections.filter((c) => c.status === 'active').length)
  count('banks disconnected', 1, connections.filter((c) => c.status === 'disconnected').length)
  const accounts = await list('/bank-accounts')
  const inCurrency = (code) => data.banks.flatMap((b) => b.accounts).filter((a) => a.currency === code).length
  for (const code of ['EUR', 'GBP']) count(code + ' accounts', inCurrency(code), accounts.filter((a) => a.currency === code).length)
  count('emergency fund accounts', 1, accounts.filter((a) => a.purpose === 'emergency_fund').length)

  const transactions = await get('/transactions/counts')
  const imported = await list('/transactions')
  const wrong = imported.filter((t) => (t.category?.name ?? null) !== categoryOf(t.provenance.entry_reference))
  count('payments without the category of their payee', 0, wrong.length)
  const commitmentList = await list('/commitments')
  for (const kind of new Set(data.bills.map(kindOf))) count('commitments of kind ' + kind, data.bills.filter((b) => kindOf(b) === kind).length, commitmentList.filter((c) => c.kind === kind).length)
  count('pending card payments (at least one)', true, transactions.pending > 0)
  count('possible transfers between own accounts (at least one)', true, transactions.possible_own_transfer > 0)

  for (const [what, path, n] of [
    ['categories', '/categories', CATEGORY_NAMES.length],
    ['labels', '/labels', Object.keys(LABELS).length],
    ['buckets', '/buckets', Object.keys(BUCKETS).length],
    ['merchants', '/merchants', MERCHANTS.length],
    ['matching rules', '/rules', 1],
    ['model suggestions', '/suggestions', 0],
  ]) count(what, n, (await list(path)).length)

  const ok = differences.length === 0 && counts.every(([, a, b]) => a === b)
  return { ok, counts, differences }
}

// ---- organisation

const CATEGORIES = {
  'Demo housing': ['rent', 'furniture', 'overdue-3'],
  'Demo bills': ['electricity', 'internet', 'phone', 'overdue-start'],
  'Demo plans': ['streaming', 'server', 'domain', 'cloud', 'gym'],
  'Demo travel': ['car', 'insurance'],
  'Demo health': ['dentist', 'overdue-1', 'overdue-2'],
}
// The category of each payee: a bill's payment has its commitment's category,
// money in and everyday spending name theirs in bank-data.json.
const PAYEE_CATEGORY = new Map([
  ...Object.entries(CATEGORIES).flatMap(([name, bills]) => bills.map((bill) => [bill, name])),
  ...[...data.income, ...data.spending].map((p) => [p.id, p.category]),
])
const CATEGORY_NAMES = [...new Set([...Object.keys(CATEGORIES), ...PAYEE_CATEGORY.values()])]

// categoryOf is the category a payment should have, by the demo bank's
// reference for it ("account:payee:date"), or null for a transfer.
export function categoryOf(reference) {
  return PAYEE_CATEGORY.get(reference.split(':')[1]) ?? null
}

const LABELS = { 'Demo essential': ['rent', 'electricity', 'insurance'], 'Demo work': ['server', 'domain', 'cloud'] }
const BUCKETS = { 'Demo household': ['rent', 'electricity', 'internet', 'cleaning'], 'Demo online': ['streaming', 'server', 'domain', 'cloud'] }
const MERCHANTS = ['Demo Landlord', 'Demo Energy', 'Demo Market', 'Demo Mobile', 'Demo Cafe']

// ---- the database

const entry = (path) => lstatSync(path, { throwIfNoEntry: false })

// freshDatabase refuses everything but a database as demo/build.mjs leaves it,
// and returns its path and the user who will own the seed's token.
export function freshDatabase(path, user) {
  const found = entry(path)
  if (!found?.isFile()) throw new Refusal('there is no database file at ' + path + ' (a symbolic link is not accepted)')
  const real = realpathSync(path)
  const header = Buffer.alloc(20)
  const fd = openSync(real, 'r')
  try {
    readSync(fd, header, 0, header.length, 0)
  } finally {
    closeSync(fd)
  }
  const notFresh = (why) => new Refusal('not a freshly built demo database: ' + why + '. The seed only writes into one demo/build.mjs has just made')
  if (header.toString('latin1', 0, 16) !== 'SQLite format 3\0') throw notFresh('it is not a database')
  if (header[18] !== 1 || header[19] !== 1 || ['-wal', '-shm', '-journal'].some((s) => entry(real + s))) {
    throw notFresh('it is in write-ahead-log mode, so Ledger has used it')
  }
  const url = pathToFileURL(real)
  url.search = '?immutable=1'
  const db = new DatabaseSync(url, { readOnly: true })
  try {
    const names = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((r) => r.name)
    if (!names.includes('schema_migrations')) throw notFresh('it is not a Ledger database')
    const bookkeeping = ['schema_migrations', 'sqlite_sequence']
    const unlisted = names.filter((t) => !tables.kept.includes(t) && !tables.leftOut.includes(t))
    if (unlisted.length) throw notFresh('tables.json does not list ' + unlisted.join(', '))
    // Making the empty database leaves one audit entry, "settings.shown". Every
    // other entry means a person, a token or a server has used the database.
    const rows = (t) => 'SELECT 1 FROM "' + t + '"' + (t === 'audit_log' ? " WHERE action <> 'settings.shown' OR actor_kind <> 'system'" : '') + ' LIMIT 1'
    const used = tables.leftOut.filter((t) => names.includes(t) && !bookkeeping.includes(t) && db.prepare(rows(t)).get())
    if (used.length) throw notFresh('it holds rows in ' + used.join(', '))
    const admins = db.prepare("SELECT username FROM users WHERE role = 'administrator' AND disabled_at IS NULL ORDER BY username").all().map((r) => r.username)
    // A Ledger records its zone at its first start. Without it, the seed's
    // Ledger would add one to the kept settings.
    if (!db.prepare("SELECT 1 FROM settings WHERE key = 'reporting.timezone'").get()) throw notFresh('it records no reporting time zone, so the backup is not from a Ledger that has been started')
    const owner = user ?? admins[0]
    if (!admins.includes(owner)) throw new Refusal(user ? 'there is no enabled administrator of that name' : 'the database has no enabled administrator')
    return { path: real, owner }
  } finally {
    db.close()
  }
}

function backdate(path, made) {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const update = db.prepare('UPDATE commitments SET created_at = ? WHERE id = ?')
    db.exec('BEGIN')
    for (const { id, start } of made) {
      if (update.run(addDays(start, -1) + 'T08:00:00.000000000Z', id).changes !== 1) throw new Error('a demo commitment is not in the database')
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

// ---- Ledger

// GUARD is the program of a process that only stops a child of the seed: its
// standard input ends when the seed ends, in whatever way, SIGKILL included.
const GUARD = "process.stdin.resume().on('close', () => { try { process.kill(-process.argv[1], 'SIGKILL') } catch {} })"

// spawnOwn starts a child in a process group of its own, so that Ctrl-C reaches
// only the seed, which needs its Ledger to finish and to revoke the token. A
// guard stops the child should the seed end first.
function spawnOwn(file, args, options) {
  const child = spawn(file, args, { ...options, detached: true })
  if (child.pid) {
    const guard = spawn(process.execPath, ['-e', GUARD, String(child.pid)], { cwd: '/', env: {}, stdio: ['pipe', 'ignore', 'ignore'], detached: true })
    guard.on('error', () => {})
    guard.stdin.on('error', () => {})
    guard.unref()
    guard.stdin.unref()
    child.on('exit', () => guard.kill('SIGKILL'))
  }
  return child
}

// ledgerEnv is all the environment the seed's Ledger gets. Everything that
// would reach another machine is switched off, whatever the stored settings
// say. The reporting time zone is deliberately not set: a configured zone would
// be written to the database and would remove one the person had set.
function ledgerEnv(path, env) {
  const key = Object.fromEntries(['LEDGER_KEK_VALUE', 'LEDGER_KEK_FILE'].filter((k) => env[k]).map((k) => [k, k === 'LEDGER_KEK_FILE' ? resolve(env[k]) : env[k]]))
  if (Object.keys(key).length !== 1) throw new Refusal('set one of LEDGER_KEK_VALUE and LEDGER_KEK_FILE')
  const tmp = dirname(path)
  return {
    ...key,
    PATH: env.PATH ?? '',
    HOME: tmp,
    TMPDIR: tmp,
    SQLITE_TMPDIR: tmp,
    LEDGER_DATABASE_PATH: path,
    LEDGER_HTTP_LISTEN: '127.0.0.1:0',
    LEDGER_HTTP_MANAGEMENT_LISTEN: '127.0.0.1:0',
    LEDGER_LOG_FORMAT: 'json',
    LEDGER_LOG_LEVEL: 'info',
    LEDGER_RATES_ENABLED: 'false',
    LEDGER_EVENTS_PULSE_ENABLED: 'false',
    LEDGER_MERCHANTS_ENRICHMENT_REMOTE_ENABLED: 'false',
    LEDGER_DECISIONS_TASKS_ALERTS_ENABLED: 'false',
    LEDGER_DECISIONS_TASKS_CATEGORISATION_ENABLED: 'false',
    LEDGER_DECISIONS_TASKS_LABEL_SUGGESTION_ENABLED: 'false',
    LEDGER_DECISIONS_TASKS_PAYMENT_MATCHING_ENABLED: 'false',
    LEDGER_BANKING_REDIRECT_URL: 'http://127.0.0.1/connections/callback',
    LEDGER_BANKING_REFRESH_ENABLED: 'false',
    LEDGER_BANKING_REFRESH_REQUEST_COOLDOWN: '0s',
  }
}

// serve starts "ledger serve" and waits for the address it says it listens on.
// Only that address is ever sent the token.
async function serve({ ledger, env, cwd }) {
  // As a flag, because an empty variable counts as unset: with publishing off,
  // Ledger refuses to start when a stored setting sends alerts to Pulse.
  const child = spawnOwn(ledger, ['serve', '--alerts.channels='], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  const said = []
  let listening
  const address = new Promise((done, fail) => {
    listening = done
    child.on('error', (err) => fail(new Error('cannot run the ledger binary: ' + err.code)))
    child.on('close', () => fail(new Error('ledger serve stopped:\n' + said.join('\n'))))
  })
  const exited = new Promise((done) => child.on('close', done).on('error', done))
  for (const stream of [child.stdout, child.stderr]) {
    let rest = ''
    stream.setEncoding('utf8').on('data', (chunk) => {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()
      for (const line of lines) {
        said.push(line)
        if (said.length > 20) said.shift()
        try {
          const record = JSON.parse(line)
          if (record.msg === 'listening') listening(record.address)
        } catch {
          // not a log record
        }
      }
    })
  }
  const stop = async () => {
    child.kill('SIGTERM')
    const kill = setTimeout(() => child.kill('SIGKILL'), 20_000)
    await exited
    clearTimeout(kill)
  }
  const late = setTimeout(() => child.kill('SIGKILL'), REQUEST_TIMEOUT)
  try {
    return { base: 'http://' + (await address) + '/api/v1', stop }
  } finally {
    clearTimeout(late)
  }
}

// createToken is never cut short by a signal: without the ID it prints, the seed
// could not revoke the token.
async function createToken({ ledger, env, cwd, owner }) {
  const args = ['token', 'create', '--name', TOKEN_NAME, '--root', '--expires', '30m', owner]
  const child = spawnOwn(ledger, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: REQUEST_TIMEOUT, killSignal: 'SIGKILL' })
  let out = ''
  let said = ''
  child.stdout.setEncoding('utf8').on('data', (d) => (out += d))
  child.stderr.setEncoding('utf8').on('data', (d) => (said += d))
  const status = await new Promise((done, fail) => {
    child.on('error', (err) => fail(new Error('cannot run the ledger binary: ' + err.code)))
    child.on('close', done)
  })
  const id = /created API token (\S+) /.exec(said)?.[1]
  // Neither output is repeated: standard output is the token.
  if (status !== 0 || !id) throw new Error('ledger token create failed with status ' + status)
  return { id, secret: out.trim() }
}

function client(base, token, signal) {
  return async function call(method, path, body, headers = {}) {
    const limit = AbortSignal.timeout(REQUEST_TIMEOUT)
    const res = await fetch(base + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token.secret,
        Connection: 'close',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    })
    const text = await res.text()
    if (!res.ok) throw Object.assign(new Error(method + ' ' + path.split('?')[0] + ' answered ' + res.status + ': ' + text.slice(0, 500)), { status: res.status })
    return text ? JSON.parse(text) : null
  }
}

// ---- the demo data

async function connectBanks(call, bankURL) {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
  // A backup of an earlier demo already holds the application.
  const existing = await call('GET', '/bank-applications/' + APPLICATION).catch((err) => {
    if (err.status !== 404) throw err
    return null
  })
  if (!existing) {
    await call('POST', '/bank-applications', { name: APPLICATION, mode: 'developer', environment: 'sandbox', app_id: APP_ID, base_url: bankURL, private_key: privateKey })
  } else if (existing.app_id !== APP_ID || existing.base_url !== bankURL) {
    throw new Refusal('there is already a bank application named ' + APPLICATION + ' that is not this demo bank')
  }
  const { items } = await call('GET', '/bank-applications/' + APPLICATION + '/institutions?country=FI')
  const connections = new Map()
  for (const bank of data.banks) {
    const institution = items.find((i) => i.name === bank.name)
    const start = await call('POST', '/bank-connections', { application: APPLICATION, institution_id: institution.id, country: 'FI', valid_for_days: 3650 })
    // The demo bank's consent page is the redirect back, with the code.
    const back = new URL(start.authorization_url)
    const done = await call('POST', '/bank-connections/complete', { state: back.searchParams.get('state'), code: back.searchParams.get('code') })
    connections.set(bank.name, done.id)
  }
  return connections
}

async function refresh(call, id) {
  const connection = await call('POST', '/bank-connections/' + id + '/refresh')
  if (connection.freshness !== 'fresh') throw new Error('a refresh of a demo bank did not succeed: ' + connection.freshness)
}

async function record(call, build) {
  const made = new Map()
  for (const c of commitments(build)) {
    const day = c.every === 12 ? { frequency: 'annual', month: Number(c.start.slice(5, 7)), day: c.day } : { frequency: 'monthly', interval: 1, day: c.day }
    const out = await call('POST', '/commitments', {
      name: c.name,
      kind: kindOf(c.bill),
      amount: { amount: c.amount, currency: c.currency },
      schedule: { version: 1, ...day },
      start_date: c.start,
      ...(c.end ? { end_date: c.end } : {}),
    })
    made.set(c.bill.id, { ...c, id: out.id })
  }
  const idOf = (bill) => made.get(bill).id
  const categories = new Map()
  for (const name of CATEGORY_NAMES) {
    const { id } = await call('POST', '/categories', { name })
    categories.set(name, id)
    for (const b of CATEGORIES[name] ?? []) await call('PUT', '/organisation/commitment/' + idOf(b) + '/category', { category_id: id })
  }
  for (const [name, bills] of Object.entries(LABELS)) {
    const { id } = await call('POST', '/labels', { name })
    for (const b of bills) await call('PUT', '/organisation/commitment/' + idOf(b) + '/labels/' + id)
  }
  for (const [name, bills] of Object.entries(BUCKETS)) {
    const { id } = await call('POST', '/buckets', { name })
    for (const b of bills) await call('PUT', '/buckets/' + id + '/members/commitment/' + idOf(b))
  }
  for (const name of MERCHANTS) await call('POST', '/merchants', { display_name: name })
  const phone = made.get('phone')
  await call('POST', '/rules', {
    name: 'Demo phone paid late',
    expression: `occ.commitment == "${phone.name}" && tx.counterparty == "${phone.bill.payment.to}" && decimal_cmp(tx.amount, occ.amount) == 0`,
  })
  return { made, categories }
}

// categorise gives every imported payment to or from a regular payee its
// category. Transfers between the demo's own accounts get none.
async function categorise(call, categories) {
  for (const t of await listAll((path) => call('GET', path), '/transactions')) {
    const name = categoryOf(t.provenance.entry_reference)
    if (name) await call('PUT', '/organisation/transaction/' + t.id + '/category', { category_id: categories.get(name) })
  }
}

async function occurrence(call, c) {
  const { items } = await call('GET', '/occurrences/summary?month=' + c.start.slice(0, 7))
  return items.find((o) => o.commitment_id === c.id)
}

async function payByHand(call, made, build) {
  for (const c of made.values()) {
    const { state, paidByHand } = c.bill
    if (state === 'manual' || state === 'partly') {
      const o = await occurrence(call, c)
      await call('POST', '/occurrences/' + o.id + '/manual-payments', { amount: { amount: paidByHand ?? c.amount, currency: c.currency }, paid_on: state === 'manual' ? c.start : addDays(build, -2) })
    }
  }
}

async function delay(call, made, build) {
  for (const c of made.values()) {
    if (c.bill.state !== 'delayed') continue
    const o = await occurrence(call, c)
    // Far enough ahead to stay in the future for three months.
    await call('POST', '/deferral-plans', { occurrence_id: o.id, plan_type: 'creditor_agreed', planned_date: addDays(build, 105), reason: 'Demo: agreed to pay later' })
  }
}

// ---- the seed

export async function seed({ ledger, database, bankDir, bankPort = 8787, user, env = process.env, signal = new AbortController().signal, log = console.log, today = () => new Date().toISOString().slice(0, 10) }) {
  const { path, owner } = freshDatabase(resolve(database), user)
  const serveEnv = ledgerEnv(path, env)
  const folder = resolve(bankDir)
  if (existsSync(folder) && readdirSync(folder).length) throw new Refusal('the bank folder is not empty: give a new one, so that a running demo bank is left alone')
  mkdirSync(folder, { recursive: true, mode: 0o700 })

  const bank = createBank({ dir: folder, today })
  const run = { ledger: resolve(ledger), env: serveEnv, cwd: folder, owner }
  let server
  let token
  let started = false
  const start = async () => {
    signal.throwIfAborted()
    server = await serve(run)
    return client(server.base, token, signal)
  }
  // Ledger may have been stopped from outside, so it may have to be started
  // again.
  const revoke = async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        server ??= await serve(run)
        const call = client(server.base, token)
        await call('DELETE', '/tokens/' + token.id)
        await call('GET', '/me').then(
          () => Promise.reject(new Error('the token still works')),
          (err) => (err.status === 401 ? null : Promise.reject(err)),
        )
        return
      } catch (err) {
        if (attempt === 3) throw err
        await server?.stop()
        server = undefined
      }
    }
  }
  try {
    await new Promise((done, fail) => {
      bank.once('error', (err) => fail(new Refusal('the demo bank cannot listen on port ' + bankPort + ': ' + err.code)))
      bank.listen(bankPort, '127.0.0.1', done)
    })
    const bankURL = 'http://127.0.0.1:' + bank.address().port
    signal.throwIfAborted()
    // From here on the database has been written to.
    started = true
    token = await createToken(run)
    let call = await start()
    const build = today()

    log('connecting the demo bank')
    const connections = await connectBanks(call, bankURL)
    for (const id of connections.values()) await refresh(call, id)
    const accounts = (await call('GET', '/bank-accounts?limit=100')).items
    const emergency = data.banks.flatMap((b) => b.accounts).find((a) => a.id === 'emergency')
    const account = accounts.find((a) => a.name === emergency.name)
    await call('PUT', '/bank-accounts/' + account.id + '/purpose', { purpose: 'emergency_fund' })

    log('recording commitments')
    const { made, categories } = await record(call, build)
    await categorise(call, categories)

    // Before the creation dates move: Ledger then raises no alert for a past
    // bill that is about to be paid.
    log('matching and recording payments')
    for (const month of months(build, build)) await call('GET', '/occurrences/summary?month=' + month)
    await call('POST', '/payment-matching/runs')
    await payByHand(call, made, build)

    await server.stop()
    server = undefined
    backdate(path, [...made.values()].filter((c) => c.start <= build))
    call = await start()
    // Only a recorded bill can have a delay plan, so this comes after.
    await delay(call, made, build)

    const old = connections.get('Demo Old Bank')
    const { version } = await call('GET', '/bank-connections/' + old)
    await call('POST', '/bank-connections/' + old + '/disconnect', undefined, { 'If-Match': '"' + version + '"' })

    log('checking')
    const get = (p) => call('GET', p)
    const result = await verify({ get, build, today: await ledgerToday(get), bankToday: today() })
    await revoke()
    token = undefined
    return result
  } catch (err) {
    // What stops the seed may stop Ledger too, and the broken request can be
    // seen before the signal is.
    await new Promise((done) => setTimeout(done, 200))
    if (signal.aborted) err = signal.reason
    if (started) err.started = true
    throw err
  } finally {
    try {
      if (token) await revoke()
    } catch (err) {
      console.error('demo/seed: THE SEED TOKEN WAS NOT REVOKED (' + err.message + '). It expires within 30 minutes; delete this database')
    } finally {
      await server?.stop()
      bank.closeAllConnections()
      await new Promise((done) => bank.close(done))
      // Nothing was written to the database, so the folder can be used again.
      if (!started) rmSync(join(folder, 'bank-state.json'), { force: true })
    }
  }
}

const USAGE = 'usage: node demo/seed.mjs --ledger <ledger binary> --bank-dir <new folder> [--bank-port <port>] [--user <name>] <database>'
const DISCARD = 'throw this database and the bank folder away and build again; nothing is repaired'

async function main(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { ledger: { type: 'string' }, 'bank-dir': { type: 'string' }, 'bank-port': { type: 'string' }, user: { type: 'string' } } })
  if (!values.ledger || !values['bank-dir'] || positionals.length !== 1) {
    console.error(USAGE)
    return 2
  }
  const { port } = settings({ DEMO_BANK_DIR: values['bank-dir'], DEMO_BANK_PORT: values['bank-port'] })
  const abort = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => abort.abort(new Error('interrupted by ' + name)))
  // A closed output pipe, as with "| head -1", stops the seed like a signal does.
  // Unhandled, it would end the seed before the token is revoked.
  for (const stream of [process.stdout, process.stderr]) stream.on('error', (err) => abort.abort(new Error('cannot write the output: ' + err.code)))
  const result = await seed({ ledger: values.ledger, database: positionals[0], bankDir: values['bank-dir'], bankPort: port, user: values.user, signal: abort.signal })
  for (const [what, want, found] of result.counts) console.log((want === found ? 'ok        ' : 'DIFFERENT ') + what + ': expected ' + want + ', found ' + found)
  for (const line of result.differences) console.log('DIFFERENT ' + line)
  if (!result.ok) {
    console.log('check FAILED: ' + DISCARD)
    return 1
  }
  console.log('check passed; the seed token is revoked')
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (err) {
    console.error('demo/seed: ' + err.message)
    if (err.started) console.error('demo/seed: the seed did not finish: ' + DISCARD)
    process.exitCode = 2
  }
}
