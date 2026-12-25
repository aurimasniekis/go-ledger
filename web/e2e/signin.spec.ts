import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import type { Page, Route } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectNoSideways } from './reflow'

// Sign-in and "Page not found". First the journeys against the real binary with real accounts: password, two-factor,
// recovery code, wrong and limited, the way back, unknown addresses. Then every state of the design's inventory, with the
// API's answers stubbed in the browser, checked with axe in both themes and at 320 px with the text at 200 %.
// SIGNIN_PAGE_SHOTS_DIR, when set, receives screenshots of each state for reviewers.
// A port of its own (management on +10): keep clear of those in the other specs.
const port = 18145
const base = 'http://127.0.0.1:' + port
const bin = process.env.E2E_LEDGER_BIN ?? '../bin/ledger'
// Fixed test values for a throwaway database: no real account, no secret.
const PASSWORD = 'e2e-only-not-a-secret'
// One server for the file, so its tests run in one worker.
test.describe.configure({ mode: 'default' })
let server: ChildProcess
const totpKey: Record<string, string> = {}
const recovery: Record<string, string[]> = {}

/** The code of an authenticator holding this base32 key (RFC 6238: SHA-1, 30 s, 6 digits), `ahead` steps from now. */
function totp(key: string, ahead = 0): string {
  let bits = ''
  for (const c of key.replace(/[\s=]/g, '').toUpperCase()) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')
  const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)))
  const step = Buffer.alloc(8)
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + ahead))
  const h = createHmac('sha1', secret).update(step).digest()
  return String((h.readUInt32BE(h[h.length - 1]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

async function api(username: string) {
  const start = await fetch(base + '/api/v1/auth/sign-in', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: PASSWORD }) })
  const cookie = start.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const { csrf_token } = (await start.json()) as { csrf_token: string }
  return async (path: string, body?: unknown) => {
    const r = await fetch(base + '/api/v1' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf_token }, body: body ? JSON.stringify(body) : undefined })
    if (!r.ok) throw new Error(path + ': ' + r.status + ' ' + (await r.text()))
    return r.json() as Promise<Record<string, unknown>>
  }
}

test.beforeAll(async () => {
  const env = {
    ...process.env,
    LEDGER_HTTP_LISTEN: '127.0.0.1:' + port,
    LEDGER_HTTP_MANAGEMENT_LISTEN: '127.0.0.1:' + (port + 10),
    LEDGER_BANKING_REFRESH_ENABLED: 'false',
    LEDGER_RATES_ENABLED: 'false',
    LEDGER_KEK_VALUE: 'e2e-only-not-a-secret-0123456789abcdef',
    LEDGER_DATABASE_PATH: join(mkdtempSync(join(tmpdir(), 'ledger-e2e-signin-')), 'ledger.db'),
    LEDGER_LOG_LEVEL: 'warn',
  }
  for (const username of ['alice', 'limited', 'totp', 'recovery']) {
    const made = spawnSync(bin, ['auth', 'set-password', '--create', 'administrator', username], { env, input: PASSWORD + '\n', encoding: 'utf8' })
    expect(made.status, made.stderr).toBe(0)
  }
  server = spawn(bin, ['serve'], { env, stdio: 'inherit' })
  await expect.poll(async () => (await fetch(base).catch(() => null))?.status, { timeout: 30_000 }).toBe(200)
  for (const username of ['totp', 'recovery']) {
    const me = await api(username)
    totpKey[username] = (await me('/auth/two-factor/totp')).secret as string
    // The code of the step before, so the sign-in can use the current one: a code works once.
    recovery[username] = (await me('/auth/two-factor/totp/confirm', { code: totp(totpKey[username]!, -1) })).recovery_codes as string[]
  }
})
test.afterAll(() => void server?.kill('SIGTERM'))

async function signIn(page: Page, username = 'alice', password = PASSWORD) {
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Password').fill(password)
  await page.keyboard.press('Enter')
}
const signedIn = (page: Page) => expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible()

