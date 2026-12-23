// Tests for seed.mjs, on throwaway data made with a real ledger binary:
//   make build && node --test demo/seed.test.mjs
// LEDGER_BIN names another binary. Everything listens on loopback, on free ports.
//
// Ledger has no settable clock, so a later day can only be checked here by
// calculation: see expected() below.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { addDays, data } from './bank.mjs'
import { build, check } from './build.mjs'
import { APPLICATION, commitments, expected, freshDatabase, Refusal, seed } from './seed.mjs'

const BIN = process.env.LEDGER_BIN ?? fileURLToPath(new URL('../bin/ledger', import.meta.url))
const SCRIPT = fileURLToPath(new URL('seed.mjs', import.meta.url))
const KEK = 'throwaway-test-key-not-a-secret-0123456789'
const ENV = { PATH: process.env.PATH, LEDGER_KEK_VALUE: KEK }
// Far from UTC, so that Ledger's date is often not the demo bank's.
const ZONE = 'Pacific/Kiritimati'

const dir = mkdtempSync(join(tmpdir(), 'demo-seed-'))
const at = (...p) => join(dir, ...p)
const BACKUP = at('backup.db')

const freePort = () =>
  new Promise((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => done(port))
    })
  })

async function ledgerEnv(db) {
  return {
    ...ENV,
    HOME: dir,
    LEDGER_DATABASE_PATH: db,
    LEDGER_HTTP_LISTEN: '127.0.0.1:' + (await freePort()),
    LEDGER_HTTP_MANAGEMENT_LISTEN: '127.0.0.1:' + (await freePort()),
    LEDGER_LOG_LEVEL: 'warn',
  }
}

async function host(db, args, input) {
  const p = spawnSync(BIN, args, { env: await ledgerEnv(db), input, encoding: 'utf8', cwd: dir })
  assert.equal(p.status, 0, 'ledger ' + args.slice(0, 2).join(' ') + ': ' + p.stderr)
  return p.stdout.trim()
}

// served runs work against "ledger serve" on a database, with a root token.
async function served(db, work) {
  const token = await host(db, ['token', 'create', '--name', 'test', '--root', 'op'])
  const env = await ledgerEnv(db)
  const child = spawn(BIN, ['serve'], { env, cwd: dir, stdio: 'ignore' })
  const exited = new Promise((done) => child.on('exit', done))
  const call = async (method, path, body, headers = {}) => {
    const type = method === 'PATCH' ? 'application/merge-patch+json' : 'application/json'
    const r = await fetch('http://' + env.LEDGER_HTTP_LISTEN + '/api/v1' + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': type, Connection: 'close', ...headers },
      body: body && JSON.stringify(body),
    })
    const text = await r.text()
    assert.ok(r.ok, method + ' ' + path + ': ' + r.status + ' ' + text)
    return text ? JSON.parse(text) : null
  }
  try {
    for (let i = 0; ; i++) {
      try {
        await fetch('http://' + env.LEDGER_HTTP_LISTEN + '/api/v1/auth/methods')
        break
      } catch (err) {
        if (i > 200) throw err
        await new Promise((done) => setTimeout(done, 50))
      }
    }
    return await work(call)
  } finally {
    child.kill('SIGTERM')
    await exited
  }
}

function sql(path, statement, ...args) {
  const db = new DatabaseSync(path)
  try {
    return db.prepare(statement).all(...args)
  } finally {
    db.close()
  }
}

let n = 0
// built is a database fresh from build.mjs, and a folder for its bank.
function built(source = BACKUP) {
  const database = at('demo-' + ++n + '.db')
  build({ ledger: BIN, source, out: database, env: ENV })
  return { database, bankDir: at('bank-' + n) }
}

const options = (more) => ({ ledger: BIN, bankPort: 0, env: ENV, log: () => {}, ...more })
const liveTokens = (db) => sql(db, "SELECT name FROM api_tokens WHERE name = 'demo-seed' AND revoked_at IS NULL")

before(async () => {
  const source = at('source.db')
  await host(source, ['auth', 'set-password', '--create', 'administrator', 'op'], 'throwaway-password-1\n')
  // Settings that the seed's Ledger must keep and yet not act on.
  await served(source, async (call) => {
    const patch = async (group, body) => {
      const { version } = await call('GET', '/settings/' + group)
      await call('PATCH', '/settings/' + group, { ...body, version }, { 'If-Match': '"' + version + '"' })
    }
    await patch('reporting', { timezone: ZONE, reclassify: true })
    await patch('pulse', { url: 'tls://127.0.0.1:1', creds: 'throwaway-pulse-credentials', enabled: true })
    await patch('alerts', { channels: ['pulse'] })
    await patch('banking', { redirect_url: 'https://ledger.example.com/connections/callback' })
  })
  await host(source, ['backup', '--output', BACKUP])
})

