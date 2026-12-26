import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/App'
import { setCsrfToken } from '@/lib/api'
import { navigation } from '@/lib/oidc'
import { makeQueryClient } from '@/lib/query'
import { fail, installApi, ok, session, signedIn, type Handler } from '@/test/fake-api'

// Every state of the sign-in page and of "Page not found" (design/signin, section 2).

const NBSP = String.fromCharCode(160)
const METHODS = 'GET /api/v1/auth/methods'
const SIGN_IN = 'POST /api/v1/auth/sign-in'
const SECOND = 'POST /api/v1/auth/sign-in/second-factor'
const SESSION = 'GET /api/v1/auth/session'
const password = { password: { enabled: true }, oidc: { enabled: false, name: null, authorize_url: null } }
const sso = { password: { enabled: true }, oidc: { enabled: true, name: 'Example ID', authorize_url: '/api/v1/auth/oidc/authorize' } }
const ssoOnly = { ...sso, password: { enabled: false } }
const wrongPassword = fail(401, 'invalid_credentials', 'the username or password is incorrect')
const limited = (after?: string): Handler => ({ status: 429, json: { code: 'rate_limited', message: 'too many sign-in attempts' }, headers: after ? { 'Retry-After': after } : {} })
const challenge = ok({ second_factor_required: true, challenge: 'chal', expires_at: '2026-12-21T18:15:00Z', methods: ['totp', 'recovery_code'] }, 202)
const down: Handler = () => {
  throw new TypeError('no connection')
}
const never: Handler = () => new Promise<never>(() => {})
const UNREACHABLE = 'Cannot reach Ledger. Check that it is running and that you are connected to it, then try again.'

const online = (value: boolean) =>
  act(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value })
    window.dispatchEvent(new Event(value ? 'online' : 'offline'))
  })

let goTo: ReturnType<typeof vi.fn>
beforeEach(() => {
  goTo = vi.fn()
  vi.spyOn(navigation, 'goTo').mockImplementation(goTo as (u: string) => void)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setCsrfToken(null)
  // With its event: the query library remembers the last one, and would hold back the next test's requests.
  online(true)
  window.history.replaceState(null, '', '/')
})

/** Opens the app signed out; a successful answer to either step signs in. */
function open(path: string, routes: Record<string, Handler> = {}, entries = [path]) {
  let signed = false
  const wrap = (h: Handler): Handler => async (req) => {
    const r = await (typeof h === 'function' ? h(req) : h)
    if (r.status === 200) signed = true
    return r
  }
  const all: Record<string, Handler> = { ...signedIn(), [SESSION]: () => (signed ? ok(session()) : fail(401, 'unauthenticated', 'sign in required')), [METHODS]: ok(password), ...routes }
  for (const k of [SIGN_IN, SECOND]) if (all[k]) all[k] = wrap(all[k])
  const calls = installApi(all)
  const history = createMemoryHistory({ initialEntries: entries })
  const client = makeQueryClient()
  render(<App history={history} client={client} />)
  return { calls, history, client, user: userEvent.setup(), posts: () => calls.filter((c) => c.method === 'POST') }
}
const username = () => screen.findByLabelText('Username')
async function submit(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await username(), 'alice')
  await user.type(screen.getByLabelText('Password'), 'demo-password{Enter}')
}
const alert = () => screen.findByRole('alert')

