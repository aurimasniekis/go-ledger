import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryHistory } from '@tanstack/react-router'
import { MutationObserver, onlineManager } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/App'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { resetSessionEnd } from '@/lib/session-end'
import { fail, installApi, ok, session, signedIn, token, type Handler } from '@/test/fake-api'

// The browser's "no network" report stops no request (ADR-0115): Ledger often runs on the same machine.

const SESSION = 'GET /api/v1/auth/session'
const SIGN_OUT = 'POST /api/v1/auth/sign-out'
const down: Handler = () => {
  throw new TypeError('no connection')
}
// The query library only hears the events while an app is mounted, so it is told as well.
const online = (value: boolean) =>
  act(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value })
    window.dispatchEvent(new Event(value ? 'online' : 'offline'))
    onlineManager.setOnline(value)
  })

afterEach(() => {
  vi.unstubAllGlobals()
  resetSessionEnd()
  setCsrfToken(null)
  // With its event: the query library remembers the last one.
  online(true)
})

/** Opens a signed-in page. A sign-out the server accepts ends the session. */
function open(path: string, routes: Record<string, Handler> = {}) {
  let out = false
  const signOut = routes[SIGN_OUT]
  const calls = installApi({
    ...signedIn(),
    'GET /api/v1/auth/tokens': ok({ items: [token()], next_cursor: null }),
    'GET /api/v1/auth/methods': ok({ password: { enabled: true }, oidc: { enabled: false } }),
    [SESSION]: () => (out ? fail(401, 'unauthenticated', 'x') : ok(session())),
    ...routes,
    [SIGN_OUT]: async (req) => {
      if (signOut) return typeof signOut === 'function' ? signOut(req) : signOut
      out = true
      return { status: 204 }
    },
  })
  const history = createMemoryHistory({ initialEntries: [path] })
  const client = makeQueryClient()
  render(<App history={history} client={client} />)
  const sent = () => calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/auth/sign-out').length
  return { history, client, sent, user: userEvent.setup() }
}

const loaded = () => screen.findByRole('heading', { level: 1, name: 'Your API tokens' })
async function pressSignOut(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Account menu' }))
  await user.click(screen.getByRole('button', { name: 'Sign out' }))
}

/** A save as the screens make them: started offline, react-query holds it back until the network returns. */
function save(client: ReturnType<typeof makeQueryClient>, meta?: { readOnly: boolean }) {
  const send = vi.fn(async () => 'saved')
  const observer = new MutationObserver(client, { mutationFn: send, meta })
  act(() => void observer.mutate().catch(() => {}))
  return send
}
const question = () => screen.findByRole('alertdialog', { name: 'Sign out and discard what is not saved?' })

