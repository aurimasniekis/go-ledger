import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory } from '@tanstack/react-router'
import { App } from '@/App'
import { setCsrfToken } from '@/lib/api'
import { resetSessionEnd } from '@/lib/session-end'
import { makeQueryClient } from '@/lib/query'
import { fail, installApi, ok, session, signedIn, token, type Handler } from '@/test/fake-api'

const gone = () => fail(401, 'unauthenticated', 'invalid credentials')

afterEach(() => {
  vi.unstubAllGlobals()
  resetSessionEnd()
  setCsrfToken(null)
})

/** A server whose session can be ended under the page: every route but the sign-in ones then answers 401. */
function server(routes: Record<string, Handler>) {
  const state = { live: true }
  const all = { ...signedIn(), ...routes }
  const guarded = Object.fromEntries(
    Object.entries(all).map(([k, h]) => [k, ((req) => (state.live ? (typeof h === 'function' ? h(req) : h) : gone())) as Handler]),
  )
  const calls = installApi({
    ...guarded,
    'GET /api/v1/auth/methods': ok({ password: { enabled: true }, oidc: { enabled: false } }),
    'POST /api/v1/auth/sign-in': () => {
      state.live = true
      return ok(session())
    },
  })
  return { calls, end: () => void (state.live = false) }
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

async function signBackIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Username'), 'alice')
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
    const api = server(tokens)
    const { client, user } = open('/account/tokens')
    await screen.findByRole('table', { name: 'Your API tokens' })
    api.end()
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    await signInPage()
    expect(client.getQueryCache().findAll().filter((q) => q.state.data !== undefined).map((q) => q.queryKey[0])).toEqual(['sign-in-methods'])
    void user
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
    expect(ttl).toHaveValue('48h')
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
    expect(await held()).toHaveTextContent('removed and cannot be shown again')
    expect(document.body.innerHTML).not.toContain(secret)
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
