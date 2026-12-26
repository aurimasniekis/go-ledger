// Starts "ledger serve" for the seed (seed.mjs) and for the demo tests.
//
// Ledger is told to listen on port 0, and its address is read from its own
// "listening" record. No port is picked here, so another process cannot take it
// in between, and whatever else answers on this machine is never taken for this
// Ledger. A Ledger that exits while it starts ends the wait at once. One that
// does not listen within START_TIMEOUT_MS (a minute, for a slow machine) is
// killed. A guard kills Ledger should the process that started it end first.

import { spawn } from 'node:child_process'

export const START_TIMEOUT_MS = 60_000
const SHOWN = 20 // lines of output kept, to be shown when Ledger does not start
const SECRET_NAME = /KEK|SECRET|PASSWORD|TOKEN|KEY/i

// GUARD is the program of a process that only stops a child of this process: its
// standard input ends when this process ends, in whatever way, SIGKILL included.
const GUARD = "process.stdin.resume().on('close', () => { try { process.kill(-process.argv[1], 'SIGKILL') } catch {} })"

// spawnOwn starts a child in a process group of its own, so that Ctrl-C reaches
// only this process: the seed needs its Ledger to finish and to revoke the
// token. A guard stops the child should this process end first.
export function spawnOwn(file, args, options) {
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

// serve starts "ledger serve" and waits for the address it says it listens on.
// env must ask for JSON logs at level info. base is the API's address: only that
// address is ever sent a token. A failure's "reason" says how the start ended
// and its "output" holds Ledger's last lines, both as Ledger wrote them.
export async function serve({ ledger, args = [], env, cwd, timeoutMs = START_TIMEOUT_MS }) {
  const child = spawnOwn(ledger, ['serve', ...args], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  const said = []
  let listening
  let timedOut = false
  const address = new Promise((done, fail) => {
    listening = done
    const failed = (message, reason) => fail(Object.assign(new Error(message), { reason, output: said.join('\n') }))
    child.on('error', (err) => failed('cannot run the ledger binary: ' + err.code, 'cannot run the ledger binary: ' + err.code))
    child.on('close', (code, signal) => {
      let reason = 'exited with ' + (signal ? 'signal ' + signal : 'code ' + code)
      if (timedOut) reason = 'did not listen within ' + timeoutMs / 1000 + ' s; killed'
      failed('ledger serve stopped:\n' + said.join('\n'), reason)
    })
  })
  const exited = new Promise((done) => child.on('close', done).on('error', done))
  for (const stream of [child.stdout, child.stderr]) {
    let rest = ''
    stream.setEncoding('utf8').on('data', (chunk) => {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()
      for (const line of lines) {
        said.push(line)
        if (said.length > SHOWN) said.shift()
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
  const late = setTimeout(() => {
    timedOut = true
    child.kill('SIGKILL')
  }, timeoutMs)
  try {
    return { base: 'http://' + (await address) + '/api/v1', stop }
  } finally {
    clearTimeout(late)
  }
}

// redact removes secrets and Ledger's token and bearer forms from text.
export function redact(text, secrets = []) {
  let out = String(text)
  for (const s of secrets) if (s && s.length >= 8) out = out.split(s).join('[redacted]')
  return out.replace(/ldgr_[A-Za-z0-9_-]+/g, '[redacted]').replace(/Bearer\s+[^\s"']+/g, 'Bearer [redacted]')
}

// startLedger is serve for the tests: it sets the listen addresses and the log
// format itself, and a failure says how Ledger ended and what it printed, with
// secrets redacted.
export async function startLedger({ bin, env, cwd, secrets = [], timeoutMs }) {
  const full = { ...env, LEDGER_HTTP_LISTEN: '127.0.0.1:0', LEDGER_HTTP_MANAGEMENT_LISTEN: '127.0.0.1:0', LEDGER_LOG_FORMAT: 'json', LEDGER_LOG_LEVEL: 'info' }
  try {
    return await serve({ ledger: bin, env: full, cwd, timeoutMs })
  } catch (err) {
    const known = [...secrets, ...Object.entries(env).filter(([k]) => SECRET_NAME.test(k)).map(([, v]) => v)]
    // A new error: the one from serve holds the output as Ledger wrote it.
    throw new Error(redact('ledger serve did not start: ' + err.reason + '\n' + err.output, known))
  }
}
