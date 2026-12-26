import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory } from '@tanstack/react-router'
import { App } from '@/App'
import { setCsrfToken } from '@/lib/api'
import { resetSessionEnd } from '@/lib/session-end'
import { commitment } from '@/features/commitments/fixtures'
import { plan } from '@/features/deferrals/fixtures'
import { alias, merchant } from '@/features/merchants/fixtures'
import { assignments, def } from '@/features/organisation/fixtures'
import { item, summary } from '@/features/month/fixtures'
import { makeQueryClient } from '@/lib/query'
import type { CurrentSession } from '@/lib/types'
import { ALL_GRANTS, fail, installApi, ok, session, signedIn, token, type Handler, type Req } from '@/test/fake-api'

const gone = () => fail(401, 'unauthenticated', 'invalid credentials')

afterEach(() => {
  vi.unstubAllGlobals()
  resetSessionEnd()
  setCsrfToken(null)
})

const CODES = ['AAAA-BBBB-CCCC-DDDD', 'EEEE-FFFF-GGGG-HHHH']
const twoFactor = (over: Record<string, unknown> = {}) => ok({ enabled: false, method: null, enabled_at: null, recovery_codes_remaining: 0, required: false, pending_enrollment_until: null, ...over })
const enrolment = {
  'GET /api/v1/auth/two-factor': twoFactor(),
  'POST /api/v1/auth/two-factor/totp': ok({ secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/x', expires_at: '2026-11-21T10:10:00Z' }, 201),
}

/** A server whose session can be ended under the page: every route but the sign-in ones then answers 401. */
function server(routes: Record<string, Handler>) {
  const state = { live: true, as: session() }
  const all = { ...signedIn(), ...routes }
  const guarded = Object.fromEntries(
    Object.entries(all).map(([k, h]) => [k, ((req) => (state.live ? (typeof h === 'function' ? h(req) : h) : gone())) as Handler]),
  )
  const calls = installApi({
    ...guarded,
    'GET /api/v1/auth/methods': ok({ password: { enabled: true }, oidc: { enabled: false } }),
    'POST /api/v1/auth/sign-in': () => {
      state.live = true
      return ok(state.as)
    },
  })
  return { calls, end: () => void (state.live = false), signInAs: (s: CurrentSession) => void (state.as = s) }
}

function open(path: string) {
  const client = makeQueryClient()
  const history = createMemoryHistory({ initialEntries: [path] })
  render(<App history={history} client={client} />)
  return { client, history, user: userEvent.setup() }
}

const signInPage = () => screen.findByRole('heading', { level: 1, name: 'Sign in' })
const notice = () => document.querySelector<HTMLElement>('[data-session-ended]')
const held = async () => {
  await waitFor(() => expect(notice()).not.toBeNull())
  return notice()!
}
const settle = () => new Promise((r) => setTimeout(r, 200))
const tokens = { 'GET /api/v1/auth/tokens': ok({ items: [token()], next_cursor: null }) }
const banking = {
  'GET /api/v1/settings': ok({ next_cursor: null, items: [] }),
  'GET /api/v1/settings/banking': ok({
    version: 1,
    updated_at: null,
    sources: {},
    pinned: [],
    apply_state: { state: 'applied' },
    consent_ttl: '720h',
    stale_after: '24h',
    'refresh.enabled': true,
    'refresh.interval': '6h',
    'refresh.request_cooldown': '5m',
    'refresh.max_backoff': '1h',
    redirect_url: 'https://ledger.example/connections/callback',
    'enable_banking.base_url': 'https://api.example/',
  }),
}

async function signBackIn(user: ReturnType<typeof userEvent.setup>, name = 'alice') {
  await user.type(await screen.findByLabelText('Username'), name)
  await user.type(screen.getByLabelText('Password'), 'a long password')
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
}

describe('a session that ends under an open page, with nothing typed', () => {
  it('goes from a read page to sign-in, says so, drops what was loaded and returns there after', async () => {
    const api = server(tokens)
    const { client, history, user } = open('/account/tokens')
    await screen.findByRole('table', { name: 'Your API tokens' })
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['my-tokens'] }))
    expect(await signInPage()).toBeInTheDocument()
    expect(await screen.findByText(/Your session ended\. Sign in again/)).toBeInTheDocument()
    expect(new URLSearchParams(history.location.search).get('redirect')).toBe('/account/tokens')
    expect(client.getQueryData(['my-tokens'])).toBeUndefined()
    // No loop.
    await settle()
    const asked = api.calls.length
    await settle()
    expect(api.calls.length).toBe(asked)
    await signBackIn(user)
    expect(await screen.findByRole('heading', { level: 1, name: 'Your API tokens' })).toBeInTheDocument()
  })

  it('notices a session ended elsewhere by the session check alone', async () => {
    const api = server(tokens)
    const { client } = open('/account/tokens')
    await screen.findByRole('table', { name: 'Your API tokens' })
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    expect(await signInPage()).toBeInTheDocument()
  })

  it('shows nothing of the earlier person to somebody else who signs in', async () => {
    let who = 'alice'
    const other = session({ user_id: '01JD3Y4C8V9M2Q7W5R6T0XZBNB', csrf_token: 'csrf-bob' })
    const api = server({
      'GET /api/v1/auth/tokens': () => ok({ items: [token({ name: who === 'alice' ? 'alice backup' : 'bob export' })], next_cursor: null }),
      'GET /api/v1/auth/session': () => ok(who === 'alice' ? session() : other),
    })
    const { client, history, user } = open('/account/tokens')
    await screen.findByText('alice backup')
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    await signInPage()
    expect(client.getQueryCache().findAll().filter((q) => q.state.data !== undefined).map((q) => q.queryKey[0])).toEqual(['sign-in-methods'])
    who = 'bob'
    api.signInAs(other)
    await signBackIn(user, 'bob')
    // Home, not the earlier person's address (ADR-0117): the address itself can hold what they typed.
    await waitFor(() => expect(history.location.pathname).toBe('/'))
    expect(document.body.textContent).not.toContain('alice backup')
    // The earlier session's CSRF token went with it.
    expect(api.calls.find((c) => c.path === '/api/v1/auth/sign-in')!.headers['X-CSRF-Token']).toBeUndefined()
  })

  it.each([
    ['a proxy’s own words', fail(401, 'unknown', 'Unauthorized')],
    ['another code', fail(401, 'invalid_credentials', 'invalid credentials')],
  ])('keeps the page at a 401 with %s: only "unauthenticated" ends the session', async (_, reply) => {
    let odd = false
    installApi({ ...signedIn(), ...tokens, 'GET /api/v1/auth/session': () => (odd ? reply : ok(session())) })
    const { client, history } = open('/account/tokens')
    await screen.findByRole('table', { name: 'Your API tokens' })
    odd = true
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    await settle()
    expect(history.location.pathname).toBe('/account/tokens')
    expect(screen.getByRole('table', { name: 'Your API tokens' })).toBeInTheDocument()
  })

  it('still sends a first visit without a session to sign-in', async () => {
    installApi({ 'GET /api/v1/auth/session': fail(401, 'unknown', 'Unauthorized'), 'GET /api/v1/auth/methods': ok({ password: { enabled: true }, oidc: { enabled: false } }) })
    open('/account/tokens')
    expect(await signInPage()).toBeInTheDocument()
  })

  it('does not count a form that was just saved', async () => {
    let saved = '720h'
    const stored = (banking['GET /api/v1/settings/banking'] as { json: Record<string, unknown> }).json
    const api = server({
      ...banking,
      'GET /api/v1/settings/banking': () => ok({ ...stored, consent_ttl: saved, version: saved === '720h' ? 1 : 2 }),
      'PATCH /api/v1/settings/banking': () => {
        saved = '48h'
        return ok({ ...stored, consent_ttl: saved, version: 2 })
      },
    })
    const { client, user } = open('/admin/settings/banking')
    const ttl = await screen.findByLabelText('Consent lifetime')
    await user.clear(ttl)
    await user.type(ttl, '48h')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument())
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    expect(await signInPage()).toBeInTheDocument()
  })

  it('closes the More sheet, which has no place for the notice', async () => {
    const api = server(banking)
    const { client, user } = open('/admin/settings/banking')
    await user.type(await screen.findByLabelText('Consent lifetime'), '0m')
    await user.click(screen.getByRole('button', { name: /^More/ }))
    await screen.findByRole('dialog', { name: 'More' })
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    const n = await held()
    expect(screen.queryByRole('dialog', { name: 'More' })).not.toBeInTheDocument()
    await waitFor(() => expect(n).toHaveFocus())
  })
})

