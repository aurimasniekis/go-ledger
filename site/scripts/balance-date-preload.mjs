// Preloaded into the journey server (node --import) by screenshots.mjs. The simulated bank dates its balance at the first
// day of the previous month; this rewrites that date in the balances response to SCREENSHOT_BALANCE_DATE (YYYY-MM-DD), so the
// outlook shows a recent balance. The harness itself (web/e2e) is untouched, and nothing runs unless the variable is set.
import http from 'node:http'
import { syncBuiltinESMExports } from 'node:module'

const date = process.env.SCREENSHOT_BALANCE_DATE
if (date) {
  const create = http.createServer.bind(http)
  http.createServer = (...args) => {
    const handler = args.find((a) => typeof a === 'function')
    const wrapped = (req, res) => {
      if (/\/accounts\/[^/]+\/balances/.test(req.url ?? '')) {
        const end = res.end.bind(res)
        res.end = (chunk, ...rest) => {
          if (typeof chunk === 'string') chunk = chunk.replace(/("reference_date":\s*")\d{4}-\d{2}-\d{2}/, '$1' + date)
          return end(chunk, ...rest)
        }
      }
      return handler(req, res)
    }
    return create(...args.map((a) => (a === handler ? wrapped : a)))
  }
  // Named imports (import { createServer } from 'node:http') are copies until the builtin's exports are synced.
  syncBuiltinESMExports()
}