after(() => rmSync(dir, { recursive: true, force: true }))

describe('what the demo should show', () => {
  it('has every state on the build day and 1, 30 and 90 days later', () => {
    for (let i = 0; i < 400; i++) {
      const day = addDays('2026-12-23', i)
      for (const later of [0, 1, 30, 90]) {
        const want = expected(day, addDays(day, later))
        const states = new Set(want.occurrences.values())
        for (const state of ['paid', 'upcoming', 'overdue', 'partially_paid']) assert.ok(states.has(state), `${state}, built ${day}, +${later}`)
        assert.ok(want.review >= 2 && want.confirmed > 0, `built ${day}, +${later}`)
      }
    }
  })

  it('pays each bill the bank pays once its due date has come', () => {
    const state = (today, key, bankToday) => expected('2026-12-23', today, bankToday).occurrences.get(key)
    assert.equal(state('2026-12-31', 'Demo rent 2027-01-01'), 'upcoming')
    assert.equal(state('2027-01-01', 'Demo rent 2027-01-01'), 'paid')
    // Ledger a day ahead of the bank, and a day behind it.
    assert.equal(state('2027-01-01', 'Demo rent 2027-01-01', '2026-12-31'), 'due')
    // It imports up to the UTC date, so it has the payment already.
    assert.equal(state('2026-12-31', 'Demo rent 2027-01-01', '2027-01-01'), 'paid')
    assert.equal(state('2027-01-10', 'Demo phone 2027-01-10'), 'due')
    assert.equal(state('2027-01-20', 'Demo phone 2027-01-10'), 'overdue')
  })

  it('names every commitment of the data file and dates the single ones', () => {
    const list = commitments('2026-12-23')
    assert.deepEqual(list.map((c) => c.name), data.bills.map((b) => b.name))
    for (const c of list) assert.match(c.start, /^\d{4}-\d\d-\d\d$/, c.name)
    assert.deepEqual(list.filter((c) => c.bill.state === 'overdue').map((c) => c.start), ['2026-12-16', '2027-01-01', '2027-02-01', '2027-03-01'])
  })
})

describe('refusals', () => {
  // Each must leave the database as it was and no bank folder state behind.
  async function refuses(database, message, more = {}) {
    const bankDir = more.bankDir ?? at('refused-bank')
    const bytes = () => (existsSync(database) ? readFileSync(database) : null)
    const was = bytes()
    await assert.rejects(seed(options({ database, bankDir, ...more })), (err) => err instanceof Refusal && message.test(err.message) && !err.started)
    assert.deepEqual(bytes(), was)
    assert.equal(existsSync(join(at('refused-bank'), 'bank-state.json')), false)
  }

  it('a database Ledger has served, or one with data', async () => {
    const live = built().database
    await served(live, async (call) => call('GET', '/me'))
    await refuses(live, /write-ahead-log/)
    const used = built().database
    sql(used, "INSERT INTO categories (id, name, name_key, version, created_at, updated_at) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FAV', 'x', 'x', 1, '2026-01-01T00:00:00.000000000Z', '2026-01-01T00:00:00.000000000Z')")
    await refuses(used, /holds rows in categories/)
    // A backup of a Ledger that someone has used: its audit log says so.
    const backup = at('used-backup.db')
    copyFileSync(BACKUP, backup)
    await refuses(backup, /holds rows in .*audit_log/)
  })

  it('a link, a missing file, another file and a database with no time zone', async () => {
    const { database } = built()
    symlinkSync(database, at('link.db'))
    await refuses(at('link.db'), /symbolic link/)
    await refuses(at('missing.db'), /no database file/)
    writeFileSync(at('text.db'), 'x'.repeat(100))
    await refuses(at('text.db'), /not a database/)
    sql(database, "DELETE FROM settings WHERE key = 'reporting.timezone'")
    await refuses(database, /no reporting time zone/)
  })

  it('a used bank folder, a taken port, no key and a user who is no administrator', async (t) => {
    const { database } = built()
    mkdirSync(at('used-bank'))
    writeFileSync(at('used-bank', 'bank-state.json'), '{}')
    await refuses(database, /not empty/, { bankDir: at('used-bank') })
    assert.equal(readFileSync(at('used-bank', 'bank-state.json'), 'utf8'), '{}')
    const holder = createServer()
    await new Promise((done) => holder.listen(0, '127.0.0.1', done))
    t.after(() => holder.close())
    await refuses(database, /cannot listen/, { bankPort: holder.address().port })
    await refuses(database, /LEDGER_KEK/, { env: { PATH: process.env.PATH } })
    await refuses(database, /administrator/, { user: 'nobody' })
    assert.equal(freshDatabase(database).owner, 'op')
  })
})