test.describe('against the real server', () => {
  test('password: in by keyboard, to the page asked for; signing out says so', async ({ page }) => {
    await page.goto(base + '/commitments?show=all')
    await expect(page.getByLabel('Username')).toBeFocused()
    await page.keyboard.type('alice')
    await page.keyboard.press('Tab')
    await page.keyboard.type(PASSWORD)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(base + '/commitments?show=all')
    await page.getByRole('button', { name: 'Account menu' }).click()
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByText('You signed out.')).toBeVisible()
    await expect(page.getByLabel('Username')).toBeFocused()
  })

  test('signing out while the browser reports no network: said as not confirmed until Ledger answers', async ({ page, context }) => {
    await page.goto(base + '/account/sessions')
    await signIn(page)
    await signedIn(page)
    await context.setOffline(true) // no request gets through
    await page.getByRole('button', { name: 'Account menu' }).click()
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page.getByText('Not confirmed: there is no connection to the server. It is not known whether you were signed out: reload the page to check.')).toBeVisible()
    await expect(page.getByText('You signed out.')).toHaveCount(0)
    await context.setOffline(false)
    // The report alone, with Ledger reachable as on the same machine.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
      dispatchEvent(new Event('offline'))
    })
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page.getByText('You signed out.')).toBeVisible()
    expect((await page.request.get(base + '/api/v1/auth/session')).status()).toBe(401)
  })

  test('two-factor: a wrong code, then the right one, and on to the page asked for', async ({ page }) => {
    await page.goto(base + '/account/sessions')
    await signIn(page, 'totp')
    await expect(page.getByRole('heading', { level: 1, name: 'Enter your code' })).toBeVisible()
    await expect(page.getByText(/Finish within five minutes, by \d\d:\d\d UTC\./)).toBeVisible()
    const code = page.getByLabel('Authenticator code')
    await expect(code).toBeFocused()
    const right = totp(totpKey.totp!)
    await page.keyboard.type(right === '000000' ? '111111' : '000000')
    await page.keyboard.press('Enter')
    await expect(code).toHaveAccessibleDescription(/That code is not valid\./)
    await expect(code).toBeFocused()
    await page.keyboard.type(totp(totpKey.totp!)) // replaces the refused digits
    await expect(code).toHaveValue(/^\d{6}$/)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(base + '/account/sessions')
    await signedIn(page)
  })

  test('recovery code: typed in small letters, works once', async ({ page }) => {
    await page.goto(base + '/')
    const once = recovery.recovery![0]!.toLowerCase()
    await signIn(page, 'recovery')
    await page.getByRole('button', { name: 'Use a recovery code' }).click()
    await expect(page.getByLabel('Recovery code')).toBeFocused()
    await page.keyboard.type(once)
    await page.keyboard.press('Enter')
    await signedIn(page)
    await page.context().clearCookies()
    await page.goto(base + '/sign-in')
    await signIn(page, 'recovery')
    await page.getByRole('button', { name: 'Use a recovery code' }).click()
    await page.keyboard.type(once)
    await page.keyboard.press('Enter')
    await expect(page.getByLabel('Recovery code')).toHaveAccessibleDescription(/That recovery code is not valid\./)
  })

  test('wrong, for a known and an unknown name alike, then limited', async ({ page }) => {
    await page.goto(base + '/sign-in')
    const main = page.getByRole('main')
    await signIn(page, 'nobody-here', 'not-the-password')
    await expect(page.getByRole('alert')).toHaveText('The username or password is incorrect.')
    await expect(page.getByLabel('Password')).toBeFocused()
    const unknown = await main.innerText()
    await signIn(page, 'limited', 'not-the-password')
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveText('The username or password is incorrect.')
    expect(await main.innerText()).toBe(unknown)
    await expect(async () => {
      await page.keyboard.press('Enter')
      await expect(page.getByRole('alert')).toHaveText(/^Too many attempts\. Try again in \d+\s(minutes?|seconds?)\.$/, { timeout: 500 })
    }).toPass()
    await expect(page.getByRole('alert')).toBeFocused()
  })

  test('an unknown address: signed out it asks for the sign-in like a known one, signed in it is not found', async ({ page }) => {
    const seen: string[] = []
    for (const path of ['/transactions', '/no/such/page', '/sign-in-foo']) {
      await page.goto(base + path)
      await expect(page.getByLabel('Username')).toBeFocused()
      seen.push((await page.title()) + ' ' + (await page.locator('body').innerText()))
      expect(new URL(page.url()).searchParams.get('redirect')).toBe(path)
    }
    expect(new Set(seen).size).toBe(1)
    await signIn(page)
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
    await expect(page).toHaveURL(base + '/sign-in-foo')
    await expect(page).toHaveTitle('Page not found - Ledger')
    await expect(page.getByRole('button', { name: 'Go back' })).toHaveCount(0)
    await page.getByRole('link', { name: 'Go to Home' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  })

  test('the way back never leaves Ledger', async ({ page }) => {
    const elsewhere: string[] = []
    page.on('request', (r) => !r.url().startsWith(base) && !r.url().startsWith('data:') && elsewhere.push(r.url()))
    await page.goto(base + '/sign-in?redirect=' + encodeURIComponent('//evil.example/x'))
    await signIn(page)
    await signedIn(page)
    await expect(page).toHaveURL(base + '/')
    // Signed in already: the page follows its redirect at once.
    for (const bad of ['//evil.example', '/\\evil.example', '/\t/evil.example', 'https://evil.example/', 'javascript:alert(1)', '/.//evil.example', '/%2Fevil.example', '/%2F%2Fevil.example', '/%5Cevil.example', '/%252F%252Fevil.example']) {
      for (const name of ['redirect', 'return_to']) {
        await page.goto(base + '/sign-in?' + name + '=' + encodeURIComponent(bad))
        await signedIn(page)
        await expect(page, name + ' ' + bad).toHaveURL(base + '/')
      }
    }
    expect(elsewhere).toEqual([])
  })
})