describe('the first step', () => {
  it('has the names and autofill a password manager looks for, and starts in the first field', async () => {
    open('/sign-in')
    const u = await username()
    expect(u).toHaveFocus()
    expect([u.getAttribute('name'), u.getAttribute('autocomplete')]).toEqual(['username', 'username'])
    const p = screen.getByLabelText('Password')
    expect([p.getAttribute('name'), p.getAttribute('autocomplete'), p.getAttribute('type')]).toEqual(['password', 'current-password', 'password'])
    expect(document.title).toBe('Sign in - Ledger')
    expect(screen.queryByRole('link', { name: 'Ledger' })).toBeNull()
  })

  it('empty: an error at each field, the first one focused, nothing sent', async () => {
    const { user, posts } = open('/sign-in')
    await username()
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(screen.getByLabelText('Username')).toHaveAccessibleDescription('Enter your username.')
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription('Enter your password.')
    await waitFor(() => expect(screen.getByLabelText('Username')).toHaveFocus())
    await user.type(screen.getByLabelText('Username'), 'alice{Enter}')
    await waitFor(() => expect(screen.getByLabelText('Password')).toHaveFocus())
    expect(posts()).toHaveLength(0)
  })

  it('pending: says so, keeps the focus and ignores a second press', async () => {
    const { user, posts } = open('/sign-in', { [SIGN_IN]: never })
    await submit(user)
    const b = await screen.findByRole('button', { name: 'Signing in…' })
    expect(b).toHaveAttribute('aria-disabled', 'true')
    expect(b).toBeEnabled()
    expect(screen.getByLabelText('Password')).toHaveFocus()
    expect(screen.getByLabelText('Username')).toBeEnabled()
    await user.keyboard('{Enter}')
    await user.click(b)
    expect(posts()).toHaveLength(1)
  })

  it('wrong: one message whatever the server says, and the password ready to be typed again', async () => {
    const { user } = open('/sign-in', { [SIGN_IN]: fail(401, 'invalid_credentials', 'there is no user alice') })
    await submit(user)
    expect(await alert()).toHaveTextContent('The username or password is incorrect.')
    expect(screen.queryByText(/no user/)).toBeNull()
    const p = screen.getByLabelText<HTMLInputElement>('Password')
    expect(p).toHaveFocus()
    expect(p).toHaveAccessibleDescription('The username or password is incorrect.')
    expect([p.selectionStart, p.selectionEnd]).toEqual([0, 'demo-password'.length])
    expect(screen.getByLabelText('Username')).toHaveValue('alice')
  })

  it.each([
    ['895', 'Too many attempts. Try again in 15 minutes.'],
    ['60', 'Too many attempts. Try again in 1 minute.'],
    ['61', 'Too many attempts. Try again in 2 minutes.'],
    ['45', 'Too many attempts. Try again in 45 seconds.'],
    ['1', 'Too many attempts. Try again in 1 second.'],
    [undefined, 'Too many attempts. Try again in a little while.'],
  ])('limited, Retry-After %s', async (after, text) => {
    const { user } = open('/sign-in', { [SIGN_IN]: limited(after) })
    await submit(user)
    const a = await alert()
    expect(a.textContent!.replaceAll(NBSP, ' ')).toBe(text)
    expect(a).toHaveFocus()
  })

  it.each([
    ['not reachable', down, UNREACHABLE],
    ['a server error', fail(500, 'internal', 'disk /srv/x is full'), 'Something went wrong on this Ledger. Try again.'],
    ['a refusal of the form', fail(403, 'csrf_failed', 'the request came from another site'), 'The request came from another site.'],
  ] as [string, Handler, string][])('%s: a focused message, what was typed stays', async (_name, answer, text) => {
    const { user } = open('/sign-in', { [SIGN_IN]: answer })
    await submit(user)
    expect((await alert()).textContent).toBe(text)
    expect(screen.getByRole('alert')).toHaveFocus()
    expect(screen.getByLabelText('Username')).toHaveValue('alice')
    expect(screen.getByLabelText('Password')).toHaveValue('demo-password')
  })

  it('offline: a quiet note, and the form still sends', async () => {
    const { user } = open('/sign-in', { [SIGN_IN]: ok(session()) })
    await username()
    online(false)
    expect(await screen.findByText(/Your device is offline\. If Ledger runs on another machine/)).toBeInTheDocument()
    expect(screen.queryByText(/You are offline\./)).toBeNull()
    await submit(user)
    await waitFor(() => expect(document.title).toBe('Home - Ledger'))
  })

  it('offline on arrival: still finds out who is signed in and how to sign in', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    open('/month')
    expect(await username()).toBeInTheDocument()
  })

  it('ways to sign in still loading: a placeholder, no form', async () => {
    open('/sign-in', { [METHODS]: never })
    expect(await screen.findByText('Loading the ways to sign in…')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /Sign in/ })).toBeNull()
  })

  it('ways to sign in unreadable: the password form', async () => {
    open('/sign-in', { [METHODS]: fail(500, 'internal', 'x') })
    expect(await username()).toBeInTheDocument()
  })
})