describe('offline', () => {
  it('opens a page: the session is checked and its data read', async () => {
    online(false)
    open('/account/tokens')
    expect(await loaded()).toBeInTheDocument()
    expect(await screen.findByText(token().name)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Not available offline' })).toBeNull()
  })

  it('says "Not available offline" only after a request failed, and loads by itself when the network returns', async () => {
    let up = false
    online(false)
    open('/account/tokens', { 'GET /api/v1/auth/tokens': (r) => (up ? ok({ items: [token()], next_cursor: null }) : down(r)) })
    expect(await screen.findByRole('heading', { name: 'Not available offline' }, { timeout: 6000 })).toBeInTheDocument()
    up = true
    online(true)
    expect(await screen.findByText(token().name)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Not available offline' })).toBeNull()
  }, 15_000)

  it('loads again a page that was opened without a network the query library never saw go', async () => {
    let up = false
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    open('/account/tokens', { 'GET /api/v1/auth/tokens': (r) => (up ? ok({ items: [token()], next_cursor: null }) : down(r)) })
    expect(await screen.findByRole('heading', { name: 'Not available offline' }, { timeout: 6000 })).toBeInTheDocument()
    up = true
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    act(() => void window.dispatchEvent(new Event('online')))
    expect(await screen.findByText(token().name)).toBeInTheDocument()
  }, 15_000)

  it('signs out', async () => {
    const { user, sent } = open('/account/tokens')
    await loaded()
    online(false)
    await pressSignOut(user)
    expect(await screen.findByText('You signed out.')).toBeInTheDocument()
    expect(sent()).toBe(1)
  })

  it('a sign-out that fails is shown, and the person stays signed in', async () => {
    const { user, history } = open('/account/tokens', { [SIGN_OUT]: down })
    await loaded()
    online(false)
    await pressSignOut(user)
    expect(await screen.findByText('Sign-out failed: Cannot reach the server.')).toHaveAttribute('role', 'alert')
    expect(screen.queryByText('You signed out.')).toBeNull()
    expect(history.location.pathname).toBe('/account/tokens')
  })
})

describe('signing out while a change waits to be sent', () => {
  it('asks first, with Cancel focused, and Cancel keeps the change', async () => {
    const { user, client, sent } = open('/account/tokens')
    await loaded()
    online(false)
    const send = save(client)
    await pressSignOut(user)
    const q = await question()
    expect(q).toHaveAccessibleDescription('1 change is not saved yet, waiting for the network. Signing out now discards it.')
    expect(within(q).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    expect(sent()).toBe(0)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByRole('button', { name: 'Account menu' })).toHaveFocus()
    expect(sent()).toBe(0)
    online(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  })

  it('a second press signs out and the change is never sent', async () => {
    const { user, client, sent } = open('/account/tokens')
    await loaded()
    online(false)
    const first = save(client)
    const second = save(client)
    await pressSignOut(user)
    const q = await question()
    expect(q).toHaveAccessibleDescription('2 changes are not saved yet, waiting for the network. Signing out now discards them.')
    await user.click(within(q).getByRole('button', { name: 'Sign out and discard' }))
    expect(await screen.findByText('You signed out.')).toBeInTheDocument()
    expect(sent()).toBe(1)
    online(true)
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()
  })

  it('closes when the change goes out, and signs nobody out', async () => {
    const { user, client, sent } = open('/account/tokens')
    await loaded()
    online(false)
    const send = save(client)
    await pressSignOut(user)
    await question()
    online(true)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(send).toHaveBeenCalledTimes(1)
    expect(sent()).toBe(0)
  })

  it('a sign-out that fails keeps the change', async () => {
    const { user, client } = open('/account/tokens', { [SIGN_OUT]: down })
    await loaded()
    online(false)
    const send = save(client)
    await pressSignOut(user)
    const q = await question()
    await user.click(within(q).getByRole('button', { name: 'Sign out and discard' }))
    expect(await within(q).findByText('Cannot reach the server.')).toBeInTheDocument()
    expect(screen.queryByText('You signed out.')).toBeNull()
    online(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  })

  it('does not count a request that only reads', async () => {
    const { user, client } = open('/account/tokens')
    await loaded()
    online(false)
    save(client, { readOnly: true })
    await pressSignOut(user)
    expect(await screen.findByText('You signed out.')).toBeInTheDocument()
  })
})

describe('a failed session check', () => {
  it('keeps its card, message and focus while it tries again', async () => {
    let answer: Handler = fail(503, 'unavailable', 'x')
    let release = () => {}
    const { user } = open('/account/tokens', { [SESSION]: (r) => (typeof answer === 'function' ? answer(r) : answer) })
    const button = await screen.findByRole('button', { name: 'Try again' }, { timeout: 6000 })
    const text = screen.getByRole('alert').textContent
    answer = () => new Promise((resolve) => (release = () => resolve(ok(session()))))
    await user.click(button)
    expect(await screen.findByRole('button', { name: 'Trying again…' })).toBe(button)
    expect(button).toHaveFocus()
    expect(screen.getByRole('alert').textContent).toBe(text)
    expect(screen.queryByText('Checking your session…')).toBeNull()
    await act(async () => release())
    expect(await loaded()).toBeInTheDocument()
  }, 15_000)
})

describe('leaving for the sign-in page', () => {
  // Signing out moves the history before the signed-in layout learns of it. A 401 that lands in between must not send
  // the person to sign-in a second time, which would lose the notice and come back to the page they left.
  it('is not redirected again while the layout still shows the old place', async () => {
    let live = true
    installApi({ ...signedIn(), [SESSION]: () => (live ? ok(session()) : fail(401, 'unauthenticated', 'x')), 'GET /api/v1/auth/tokens': ok({ items: [], next_cursor: null }) })
    const history = createMemoryHistory({ initialEntries: ['/account/tokens'] })
    const subscribe = history.subscribe.bind(history)
    let held = false
    history.subscribe = (cb) => subscribe((e) => void (held || cb(e)))
    const client = makeQueryClient()
    render(<App history={history} client={client} />)
    await loaded()
    held = true
    live = false
    act(() => history.push('/sign-in?notice=signed_out'))
    await act(() => client.resetQueries({ queryKey: ['session'] }))
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(history.location.search).toBe('?notice=signed_out')
  })
})