// ---- every state ----

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => (r: Route) => r.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
const error = (status: number, code: string, headers = {}) => json(status, { code, message: 'the server says ' + code, request_id: 'e2e' }, headers)
const never = () => new Promise<void>(() => {})
const down = (r: Route) => r.abort()
type Answer = (r: Route) => unknown
interface State {
  path?: string
  methods?: Answer
  session?: Answer
  signIn?: Answer
  second?: Answer
  act?: (p: Page) => Promise<unknown>
  /** What shows that the state is reached. */
  see: string | RegExp
}
const provider = (name = 'Example ID') => ({ enabled: true, name, authorize_url: '/api/v1/auth/oidc/authorize' })
const off = { enabled: false, name: null, authorize_url: null }
const sso = json(200, { password: { enabled: true }, oidc: provider() })
const ssoOnly = json(200, { password: { enabled: false }, oidc: provider() })
const step2 = json(202, { second_factor_required: true, challenge: 'e2e', expires_at: '2026-12-21T18:15:00Z', methods: ['totp', 'recovery_code'] })
const limited = error(429, 'rate_limited', { 'Retry-After': '895' })
const wrongCode = error(401, 'invalid_second_factor')
const go = (p: Page) => signIn(p, 'alice', 'demo-password')
const type = (text: string) => async (p: Page) => {
  await go(p)
  await expect(p.getByLabel('Authenticator code')).toBeFocused()
  if (text) await p.keyboard.type(text)
  await p.keyboard.press('Enter')
}
const toRecovery = async (p: Page) => {
  await go(p)
  await p.getByRole('button', { name: 'Use a recovery code' }).click()
}
const STATES: Record<string, State> = {
  password: { see: 'Username' },
  'password-empty': { act: (p) => p.getByRole('button', { name: 'Sign in' }).click(), see: 'Enter your password.' },
  'password-pending': { signIn: never, act: go, see: 'Signing in…' },
  'password-wrong': { signIn: error(401, 'invalid_credentials'), act: go, see: 'The username or password is incorrect.' },
  'password-limited': { signIn: limited, act: go, see: /Try again in 15\sminutes\./ },
  unreachable: { signIn: down, act: go, see: /Cannot reach Ledger/ },
  'server-error': { signIn: error(500, 'internal'), act: go, see: 'Something went wrong on this Ledger. Try again.' },
  offline: { act: (p) => p.context().setOffline(true), see: /Your device is offline/ },
  'methods-loading': { methods: never, see: 'Loading the ways to sign in…' },
  code: { signIn: step2, act: go, see: 'Enter your code' },
  'code-empty': { signIn: step2, act: type(''), see: 'Enter the 6-digit code.' },
  'code-pending': { signIn: step2, second: never, act: type('123456'), see: 'Verifying…' },
  'code-wrong': { signIn: step2, second: wrongCode, act: type('123456'), see: /That code is not valid/ },
  'code-limited': { signIn: step2, second: limited, act: type('123456'), see: /Try again in 15\sminutes\./ },
  recovery: { signIn: step2, act: toRecovery, see: 'Enter a recovery code' },
  'recovery-wrong': {
    signIn: step2,
    second: wrongCode,
    act: async (p) => {
      await toRecovery(p)
      await p.keyboard.type('7K3M-Q9TX-2B6H-RW4D')
      await p.keyboard.press('Enter')
    },
    see: 'That recovery code is not valid.',
  },
  restart: { signIn: step2, second: error(401, 'unauthenticated'), act: type('123456'), see: /ran out of time or of tries/ },
  sso: { methods: sso, see: 'Sign in with Example ID' },
  // An address on the page itself, so the browser does not wait for a page that never comes.
  'sso-opening': { methods: json(200, { password: { enabled: true }, oidc: { ...provider(), authorize_url: '#' } }), act: (p) => p.getByRole('button', { name: /Example ID/ }).click(), see: 'Opening Example ID…' },
  'sso-failed': { path: '/sign-in?oidc_error=provider_unavailable', methods: sso, see: /could not be reached/ },
  'sso-notlinked': { path: '/sign-in?oidc_error=not_linked', methods: sso, see: /No Ledger account is linked/ },
  'sso-only': { methods: ssoOnly, see: 'You continue at Example ID and come back here.' },
  'sso-only-failed': { path: '/sign-in?oidc_error=access_denied', methods: ssoOnly, see: /did not allow/ },
  'sso-longname': { methods: json(200, { password: { enabled: true }, oidc: provider('Example Family Identity and Single Sign-On Service') }), see: /Example Family Identity/ },
  'no-method': { methods: json(200, { password: { enabled: false }, oidc: off }), see: /No sign-in method is available/ },
  'session-ended': { path: '/sign-in?notice=session_ended&redirect=%2Ftransactions', see: /Your session ended/ },
  'bank-incomplete': { path: '/sign-in?notice=bank_incomplete&redirect=%2Fconnections', methods: sso, see: /bank connection was not completed/ },
  'signed-out': { path: '/sign-in?notice=signed_out', see: 'You signed out.' },
  'recovery-link': { path: '/api/v1/auth/recovery-sign-in?token=e2e', see: 'Recovery sign-in' },
  'recovery-link-failed': { path: '/sign-in?recovery_error=invalid_or_expired', see: /That recovery link is invalid/ },
  checking: { path: '/transactions', session: never, see: 'Checking your session…' },
  'check-failed': { path: '/transactions', session: down, see: 'Could not check your session' },
  'not-found-signed-out': { path: '/no-such-page', see: 'Username' },
  'not-found': { path: '/no-such-page', act: (p) => signIn(p), see: 'This address does not match any page in Ledger' },
  'not-found-back': {
    path: '/account/tokens',
    act: async (p) => {
      await signIn(p)
      await expect(p.getByRole('heading', { level: 1, name: 'Your API tokens' })).toBeVisible()
      // As following a stale link inside the app does.
      await p.evaluate(() => {
        history.pushState({ __TSR_index: 1 }, '', '/no-such-page')
        dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
      })
    },
    see: 'Go back',
  },
}

