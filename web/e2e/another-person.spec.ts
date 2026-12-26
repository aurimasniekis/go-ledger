import { spawn, type ChildProcess } from 'node:child_process'
import { createSign, generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { BrowserContext, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { JOURNEY_PASSWORD, JOURNEY_USER } from './journey-data.mjs'

// Somebody else signs in from a second tab of the same browser (ADR-0117), against the real binary.
// Ports of its own (management on +10, the simulated bank on +1): keep clear of the other specs' and playwright.config.ts.
// The identity provider listens on any free port.
const port = 18151
const url = `http://127.0.0.1:${port}`
const OTHER = 'second'
const TYPED = 'Private therapy label'
let server: ChildProcess

// One server on fixed ports: the tests of this file stay in one worker.
test.describe.configure({ mode: 'default' })

// Single sign-on against an identity provider of the spec's own, on loopback: it signs in whoever `subject` names, at once.
const CLIENT = 'ledger-e2e'
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const nonces = new Map<string, { nonce: string; sub: string }>()
let subject = ''
let issuer = ''
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
const idp = createServer((req, res) => {
  const at = new URL(req.url ?? '/', issuer)
  const json = (v: object) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(v))
  if (at.pathname === '/.well-known/openid-configuration')
    return json({
      issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', jwks_uri: issuer + '/jwks',
      response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'],
    })
  if (at.pathname === '/jwks') return json({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'e2e', alg: 'RS256', use: 'sig' }] })
  if (at.pathname === '/authorize') {
    const code = 'code-' + nonces.size
    nonces.set(code, { nonce: at.searchParams.get('nonce') ?? '', sub: subject })
    const back = new URL(at.searchParams.get('redirect_uri')!)
    back.searchParams.set('state', at.searchParams.get('state')!)
    back.searchParams.set('code', code)
    return res.writeHead(302, { Location: back.href }).end()
  }
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const grant = nonces.get(new URLSearchParams(body).get('code') ?? '')!
    const now = Math.floor(Date.now() / 1000)
    const claims = { iss: issuer, sub: grant.sub, aud: CLIENT, iat: now, exp: now + 300, auth_time: now, nonce: grant.nonce }
    const unsigned = b64({ alg: 'RS256', kid: 'e2e', typ: 'JWT' }) + '.' + b64(claims)
    const signature = createSign('RSA-SHA256').update(unsigned).sign(keys.privateKey).toString('base64url')
    json({ access_token: 'e2e', token_type: 'Bearer', id_token: unsigned + '.' + signature })
  })
})

