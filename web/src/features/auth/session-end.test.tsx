import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory } from '@tanstack/react-router'
import { App } from '@/App'
import { setCsrfToken } from '@/lib/api'
import { resetSessionEnd } from '@/lib/session-end'
import { makeQueryClient } from '@/lib/query'
import type { CurrentSession } from '@/lib/types'
import { fail, installApi, ok, session, signedIn, token, type Handler } from '@/test/fake-api'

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
  await user.type(screen.getByLabelText('Username'), name)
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
    expect(screen.getByText(/Your session ended\. Sign in again/)).toBeInTheDocument()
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
    const { client, user } = open('/account/tokens')
    await screen.findByText('alice backup')
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    await signInPage()
    expect(client.getQueryCache().findAll().filter((q) => q.state.data !== undefined).map((q) => q.queryKey[0])).toEqual(['sign-in-methods'])
    who = 'bob'
    api.signInAs(other)
    await signBackIn(user, 'bob')
    expect(await screen.findByText('bob export')).toBeInTheDocument()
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
    const api = server(banking)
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
    expect(n).not.toHaveTextContent('were not saved')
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
    expect(n).not.toHaveTextContent('were not saved')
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