async function audit(page: Page, label: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    // A line shown for a moment, before it is known which page follows: it is no page of its own to give a heading.
    .disableRules(label.startsWith('checking') ? ['page-has-heading-one'] : [])
    .analyze()
  expect.soft(violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).join(' | ')), label + ': axe violations').toEqual([])
}
async function shot(page: Page, name: string) {
  const dir = process.env.SIGNIN_PAGE_SHOTS_DIR
  if (dir) await page.screenshot({ path: dir + '/' + name + '.png', animations: 'disabled' })
}

for (const [name, s] of Object.entries(STATES)) {
  test('state ' + name, async ({ page }) => {
    test.setTimeout(60_000)
    await page.emulateMedia({ colorScheme: 'light' })
    for (const [url, answer] of [['auth/methods', s.methods], ['auth/session', s.session], ['auth/sign-in', s.signIn], ['auth/sign-in/second-factor', s.second]] as [string, Answer | undefined][]) {
      if (answer) await page.route('**/api/v1/' + url, (r) => void answer(r))
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(base + (s.path ?? '/sign-in'))
    if (s.act) {
      await expect(page.getByRole('button', { name: /^(Sign in|Verify)/ }).first()).toBeVisible()
      await s.act(page)
    }
    await expect(page.getByText(s.see).first()).toBeAttached()
    await page.evaluate(() => document.fonts.ready)
    for (const [width, height, text] of [[1440, 900, 100], [390, 844, 100], [320, 640, 200]] as const) {
      await page.setViewportSize({ width, height })
      await page.evaluate((t) => (document.documentElement.style.fontSize = t + '%'), text)
      await expect(page.locator('html')).toHaveCSS('font-size', text === 200 ? '32px' : '16px')
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await page.evaluate(() => window.scrollTo(0, 0))
        await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === 1)// A cancelled one is over too: the button that says "Opening" comes back after 10 s, in the middle of its transition.
        .map((a) => a.finished.catch(() => {})))) // the theme's colour transitions
        if (width === 390) await audit(page, name + ', ' + colorScheme)
        if (text === 200) await expectNoSideways(page, name)
        await shot(page, name + '-' + width + (text === 200 ? '-200' : '') + '-' + colorScheme)
      }
    }
  })
}