test.beforeAll(async () => {
  await new Promise<void>((resolve) => idp.listen(0, '127.0.0.1', resolve))
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`
  server = spawn('node', ['e2e/journey-server.mjs', process.env.E2E_LEDGER_BIN ?? '../bin/ledger'], {
    env: {
      ...process.env, JOURNEY_LEDGER_PORT: String(port), JOURNEY_BANK_PORT: String(port + 1), JOURNEY_SCENARIO: 'commitments', JOURNEY_SECOND_USER: OTHER,
      LEDGER_AUTH_OIDC_ENABLED: 'true', LEDGER_AUTH_OIDC_ISSUER: issuer, LEDGER_AUTH_OIDC_CLIENT_ID: CLIENT,
      LEDGER_AUTH_OIDC_CLIENT_SECRET: 'e2e-only-not-a-secret', LEDGER_AUTH_OIDC_REDIRECT_URL: url + '/api/v1/auth/oidc/callback',
    },
    stdio: 'inherit',
  })
  await expect.poll(async () => (await fetch(url).catch(() => null))?.status, { timeout: 30_000 }).toBe(200)
})
test.afterAll(() => {
  server.kill('SIGTERM')
  idp.close()
})

// Another tab: whoever it holds signs out and `name` signs in, with the cookie set and the answer still to reach that tab's
// app, so nothing has told the other tabs yet. `release` lets the answer through.
async function signInUnheard(context: BrowserContext, name: string) {
  const second = await context.newPage()
  await second.goto(url + '/')
  await second.getByRole('button', { name: /account/i }).first().click()
  await second.getByRole('button', { name: 'Sign out' }).click()
  await expect(second.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let cookieSet = () => {}
  const signedInThere = new Promise<void>((resolve) => (cookieSet = resolve))
  await second.route('**/api/v1/auth/sign-in', async (route) => {
    const response = await route.fetch()
    cookieSet()
    await held
    await route.fulfill({ response })
  })
  await second.getByLabel('Username').fill(name)
  await second.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await second.getByRole('button', { name: 'Sign in', exact: true }).click()
  await signedInThere
  return { second, release }
}

async function signIn(page: Page, name: string) {
  await page.getByLabel('Username').fill(name)
  await page.getByLabel('Password').fill(JOURNEY_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  // The account menu, not the button gone: its name changes while the request is out.
  await expect(page.getByRole('button', { name: 'Account menu' }).first()).toBeVisible()
}

test('the first person’s page is replaced, and its waiting save is never sent', async ({ context, page }) => {
  await page.goto(url + '/organisation?kind=label')
  await signIn(page, JOURNEY_USER)
  await page.getByRole('button', { name: 'Add label' }).first().click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Name').fill(TYPED)
  // The first tab's browser reports no network while the server answers (ADR-0116): its save waits.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    window.dispatchEvent(new Event('offline'))
  })
  await form.getByRole('button', { name: 'Add label' }).click()
  await expect(form.getByRole('button', { name: 'Saving…' })).toBeVisible()

  const prompts: string[] = []
  page.on('dialog', (d) => {
    prompts.push(d.type())
    void d.accept()
  })
  const second = await context.newPage()
  await second.goto(url + '/')
  await second.getByRole('button', { name: /account/i }).first().click()
  await second.getByRole('button', { name: 'Sign out' }).click()
  await expect(second.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  // Signing out tells the first tab nothing: it still holds what was typed.
  await expect(form.getByLabel('Name')).toHaveValue(TYPED)

  // Every request of the first tab from here on, until it has loaded a new page.
  const fromFirstPage: string[] = []
  let replaced = false
  page.on('framenavigated', (f) => f === page.mainFrame() && (replaced = true))
  page.on('request', (r) => !replaced && !r.isNavigationRequest() && r.url().includes('/api/') && fromFirstPage.push(r.method() + ' ' + new URL(r.url()).pathname))
  // The second tab held the first person too: what it shows now is a new page at Home.
  await signIn(second, OTHER)

  await expect(page).toHaveURL(url + '/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.locator('body')).not.toContainText(TYPED)
  expect(fromFirstPage).toEqual([])
  expect(prompts).toEqual([])
  const made = await second.evaluate(async () => JSON.stringify(await (await fetch('/api/v1/labels')).json()))
  expect(made).not.toContain(TYPED)
})

test('a tab waiting at sign-in does not open the first person’s address for the second', async ({ context, page }) => {
  await page.goto(url + '/transactions?q=private+therapy')
  await signIn(page, JOURNEY_USER)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  const second = await context.newPage()
  await second.goto(url + '/')
  await second.getByRole('button', { name: /account/i }).first().click()
  await second.getByRole('button', { name: 'Sign out' }).click()
  await expect(second.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await page.reload()
  await expect(page).toHaveURL(/\/sign-in\?redirect=.*therapy/)
  await signIn(second, OTHER)

  const asked: string[] = []
  page.on('request', (r) => r.url().includes('therapy') && !r.url().includes('/sign-in') && asked.push(r.url()))
  await page.reload()
  await expect(page).toHaveURL(url + '/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  expect(asked).toEqual([])
})

const SEARCH = '/transactions?q=private+therapy'
const WAY_BACK = /\/sign-in\?redirect=.*therapy/

const linked = new Set<string>()

/** Links `name`'s account to the provider's identity of the same name, once, in a browser of its own. */
async function link(context: BrowserContext, name: string) {
  if (linked.has(name)) return
  const own = await context.browser()!.newContext()
  const page = await own.newPage()
  await page.goto(url + '/')
  await signIn(page, name)
  subject = name
  const at = await page.evaluate(async () => {
    const { csrf_token } = await (await fetch('/api/v1/auth/session')).json()
    const res = await fetch('/api/v1/auth/oidc/link', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token }, body: JSON.stringify({ return_to: '/account/security' }),
    })
    return (await res.json()).authorization_url as string
  })
  await page.goto(at)
  await expect(page).toHaveURL(/\/account\/security/)
  await own.close()
  linked.add(name)
}

async function signInWithProvider(page: Page, name: string) {
  subject = name
  await page.getByRole('button', { name: /^Sign in with/ }).click()
  await expect(page.getByRole('button', { name: 'Account menu' }).first()).toBeVisible()
}

/** The first person has used this browser and signed out; a link of theirs is then opened in a new tab. */
async function linkOpenedSignedOut(context: BrowserContext, page: Page) {
  await page.goto(url + '/')
  await signIn(page, JOURNEY_USER)
  await page.getByRole('button', { name: /account/i }).first().click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  const tab = await context.newPage()
  await tab.goto(url + SEARCH)
  await expect(tab).toHaveURL(WAY_BACK)
  return tab
}

/** Every request from here on that carries what the first person searched for, the sign-in address itself apart. */
function searches(page: Page) {
  const asked: string[] = []
  page.on('request', (r) => r.url().includes('therapy') && !r.url().includes('/sign-in') && !r.url().includes('/oidc/authorize') && asked.push(r.url()))
  return asked
}

for (const [how, sign] of [['a password', signIn], ['single sign-on', signInWithProvider]] as const) {
  test(`a link opened while signed out does not open for another who signs in with ${how}`, async ({ context, page }) => {
    if (sign === signInWithProvider) await link(context, OTHER)
    const tab = await linkOpenedSignedOut(context, page)
    await sign(tab, OTHER)
    await expect(tab).toHaveURL(url + '/')
    await expect(tab.getByRole('heading', { level: 1 })).toBeVisible()
    expect(tab.url()).not.toContain('therapy')
  })

  test(`a link opened while signed out opens for the same person who signs in with ${how}`, async ({ context, page }) => {
    if (sign === signInWithProvider) await link(context, JOURNEY_USER)
    const tab = await linkOpenedSignedOut(context, page)
    await sign(tab, JOURNEY_USER)
    await expect(tab).toHaveURL(url + SEARCH)
    await expect(tab.getByRole('heading', { level: 1 })).toBeVisible()
  })
}

test('Back after another signed in with single sign-on does not open the first person’s address', async ({ context, page }) => {
  await link(context, OTHER)
  const tab = await linkOpenedSignedOut(context, page)
  await signInWithProvider(tab, OTHER)
  await expect(tab).toHaveURL(url + '/')
  const asked = searches(tab)
  await tab.goBack()
  await expect(tab).toHaveURL(url + '/')
  await expect(tab.getByRole('heading', { level: 1 })).toBeVisible()
  expect(asked).toEqual([])
})

test('Back to the first person’s sign-in page after another signed out, single sign-on again opens Home', async ({ context, page }) => {
  await link(context, OTHER)
  const tab = await linkOpenedSignedOut(context, page)
  await signInWithProvider(tab, OTHER)
  await expect(tab).toHaveURL(url + '/')
  await tab.getByRole('button', { name: /account/i }).first().click()
  await tab.getByRole('button', { name: 'Sign out' }).click()
  await expect(tab.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await expect(async () => {
    await tab.goBack()
    await expect(tab).toHaveURL(WAY_BACK, { timeout: 1000 })
  }).toPass()
  // Requests for data only: the provider's redirect still loads the old address as a page before Home replaces it.
  const asked: string[] = []
  tab.on('request', (r) => r.url().includes('therapy') && r.url().includes('/api/') && !r.url().includes('/oidc/authorize') && asked.push(r.url()))
  await signInWithProvider(tab, OTHER)
  await expect(tab).toHaveURL(url + '/')
  await expect(tab.getByRole('heading', { level: 1 })).toBeVisible()
  expect(asked).toEqual([])
})

test('a tab that was not running while another used the browser does not open its address for them', async ({ context, page }) => {
  await page.goto(url + SEARCH)
  await signIn(page, JOURNEY_USER)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  // Gone from the address, as a discarded tab is: nothing of it hears what follows.
  await page.goto('about:blank')
  const second = await context.newPage()
  await second.goto(url + '/')
  const signOut = async () => {
    await second.getByRole('button', { name: /account/i }).first().click()
    await second.getByRole('button', { name: 'Sign out' }).click()
    await expect(second.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  }
  await signOut()
  await signIn(second, OTHER)
  await signOut()
  await page.goto(url + SEARCH)
  await expect(page).toHaveURL(WAY_BACK)
  const asked = searches(page)
  await signIn(page, OTHER)
  await expect(page).toHaveURL(url + '/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  expect(asked).toEqual([])
})

// The gap before the first tab hears of it: the second person's cookie is set, the second tab's app has not had the answer.
for (const gap of ['read', 'write'] as const) {
  test(`a ${gap} made before the tab hears of another sign-in is refused`, async ({ context, page }) => {
    const theirs = 'token of the second person ' + gap
    const own = await context.browser()!.newContext()
    const prepare = await own.newPage()
    await prepare.goto(url + '/')
    await signIn(prepare, OTHER)
    const made = await prepare.evaluate(async (name) => {
      const { csrf_token } = await (await fetch('/api/v1/auth/session')).json()
      const res = await fetch('/api/v1/auth/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token }, body: JSON.stringify({ name, grants: ['commitments:read'] }) })
      return res.status
    }, theirs)
    expect(made).toBe(201)
    await own.close()

    const shown: string[] = []
    await page.exposeFunction('sawTheirs', () => shown.push(theirs))
    await page.addInitScript((text) => {
      new MutationObserver(() => document.body?.textContent?.includes(text) && void (window as unknown as { sawTheirs(): void }).sawTheirs())
        .observe(document, { subtree: true, childList: true, characterData: true })
    }, theirs)
    await page.goto(url + (gap === 'write' ? '/organisation?kind=label' : '/'))
    await signIn(page, JOURNEY_USER)
    const form = page.getByRole('dialog')
    if (gap === 'write') {
      await page.getByRole('button', { name: 'Add label' }).first().click()
      await form.getByLabel('Name').fill(TYPED)
    } else {
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    }

    const { second, release } = await signInUnheard(context, OTHER)

    const refused: string[] = []
    page.on('response', (r) => r.status() === 409 && refused.push(new URL(r.url()).pathname))
    if (gap === 'write') {
      await form.getByRole('button', { name: 'Add label' }).click()
    } else {
      await page.getByRole('button', { name: 'Account menu' }).first().click()
      await page.getByRole('link', { name: 'Your API tokens' }).click()
    }
    // Either the server refuses, or what is theirs shows. The body of a refusal is gone with the page it was for.
    await expect.poll(() => refused.length + shown.length).toBeGreaterThan(0)
    expect(shown).toEqual([])
    expect(refused).toContain(gap === 'write' ? '/api/v1/labels' : '/api/v1/auth/tokens')
    await expect(page).toHaveURL(url + '/')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    expect(shown).toEqual([])
    release()
    await expect(second.getByRole('button', { name: 'Account menu' }).first()).toBeVisible()
    if (gap === 'write') {
      const labels = await second.evaluate(async () => JSON.stringify(await (await fetch('/api/v1/labels')).json()))
      expect(labels).not.toContain(TYPED)
    }
  })
}

// Refused storage: nothing will ever tell the first tab, so the refusal is all that replaces its page.
for (const storage of ['kept', 'refused']) {
  test(`sign-out before the tab hears of another sign-in replaces the page and signs nobody out, storage ${storage}`, async ({ context, page }) => {
    if (storage === 'refused')
      await page.addInitScript(() => {
        const refuse = () => {
          throw new DOMException('refused', 'SecurityError')
        }
        Object.assign(Storage.prototype, { getItem: refuse, setItem: refuse, removeItem: refuse })
      })
    await page.goto(url + SEARCH)
    await signIn(page, JOURNEY_USER)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const { second, release } = await signInUnheard(context, OTHER)

    await page.getByRole('button', { name: 'Account menu' }).first().click()
    const answer = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/auth/sign-out')
    await page.getByRole('button', { name: 'Sign out' }).click()
    expect((await answer).status()).toBe(409)
    await expect(page).toHaveURL(url + '/')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    release()
    await expect(second.getByRole('button', { name: 'Account menu' }).first()).toBeVisible()
    expect(await second.evaluate(async () => (await fetch('/api/v1/auth/session')).status)).toBe(200)
  })
}

for (const [who, name, ends] of [['another', OTHER, url + '/'], ['the same person', JOURNEY_USER, url + SEARCH]] as const) {
  test(`Back from Home, after ${who} signed in from a second tab, ends where it should`, async ({ context, page }) => {
    await page.goto(url + SEARCH)
    await signIn(page, JOURNEY_USER)
    const second = await context.newPage()
    await second.goto(url + '/')
    await second.getByRole('button', { name: /account/i }).first().click()
    await second.getByRole('button', { name: 'Sign out' }).click()
    await expect(second.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await page.reload()
    await expect(page).toHaveURL(WAY_BACK)
    await signIn(second, name)
    // The waiting tab is taken to Home by the address bar, then Back.
    await page.goto(url + '/')
    await expect(page.getByRole('button', { name: 'Account menu' }).first()).toBeVisible()
    const asked = searches(page)
    await page.goBack()
    await expect(page).toHaveURL(ends)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    if (name === OTHER) expect(asked).toEqual([])
  })
}

test('the same person signs in again in another tab, and the first tab saves on the first press', async ({ context, page }) => {
  await page.goto(url + '/organisation?kind=label')
  await signIn(page, JOURNEY_USER)
  await page.getByRole('button', { name: 'Add label' }).first().click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Name').fill('Saved after signing in again')

  const second = await context.newPage()
  await second.goto(url + '/')
  await second.getByRole('button', { name: /account/i }).first().click()
  await second.getByRole('button', { name: 'Sign out' }).click()
  await expect(second.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await signIn(second, JOURNEY_USER)

  const writes: number[] = []
  page.on('response', (r) => r.request().method() === 'POST' && r.url().endsWith('/api/v1/labels') && writes.push(r.status()))
  await form.getByRole('button', { name: 'Add label' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('Saved after signing in again').first()).toBeVisible()
  await expect(page.locator('body')).not.toContainText('CSRF')
  // Refused for the earlier token, then taken.
  expect(writes).toEqual([403, 201])
})
