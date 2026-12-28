import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryHistory } from '@tanstack/react-router'
import { MutationObserver, onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/App'
import { ApiError, NetworkError, setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { resetSessionEnd } from '@/lib/session-end'
import { useSentSaves } from '@/lib/sign-out'
import { waitClickable } from '@/test/clickable'
import { fail, installApi, ok, session, signedIn, token, user, type Handler } from '@/test/fake-api'

// The browser's "no network" report stops no request (ADR-0116): Ledger often runs on the same machine.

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
  const count = (method: string, p: string) => calls.filter((c) => c.method === method && c.path === p).length
  /** For a request other than the menu's that ends the session. */
  const endSession = () => void (out = true)
  return { history, client, sent, count, endSession, user: userEvent.setup() }
}

const loaded = () => screen.findByRole('heading', { level: 1, name: 'Your API tokens' })
async function pressSignOut(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Account menu' }))
  await user.click(screen.getByRole('button', { name: 'Sign out' }))
}

/** A save as the screens make them: started offline, react-query holds it back until the network returns. */
function save(client: ReturnType<typeof makeQueryClient>, meta?: { readOnly: boolean }, refusal?: Error) {
  const send = vi.fn(async () => {
    if (refusal) throw refusal
    return 'saved'
  })
  const observer = new MutationObserver(client, { mutationFn: send, meta })
  act(() => void observer.mutate().catch(() => {}))
  return send
}
const question = () => screen.findByRole('alertdialog', { name: 'Sign out and discard what is not saved?' })

const SIGNED_OUT_UNKNOWN = 'Not confirmed: there is no connection to the server. It is not known whether you were signed out: reload the page to check.'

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
    expect(screen.getByText('Ledger could not be reached. What is missing here was not loaded before; it loads by itself when the network returns. Nothing can be saved until then.')).toBeInTheDocument()
    // One box says it: no banner, and the page's own part only names what is missing.
    expect(screen.queryByText(/You are offline\. Pages keep/)).toBeNull()
    expect(screen.queryByText(/Cannot reach the server/)).toBeNull()
    expect(screen.getByText(/^Could not load .*\.$/)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1)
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

  it('reads a page with data again when the network returns', async () => {
    const { count } = open('/account/tokens')
    await loaded()
    await screen.findByText(token().name)
    const before = count('GET', '/api/v1/auth/tokens')
    online(false)
    online(true)
    await waitFor(() => expect(count('GET', '/api/v1/auth/tokens')).toBe(before + 1))
  })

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
    expect(await screen.findByText(SIGNED_OUT_UNKNOWN)).toHaveAttribute('role', 'alert')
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
    expect(await within(q).findByText(SIGNED_OUT_UNKNOWN)).toBeInTheDocument()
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

/** An answer the test gives later: the request is on its way until then. */
function held() {
  let resolve: (r: ReturnType<typeof ok>) => void = () => {}
  let reject: (e: Error) => void = () => {}
  const handler: Handler = () =>
    new Promise((yes, no) => {
      resolve = yes
      reject = no
    })
  return {
    handler,
    accept: (r: ReturnType<typeof ok> = { status: 204 }) => act(async () => resolve(r)),
    drop: () => act(async () => reject(new TypeError('no connection'))),
  }
}

const ME = user()
const OTHER_ADMIN = user({ id: '01JD3Y4C8V9M2Q7W5R6T0XZCAR', username: 'carol' })
const current = session().session
const DISABLE_TEXT = 'You are signed out at once, here and everywhere else, and your API tokens stop working. Only another administrator can enable the account again.'
const ONE = '1 change is not saved yet, waiting for the network. Signing out now discards it.'
const SENT = 'What was waiting has been sent. Choose Cancel to check that it was saved.'
const refused = new ApiError(409, { message: 'It was changed elsewhere' })
const SESSION_TEXT = 'You will be signed out of this browser and taken to the sign-in page.'
const LATE = 'You signed out. 1 change made while you were signing out was not confirmed as saved. Check it after you sign in.'
const LATE_TWO = 'You signed out. 2 changes made while you were signing out were not confirmed as saved. Check them after you sign in.'
const LATE_DISABLED = 'Your account is disabled. 1 change made meanwhile was not confirmed as saved.'

/** The three places that sign the person out, each up to its question. */
const PLACES = [
  {
    place: 'the account menu',
    path: '/account/tokens',
    title: 'Sign out and discard what is not saved?',
    asks: ONE,
    confirm: 'Sign out and discard',
    plainTitle: 'Sign out?',
    plain: '',
    plainConfirm: 'Sign out',
    late: LATE,
    request: SIGN_OUT,
    accepted: ok(undefined, 204),
    failure: SIGNED_OUT_UNKNOWN,
    ask: async (u: ReturnType<typeof userEvent.setup>) => {
      await loaded()
      return () => pressSignOut(u)
    },
  },
  {
    place: 'the Sessions page',
    path: '/account/sessions',
    title: 'Sign out and discard what is not saved?',
    asks: ONE,
    confirm: 'Sign out and discard',
    plainTitle: 'Sign out of this session?',
    plain: SESSION_TEXT,
    plainConfirm: 'Sign out',
    late: LATE,
    request: `DELETE /api/v1/auth/sessions/${current.id}`,
    accepted: ok(undefined, 204),
    failure: SIGNED_OUT_UNKNOWN,
    ask: async (u: ReturnType<typeof userEvent.setup>) => {
      const button = await screen.findByRole('button', { name: 'Sign out of this session' })
      return () => u.click(button)
    },
  },
  {
    place: 'disabling your own account',
    path: '/settings/users',
    title: 'Disable your account and discard what is not saved?',
    asks: `1 change is not saved yet, waiting for the network. Disabling your account discards it. ${DISABLE_TEXT}`,
    confirm: 'Disable and discard',
    plainTitle: 'Disable your own account?',
    plain: DISABLE_TEXT,
    plainConfirm: 'Disable my account',
    request: `PATCH /api/v1/users/${ME.id}`,
    accepted: ok({ ...ME, disabled: true, version: 2 }),
    failure: 'Not confirmed: there is no connection to the server. It is not known whether your account was disabled: reload the page to check.',
    late: LATE_DISABLED,
    ask: async (u: ReturnType<typeof userEvent.setup>) => {
      const trigger = await screen.findByRole('button', { name: 'Actions for alice' })
      await waitClickable(trigger)
      return async () => {
        await u.click(trigger)
        await u.click(await screen.findByRole('menuitem', { name: 'Disable' }))
      }
    },
  },
]

describe.each(PLACES)('signing out from $place while a change waits', (p) => {
  async function start() {
    const answer = held()
    const app = open(p.path, {
      'GET /api/v1/auth/sessions': ok({ items: [current] }),
      'GET /api/v1/users': ok({ items: [ME, OTHER_ADMIN], next_cursor: null }),
      [p.request]: answer.handler,
    })
    const press = await p.ask(app.user)
    const accept = async () => {
      app.endSession()
      await answer.accept(p.accepted)
    }
    return { ...app, press, answer: { ...answer, accept } }
  }
  const dialog = (name: string) => screen.findByRole('alertdialog', { name })

  it('asks with the number, Cancel focused, and Cancel keeps the change', async () => {
    const { user, client, press, count } = await start()
    online(false)
    const send = save(client)
    await press()
    const q = await dialog(p.title)
    expect(q).toHaveAccessibleDescription(p.asks)
    expect(within(q).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    const [method, path] = p.request.split(' ') as [string, string]
    expect(count(method, path)).toBe(0)
    online(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  })

  it('discards the change only on the second press, and says only that you signed out', async () => {
    const { user, client, press, answer } = await start()
    online(false)
    const send = save(client)
    await press()
    await user.click(within(await dialog(p.title)).getByRole('button', { name: p.confirm }))
    await answer.accept()
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument()
    online(true)
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(send).not.toHaveBeenCalled()
    expect(screen.queryByText(/not confirmed as saved/)).toBeNull()
  })

  it.each([
    ['a refused change as not saved', [refused], 'What was waiting has been sent. 1 change was not saved: It was changed elsewhere. Choose Cancel to check.'],
    ['a lost answer as not confirmed', [new NetworkError()], '1 change was not confirmed as saved: Cannot reach the server. Choose Cancel to check.'],
    ['a server error as not confirmed', [new ApiError(502, {})], '1 change was not confirmed as saved: The request failed. Choose Cancel to check.'],
    ['a 404 without Ledger’s body as not confirmed', [new ApiError(404, {})], '1 change was not confirmed as saved: The request failed. Choose Cancel to check.'],
    ['a 404 with another code as not confirmed', [new ApiError(404, { code: 'route_not_found', message: 'no route' })], '1 change was not confirmed as saved: no route. Choose Cancel to check.'],
    ['Ledger’s own 404 as not saved', [new ApiError(404, { code: 'not_found', message: 'no such resource' })], 'What was waiting has been sent. 1 change was not saved: no such resource. Choose Cancel to check.'],
    [
      'each kind with its own number',
      [refused, new NetworkError(), new NetworkError()],
      '1 change was not saved: It was changed elsewhere. 2 changes were not confirmed as saved: Cannot reach the server. Choose Cancel to check.',
    ],
  ])('names, of the changes sent meanwhile, %s', async (_, errors, text) => {
    const { user, client, press, answer } = await start()
    online(false)
    for (const e of errors) save(client, undefined, e)
    await press()
    await user.click(within(await dialog(p.title)).getByRole('button', { name: p.confirm }))
    online(true)
    await answer.drop()
    const after = await dialog(p.plainTitle)
    await waitFor(() => expect(after).toHaveAccessibleDescription([text, p.plain].join(' ').trim()))
  })

  it('closes and asks again after a failed try, without the old state', async () => {
    const { user, client, press, answer } = await start()
    online(false)
    save(client)
    await press()
    await user.click(within(await dialog(p.title)).getByRole('button', { name: p.confirm }))
    await answer.drop()
    await within(await dialog(p.title)).findByRole('alert')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    online(true)
    online(false)
    save(client)
    await press()
    await dialog(p.title)
    online(true)
    if (p.path === '/account/tokens') {
      // The account menu's question closes by itself again: the earlier press is forgotten.
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    } else {
      await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(`${SENT} ${p.plain}`))
    }
  })

  it('keeps the question and its number while on its way, then says there that it failed', async () => {
    const { user, client, press, answer } = await start()
    online(false)
    const send = save(client)
    await press()
    const q = await dialog(p.title)
    await user.click(within(q).getByRole('button', { name: p.confirm }))
    online(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(q).toBeInTheDocument()
    expect(q).toHaveAccessibleDescription(p.asks)
    await answer.drop()
    const after = await dialog(p.plainTitle)
    expect(await within(after).findByRole('alert')).toHaveTextContent(p.failure)
    expect(after).toHaveAccessibleDescription([SENT, p.plain].join(' ').trim())
    expect(within(after).getByRole('button', { name: p.plainConfirm })).toBeEnabled()
    expect(screen.queryByText('You signed out.')).toBeNull()
  })

  it('does not open with the error of the time before', async () => {
    const { user, client, press, answer } = await start()
    online(false)
    save(client)
    await press()
    await user.click(within(await dialog(p.title)).getByRole('button', { name: p.confirm }))
    await answer.drop()
    await within(await dialog(p.title)).findByRole('alert')
    online(true)
    await dialog(p.plainTitle)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    online(false)
    save(client)
    await press()
    expect(within(await dialog(p.title)).queryByRole('alert')).toBeNull()
  })

  it('says on the sign-in page that a change which started waiting during the sign-out was not saved', async () => {
    const { user, client, press, answer } = await start()
    online(false)
    save(client)
    await press()
    await user.click(within(await dialog(p.title)).getByRole('button', { name: p.confirm }))
    save(client)
    await answer.accept()
    expect(await screen.findByText(p.late)).toBeInTheDocument()
  })
})

describe('disabling your own account with nothing waiting', () => {
  it('marks its button as destructive', async () => {
    const { user } = open('/settings/users', { 'GET /api/v1/users': ok({ items: [ME, OTHER_ADMIN], next_cursor: null }) })
    await (await PLACES[2]!.ask(user))()
    const q = await screen.findByRole('alertdialog', { name: 'Disable your own account?' })
    expect(within(q).getByRole('button', { name: 'Disable my account' }).className).not.toContain('bg-primary')
  })
})

describe('a change that goes out while a sign-out that asked nothing is on its way', () => {
  it('is not said before the answer', async () => {
    const p = PLACES[1]!
    const answer = held()
    const { user, client } = open(p.path, { 'GET /api/v1/auth/sessions': ok({ items: [current] }), [p.request]: answer.handler })
    await (await p.ask(user))()
    const q = await screen.findByRole('alertdialog', { name: p.plainTitle })
    await user.click(within(q).getByRole('button', { name: p.plainConfirm }))
    online(false)
    const send = save(client)
    online(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(q).toHaveAccessibleDescription(p.plain)
    await answer.drop()
    await waitFor(() => expect(q).toHaveAccessibleDescription(`${SENT} ${p.plain}`))
  })
})

describe('what was sent while a question was open', () => {
  it('is forgotten once it closes, also for the first render of the next one', async () => {
    const client = makeQueryClient()
    const seen: boolean[] = []
    const { rerender } = renderHook(({ isOpen }) => void seen.push(useSentSaves(isOpen).any), {
      initialProps: { isOpen: true },
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    })
    // Without an app on the page, only the query library is told.
    act(() => onlineManager.setOnline(false))
    const send = save(client)
    act(() => onlineManager.setOnline(true))
    act(() => void client.getMutationCache().resumePausedMutations())
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(seen.at(-1)).toBe(true))
    rerender({ isOpen: false })
    seen.length = 0
    rerender({ isOpen: true })
    expect(seen).not.toContain(true)
  })
})

describe('a failed sign-out in the account menu', () => {
  it('is no longer shown in the menu once the question for a waiting change opens', async () => {
    const { user, client } = open('/account/tokens', { [SIGN_OUT]: down })
    await loaded()
    await pressSignOut(user)
    await screen.findByText(SIGNED_OUT_UNKNOWN)
    online(false)
    save(client)
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await question()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.queryByText(SIGNED_OUT_UNKNOWN)).toBeNull()
  })
})

describe('a change that starts waiting during a sign-out that asked nothing', () => {
  async function pressed() {
    const answer = held()
    const app = open('/account/tokens', { [SIGN_OUT]: answer.handler })
    await loaded()
    await pressSignOut(app.user)
    const accept = async () => {
      app.endSession()
      await answer.accept()
    }
    return { ...app, accept }
  }

  it('is said on the sign-in page', async () => {
    const { client, accept } = await pressed()
    online(false)
    save(client)
    save(client)
    await accept()
    expect(await screen.findByText(LATE_TWO)).toBeInTheDocument()
  })

  it('is said once: not after Back, nor when the sign-in page is loaded again', async () => {
    const { client, accept, history } = await pressed()
    online(false)
    save(client)
    await accept()
    await screen.findByText(LATE)
    expect(history.location.search).toBe('?notice=signed_out')
    act(() => history.push('/account/tokens'))
    await waitFor(() => expect(history.location.search).toContain('redirect='))
    expect(screen.queryByText(/not confirmed as saved/)).toBeNull()
    act(() => history.back())
    await waitFor(() => expect(history.location.search).toBe('?notice=signed_out'))
    expect(screen.queryByText(/not confirmed as saved/)).toBeNull()
    cleanup()
    open(history.location.href, { [SESSION]: fail(401, 'unauthenticated', 'x') })
    expect(await screen.findByText('You signed out.')).toBeInTheDocument()
    expect(screen.queryByText(/not confirmed as saved/)).toBeNull()
  })

  it('is not said when the server confirmed it meanwhile', async () => {
    const { client, accept } = await pressed()
    online(false)
    const send = save(client)
    online(true)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await accept()
    expect(await screen.findByText('You signed out.')).toBeInTheDocument()
  })
})

describe('the sign-in address', () => {
  it('says nothing about unsaved changes, whatever a link puts in it', async () => {
    open('/sign-in?notice=signed_out&unsaved=5', { [SESSION]: fail(401, 'unauthenticated', 'x') })
    expect(await screen.findByText('You signed out.')).toBeInTheDocument()
    expect(screen.queryByText(/not confirmed as saved/)).toBeNull()
  })
})

describe('a failed session check', () => {
  it('keeps its card, message and focus while it tries again', async () => {
    // Not a server's answer: its words differ from the ones shown when there is no error at all.
    let answer: Handler = down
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
