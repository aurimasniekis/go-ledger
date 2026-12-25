// Tests for ledger-serve.mjs, with a stand-in for the ledger binary.
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { redact, startLedger, START_TIMEOUT_MS } from './ledger-serve.mjs'

const dir = mkdtempSync(join(tmpdir(), 'demo-serve-'))
after(() => rmSync(dir, { recursive: true, force: true }))

// The stand-in answers HTTP on LEDGER_HTTP_LISTEN, unless FAKE_MODE says otherwise.
const FAKE = join(dir, 'fake-ledger.mjs')
writeFileSync(
  FAKE,
  [
    "import { createServer } from 'node:http'",
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs'",
    'const env = process.env',
    'function serve() {',
    '  const at = env.LEDGER_HTTP_LISTEN.lastIndexOf(":")',
    '  createServer((req, res) => res.end("{}")).listen(Number(env.LEDGER_HTTP_LISTEN.slice(at + 1)), env.LEDGER_HTTP_LISTEN.slice(0, at))',
    '}',
    "if (env.FAKE_MODE === 'exit') {",
    "  console.log('boom, the value is ' + env.FAKE_SECRET + ' and ldgr_abcdefghijklmnop')",
    '  process.exit(3)',
    "} else if (env.FAKE_MODE === 'hang') {",
    "  console.log('starting, never listening')",
    '  setInterval(() => {}, 1000)',
    "} else if (env.FAKE_MODE === 'taken') {",
    "  const n = existsSync(env.FAKE_COUNTER) ? Number(readFileSync(env.FAKE_COUNTER, 'utf8')) : 0",
    '  writeFileSync(env.FAKE_COUNTER, String(n + 1))',
    '  if (n === 0) {',
    "    console.error('cannot listen: address already in use')",
    '    process.exit(1)',
    '  }',
    '  serve()',
    '} else {',
    '  serve()',
    '}',
    '',
  ].join('\n'),
)
const BIN = join(dir, 'ledger')
writeFileSync(BIN, "#!/bin/sh\nexec '" + process.execPath + "' '" + FAKE + "' \"$@\"\n", { mode: 0o700 })
chmodSync(BIN, 0o700)

const env = (mode) => ({
  PATH: process.env.PATH,
  FAKE_MODE: mode,
  FAKE_SECRET: 'supersecret-value-123',
  FAKE_COUNTER: join(dir, 'counter-' + mode + '-' + Math.random().toString(36).slice(2)),
})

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

  it('shows the output and exit code at once when Ledger exits, without secrets', async () => {
    const started = Date.now()
    await assert.rejects(startLedger({ bin: BIN, env: env('exit'), cwd: dir }), (err) => {
      assert.match(err.message, /exited with code 3/)
      assert.match(err.message, /boom, the value is \[redacted\] and \[redacted\]/)
      assert.doesNotMatch(err.message, /supersecret-value-123|ldgr_abcdef/)
      return true
    })
    assert.ok(Date.now() - started < 10_000)
  })

  it('kills a Ledger that does not answer in time, and shows its output', async () => {
    await assert.rejects(startLedger({ bin: BIN, env: env('hang'), cwd: dir, timeoutMs: 1500 }), (err) => {
      assert.match(err.message, /did not answer within 1.5 s; killed/)
      assert.match(err.message, /starting, never listening/)
      return true
    })
  })

  it('tries new ports when the port it was given is taken', async () => {
    const server = await startLedger({ bin: BIN, env: env('taken'), cwd: dir })
    try {
      const r = await fetch(server.base + '/auth/methods')
      assert.equal(r.status, 200)
      assert.equal(server.env.LEDGER_HTTP_LISTEN.endsWith(':0'), false)
    } finally {
      await server.stop()
    }
    await assert.rejects(fetch(server.base + '/auth/methods'))
  })
})