describe('the seed', () => {
  let demo
  let result
  let bankPort
  before(async () => {
    demo = built()
    bankPort = await freePort()
    result = await seed(options({ ...demo, bankPort }))
  })

  it('shows what it should, by Ledger itself', () => {
    assert.deepEqual(result.differences, [])
    assert.deepEqual(result.counts.filter(([, want, found]) => want !== found), [])
    assert.ok(result.ok)
  })

  it('changes nothing that the build keeps, and leaves its token revoked', () => {
    const checked = check({ source: BACKUP, database: demo.database, addedApps: [APPLICATION] })
    assert.ok(checked.ok, JSON.stringify(checked.kept))
    assert.equal(sql(demo.database, "SELECT 1 FROM api_tokens WHERE name = 'demo-seed'").length, 1)
    assert.deepEqual(liveTokens(demo.database), [])
  })

  it('queues nothing to be sent anywhere', () => {
    assert.deepEqual(sql(demo.database, 'SELECT * FROM outbox'), [])
    assert.deepEqual(sql(demo.database, "SELECT kind, state FROM alerts WHERE state <> 'open'"), [])
  })

  it('refuses to run a second time', async () => {
    await assert.rejects(seed(options({ database: demo.database, bankDir: at('again') })), Refusal)
  })

  it('can build the next demo from a backup of this one', async () => {
    const database = at('next-source.db')
    copyFileSync(demo.database, database)
    await host(database, ['backup', '--output', at('next-backup.db')])
    const next = built(at('next-backup.db'))
    // The backup holds the demo bank application, with its address.
    const again = await seed(options({ ...next, bankPort }))
    assert.ok(again.ok, JSON.stringify(again.differences))
  })
})