describe('a session that ends under typed text', () => {
  it('keeps a settings page after a refused save, read-only and silent, until the person signs in again', async () => {
    // The save itself is what the server refuses.
    const api = server({ ...banking, 'PATCH /api/v1/settings/banking': ok({}) })
    const { history, user } = open('/admin/settings/banking')
    const ttl = await screen.findByLabelText('Consent lifetime')
    await user.clear(ttl)
    await user.type(ttl, '48h')
    api.end()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const n = await held()
    expect(n).toHaveTextContent('Your session ended')
    expect(n).toHaveAttribute('role', 'alert')
    await waitFor(() => expect(n).toHaveFocus())
    expect(history.location.pathname).toBe('/admin/settings/banking')
    expect(n).toHaveTextContent('Your changes on this page were not saved. Copy what you need before you sign in again.')
    expect(n).not.toHaveTextContent('cleared')
    // The notice says why; the server's words for the refusal would read as a second problem.
    expect(screen.queryByText('invalid credentials')).not.toBeInTheDocument()
    // Nor is it left for a screen reader.
    await settle()
    expect([...document.querySelectorAll('[data-announcer]')].map((r) => r.textContent).join('')).not.toContain('invalid credentials')
    expect(ttl).toHaveValue('48h')
    expect(ttl).toHaveAttribute('data-frozen')
    expect(ttl).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    expect(within(n).getByRole('button', { name: 'Sign in again' })).toBeEnabled()
    await user.keyboard('{Escape}')
    expect(notice()).not.toBeNull()
    const asked = api.calls.length
    await settle()
    expect(api.calls.length).toBe(asked)

    await user.click(within(n).getByRole('button', { name: 'Sign in again' }))
    await signInPage()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(new URLSearchParams(history.location.search).get('redirect')).toBe('/admin/settings/banking')
    await signBackIn(user)
    expect(await screen.findByLabelText('Consent lifetime')).toHaveValue('720h')
    expect(screen.getByRole('button', { name: 'Account menu' })).toBeEnabled()
    expect(notice()).toBeNull()
  })

  it('leaves for sign-in by a link, without the leave question', async () => {
    const api = server(banking)
    const { client, history, user } = open('/admin/settings/banking')
    const ttl = await screen.findByLabelText('Consent lifetime')
    await user.type(ttl, '0m')
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    await held()
    await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Settings' }))
    await signInPage()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(new URLSearchParams(history.location.search).get('redirect')).toBe('/admin/settings')
  })

  it('takes a question that is open out of the way of the notice', async () => {
    const api = server(banking)
    const { client, user } = open('/admin/settings/banking')
    await user.type(await screen.findByLabelText('Consent lifetime'), '0m')
    await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Settings' }))
    await screen.findByRole('alertdialog', { name: 'Leave without saving?' })
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    const n = await held()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await waitFor(() => expect(n).toHaveFocus())
  })

  it('does not repeat the server’s refusal in the form that was saving', async () => {
    const api = server({ ...tokens, 'POST /api/v1/auth/tokens': ok({}, 201) })
    const { user } = open('/account/tokens')
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    const sheet = await screen.findByRole('dialog', { name: 'Create a token' })
    await user.type(await within(sheet).findByLabelText('Name'), 'ci')
    await user.click(within(sheet).getByRole('checkbox', { name: 'Read Commitments' }))
    api.end()
    await user.click(within(sheet).getByRole('button', { name: 'Create token' }))
    await held()
    expect(screen.queryByText('invalid credentials')).not.toBeInTheDocument()
  })

  it('keeps an open Sheet with edits, with the notice inside it', async () => {
    const api = server(tokens)
    const { client, user } = open('/account/tokens')
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    const sheet = await screen.findByRole('dialog', { name: 'Create a token' })
    const name = await within(sheet).findByLabelText('Name')
    await user.type(name, 'backup job')
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    const n = await held()
    expect(sheet).toContainElement(n)
    expect(name).toHaveValue('backup job')
    expect(within(sheet).getByRole('button', { name: 'Close' })).toBeDisabled()
    await user.keyboard('{Escape}')
    fireEvent.pointerDown(document.body)
    expect(screen.getByRole('dialog', { name: 'Create a token' })).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    await user.click(within(n).getByRole('button', { name: 'Sign in again' }))
    await signInPage()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('removes a token that is on screen and says so', async () => {
    const secret = 'ldgr_' + 'Z'.repeat(43)
    const api = server({ ...tokens, 'POST /api/v1/auth/tokens': ok({ secret, token: token({ name: 'ci' }), warning: null }, 201) })
    const { client, user } = open('/account/tokens')
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    const sheet = await screen.findByRole('dialog', { name: 'Create a token' })
    await user.type(await within(sheet).findByLabelText('Name'), 'ci')
    await user.click(within(sheet).getByRole('checkbox', { name: 'Read Commitments' }))
    await user.click(within(sheet).getByRole('button', { name: 'Create token' }))
    await screen.findByText(secret)
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    const n = await held()
    expect(n).toHaveTextContent('The new token was taken off the screen and cannot be shown again. After you sign in, revoke it and create a new one.')
    expect(n).not.toHaveTextContent(/not saved|not confirmed/)
    expect(document.body.innerHTML).not.toContain(secret)
  })

  it('takes a setup key off the screen and says that nothing changed', async () => {
    const api = server(enrolment)
    const { client, user } = open('/account/security')
    await user.click(await screen.findByRole('button', { name: 'Set up an authenticator' }))
    await user.click(screen.getByRole('button', { name: 'Start' }))
    await screen.findByLabelText('Setup key')
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    const n = await held()
    expect(n).toHaveTextContent('The setup key was taken off the screen. Two-factor sign-in has not changed.')
    expect(n).not.toHaveTextContent(/not saved|not confirmed/)
    expect(n).not.toHaveTextContent('cleared')
    expect(document.body.innerHTML).not.toContain('JBSWY3DPEHPK3PXP')
  })

  it('takes new recovery codes off the screen and says that the older ones no longer work', async () => {
    const api = server({ ...enrolment, 'POST /api/v1/auth/two-factor/totp/confirm': ok({ recovery_codes: CODES, sessions_ended: 0 }) })
    const { client, user } = open('/account/security')
    await user.click(await screen.findByRole('button', { name: 'Set up an authenticator' }))
    await user.click(screen.getByRole('button', { name: 'Start' }))
    await user.type(await screen.findByLabelText('Code from your authenticator'), '123456{Enter}')
    await screen.findByRole('dialog', { name: 'Your recovery codes' })
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    expect(await held()).toHaveTextContent('Older codes no longer work. After you sign in, generate new ones.')
    expect(document.body.innerHTML).not.toContain(CODES[0])
  })

  it('closes the re-authentication prompt', async () => {
    const api = server({ ...tokens, 'POST /api/v1/auth/tokens': fail(403, 'reauthentication_required', 'Confirm your password.') })
    const { client, user } = open('/account/tokens')
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    const sheet = await screen.findByRole('dialog', { name: 'Create a token' })
    await user.type(await within(sheet).findByLabelText('Name'), 'ci')
    await user.click(within(sheet).getByRole('checkbox', { name: 'Read Commitments' }))
    await user.click(within(sheet).getByRole('button', { name: 'Create token' }))
    await screen.findByRole('dialog', { name: 'Confirm your password' })
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    const n = await held()
    expect(screen.queryByRole('dialog', { name: 'Confirm your password' })).not.toBeInTheDocument()
    expect(sheet).toContainElement(n)
  })

  it('empties a bank application’s private key and says that it did', async () => {
    const api = server({ 'GET /api/v1/bank-applications': ok({ items: [] }), 'GET /api/v1/bank-connections': ok({ items: [], next_cursor: null }), 'GET /api/v1/settings/deployment': ok({ items: [], next_cursor: null }) })
    const { client, user } = open('/admin/bank-applications')
    await user.click(await screen.findByRole('button', { name: 'Add application' }))
    const dlg = await screen.findByRole('dialog', { name: 'Add a bank application' })
    await user.type(within(dlg).getByLabelText('Name'), 'personal')
    const key = within(dlg).getByLabelText('Private key')
    await user.click(key)
    await user.paste('sentinel private key')
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    const n = await held()
    expect(key).toHaveValue('')
    expect(n).toHaveTextContent('Passwords and codes you typed were cleared.')
  })

  it('does not keep a page for multi-line credentials alone', async () => {
    const api = server({
      'GET /api/v1/settings': ok({ next_cursor: null, items: [] }),
      'GET /api/v1/settings/pulse': ok({ version: 1, updated_at: null, sources: {}, pinned: [], apply_state: { state: 'applied' }, enabled: false, url: '', source: '', name: '', creds_set: false, ca_pem: '' }),
    })
    const { client, user } = open('/admin/settings/pulse')
    await user.click(await screen.findByRole('button', { name: 'Add Credentials (.creds content)' }))
    await user.type(within(await screen.findByRole('dialog')).getByLabelText(/redentials \(\.creds content\)/), 'secret line')
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    await signInPage()
    expect(document.body.innerHTML).not.toContain('secret line')
  })

  it('clears a password at once and does not count it as something to keep', async () => {
    const api = server({ 'GET /api/v1/auth/two-factor': ok({ enabled: false, method: null, enabled_at: null, recovery_codes_remaining: 0, required: false, pending_enrollment_until: null }) })
    const { client, user } = open('/account/security')
    await user.click(await screen.findByRole('button', { name: /(Set|Change) password/ }))
    const sheet = await screen.findByRole('dialog')
    await user.type(within(sheet).getByLabelText('New password'), 'a long new password')
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    await signInPage()
    expect(document.body.innerHTML).not.toContain('a long new password')
  })
})

/** A commitment and a matching rule that keep what is saved to them. */
function editable() {
  let rent = commitment()
  let rule = { id: 'r1', name: 'Streaming', expression: 'true', purpose: 'matching', confirming: false, priority: 100, enabled: true, archived: false, archived_at: null, version: 1, created_at: '2026-11-21T10:00:00Z', updated_at: '2026-11-21T10:00:00Z', last_run: null }
  const save = <T extends { version: number }>(held: T, req: Req, keep: (next: T) => void) => {
    // A commitment names the version in the body, a rule in If-Match.
    const { version, ...body } = req.body as Record<string, unknown>
    if ((version ?? Number(req.headers['If-Match']?.replaceAll('"', ''))) !== held.version) return fail(409, 'version_conflict', 'changed', { reconciliation: { current_version: held.version } })
    const next = { ...held, ...body, version: held.version + 1 }
    keep(next)
    return ok(next)
  }
  const api = server({
    ...signedIn(undefined, [...ALL_GRANTS, 'rules:read', 'rules:write']),
    'GET /api/v1/commitments/c-rent': () => ok(rent),
    'GET /api/v1/commitments': ok({ items: [], next_cursor: null }),
    'PATCH /api/v1/commitments/c-rent': (req) => save(rent, req, (n) => (rent = n)),
    'GET /api/v1/rules/r1': () => ok(rule),
    'PATCH /api/v1/rules/r1': (req) => save(rule, req, (n) => (rule = n)),
  })
  return { ...api, changeElsewhere: (amount: string) => void (rent = { ...rent, amount: { amount, currency: 'EUR' }, version: rent.version + 1 }) }
}

describe.each([
  { page: 'commitment', path: '/commitments/c-rent', saveButton: 'Save changes' },
  { page: 'rule', path: '/admin/rules/r1', saveButton: 'Save changes' },
])('the $page page, which stays open after a save', ({ path, saveButton }) => {
  const openPage = async () => {
    const api = editable()
    const opened = open(path)
    const name = await screen.findByLabelText('Name')
    await waitFor(() => expect(name).toBeEnabled())
    return { api, name, ...opened }
  }
  const sessionCheck = (client: ReturnType<typeof makeQueryClient>) => act(() => client.invalidateQueries({ queryKey: ['session'] }))

  it('is kept while something typed is not saved', async () => {
    const { api, name, client, user } = await openPage()
    await user.type(name, ' two')
    api.end()
    await sessionCheck(client)
    expect(await held()).toHaveTextContent('Your changes on this page were not saved.')
  })

  it('is not kept for what was just saved', async () => {
    const { api, name, client, user } = await openPage()
    await user.type(name, ' two')
    await user.click(screen.getByRole('button', { name: saveButton }))
    expect((await screen.findAllByText(/^(Changes saved\.|Saved\. The rule)/)).length).toBeGreaterThan(0)
    await settle()
    api.end()
    await sessionCheck(client)
    expect(await signInPage()).toBeInTheDocument()
  })
})

const TYPED = 'Your changes on this page were not saved. Copy what you need before you sign in again.'
const SENT = 'Your changes on this page are not confirmed as saved. Copy what you need before you sign in again.'
const BOTH = 'Some changes on this page were not saved, others are not confirmed as saved. Copy what you need before you sign in again.'

describe('what the notice says about a save', () => {
  const lost = () => {
    throw new TypeError('connection lost')
  }
  const answers: [string, Handler, string][] = [
    ['got no answer', lost, SENT],
    ['got a 5xx', fail(503, 'unavailable', 'try later'), SENT],
    ['is still out', () => new Promise<never>(() => {}), SENT],
    ['was refused', fail(422, 'validation_failed', 'no'), TYPED],
  ]
  const forms = [
    { form: 'a commitment', path: '/commitments/c-rent', write: 'PATCH /api/v1/commitments/c-rent', field: 'Name', typed: ' two', routes: { 'GET /api/v1/commitments/c-rent': ok(commitment()), 'GET /api/v1/commitments': ok({ items: [], next_cursor: null }) } },
    { form: 'a settings group', path: '/admin/settings/banking', write: 'PATCH /api/v1/settings/banking', field: 'Consent lifetime', typed: '0m', routes: banking },
  ]
  const save = async (f: (typeof forms)[number], reply: Handler) => {
    const api = server({ ...signedIn(), ...f.routes, [f.write]: reply })
    const opened = open(f.path)
    const field = await screen.findByLabelText(f.field)
    await waitFor(() => expect(field).toBeEnabled())
    await opened.user.type(field, f.typed)
    await opened.user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(api.calls.some((c) => c.method === 'PATCH')).toBe(true))
    await settle()
    const end = async () => {
      api.end()
      await act(() => opened.client.invalidateQueries({ queryKey: ['session'] }))
      return held()
    }
    return { ...opened, field, end }
  }

  describe.each(forms)('on $form', (f) => {
    it.each(answers)('that %s', async (_, reply, words) => {
      const { end } = await save(f, reply)
      expect(await end()).toHaveTextContent(words)
    })

    it.each([
      ['got no answer', lost],
      ['got a 5xx', fail(503, 'unavailable', 'try later')],
    ])('says both after one that %s and more typing', async (_, reply) => {
      const { end, field, user } = await save(f, reply)
      await user.type(field, '1')
      expect(await end()).toHaveTextContent(BOTH)
    })
  })

  it('forgets an unconfirmed save once the same one succeeds', async () => {
    let n = 0
    const rent = commitment()
    const { end, field, user } = await save(forms[0]!, (req) => (n++ === 0 ? lost() : ok({ ...rent, ...(req.body as object), version: rent.version + 1 })))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findAllByText('Changes saved.')
    await user.type(field, ' three')
    expect(await end()).toHaveTextContent(TYPED)
  })

  it('does not carry an unconfirmed save to the next page', async () => {
    const { end, user, history } = await save(forms[1]!, lost)
    await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Settings' }))
    await user.click(await screen.findByRole('button', { name: 'Leave anyway' }))
    await waitFor(() => expect(history.location.pathname).toBe('/admin/settings'))
    await act(async () => history.push('/admin/settings/banking'))
    await user.type(await screen.findByLabelText('Consent lifetime'), '0m')
    expect(await end()).toHaveTextContent(TYPED)
  })

  it('says a token that was sent from a Sheet is not confirmed', async () => {
    const api = server({ ...tokens, 'POST /api/v1/auth/tokens': lost })
    const { client, user } = open('/account/tokens')
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    const sheet = await screen.findByRole('dialog', { name: 'Create a token' })
    await user.type(await within(sheet).findByLabelText('Name'), 'ci')
    await user.click(within(sheet).getByRole('checkbox', { name: 'Read Commitments' }))
    await user.click(within(sheet).getByRole('button', { name: 'Create token' }))
    await waitFor(() => expect(api.calls.some((c) => c.method === 'POST')).toBe(true))
    await settle()
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    expect(await held()).toHaveTextContent(SENT)
  })
})

// A save that the server answers only after a password check: what is sent again is still the form's.
describe('what the notice says after a password check', () => {
  const lost = () => {
    throw new TypeError('connection lost')
  }
  const retries: [string, Handler][] = [
    ['got no answer', lost],
    ['got a 5xx', fail(503, 'unavailable', 'try later')],
    ['got a 404 without an error body', () => ({ status: 404, json: {} })],
    ['got a 404 with another code', fail(404, 'route_not_found', 'no route')],
    ['is still out', () => new Promise<never>(() => {})],
  ]
  const afterCheck = (reply: Handler): Handler => {
    let n = 0
    return (req) => (n++ === 0 ? fail(403, 'reauthentication_required', 'Confirm your password.') : typeof reply === 'function' ? reply(req) : reply)
  }
  const confirm = async (user: ReturnType<typeof userEvent.setup>) => {
    const prompt = await screen.findByRole('dialog', { name: /Confirm/ })
    await user.type(await within(prompt).findByLabelText('Password'), 'a long password')
    await user.click(within(prompt).getByRole('button', { name: 'Confirm' }))
  }
  const check = { 'POST /api/v1/auth/reauthenticate': ok(session()) }
  const sends = (api: ReturnType<typeof server>, path: string) => waitFor(() => expect(api.calls.filter((c) => c.method !== 'GET' && c.path === path)).toHaveLength(2))

  it.each(retries)('says a settings group that %s is not confirmed', async (_, reply) => {
    const api = server({ ...signedIn(), ...banking, ...check, 'PATCH /api/v1/settings/banking': afterCheck(reply) })
    const { client, user } = open('/admin/settings/banking')
    const field = await screen.findByLabelText('Consent lifetime')
    await waitFor(() => expect(field).toBeEnabled())
    await user.type(field, '0m')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await confirm(user)
    await sends(api, '/api/v1/settings/banking')
    await settle()
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    expect(await held()).toHaveTextContent(SENT)
  })

  it('does not say that a save Ledger answered "not found" may be saved', async () => {
    const api = server({ ...signedIn(), ...banking, ...check, 'PATCH /api/v1/settings/banking': afterCheck(fail(404, 'not_found', 'no such resource')) })
    const { client, user } = open('/admin/settings/banking')
    const field = await screen.findByLabelText('Consent lifetime')
    await waitFor(() => expect(field).toBeEnabled())
    await user.type(field, '0m')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await confirm(user)
    await sends(api, '/api/v1/settings/banking')
    await settle()
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    expect(await held()).not.toHaveTextContent(/not confirmed/)
  })

  it.each(retries)('says a token in a Sheet that %s is not confirmed', async (_, reply) => {
    const api = server({ ...tokens, ...check, 'POST /api/v1/auth/tokens': afterCheck(reply) })
    const { client, user } = open('/account/tokens')
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    const sheet = await screen.findByRole('dialog', { name: 'Create a token' })
    await user.type(await within(sheet).findByLabelText('Name'), 'ci')
    await user.click(within(sheet).getByRole('checkbox', { name: 'Read Commitments' }))
    await user.click(within(sheet).getByRole('button', { name: 'Create token' }))
    await confirm(user)
    await sends(api, '/api/v1/auth/tokens')
    await settle()
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    expect(await held()).toHaveTextContent(SENT)
  })
})

describe.each([
  {
    form: 'the plan’s fee form',
    write: 'POST /api/v1/deferral-plans/p1/adjustments',
    start: 'Record a fee or interest',
    group: 'Record a fee or interest',
    sent: /Amount/,
    value: '5.00',
    send: 'Save fee',
    later: /Note/,
  },
  { form: 'the plan’s undo form', write: 'POST /api/v1/deferral-plans/p1/undo', start: 'Undo plan', group: 'Undo this plan', sent: /Reason/, value: 'paid after all', send: 'Undo plan', later: /Reason/ },
])('what the notice says on $form', (f) => {
  const lost = () => {
    throw new TypeError('connection lost')
  }
  const openForm = async (reply: Handler) => {
    const due = item('a', { due_date: '2026-11-05', deferral: plan({ version: 3 }) })
    const api = server({
      ...signedIn(),
      'GET /api/v1/occurrences/summary': ok(summary([due])),
      'GET /api/v1/payment-matches': ok({ items: [], next_cursor: null }),
      'GET /api/v1/deferral-plans/p1': ok(plan({ version: 3 })),
      [f.write]: reply,
    })
    const { client, user } = open('/month?month=2026-11')
    await user.click(await screen.findByRole('button', { name: /^Actions for Rent a/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'Manage plan' }))
    const dialog = await screen.findByRole('dialog', { name: 'Manage the plan' })
    await user.click(within(dialog).getByRole('button', { name: f.start }))
    const group = within(dialog).getByRole('group', { name: f.group })
    const send = async () => {
      await user.click(within(group).getByRole('button', { name: f.send }))
      await waitFor(() => expect(api.calls.some((c) => c.method === 'POST' && c.path.endsWith(f.write.split('/').at(-1)!))).toBe(true))
      await settle()
    }
    const end = async () => {
      api.end()
      await act(() => client.invalidateQueries({ queryKey: ['session'] }))
      return held()
    }
    await user.type(within(group).getByLabelText(f.sent), f.value)
    return { user, group, send, end }
  }

  it('that typed and never sent is not saved', async () => {
    const { end } = await openForm(lost)
    expect(await end()).toHaveTextContent(TYPED)
  })

  it.each([
    ['was refused', fail(422, 'validation_failed', 'no'), TYPED],
    ['got no answer', lost, SENT],
    ['got a 5xx', fail(503, 'unavailable', 'try later'), SENT],
    ['is still out', () => new Promise<never>(() => {}), SENT],
  ] as [string, Handler, string][])('after a save that %s', async (_, reply, words) => {
    const { send, end } = await openForm(reply)
    await send()
    expect(await end()).toHaveTextContent(words)
  })

  it('says both when more was typed after the answer was lost', async () => {
    const { send, end, user, group } = await openForm(lost)
    await send()
    await user.type(within(group).getByLabelText(f.later), ' and more')
    expect(await end()).toHaveTextContent(BOTH)
  })
})

describe('a commitment changed elsewhere', () => {
  it('is kept for the person’s own value that is offered beside the form', async () => {
    const api = editable()
    const { client, user } = open('/commitments/c-rent')
    const amount = await screen.findByLabelText('Amount per due date')
    await waitFor(() => expect(amount).toBeEnabled())
    await user.clear(amount)
    await user.type(amount, '810.00')
    api.changeElsewhere('900.00')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByRole('region', { name: 'Changed elsewhere' })
    // The form shows theirs; the person's own is only beside it.
    await waitFor(() => expect(amount).toHaveValue('900.00'))
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    expect(await held()).toHaveTextContent('Your changes on this page were not saved.')
  })
})

describe('the account menu', () => {
  it('closes when the session ends under typed text', async () => {
    const api = editable()
    const { client, user } = open('/commitments/c-rent')
    const name = await screen.findByLabelText('Name')
    await waitFor(() => expect(name).toBeEnabled())
    await user.type(name, ' two')
    const avatar = screen.getAllByRole('button', { name: 'Account menu' })[0]!
    // Opened without taking the focus: a menu that holds it would close as the notice takes it, whatever else it did.
    fireEvent.click(avatar)
    expect(avatar).toHaveAttribute('aria-expanded', 'true')
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    await held()
    expect(avatar).toHaveAttribute('aria-expanded', 'false')
  })
})

describe('a save still out from the Organise panel, or a refused alias beside an unconfirmed Undo', () => {
  const lidl = merchant('L00', 'Lidl', { aliases: [alias('L01', 'Lidl Vilnius')] })
  const tax = def('label', 'L00', 'Tax')
  const page = (items: unknown[]) => ok({ items, next_cursor: null })
  const OBJ = '/api/v1/organisation/merchant/' + lidl.id
  const routes = {
    'GET /api/v1/merchants': page([lidl]),
    ['GET /api/v1/merchants/' + lidl.id]: ok(lidl),
    'GET /api/v1/transactions': page([]),
    'GET /api/v1/categories': page([]),
    'GET /api/v1/labels': page([tax]),
    'GET /api/v1/buckets': page([]),
    ['GET ' + OBJ]: ok(assignments()),
  }
  const end = async (api: ReturnType<typeof server>, client: ReturnType<typeof makeQueryClient>) => {
    await settle()
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    return held()
  }

  it('keeps the page and says that the choice is not confirmed', async () => {
    const api = server({ ...signedIn(), ...routes, ['PUT ' + OBJ + '/labels/' + tax.id]: () => new Promise<never>(() => {}) })
    const { client, user } = open('/merchants/' + lidl.id)
    await user.click(await screen.findByRole('button', { name: 'Change the category and labels of Lidl' }))
    await screen.findByRole('option', { name: 'Tax' })
    await user.selectOptions(screen.getByLabelText('Label to add to Lidl'), tax.id)
    await user.click(screen.getByRole('button', { name: 'Add label' }))
    expect(await end(api, client)).toHaveTextContent(SENT)
  })

  it('says both, the alias that was refused and the Undo that is not confirmed', async () => {
    let adds = 0
    const api = server({
      ...signedIn(),
      ...routes,
      ['POST /api/v1/merchants/' + lidl.id + '/aliases']: () => {
        if (adds++ === 0) return fail(409, 'merchant_alias_taken', 'taken')
        throw new TypeError('connection lost')
      },
      ['DELETE /api/v1/merchants/' + lidl.id + '/aliases/' + lidl.aliases[0]!.id]: ok(lidl),
    })
    const { client, user } = open('/merchants/' + lidl.id)
    await user.type(await screen.findByLabelText('Add an alias'), 'Lidl Kaunas')
    await user.click(screen.getByRole('button', { name: 'Add alias' }))
    await screen.findByText(/already has this name or alias/)
    await user.click(screen.getByRole('button', { name: 'Remove the alias Lidl Vilnius' }))
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(adds).toBe(2))
    expect(await end(api, client)).toHaveTextContent(BOTH)
  })
})