describe('the second step', () => {
  async function toCode(routes: Record<string, Handler>, path = '/sign-in') {
    const o = open(path, { [SIGN_IN]: challenge, ...routes })
    await submit(o.user)
    return { ...o, code: await screen.findByLabelText('Authenticator code') }
  }

  it('has its own heading, the end time in UTC and a code field a phone can fill', async () => {
    const { code } = await toCode({})
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Enter your code')
    expect(screen.getByText('The first step is done. Finish within five minutes, by 18:15 UTC.')).toBeInTheDocument()
    expect(code).toHaveFocus()
    expect([code.getAttribute('name'), code.getAttribute('autocomplete'), code.getAttribute('inputmode')]).toEqual(['code', 'one-time-code', 'numeric'])
  })

  it('empty: says so at the field and sends nothing', async () => {
    const { user, code, posts } = await toCode({})
    await user.keyboard('{Enter}')
    expect(code).toHaveAccessibleDescription(/Enter the 6-digit code\./)
    expect(code).toHaveFocus()
    expect(posts()).toHaveLength(1)
  })

  it('pending: a second press does not use up another try, and six digits do not send themselves', async () => {
    const { user, posts } = await toCode({ [SECOND]: never })
    await user.keyboard('123456')
    expect(posts()).toHaveLength(1)
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('button', { name: 'Verifying…' })).toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Enter}')
    expect(posts()).toHaveLength(2)
  })

  it('wrong: at the field, its digits selected', async () => {
    const { user, posts } = await toCode({ [SECOND]: fail(401, 'invalid_second_factor', 'the authentication code is not valid') })
    await user.keyboard('123456{Enter}')
    await waitFor(() => expect(screen.getByLabelText('Authenticator code')).toBeInvalid())
    const code = screen.getByLabelText<HTMLInputElement>('Authenticator code')
    expect(code).toHaveAccessibleDescription(/That code is not valid\. Check it, or wait for the next one\./)
    expect(code).toHaveFocus()
    await user.keyboard('654321{Enter}')
    await waitFor(() => expect(posts()).toHaveLength(3))
    expect(posts().at(-1)!.body).toEqual({ challenge: 'chal', code: '654321' })
  })

  it('limited: a focused message', async () => {
    const { user } = await toCode({ [SECOND]: limited('895') })
    await user.keyboard('123456{Enter}')
    expect((await alert()).textContent!.replaceAll(NBSP, ' ')).toBe('Too many attempts. Try again in 15 minutes.')
    expect(screen.getByRole('alert')).toHaveFocus()
  })

  it('recovery code: its own heading, not offered the one-time code; wrong, and back again', async () => {
    const { user, posts } = await toCode({ [SECOND]: fail(401, 'invalid_second_factor', 'the authentication code is not valid') })
    await user.click(screen.getByRole('button', { name: 'Use a recovery code' }))
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Enter a recovery code')
    const field = screen.getByLabelText('Recovery code')
    expect(field).toHaveFocus()
    expect([field.getAttribute('name'), field.getAttribute('autocomplete')]).toEqual(['recovery_code', 'off'])
    await user.keyboard('7K3M-Q9TX-2B6H-RW4D{Enter}')
    await waitFor(() => expect(screen.getByLabelText('Recovery code')).toHaveAccessibleDescription(/That recovery code is not valid\./))
    expect(posts().at(-1)!.body).toEqual({ challenge: 'chal', recovery_code: '7K3M-Q9TX-2B6H-RW4D' })
    await user.click(screen.getByRole('button', { name: 'Use an authenticator code' }))
    expect(screen.getByLabelText('Authenticator code')).toHaveValue('')
    expect(screen.getByLabelText('Authenticator code')).toBeValid()
  })

  it('run out: back to the first step with the username, not the password', async () => {
    const { user } = await toCode({ [SECOND]: fail(401, 'unauthenticated', 'the sign-in has expired or is not valid; sign in again') })
    await user.keyboard('123456{Enter}')
    expect(await alert()).toHaveTextContent('That sign-in ran out of time or of tries. Start again.')
    expect(screen.getByRole('alert')).toHaveFocus()
    expect(screen.getByLabelText('Username')).toHaveValue('alice')
    expect(screen.getByLabelText('Password')).toHaveValue('')
  })

  it('Start over: the first step again, without a message', async () => {
    const { user } = await toCode({}, '/sign-in?notice=session_ended')
    await user.click(screen.getByRole('button', { name: 'Start over' }))
    expect(await username()).toHaveFocus()
    expect(screen.getByLabelText('Password')).toHaveValue('')
    expect(screen.queryByText(/session ended/)).toBeNull()
  })

  it('keeps nothing typed in the address, the title, storage or the query client', async () => {
    const { user, history, client } = await toCode({ [SECOND]: ok(session()) }, '/sign-in?redirect=%2Faccount%2Ftokens')
    await user.keyboard('123456{Enter}')
    await waitFor(() => expect(history.location.pathname).toBe('/account/tokens'))
    const kept = [history.location.href, JSON.stringify(history.location.state), document.title, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }),
      JSON.stringify(client.getQueryCache().getAll().map((q) => [q.queryKey, q.state.data])), JSON.stringify(client.getMutationCache().getAll().map((m) => m.state))]
    expect(kept.join(' ')).not.toMatch(/demo-password|123456|chal/)
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0))
  })
})

