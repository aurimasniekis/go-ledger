// Tests for build.mjs, on throwaway data made with a real ledger binary:
//   make build && node --test demo/build.test.mjs
// LEDGER_BIN names another binary. Servers listen on loopback, on free ports.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHmac, generateKeyPairSync } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { build, check, Refusal, tables } from './build.mjs'

const BIN = process.env.LEDGER_BIN ?? fileURLToPath(new URL('../bin/ledger', import.meta.url))
const SCRIPT = fileURLToPath(new URL('build.mjs', import.meta.url))
const KEK = 'throwaway-test-key-not-a-secret-0123456789'
const PASSWORD = 'throwaway-password-1'
const PROVIDER_KEY = 'throwaway-provider-key'
const KEPT = [
  'account_purpose_settings', 'api_tokens', 'bank_applications', 'decision_consents', 'decision_usage', 'integration_secrets',
  'oidc_links', 'setting_groups', 'settings', 'user_passwords', 'user_recovery_codes', 'user_totp', 'users',
]
const NOW = '2026-01-01T00:00:00.000000000Z'
const LATER = '2036-01-01T00:00:00.000000000Z'
const keyEnv = { PATH: process.env.PATH, LEDGER_KEK_VALUE: KEK }

const dir = mkdtempSync(join(tmpdir(), 'demo-build-'))
const at = (...p) => join(dir, ...p)
const OLD = at('old', 'ledger.db')
const BACKUP = at('backup.db')
const DEMO = at('demo.db')
const made = {}
let servers = []

const freePort = () =>
  new Promise((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => done(port))
    })
  })

async function ledgerEnv(db) {
  const listen = '127.0.0.1:' + (await freePort())
  return {
    ...keyEnv,
    HOME: dir,
    LEDGER_DATABASE_PATH: db,
    LEDGER_HTTP_LISTEN: listen,
    LEDGER_HTTP_MANAGEMENT_LISTEN: '127.0.0.1:' + (await freePort()),
    LEDGER_REPORTING_TIMEZONE: 'UTC',
    LEDGER_RATES_ENABLED: 'false',
    LEDGER_BANKING_REFRESH_ENABLED: 'false',
    LEDGER_LOG_LEVEL: 'warn',
  }
}

async function host(db, args, input) {
  const p = spawnSync(BIN, args, { env: await ledgerEnv(db), input, encoding: 'utf8', cwd: dir })
  assert.equal(p.status, 0, 'ledger ' + args.slice(0, 2).join(' ') + ': ' + p.stderr)
  return p.stdout.trim()
}

