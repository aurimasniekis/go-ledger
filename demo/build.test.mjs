// Tests for build.mjs, on throwaway data made with a real ledger binary:
//   make build && node --test demo/build.test.mjs
// LEDGER_BIN names another binary. Servers listen on loopback, on free ports.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHmac, generateKeyPairSync } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

const cli = (args, env = keyEnv) => spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' })

describe('demo database', () => {
  before(async () => {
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
    await host(OLD, ['backup', '--output', BACKUP])
    made.output = cli(['build', '--ledger', BIN, '--source', BACKUP, '--out', DEMO])
  })

  after(async () => {
    await Promise.all(servers.map((stop) => stop()))
    rmSync(dir, { recursive: true, force: true })
  })

  it('is built as one owner-only file, leaving the backup untouched', () => {
    assert.equal(made.output.status, 0, made.output.stderr)
    for (const s of ['.partial', '-wal', '-shm', '-journal']) assert.equal(existsSync(DEMO + s), false, s)
    assert.equal(readFileSync(DEMO).includes('OLD THING'), false)
    assert.equal(readFileSync(BACKUP).includes('OLD THING'), true)
  })

  it('passes the check, which prints counts and no values', () => {
    const run = cli(['check', '--source', BACKUP, DEMO])
    assert.equal(run.status, 0, run.stdout + run.stderr)
    assert.match(run.stdout, /^kept users: 1 rows, 0 missing$/m)
    assert.match(run.stdout, /^kept user_recovery_codes: \d+ rows, 0 missing$/m)
    assert.match(run.stdout, /^left out commitments: 0 rows, 0 old$/m)
    const output = [made.output.stdout, made.output.stderr, run.stdout, run.stderr].join('')
    for (const value of [KEK, PASSWORD, PROVIDER_KEY, made.token, made.secret, ...made.codes, 'owner@', 'OLD THING', 'sso.example.com', 'kept-bank', 'subject-1']) {
      assert.equal(output.includes(value), false)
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

  it('starts over after an interrupted run, and leaves other files alone', () => {
    const out = at('again.db')
    mkdirSync(out + '.partial')
    writeFileSync(out + '.partial/ledger.db', 'half written')
    writeFileSync(out + '.partial/notes.txt', 'not ours')
    assert.throws(() => build({ ledger: BIN, source: BACKUP, out, env: keyEnv }), /did not write/)
    assert.equal(existsSync(out + '.partial/notes.txt'), true)
    rmSync(out + '.partial/notes.txt')
    build({ ledger: BIN, source: BACKUP, out, env: keyEnv })
    assert.equal(existsSync(out + '.partial'), false)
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

  it('fails the check on old data, a missing kept row and a new live token', async () => {
    const old = check({ source: BACKUP, database: OLD })
    assert.equal(old.ok, false)
    assert.equal(old.leftOut.find((t) => t.table === 'commitments').old, 1)
    assert.ok(old.leftOut.find((t) => t.table === 'audit_log').old > 0)
    assert.equal(cli(['check', '--source', BACKUP, OLD]).status, 1)

    const path = at('changed.db')
    copyFileSync(DEMO, path)
    sql(path, 'DELETE FROM user_recovery_codes')
    assert.equal(check({ source: BACKUP, database: path }).ok, false)

    copyFileSync(DEMO, path)
    await host(path, ['token', 'create', '--name', 'seed', '--root', 'owner'])
    assert.equal(check({ source: BACKUP, database: path }).newTokens, 1)
    sql(path, "UPDATE api_tokens SET revoked_at = '2026-01-01T00:00:00.000000000Z' WHERE name = 'seed'")
    assert.equal(check({ source: BACKUP, database: path }).ok, true)
  })

  it('lists no table twice', () => {
    const all = [...tables.kept, ...tables.leftOut]
    assert.equal(new Set(all).size, all.length)
  })
})