describe('single sign-on', () => {
  it('beside the password: outlined, and says that it is opening', async () => {
    const { user } = open('/sign-in?redirect=%2Fmonth%3Fmonth%3D2026-11', { [METHODS]: ok(sso) })
    await user.click(await screen.findByRole('button', { name: 'Sign in with Example ID' }))
    const b = screen.getByRole('button', { name: 'Opening Example ID…' })
    expect(b).toHaveAttribute('aria-disabled', 'true')
    await user.click(b)
    expect(goTo.mock.calls).toEqual([['/api/v1/auth/oidc/authorize?return_to=%2Fmonth%3Fmonth%3D2026-11']])
    // Back from the provider, the browser shows the page as it was left.
    act(() => void window.dispatchEvent(new Event('pageshow')))
    expect(screen.getByRole('button', { name: 'Sign in with Example ID' })).toBeInTheDocument()
  })

  it.each(['//evil.example', '/\\evil.example', '/%2F%2Fevil.example', 'https://evil.example'])('never carries %s to the provider', async (bad) => {
    const { user } = open('/sign-in?redirect=' + encodeURIComponent(bad), { [METHODS]: ok(sso) })
    await user.click(await screen.findByRole('button', { name: 'Sign in with Example ID' }))
    expect(goTo).toHaveBeenCalledWith('/api/v1/auth/oidc/authorize?return_to=%2F')
  })

  it.each([
    ['not_configured', 'Single sign-on is not set up on this Ledger.'],
    ['provider_unavailable', 'The identity provider could not be reached. Try again in a little while.'],
    ['invalid_state', 'That sign-in attempt expired or was not started here. Start again.'],
    ['access_denied', 'The identity provider did not allow the sign-in.'],
    ['invalid_response', 'The identity provider sent an answer Ledger could not accept. Start again.'],
    ['not_linked', 'No Ledger account is linked to that identity. Sign in another way and link it from Account security.'],
    ['sign_in_failed', 'Sign-in failed. Check with whoever runs this Ledger.'],
    ['already_linked', 'That identity is already linked to an account.'],
    ['session_ended', 'Your Ledger session ended before the provider answered. Sign in and try again.'],
    ['identity_mismatch', 'You signed in at the provider as a different identity than the one linked. Nothing was changed.'],
    ['internal_error', 'Something went wrong on this Ledger. Try again.'],
    ['rate_limited', 'Too many sign-in attempts from your address. Wait a minute and try again.'],
    ['something_new', 'Single sign-on failed. Try again.'],
  ])('oidc_error=%s', async (code, text) => {
    open('/sign-in?oidc_error=' + code, { [METHODS]: ok(sso) })
    expect((await alert()).textContent).toBe(text)
    expect(screen.getByRole('alert')).toHaveFocus()
  })

  it('the first answer on the page replaces the message the person arrived with', async () => {
    const { user } = open('/sign-in?oidc_error=access_denied', { [METHODS]: ok(sso), [SIGN_IN]: wrongPassword })
    expect(await alert()).toHaveTextContent('did not allow')
    await submit(user)
    await waitFor(() => expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(['The username or password is incorrect.']))
  })

  it('passwords off: the provider is the one button, focused, also after a failure', async () => {
    open('/sign-in', { [METHODS]: ok(ssoOnly) })
    expect(await screen.findByRole('button', { name: 'Sign in with Example ID' })).toHaveFocus()
    expect(screen.getByText('You continue at Example ID and come back here.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Username')).toBeNull()
  })

  it('passwords off, failed: the message has the focus', async () => {
    open('/sign-in?oidc_error=access_denied', { [METHODS]: ok(ssoOnly) })
    expect(await alert()).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Sign in with Example ID' })).toBeInTheDocument()
  })

  it('no way to sign in', async () => {
    open('/sign-in', { [METHODS]: ok({ ...password, password: { enabled: false } }) })
    expect(await alert()).toHaveTextContent('No sign-in method is available. Ask whoever runs this Ledger.')
    expect(screen.queryByRole('button', { name: /Sign in/ })).toBeNull()
  })
})