async function serve(db) {
  const env = await ledgerEnv(db)
  const child = spawn(BIN, ['serve'], { env, cwd: dir, stdio: 'ignore' })
  const exited = new Promise((done) => child.on('exit', done))
  const base = 'http://' + env.LEDGER_HTTP_LISTEN + '/api/v1'
  const stop = async () => {
    child.kill('SIGTERM')
    await exited
  }
  servers.push(stop)
  for (let i = 0; ; i++) {
    try {
      await fetch(base + '/auth/methods')
      break
    } catch (err) {
      if (i > 200) throw err
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  const call = async (auth, method, path, body, headers = {}) => {
    const type = method === 'PATCH' ? 'application/merge-patch+json' : 'application/json'
    const r = await fetch(base + path, {
      method,
      headers: { ...auth, ...(body === undefined ? {} : { 'Content-Type': type }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await r.text()
    return { status: r.status, body: text ? JSON.parse(text) : null, cookies: r.headers.getSetCookie() }
  }
  return { call, stop }
}

const session = (r) => ({ Cookie: r.cookies.map((c) => c.split(';')[0]).join('; '), 'X-CSRF-Token': r.body.csrf_token })

function totp(secret, offset) {
  let bits = 0
  let value = 0
  const bytes = []
  for (const c of secret.replace(/[= ]/g, '')) {
    value = ((value << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c)) & 0xfff
    bits += 5
    if (bits >= 8) bytes.push((value >>> (bits -= 8)) & 255)
  }
  const step = Buffer.alloc(8)
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset))
  const h = createHmac('sha1', Buffer.from(bytes)).update(step).digest()
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0')
}

const ok = (r, status = 200) => {
  assert.equal(r.status, status, JSON.stringify(r.body))
  return r.body
}

function sql(path, statement, ...args) {
  const db = new DatabaseSync(path)
  try {
    return db.prepare(statement).all(...args)
  } finally {
    db.close()
  }
}

const copyOfBackup = (name) => {
  copyFileSync(BACKUP, at(name))
  return at(name)
}

function refuses(options, message) {
  const out = options.out ?? at('refused.db')
  assert.throws(() => build({ ledger: BIN, source: BACKUP, env: keyEnv, ...options, out }), (err) => err instanceof Refusal && message.test(err.message))
  assert.equal(existsSync(out + '.partial'), false)
  if (!options.out) assert.equal(existsSync(out), false)
}

// standIn writes a program that runs as the ledger binary: it runs the real
// one and then the given JavaScript, while the working folder exists.
function standIn(name, then) {
  const path = at(name)
  const lines = [
    '#!' + process.execPath,
    "const fs = require('node:fs')",
    'const env = process.env',
    "const run = require('node:child_process').spawnSync(" + JSON.stringify(BIN) + ", process.argv.slice(2), { stdio: 'inherit' })",
    then,
    'process.exitCode = run.status',
  ]
  writeFileSync(path, lines.join('\n') + '\n')
  chmodSync(path, 0o755)
  return path
}

const count = (path, table) => sql(path, 'SELECT count(*) AS n FROM ' + table)[0].n

// otherKey seals a value as Ledger does, under a key that is not KEK.
const otherKey = 'v1.' + Buffer.alloc(48, 7).toString('base64url')

const cli = (args, env = keyEnv) => spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' })

describe('demo database', () => {
  before(async () => {
    process.umask(0o022) // so that a wider file mode would show
    assert.ok(existsSync(BIN), 'no ledger binary: run "make build" or set LEDGER_BIN')
    mkdirSync(at('old'))
    await host(OLD, ['auth', 'set-password', '--create', 'administrator', 'owner'], PASSWORD + '\n')
    made.token = await host(OLD, ['token', 'create', '--name', 'automation', '--root', 'owner'])
    const s = await serve(OLD)
    const h = session(await s.call({}, 'POST', '/auth/sign-in', { username: 'owner', password: PASSWORD }))
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' })
    made.bank = ok(await s.call(h, 'POST', '/bank-applications', { name: 'kept-bank', mode: 'developer', app_id: 'aaaaaaaa-1b2a-4c3d-9e8f-123456789abc', private_key: pem }), 201)
    ok(await s.call(h, 'PATCH', '/decision-providers/openrouter', { api_key: PROVIDER_KEY, version: 1 }, { 'If-Match': '"1"' }))
    ok(await s.call(h, 'POST', '/commitments', { name: 'OLD THING', kind: 'service', amount: { amount: '1.00', currency: 'EUR' }, schedule: { version: 1, frequency: 'monthly', interval: 1, day: 1 }, start_date: '2026-01-01' }), 201)
    made.secret = ok(await s.call(h, 'POST', '/auth/two-factor/totp'), 201).secret
    made.codes = ok(await s.call(h, 'POST', '/auth/two-factor/totp/confirm', { code: totp(made.secret, -1) })).recovery_codes
    await s.stop()
    sql(OLD, "INSERT INTO oidc_links (id, user_id, issuer, subject, created_at) SELECT '01ARZ3NDEKTSV4RRFFQ69G5FAV', id, 'https://sso.example.com', 'subject-1', '2026-01-01T00:00:00.000000000Z' FROM users")
    // A row in each kept table that the steps above leave empty, and in the
    // left-out tables that hold a way into Ledger or a bank.
    const user = sql(OLD, 'SELECT id FROM users')[0].id
    const id = (n) => '01ARZ3NDEKTSV4RRFFQ69G5F' + n
    sql(OLD, "INSERT OR REPLACE INTO account_purpose_settings (purpose, counts_toward_balance, set_by_kind, set_by_via, set_at) VALUES ('savings', 1, 'system', 'system', ?)", NOW)
    sql(OLD, "INSERT INTO decision_consents (id, provider, purpose, terms, fields, granted_by_kind, granted_at) VALUES (?, 'openai', 'alerts', 'v1', '[\"amount\"]', 'system', ?)", id('B1'), NOW)
    sql(OLD, "INSERT INTO decision_usage (task, period, attempts, updated_at) VALUES ('alerts', '2026-01', 3, ?)", NOW)
    sql(OLD, "INSERT OR IGNORE INTO setting_groups (id, name, created_at, updated_at) VALUES (?, 'mcp', ?, ?)", id('B2'), NOW, NOW)
    sql(OLD, "INSERT INTO settings (key, value, updated_at) VALUES ('throwaway.kept', 'throwaway-setting', ?)", NOW)
    sql(OLD, 'INSERT INTO device_cookies (id, user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', id('B3'), user, 'd'.repeat(64), NOW, LATER)
    sql(OLD, "INSERT INTO bank_connections (id, provider, application, mode, environment, account_access, institution_id, institution_name, institution_country, status, created_at, updated_at) VALUES (?, 'enablebanking', 'kept-bank', 'developer', 'sandbox', 'all', 'i', 'OLD BANK', 'LT', 'disconnected', ?, ?)", id('B4'), NOW, NOW)
    await host(OLD, ['backup', '--output', BACKUP])
    made.output = cli(['build', '--ledger', BIN, '--source', BACKUP, '--out', DEMO])
  })

  after(async () => {
    await Promise.all(servers.map((stop) => stop()))
    rmSync(dir, { recursive: true, force: true })
  })

  it('is built as one owner-only file, leaving the backup untouched', () => {
    assert.equal(made.output.status, 0, made.output.stderr)
    assert.equal(statSync(DEMO).mode & 0o777, 0o600)
    for (const s of ['.partial', '-wal', '-shm', '-journal']) assert.equal(existsSync(DEMO + s), false, s)
    assert.equal(readFileSync(DEMO).includes('OLD THING'), false)
    assert.equal(readFileSync(BACKUP).includes('OLD THING'), true)
  })

  it('passes the check, which prints counts and no values', () => {
    const run = cli(['check', '--source', BACKUP, DEMO])
    assert.equal(run.status, 0, run.stdout + run.stderr)
    assert.match(run.stdout, /^kept users: 1 rows, 0 missing or changed, 0 unexpected$/m)
    assert.match(run.stdout, /^kept user_recovery_codes: \d+ rows, 0 missing or changed, 0 unexpected$/m)
    assert.match(run.stdout, /^left out commitments: 0 rows, 0 old$/m)
    const output = [made.output.stdout, made.output.stderr, run.stdout, run.stderr].join('')
    for (const value of [KEK, PASSWORD, PROVIDER_KEY, made.token, made.secret, ...made.codes, 'owner@', 'OLD THING', 'sso.example.com', 'kept-bank', 'subject-1']) {
      assert.equal(output.includes(value), false)
    }
  })

  it('copies exactly the kept tables, and nothing from any other', () => {
    assert.deepEqual([...tables.kept].sort(), KEPT)
    for (const table of KEPT) {
      const list = sql(BACKUP, 'SELECT * FROM ' + table + ' ORDER BY rowid')
      assert.ok(list.length > 0, table + ' is empty in the backup')
      assert.deepEqual(sql(DEMO, 'SELECT * FROM ' + table + ' ORDER BY rowid'), list, table)
    }
    for (const table of ['sessions', 'device_cookies', 'bank_connections', 'commitments', 'audit_log']) {
      assert.ok(count(BACKUP, table) > 0, table + ' is empty in the backup')
    }
    for (const table of tables.leftOut.filter((t) => !['schema_migrations', 'sqlite_sequence'].includes(t))) {
      const found = sql(DEMO, "SELECT name FROM sqlite_schema WHERE name = ?", table)
      if (!found.length) continue
      // The new database may have rows of its own, such as the audit entry of
      // its creation.
      const old = new Set(sql(BACKUP, 'SELECT * FROM ' + table).map((r) => JSON.stringify(r)))
      assert.equal(sql(DEMO, 'SELECT * FROM ' + table).some((r) => old.has(JSON.stringify(r))), false, table)
    }
  })

  it('keeps every way of signing in, the sealed settings and the bank key', async () => {
    const path = at('signin.db')
    copyFileSync(DEMO, path)
    const s = await serve(path)
    const password = () => s.call({}, 'POST', '/auth/sign-in', { username: 'owner', password: PASSWORD })
    const second = async (factor) => ok(await s.call({}, 'POST', '/auth/sign-in/second-factor', { challenge: (await password()).body.challenge, ...factor }))
    ok(await password(), 202)
    await second({ code: totp(made.secret, 0) })
    await second({ recovery_code: made.codes[0] })

    const token = { Authorization: 'Bearer ' + made.token }
    ok(await s.call(token, 'GET', '/me'))
    assert.equal(ok(await s.call(token, 'GET', '/users')).items[0].sso_linked, true)
    const provider = ok(await s.call(token, 'GET', '/decision-providers/openrouter'))
    assert.equal(provider.api_key_set, true)
    assert.notEqual(provider.api_key_state, 'unreadable')
    const bank = ok(await s.call(token, 'GET', '/bank-applications/kept-bank'))
    assert.equal(bank.public_key_sha256, made.bank.public_key_sha256)
    assert.equal(bank.private_key_state, made.bank.private_key_state)
    assert.deepEqual(ok(await s.call(token, 'GET', '/commitments')).items, [])
    await s.stop()
  })

  it('refuses an existing target, a live database and a missing or wrong key', () => {
    const before = readFileSync(DEMO)
    refuses({ out: DEMO }, /already exists/)
    assert.deepEqual(readFileSync(DEMO), before)
    refuses({ source: OLD }, /live database/)
    refuses({ env: { PATH: process.env.PATH } }, /key is missing/)
    refuses({ env: { PATH: process.env.PATH, LEDGER_KEK_FILE: at('no-such-file') } }, /cannot read/)
    refuses({ env: { ...keyEnv, LEDGER_KEK_VALUE: KEK + 'x' } }, /do not open/)
    const run = cli(['build', '--ledger', BIN, '--source', BACKUP, '--out', at('refused.db')], { PATH: process.env.PATH })
    assert.equal(run.status, 2)
    assert.match(run.stderr, /key is missing/)
  })

  it('accepts the key from a file', () => {
    writeFileSync(at('kek'), KEK + '\n', { mode: 0o600 })
    build({ ledger: BIN, source: BACKUP, out: at('from-file.db'), env: { PATH: process.env.PATH, LEDGER_KEK_FILE: at('kek') } })
  })

  it('keeps the working folder and database private while building', () => {
    const seen = at('modes')
    const ledger = standIn('modes.cjs', "fs.writeFileSync(" + JSON.stringify(seen) + ", [fs.statSync('.').mode & 0o777, fs.statSync(env.LEDGER_DATABASE_PATH).mode & 0o777].join(' '))")
    build({ ledger, source: BACKUP, out: at('modes.db'), env: keyEnv })
    assert.equal(readFileSync(seen, 'utf8'), [0o700, 0o600].join(' '))
  })

  it('refuses a secret of either kind that the key does not open', () => {
    for (const [name, statement] of [
      ['totp.db', 'UPDATE user_totp SET secret = ?'],
      ['integration.db', 'UPDATE integration_secrets SET sealed = ?'],
    ]) {
      const source = copyOfBackup(name)
      sql(source, statement, otherKey)
      refuses({ source }, /do not open/)
    }
  })

  it('says so when the backup has no sealed value to test the key on', () => {
    const source = copyOfBackup('unsealed.db')
    sql(source, 'DELETE FROM user_totp')
    sql(source, 'DELETE FROM integration_secrets')
    const run = cli(['build', '--ledger', BIN, '--source', source, '--out', at('unsealed-demo.db')])
    assert.equal(run.status, 0, run.stderr)
    assert.match(run.stdout, /key was NOT tested/)
    assert.doesNotMatch(made.output.stdout, /NOT tested/)
  })

  it('never replaces a file that appears at the target during the build', () => {
    const out = at('raced.db')
    const ledger = standIn('race.cjs', 'fs.writeFileSync(' + JSON.stringify(out) + ", 'someone else')")
    refuses({ ledger, out }, /cannot create the target/)
    assert.equal(readFileSync(out, 'utf8'), 'someone else')
  })

  it('finishes and removes the working folder when interrupted', () => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      const out = at(signal + '.db')
      const sent = at(signal + '.sent')
      const ledger = standIn(signal + '.cjs', "process.kill(process.ppid, '" + signal + "'); fs.writeFileSync(" + JSON.stringify(sent) + ", '')")
      const run = cli(['build', '--ledger', ledger, '--source', BACKUP, '--out', out])
      assert.equal(existsSync(sent), true)
      assert.equal(run.signal, null, signal)
      assert.equal(run.status, 0, run.stderr)
      assert.equal(existsSync(out + '.partial'), false)
      assert.equal(check({ source: BACKUP, database: out }).ok, true)
    }
  })

  it('leaves no target when the ledger binary is interrupted with it', () => {
    const out = at('both.db')
    const ledger = standIn('both.cjs', "process.kill(process.ppid, 'SIGINT'); process.kill(process.pid, 'SIGINT'); setInterval(() => {}, 1000)")
    const run = cli(['build', '--ledger', ledger, '--source', BACKUP, '--out', out])
    assert.equal(run.status, 2, run.stderr)
    assert.equal(existsSync(out), false)
    assert.equal(existsSync(out + '.partial'), false)
  })

  it('removes and reports what a killed build left, also beside a finished target', () => {
    const out = at('killed.db')
    const ledger = standIn('kill.cjs', "process.kill(process.ppid, 'SIGKILL')")
    const killed = cli(['build', '--ledger', ledger, '--source', BACKUP, '--out', out])
    assert.equal(killed.signal, 'SIGKILL')
    assert.ok(readdirSync(out + '.partial').length > 0)
    assert.equal(existsSync(out), false)

    const elsewhere = cli(['build', '--ledger', BIN, '--source', BACKUP, '--out', at('unrelated.db')])
    assert.equal(elsewhere.status, 0, elsewhere.stderr)
    assert.ok(elsewhere.stderr.includes('remove it: ' + out + '.partial'), elsewhere.stderr)

    const next = cli(['build', '--ledger', BIN, '--source', BACKUP, '--out', out])
    assert.equal(next.status, 0, next.stderr)
    assert.ok(next.stderr.includes('removed the working folder an interrupted build left: ' + out + '.partial'), next.stderr)
    assert.equal(existsSync(out + '.partial'), false)

    // Killed between creating the target and removing the folder.
    mkdirSync(out + '.partial')
    copyFileSync(out, out + '.partial/ledger.db')
    const again = cli(['build', '--ledger', BIN, '--source', BACKUP, '--out', out])
    assert.equal(again.status, 2)
    assert.match(again.stderr, /removed the working folder[\s\S]*already exists/)
    assert.equal(existsSync(out + '.partial'), false)
  })

  it('leaves files it did not write in the working folder', () => {
    const out = at('again.db')
    mkdirSync(out + '.partial')
    writeFileSync(out + '.partial/notes.txt', 'not ours')
    assert.throws(() => build({ ledger: BIN, source: BACKUP, out, env: keyEnv }), /did not write/)
    assert.equal(existsSync(out + '.partial/notes.txt'), true)
  })

  it('never clears a working folder through a symbolic link', () => {
    const folder = at('data-folder')
    mkdirSync(folder)
    const names = ['ledger.db', 'ledger.db.lock', 'ledger.db-wal']
    for (const name of names) writeFileSync(join(folder, name), 'another database')
    for (const [name, to] of [['linked.db', folder], ['dangling.db', at('nowhere')]]) {
      const out = at(name)
      symlinkSync(to, out + '.partial')
      assert.throws(() => build({ ledger: BIN, source: BACKUP, out, env: keyEnv }), (err) => err instanceof Refusal && /is not a folder/.test(err.message))
      assert.equal(existsSync(out), false)
      rmSync(out + '.partial')
    }
    assert.deepEqual(readdirSync(folder).sort(), [...names].sort())
  })

  it('counts a link that leads nowhere as an existing target', () => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const out = at('link' + suffix + '.db')
      symlinkSync(at('nowhere'), out + suffix)
      assert.throws(() => build({ ledger: BIN, source: BACKUP, out, env: keyEnv }), (err) => err instanceof Refusal && /already exists/.test(err.message), suffix)
      assert.equal(existsSync(at('nowhere')), false)
      rmSync(out + suffix)
    }
  })

  it('counts unmerged changes when given a symbolic link', () => {
    const path = at('unmerged.db')
    copyFileSync(DEMO, path)
    symlinkSync(path, at('unmerged-link.db'))
    symlinkSync(BACKUP, at('backup-link.db'))
    // An open connection keeps the change in the -wal file.
    const db = new DatabaseSync(path)
    try {
      db.exec('PRAGMA journal_mode = WAL')
      db.exec("UPDATE user_passwords SET hash = '$argon2id$" + 'x'.repeat(60) + "'")
      assert.ok(statSync(path + '-wal').size > 0)
      assert.equal(check({ source: BACKUP, database: at('unmerged-link.db') }).ok, false)
      // A source with a side file is refused through a link too.
      assert.throws(() => check({ source: at('unmerged-link.db'), database: DEMO }), /live database/)
    } finally {
      db.close()
    }
    assert.equal(check({ source: at('backup-link.db'), database: DEMO }).ok, true)
    writeFileSync(BACKUP + '-journal', '')
    try {
      refuses({ source: at('backup-link.db') }, /live database/)
    } finally {
      rmSync(BACKUP + '-journal')
    }
  })

  it('refuses a different database version and an unlisted table', () => {
    const older = copyOfBackup('older.db')
    sql(older, 'DELETE FROM schema_migrations WHERE version = (SELECT max(version) FROM schema_migrations)')
    refuses({ source: older }, /different database version/)
    const extra = copyOfBackup('extra.db')
    sql(extra, 'CREATE TABLE surprise (id TEXT)')
    refuses({ source: extra }, /neither as kept nor as left out: surprise/)
    const fewer = copyOfBackup('fewer.db')
    sql(fewer, 'DROP TABLE outbox')
    refuses({ source: fewer }, /do not hold the same tables/)
  })

  it('fails the check on old data', () => {
    const old = check({ source: BACKUP, database: OLD })
    assert.equal(old.ok, false)
    assert.equal(old.leftOut.find((t) => t.table === 'commitments').old, 1)
    assert.ok(old.leftOut.find((t) => t.table === 'audit_log').old > 0)
    assert.equal(cli(['check', '--source', BACKUP, OLD]).status, 1)
    for (const table of ['sessions', 'device_cookies', 'bank_connections']) {
      assert.ok(old.leftOut.find((t) => t.table === table).old > 0, table)
    }
  })

  it('fails the check on any change to a kept table, without printing values', () => {
    const hash = '$argon2id$' + 'x'.repeat(60)
    const changes = {
      'a changed password': ["UPDATE user_passwords SET hash = ?", hash],
      'a changed two-factor secret': ['UPDATE user_totp SET secret = ?', otherKey],
      'a changed token': ['UPDATE api_tokens SET token_hash = ?', 'e'.repeat(64)],
      'an extra user': ["INSERT INTO users (id, username, role, created_at, updated_at) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FC1', 'intruder', 'administrator', ?, ?)", NOW, NOW],
      'a lost recovery code': ['DELETE FROM user_recovery_codes'],
      'another single sign-on subject': ["UPDATE oidc_links SET subject = 'subject-2'"],
      'a changed setting': ["UPDATE settings SET value = 'changed-value' WHERE key = 'throwaway.kept'"],
    }
    for (const [what, [statement, ...args]] of Object.entries(changes)) {
      const path = at('changed.db')
      copyFileSync(DEMO, path)
      sql(path, statement, ...args)
      const run = cli(['check', '--source', BACKUP, path])
      assert.equal(run.status, 1, what)
      assert.match(run.stdout, /check FAILED/, what)
      for (const value of [hash, otherKey, 'e'.repeat(64), 'intruder', 'subject-2', 'changed-value']) {
        assert.equal((run.stdout + run.stderr).includes(value), false, what)
      }
    }
  })

  // What adding demo data does: a token of its own, used and then revoked, and
  // a bank application of its own.
  it('accepts a revoked new token and a named new bank application, after Ledger served the database', async () => {
    const path = at('seeded.db')
    copyFileSync(DEMO, path)
    const token = await host(path, ['token', 'create', '--name', 'seed', '--root', 'owner'])
    const live = check({ source: BACKUP, database: path })
    assert.equal(live.ok, false)
    assert.equal(live.kept.find((t) => t.table === 'api_tokens').unexpected, 1)

    const s = await serve(path)
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' })
    ok(await s.call({ Authorization: 'Bearer ' + token }, 'POST', '/bank-applications', { name: 'demo-bank', mode: 'developer', app_id: 'bbbbbbbb-1b2a-4c3d-9e8f-123456789abc', private_key: pem }), 201)
    await s.stop()
    sql(path, "UPDATE api_tokens SET revoked_at = ? WHERE name = 'seed'", NOW)

    assert.equal(check({ source: BACKUP, database: path }).ok, false)
    assert.equal(check({ source: BACKUP, database: path, addedApps: ['kept-bank'] }).ok, false)
    const run = cli(['check', '--source', BACKUP, '--added-app', 'demo-bank', path])
    assert.equal(run.status, 0, run.stdout + run.stderr)
    for (const suffix of ['-wal', '-shm']) assert.equal(existsSync(path + suffix), false, suffix)

    // The name does not excuse a change to the application that was there.
    sql(path, "UPDATE bank_applications SET enabled = 0 WHERE name = 'kept-bank'")
    assert.equal(check({ source: BACKUP, database: path, addedApps: ['demo-bank', 'kept-bank'] }).ok, false)
  })

  it('lists no table twice', () => {
    const all = [...tables.kept, ...tables.leftOut]
    assert.equal(new Set(all).size, all.length)
  })
})