describe('a seed that does not finish', () => {
  it('revokes its token after a failure', async () => {
    const demo = built()
    const log = (line) => {
      if (line === 'recording commitments') throw new Error('broken on purpose')
    }
    await assert.rejects(seed(options({ ...demo, log })), (err) => err.started && /on purpose/.test(err.message))
    assert.equal(sql(demo.database, "SELECT 1 FROM api_tokens WHERE name = 'demo-seed'").length, 1)
    assert.deepEqual(liveTokens(demo.database), [])
  })

  // run starts the seed as a command, in a process group of its own, as a
  // shell does.
  async function run(t, demo, ledger = BIN) {
    const args = [SCRIPT, '--ledger', ledger, '--bank-dir', demo.bankDir, '--bank-port', String(await freePort()), demo.database]
    const child = spawn(process.execPath, args, { env: ENV, detached: true })
    t.after(() => child.kill('SIGKILL'))
    const said = { out: '', err: '' }
    child.stdout.on('data', (d) => (said.out += d))
    child.stderr.on('data', (d) => (said.err += d))
    const ended = new Promise((done) => child.on('close', done))
    // at calls then once, when the seed has printed line.
    const at = (line, then) => {
      let done = false
      child.stdout.on('data', () => {
        if (!done && said.out.includes(line)) {
          done = true
          then()
        }
      })
    }
    return { child, said, ended, at }
  }

  // ledgersIn are the processes working in a bank folder, as the seed's ledger
  // commands do. It waits a little for them to go.
  async function ledgersIn(bankDir) {
    const folder = realpathSync(bankDir)
    const cwd = (pid) => {
      try {
        return readlinkSync('/proc/' + pid + '/cwd')
      } catch {
        return null
      }
    }
    for (let i = 0; ; i++) {
      const left = readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && cwd(pid) === folder)
      if (!left.length || i === 100) {
        for (const pid of left) process.kill(Number(pid), 'SIGKILL')
        return left
      }
      await new Promise((done) => setTimeout(done, 50))
    }
  }

  // standIn is a ledger binary whose "token create" runs the real one and then
  // does something before the seed can read the token's ID.
  function standIn(name, then) {
    const path = at(name)
    const real = "'" + BIN + "'"
    const script = ['#!/bin/sh', 'if [ "$1" != token ]; then exec ' + real + ' "$@"; fi', real + ' "$@" >token.out 2>token.err', ...then, 'cat token.out; cat token.err >&2', '']
    writeFileSync(path, script.join('\n'), { mode: 0o700 })
    return path
  }

  function assertRevoked(demo, err) {
    assert.doesNotMatch(err, /NOT REVOKED/)
    assert.equal(sql(demo.database, "SELECT 1 FROM api_tokens WHERE name = 'demo-seed'").length, 1)
    assert.deepEqual(liveTokens(demo.database), [])
  }

  // The group signal is what Ctrl-C sends. Repeated, as by an impatient person,
  // it must not stop the Ledger that revokes the token.
  for (const [signal, group] of [['SIGTERM', false], ['SIGINT', true]]) {
    it(`revokes its token after ${group ? 'repeated ' : ''}${signal}${group ? ' to the whole group' : ''}, and prints no token`, async (t) => {
      const demo = built()
      const { child, said, ended, at: when } = await run(t, demo)
      let again
      t.after(() => clearInterval(again))
      when('recording commitments', () => {
        const send = () => {
          try {
            process.kill(group ? -child.pid : child.pid, signal)
          } catch {
            clearInterval(again) // it has ended
          }
        }
        send()
        if (group) again = setInterval(send, 20)
      })
      child.on('exit', () => clearInterval(again))
      const code = await ended
      const { out, err } = said
      // A SIGINT that arrives while the process is exiting, all done, ends it.
      assert.ok(code === 2 || (group && child.signalCode === 'SIGINT'), code + ' ' + child.signalCode + out + err)
      assert.match(err, new RegExp('interrupted by ' + signal + '[^]*throw this database'))
      assert.doesNotMatch(err, /NOT REVOKED/)
      assert.doesNotMatch(out + err, /ldgr_|Bearer/)
      assertRevoked(demo, err)
      assert.deepEqual(await ledgersIn(demo.bankDir), [])
    })
  }

  it('revokes its token after Ctrl-C while the token is being created', async (t) => {
    const demo = built()
    // $PPID is the seed, which leads its group.
    const ledger = standIn('ctrl-c-ledger', ['for i in 1 2 3; do kill -s INT -- "-$PPID"; sleep 0.1; done'])
    const { said, ended } = await run(t, demo, ledger)
    assert.equal(await ended, 2, said.out + said.err)
    assert.match(said.err, /interrupted by SIGINT/)
    assertRevoked(demo, said.err)
    assert.deepEqual(await ledgersIn(demo.bankDir), [])
  })

  it('stops, and revokes its token, when its output pipe closes', async (t) => {
    const demo = built()
    const { child, said, ended } = await run(t, demo)
    // As "| head -1" does.
    child.stdout.once('data', () => child.stdout.destroy())
    assert.equal(await ended, 2, said.err)
    assert.match(said.err, /cannot write the output: EPIPE[^]*throw this database/)
    assertRevoked(demo, said.err)
    assert.deepEqual(await ledgersIn(demo.bankDir), [])
  })

  it('finishes cleaning up when its error pipe is closed', async (t) => {
    const demo = built()
    // A Ledger that never serves: the seed cannot revoke its token, and has
    // warnings to write while it is still cleaning up.
    const path = at('unservable-ledger')
    writeFileSync(path, "#!/bin/sh\nif [ \"$1\" = serve ]; then exit 1; fi\nexec '" + BIN + "' \"$@\"\n", { mode: 0o700 })
    const { child, said, ended } = await run(t, demo, path)
    child.stderr.destroy()
    assert.equal(await ended, 2, said.out)
    assert.equal(existsSync(join(demo.bankDir, 'bank-state.json')), true)
    assert.deepEqual(await ledgersIn(demo.bankDir), [])
  })

  for (const [when, stand] of [['serving', null], ['creating its token', ['kill -s KILL "$PPID"', 'sleep 60']]]) {
    it(`leaves no ledger running when it is killed while ${when}`, async (t) => {
      const demo = built()
      const seeding = await run(t, demo, stand ? standIn('killed-ledger', stand) : BIN)
      if (!stand) seeding.at('recording commitments', () => seeding.child.kill('SIGKILL'))
      await seeding.ended
      assert.equal(seeding.child.signalCode, 'SIGKILL')
      // Nothing can revoke the token now: it expires.
      assert.deepEqual(await ledgersIn(demo.bankDir), [])
    })
  }
})