describe('arriving', () => {
  it.each([
    ['session_ended', 'Your session ended. Sign in again to return to the page you were on.'],
    ['bank_incomplete', 'The bank connection was not completed because your session had ended. Sign in, then start connecting the bank again from Connections.'],
    ['signed_out', 'You signed out.'],
  ])('notice=%s: a quiet note that describes the first field', async (notice, text) => {
    open('/sign-in?notice=' + notice)
    const u = await username()
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(u).toHaveFocus()
    expect(u).toHaveAccessibleDescription(text)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each(['toString', 'constructor', 'x'])('ignores notice=%s', async (notice) => {
    open('/sign-in?notice=' + notice)
    expect(await username()).not.toHaveAccessibleDescription()
  })

  it('refused recovery link', async () => {
    open('/sign-in?recovery_error=invalid_or_expired')
    expect(await alert()).toHaveTextContent('That recovery link is invalid, expired or already used.')
    expect(screen.getByRole('alert')).toHaveFocus()
  })

  it('signing out says so', async () => {
    let out = false
    const { user } = open('/account/tokens', {
      [SESSION]: () => (out ? fail(401, 'unauthenticated', 'x') : ok(session())),
      'POST /api/v1/auth/sign-out': () => {
        out = true
        return { status: 204 }
      },
    })
    await user.click(await screen.findByRole('button', { name: 'Account menu' }))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText('You signed out.')).toBeInTheDocument()
  })

  it('while the session is checked: one line, no sign-in form, a title that names no page', async () => {
    open('/transactions', { [SESSION]: never })
    expect(await screen.findByText('Checking your session…')).toHaveAttribute('role', 'status')
    expect(screen.queryByRole('heading')).toBeNull()
    expect(document.title).toBe('Ledger')
  })

  it.each([
    ['not reachable', down, UNREACHABLE],
    ['a server error', fail(503, 'unavailable', 'database /srv/x is locked'), 'Something went wrong on this Ledger. Try again.'],
  ] as [string, Handler, string][])('session check failed, %s: says why and tries again', async (_name, answer, text) => {
    let up = false
    const { user } = open('/account/tokens', { [SESSION]: (r) => (up ? ok(session()) : typeof answer === 'function' ? answer(r) : answer) })
    expect(await screen.findByRole('heading', { level: 1, name: 'Could not check your session' })).toBeInTheDocument()
    expect(screen.getByRole('alert').textContent).toBe(text)
    expect(screen.getByRole('alert')).toHaveFocus()
    expect(document.title).toBe('Ledger')
    up = true
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Your API tokens' })).toBeInTheDocument()
  })
})

describe('an address without a page', () => {
  const inside = { [SESSION]: ok(session()) }

  it('signed in: in the normal shell, with a way to Home and none back when there is nothing to go back to', async () => {
    const { user, history } = open('/no/such/page', inside)
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
    expect(document.title).toBe('Page not found - Ledger')
    expect(screen.getAllByRole('navigation', { name: 'Main' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Go back' })).toBeNull()
    await user.click(screen.getByRole('link', { name: 'Go to Home' }))
    await waitFor(() => expect(history.location.pathname).toBe('/'))
  })

  it('signed in: Go back when another page came before', async () => {
    const { user, history } = open('', inside, ['/account/tokens'])
    await screen.findByRole('heading', { name: 'Your API tokens' })
    act(() => history.push('/no/such/page'))
    await user.click(await screen.findByRole('button', { name: 'Go back' }))
    expect(await screen.findByRole('heading', { name: 'Your API tokens' })).toBeInTheDocument()
  })

  it.each(['/no/such/page', '/sign-in-foo', '/sign-in/foo', '/month'])('signed out: %s asks for the sign-in like any other, and is returned to', async (path) => {
    const { user, history } = open(path, { [SIGN_IN]: ok(session()) })
    await username()
    expect(document.title).toBe('Sign in - Ledger')
    expect(document.body).not.toHaveTextContent('not found')
    expect(new URLSearchParams(history.location.search).get('redirect')).toBe(path)
    await submit(user)
    await waitFor(() => expect(history.location.pathname).toBe(path))
    await waitFor(() => expect(document.title).toBe(path === '/month' ? 'Month - Ledger' : 'Page not found - Ledger'))
  })

  it('/Sign-In is the sign-in page, and says so', async () => {
    open('/Sign-In')
    await username()
    expect(document.title).toBe('Sign in - Ledger')
  })
})
