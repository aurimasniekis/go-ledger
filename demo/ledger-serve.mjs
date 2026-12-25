// Starts "ledger serve" for the demo tests and waits until it answers.
//
// The port a test picks is free only until Ledger takes it, so another process
// can get there first. When Ledger reports that a port it was given is taken,
// the start is tried again on new ports. A Ledger that exits while it starts
// ends the wait at once, and the error shows its exit code and the last lines
// it printed. A Ledger that does not answer within START_TIMEOUT_MS (a minute,
// for a slow machine) is killed, and its output is shown the same way. Secrets
// are redacted from everything shown.

import { spawn } from 'node:child_process'
import { createServer } from 'node:net'

export const START_TIMEOUT_MS = 60_000
export const START_ATTEMPTS = 5
const KEEP = 64 * 1024 // characters of output kept
const SHOWN = 30 // lines of output shown
const TAKEN = /address already in use|cannot listen|EADDRINUSE/i
const SECRET_NAME = /KEK|SECRET|PASSWORD|TOKEN|KEY/i

export const freePort = () =>
  new Promise((done, fail) => {
    const s = createServer()
    s.once('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => done(port))
    })
  })

// redact removes secrets and Ledger's token and bearer forms from text.
export function redact(text, secrets = []) {
  let out = String(text)
  for (const s of secrets) if (s && s.length >= 8) out = out.split(s).join('[redacted]')
  return out.replace(/ldgr_[A-Za-z0-9_-]+/g, '[redacted]').replace(/Bearer\s+[^\s"']+/g, 'Bearer [redacted]')
}

const tail = (text) => text.trimEnd().split('\n').slice(-SHOWN).join('\n')

// startLedger runs "ledger serve" with env (the listen addresses are chosen
// here) and resolves to { base, env, stop, log }. base is the API's address;
// log() gives the redacted recent output.
export async function startLedger({ bin, env, cwd, secrets = [], timeoutMs = START_TIMEOUT_MS }) {
  const known = [...secrets, ...Object.entries(env).filter(([k]) => SECRET_NAME.test(k)).map(([, v]) => v)]
  const tried = []
  for (let attempt = 1; attempt <= START_ATTEMPTS; attempt++) {
    const listen = '127.0.0.1:' + (await freePort())
    const full = { ...env, LEDGER_HTTP_LISTEN: listen, LEDGER_HTTP_MANAGEMENT_LISTEN: '127.0.0.1:' + (await freePort()) }
    const result = await attemptStart({ bin, env: full, cwd, timeoutMs })
    if (result.server) return result.server
    const report = 'attempt ' + attempt + ' on ' + listen + ': ' + result.reason + '\n' + tail(result.output)
    if (!result.taken) throw new Error(redact('ledger serve did not start, ' + report, known))
    tried.push(report)
  }
  throw new Error(redact('ledger serve did not start: every port tried was taken\n' + tried.join('\n'), known))
}

function attemptStart({ bin, env, cwd, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(bin, ['serve'], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const collect = (chunk) => {
      output = (output + chunk).slice(-KEEP)
    }
    child.stdout.setEncoding('utf8').on('data', collect)
    child.stderr.setEncoding('utf8').on('data', collect)
    let ended = null
    child.on('error', (err) => {
      ended = { reason: 'cannot run the ledger binary: ' + (err.code ?? err.message) }
    })
    // close comes after the output has been read: the exit code is in hand.
    const closed = new Promise((done) =>
      child.on('close', (code, signal) => {
        ended ??= { reason: 'exited with ' + (signal ? 'signal ' + signal : 'code ' + code) }
        done()
      }),
    )
    const base = 'http://' + env.LEDGER_HTTP_LISTEN + '/api/v1'
    const deadline = Date.now() + timeoutMs
    ;(async () => {
      while (!ended && Date.now() < deadline) {
        if (await answers(base)) {
          const stop = () =>
            new Promise((done) => {
              if (child.exitCode !== null || child.signalCode !== null) return done()
              const kill = setTimeout(() => child.kill('SIGKILL'), 20_000)
              child.once('close', () => {
                clearTimeout(kill)
                done()
              })
              child.kill('SIGTERM')
            })
          const log = () => redact(tail(output), [])
          return resolve({ server: { base, env, stop, log } })
        }
        await new Promise((done) => setTimeout(done, 50))
      }
      if (!ended) {
        child.kill('SIGKILL')
        await closed
        ended = { reason: 'did not answer within ' + timeoutMs / 1000 + ' s; killed' }
      }
      resolve({ taken: TAKEN.test(output), reason: ended.reason, output })
    })()
  })
}

async function answers(base) {
  try {
    await fetch(base + '/auth/methods', { signal: AbortSignal.timeout(2000) })
    return true
  } catch {
    return false
  }
}
