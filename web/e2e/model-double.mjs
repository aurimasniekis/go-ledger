// A stand-in for the model provider of the "Ask for suggestions" journey (ask.spec.ts). The real ledger binary is used
// unchanged: it reaches https://api.openai.com through the proxy in HTTPS_PROXY, and trusts the certificate made here
// only because SSL_CERT_FILE names it. The proxy opens nothing else, so no request leaves the machine.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { connect } from 'node:net'
import { join } from 'node:path'

const HOST = 'api.openai.com'

/** Starts both servers on loopback; returns the environment for the ledger process. */
export async function startModelDouble(dir, proxyPort) {
  const key = join(dir, 'model-key.pem')
  const cert = join(dir, 'model-cert.pem')
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', key, '-out', cert, '-subj', '/CN=' + HOST, '-addext', 'subjectAltName=DNS:' + HOST], { encoding: 'utf8' })
  if (made.status !== 0) throw new Error('openssl could not make the test certificate: ' + (made.stderr ?? made.error))
  // What was asked, for the spec to read: GET /__control/asked on the proxy.
  const asked = []
  const model = createHttpsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const body = JSON.parse(raw)
      const input = JSON.parse(body.input)
      asked.push(input)
      const choice = input.candidates?.[0]?.key ?? 'none'
      // Slow enough for the page to be seen while it runs.
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ id: 'resp_' + asked.length, model: body.model, status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ choice, confidence: 0.8 }) }] }] }))
      }, Number(process.env.MODEL_DELAY_MS ?? 700))
    })
  })
  await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve))
  const proxy = createHttpServer((req, res) => {
    if (req.url !== '/__control/asked') return res.writeHead(403).end()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(asked))
  })
  proxy.on('connect', (req, client, head) => {
    if (req.url !== HOST + ':443') return client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    const upstream = connect(model.address().port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.write(head)
      upstream.pipe(client)
      client.pipe(upstream)
    })
    upstream.on('error', () => client.destroy())
    client.on('error', () => upstream.destroy())
  })
  await new Promise((resolve) => proxy.listen(proxyPort, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + proxyPort
  return {
    HTTPS_PROXY: url,
    https_proxy: url,
    SSL_CERT_FILE: cert,
    LEDGER_DECISIONS_PROVIDERS_OPENAI_API_KEY: 'ask-journey-not-a-key',
    LEDGER_DECISIONS_TASKS_CATEGORISATION_ENABLED: 'true',
    LEDGER_DECISIONS_TASKS_CATEGORISATION_PROVIDER: 'openai',
    LEDGER_DECISIONS_TASKS_CATEGORISATION_MODEL: 'test-model',
  }
}
