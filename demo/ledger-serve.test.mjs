// Tests for ledger-serve.mjs, with a stand-in for the ledger binary.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { redact, startLedger, START_TIMEOUT_MS } from './ledger-serve.mjs'

const dir = mkdtempSync(join(tmpdir(), 'demo-serve-'))
after(() => rmSync(dir, { recursive: true, force: true }))

// The stand-in listens as LEDGER_HTTP_LISTEN says and reports its address as
// Ledger does, unless FAKE_MODE says otherwise.
const FAKE = join(dir, 'fake-ledger.mjs')
writeFileSync(
  FAKE,
  [
    "import { createServer } from 'node:http'",
    'const env = process.env',
    "if (env.FAKE_MODE === 'exit') {",
    "  console.log('boom, the value is ' + env.FAKE_SECRET + ' and ldgr_abcdefghijklmnop')",
    '  process.exit(3)',
    "} else if (env.FAKE_MODE === 'hang') {",
    "  console.log('starting, never listening')",
    '  setInterval(() => {}, 1000)',
    '} else {',
    "  const at = env.LEDGER_HTTP_LISTEN.lastIndexOf(':')",
    "  const server = createServer((req, res) => res.end('the stand-in'))",
    '  // As Ledger does, it takes a moment before it listens.',
    '  setTimeout(() => {',
    '    server.listen(Number(env.LEDGER_HTTP_LISTEN.slice(at + 1)), env.LEDGER_HTTP_LISTEN.slice(0, at), () =>',
    "      console.log(JSON.stringify({ msg: 'listening', address: '127.0.0.1:' + server.address().port })),",
    '    )',
    '  }, 300)',
    '}',
    '',
  ].join('\n'),
)
const BIN = join(dir, 'ledger')
writeFileSync(BIN, "#!/bin/sh\nexec '" + process.execPath + "' '" + FAKE + "' \"$@\"\n", { mode: 0o700 })

const env = (mode) => ({ PATH: process.env.PATH, FAKE_MODE: mode, FAKE_SECRET: 'supersecret-value-123' })

// left are the processes still working in a folder, as the stand-in does. It
// waits a little for them to go, and kills those that do not.
async function left(folder) {
  const real = realpathSync(folder)
  const cwd = (pid) => {
    try {
      return readlinkSync('/proc/' + pid + '/cwd')
    } catch {
      return null
    }
  }
  for (let i = 0; ; i++) {
    const pids = readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && cwd(pid) === real)
    if (!pids.length || i === 100) {
      for (const pid of pids) process.kill(Number(pid), 'SIGKILL')
      return pids
    }
    await new Promise((done) => setTimeout(done, 50))
  }
}

describe('ledger-serve', () => {
  it('gives a slow start a minute', () => {
    assert.equal(START_TIMEOUT_MS, 60_000)
  })

  it('redacts secrets and Ledger tokens from what it shows', () => {
    assert.equal(
      redact('a ldgr_abc-DEF_1 b Bearer xyz.123 c supersecret-value', ['supersecret-value']),
      'a [redacted] b Bearer [redacted] c [redacted]',
    )
  })

  it('takes the answer only from the address Ledger reports', async (t) => {
    // Another server, on the address the caller's environment names.
    const other = createServer((req, res) => res.end('another server'))
    await new Promise((done) => other.listen(0, '127.0.0.1', done))
    t.after(() => other.close())
    const taken = '127.0.0.1:' + other.address().port
    const server = await startLedger({ bin: BIN, env: { ...env('serve'), LEDGER_HTTP_LISTEN: taken }, cwd: dir })
    try {
      assert.notEqual(new URL(server.base).host, taken)
      const r = await fetch(server.base + '/auth/methods')
      assert.equal(await r.text(), 'the stand-in')
    } finally {
      await server.stop()
    }
    await assert.rejects(fetch(server.base + '/auth/methods'))
  })

  it('shows the output and exit code at once when Ledger exits, without secrets', async () => {
    const started = Date.now()
    await assert.rejects(startLedger({ bin: BIN, env: env('exit'), cwd: dir }), (err) => {
      assert.match(err.message, /exited with code 3/)
      assert.match(err.message, /boom, the value is \[redacted\] and \[redacted\]/)
      assert.doesNotMatch(err.message, /supersecret-value-123|ldgr_abcdef/)
      assert.equal(err.output, undefined)
      return true
    })
    assert.ok(Date.now() - started < 10_000)
  })

  it('says why a ledger binary cannot be run', async () => {
    await assert.rejects(startLedger({ bin: join(dir, 'no-such-ledger'), env: env('serve'), cwd: dir }), /cannot run the ledger binary: ENOENT/)
  })

  it('kills a Ledger that does not listen in time, and shows its output', async () => {
    await assert.rejects(startLedger({ bin: BIN, env: env('hang'), cwd: dir, timeoutMs: 1500 }), (err) => {
      assert.match(err.message, /did not listen within 1.5 s; killed/)
      assert.match(err.message, /starting, never listening/)
      return true
    })
    assert.deepEqual(await left(dir), [])
  })
})

// A test file that starts a stand-in, says so, and then does not end by itself.
const HELD = join(dir, 'held.test.mjs')
writeFileSync(
  HELD,
  [
    "import { writeFileSync } from 'node:fs'",
    "import { it } from 'node:test'",
    'import { startLedger } from ' + JSON.stringify(new URL('./ledger-serve.mjs', import.meta.url).href),
    'const env = process.env',
    "it('holds a ledger', async () => {",
    '  const folder = env.HELD_FOLDER',
    "  const start = startLedger({ bin: env.HELD_BIN, env: { PATH: env.PATH, FAKE_MODE: env.HELD_MODE }, cwd: folder })",
    "  if (env.HELD_MODE === 'serve') await start",
    "  setTimeout(() => writeFileSync(folder + '.ready', ''), 500)",
    '  await new Promise((done) => setTimeout(done, 30_000))',
    '})',
    '',
  ].join('\n'),
)

describe('an interrupted test', () => {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    for (const [to, args] of [['the test process', []], ['the test runner', ['--test']]]) {
      for (const [when, mode] of [['while Ledger starts', 'hang'], ['while Ledger serves', 'serve']]) {
        it(`leaves no ledger after ${signal} to ${to} alone, ${when}`, async (t) => {
          const folder = mkdtempSync(join(dir, 'held-'))
          const childEnv = { PATH: process.env.PATH, HELD_FOLDER: folder, HELD_BIN: BIN, HELD_MODE: mode }
          // In a group of its own, so that the whole of it can be swept away
          // afterwards. The signal goes to the one process.
          const child = spawn(process.execPath, [...args, HELD], { env: childEnv, stdio: 'ignore', detached: true })
          const ended = new Promise((done) => child.on('close', done))
          t.after(() => {
            try {
              process.kill(-child.pid, 'SIGKILL')
            } catch {
              // nothing is left of it
            }
          })
          for (let i = 0; !existsSync(folder + '.ready'); i++) {
            assert.ok(i < 600 && child.exitCode === null && child.signalCode === null, 'the test process did not get ready')
            await new Promise((done) => setTimeout(done, 50))
          }
          child.kill(signal)
          await ended
          assert.deepEqual(await left(folder), [])
        })
      }
    }
  }
})