// With large text on a small screen the refused field is already focused, so the focus scrolls nothing into view.
for (const [name, label, second, text, message] of [
  ['an empty code', 'Authenticator code', wrongCode, '', 'Enter the 6-digit code.'],
  ['a wrong code', 'Authenticator code', wrongCode, '123456', 'That code is not valid. Check it, or wait for the next one.'],
  ['a wrong recovery code', 'Recovery code', wrongCode, '7K3M-Q9TX-2B6H-RW4D', 'That recovery code is not valid.'],
] as const) {
  test('320 px with 200 % text: after ' + name + ' the field and its reason are on the screen', async ({ page }) => {
    await page.route('**/api/v1/auth/sign-in', (r) => void step2(r))
    await page.route('**/api/v1/auth/sign-in/second-factor', (r) => void second(r))
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(base + '/sign-in')
    await expect(page.getByLabel('Username')).toBeVisible()
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
    await signIn(page, 'alice', 'demo-password')
    if (label === 'Recovery code') await page.getByRole('button', { name: 'Use a recovery code' }).click()
    const field = page.getByLabel(label)
    await expect(field).toBeFocused()
    if (text) await page.keyboard.type(text)
    await page.keyboard.press('Enter')
    // Not 1: a box on a part of a pixel reports just under it.
    await expect(page.getByText(message)).toBeInViewport({ ratio: 0.99 })
    await expect(field).toBeInViewport({ ratio: 0.99 })
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await shot(page, 'refused-' + name.replaceAll(' ', '-') + '-320-200-' + colorScheme)
    }
  })
}
