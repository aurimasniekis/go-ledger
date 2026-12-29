import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory } from '@tanstack/react-router'
import { MutationObserver, onlineManager } from '@tanstack/react-query'
import { App } from '@/App'
import { apiFetch, setCsrfToken } from '@/lib/api'
import { adoptPerson, newPage, pageGone, PERSON_KEY, resetPagePerson, stillThisPersons, TAB_KEY } from '@/lib/page-person'
import { makeQueryClient } from '@/lib/query'
import { resetSessionEnd } from '@/lib/session-end'
import { waitClickable } from '@/test/clickable'
import { fail, installApi, none, ok, sess, session, signedIn, token, user as mkUser, type Handler } from '@/test/fake-api'
import type { CurrentSession } from '@/lib/types'

// Somebody else signs in from another tab of the same browser (ADR-0117): no 401 occurs, the cookie is just theirs.

const bob = session({ user_id: '01JD3Y4C8V9M2Q7W5R6T0XZBNB', csrf_token: 'csrf-bob' })

let load: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  load = vi.spyOn(newPage, 'load').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
  resetSessionEnd()
  setCsrfToken(null)
})

function server(routes: Record<string, Handler> = {}) {
  const state = { as: session(), live: true }
  const calls = installApi({
    ...signedIn(),
    'GET /api/v1/auth/tokens': ok({ items: [token({ name: 'alice backup' })], next_cursor: null }),
    'GET /api/v1/auth/session': () => (state.live ? ok(state.as) : fail(401, 'unauthenticated', 'invalid credentials')),
    'POST /api/v1/things': ok({}),
    ...routes,
  })
  return { calls, state }
}

async function open(path = '/account/tokens') {
  const client = makeQueryClient()
  render(<App history={createMemoryHistory({ initialEntries: [path] })} client={client} />)
  await screen.findByRole('table', { name: 'Your API tokens' })
  return { client, user: userEvent.setup() }
}

/** What another tab of this browser does when somebody signs in there. */
function signInElsewhere(id: string) {
  localStorage.setItem(PERSON_KEY, id)
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: PERSON_KEY })))
}

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 200)))
const save = () => apiFetch('/api/v1/things', { method: 'POST', json: { name: 'typed by alice' } })

/** A save started while the browser reports no network: it waits to be sent. */
async function waitingSave(client: ReturnType<typeof makeQueryClient>) {
  act(() => onlineManager.setOnline(false))
  const m = new MutationObserver(client, { mutationFn: save })
  void m.mutate()
  await waitFor(() => expect(m.getCurrentResult().isPaused).toBe(true))
}

describe('the server refuses a request made for another person', () => {
  const refused = () => fail(409, 'signed_in_user_changed', 'another user is signed in; nothing was read or changed')

  it('names the user the page holds on every request once it holds one', async () => {
    const { calls } = server()
    await open()
    await save()
    const of = (path: string) => calls.find((c) => c.path === path)!.headers['X-Ledger-User']
    expect(of('/api/v1/auth/session')).toBeUndefined()
    expect(of('/api/v1/auth/tokens')).toBe(session().user_id)
    expect(of('/api/v1/things')).toBe(session().user_id)
  })

  it.each(['GET', 'POST'])('replaces the page on a refused %s, which never settles', async (method) => {
    const { calls } = server({ [`${method} /api/v1/refused`]: refused })
    await open()
    const settled = vi.fn()
    void apiFetch('/api/v1/refused', { method }).then(settled, settled)
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    expect(document.body).not.toBeVisible()
    await settle()
    expect(settled).not.toHaveBeenCalled()
    const asked = calls.length
    void save()
    await settle()
    expect(calls.length).toBe(asked)
  })
})

describe('the retry after a password check', () => {
  it('names the person again, and replaces the page when it is refused as somebody else’s', async () => {
    let n = 0
    const { calls } = server({
      'POST /api/v1/things': () => (n++ === 0 ? fail(403, 'reauthentication_required', 'Confirm your password.') : fail(409, 'signed_in_user_changed', 'another user is signed in')),
      'POST /api/v1/auth/reauthenticate': ok(session()),
    })
    const { user } = await open()
    const settled = vi.fn()
    act(() => void save().then(settled, settled))
    const prompt = await screen.findByRole('dialog', { name: /Confirm/ })
    await user.type(await within(prompt).findByLabelText('Password'), 'a long password')
    await user.click(within(prompt).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    await settle()
    expect(settled).not.toHaveBeenCalled()
    expect(calls.filter((c) => c.path === '/api/v1/things').map((c) => c.headers['X-Ledger-User'])).toEqual([session().user_id, session().user_id])
  })
})

describe('another person signs in from another tab', () => {
  it('replaces an idle page at once, and nothing of it is sent any more', async () => {
    const { calls, state } = server()
    const { client } = await open()
    await waitingSave(client)
    await settle()
    const asked = calls.length
    state.as = bob
    signInElsewhere(bob.user_id)
    expect(load).toHaveBeenCalledTimes(1)
    expect(document.body).not.toBeVisible()
    act(() => onlineManager.setOnline(true))
    void client.invalidateQueries()
    void save()
    await settle()
    expect(calls.length).toBe(asked)
  })

  it('sends nothing when the tabs’ notice has not arrived yet', async () => {
    const { calls, state } = server()
    const { client } = await open()
    await waitingSave(client)
    await settle()
    const asked = calls.length
    state.as = bob
    localStorage.setItem(PERSON_KEY, bob.user_id)
    act(() => onlineManager.setOnline(true))
    await settle()
    expect(calls.length).toBe(asked)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('replaces the page when only the session check says so, and takes no token of theirs', async () => {
    const { calls, state } = server()
    const { client } = await open()
    state.as = bob
    void client.invalidateQueries({ queryKey: ['session'] })
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    expect(client.getQueryData(['session'])).toMatchObject({ user_id: session().user_id })
    const asked = calls.length
    void save()
    await settle()
    expect(calls.length).toBe(asked)
    expect(localStorage.getItem(PERSON_KEY)).toBe(bob.user_id)
  })

  it('does not show an answer that arrives after they signed in', async () => {
    let answer = () => {}
    let name = 'alice backup'
    server({ 'GET /api/v1/auth/tokens': () => ok({ items: [token({ name })], next_cursor: null }) })
    const { client } = await open()
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => {
      const res = await real(...a)
      await new Promise<void>((r) => (answer = r))
      return res
    })
    name = 'bob export'
    void client.invalidateQueries({ queryKey: ['my-tokens'] })
    await settle()
    signInElsewhere(bob.user_id)
    await act(async () => answer())
    await settle()
    expect(document.body.textContent).not.toContain('bob export')
  })

  it('drops a page that was kept for what was typed on it', async () => {
    const { state } = server()
    const { client, user } = await open()
    await user.click(screen.getByRole('button', { name: /Create token/ }))
    await user.type(await screen.findByLabelText('Name'), 'typed by alice')
    state.live = false
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    await waitFor(() => expect(document.querySelector('[data-session-ended]')).not.toBeNull())
    signInElsewhere(bob.user_id)
    expect(load).toHaveBeenCalledTimes(1)
    expect(document.body).not.toBeVisible()
  })

  it('keeps the page when the same person signs in again, with the new token', async () => {
    const { calls, state } = server()
    const { client } = await open()
    state.as = session({ csrf_token: 'csrf-again' })
    signInElsewhere(session().user_id)
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
    await act(() => save())
    expect(load).not.toHaveBeenCalled()
    expect(calls.at(-1)!.headers['X-CSRF-Token']).toBe('csrf-again')
  })
})

describe('a tab that is at sign-in', () => {
  const OLD = '/account/tokens?q=private+therapy'
  const atSignIn = `/sign-in?redirect=${encodeURIComponent(OLD)}`
  // The app under test keeps its address in memory; the browser's own says which document was loaded.
  beforeEach(() => window.history.replaceState(null, '', '/sign-in'))
  afterEach(() => window.history.replaceState(null, '', '/'))

  function mount(path: string) {
    const history = createMemoryHistory({ initialEntries: [path] })
    const client = makeQueryClient()
    render(<App history={history} client={client} />)
    return { history, client, user: userEvent.setup() }
  }

  /** The first person's session ends under their open page, which leaves for sign-in with the way back. */
  async function ended(routes: Record<string, Handler> = {}) {
    const s = server(routes)
    const page = mount(OLD)
    await screen.findByRole('table', { name: 'Your API tokens' })
    s.state.live = false
    await act(() => page.client.invalidateQueries({ queryKey: ['session'] }))
    await screen.findByRole('heading', { name: 'Sign in' })
    expect(page.history.location.search).toContain('private')
    return { ...s, ...page }
  }

  it('does not open the first person’s address for another who signed in elsewhere', async () => {
    const { calls, state, client, history } = await ended()
    state.as = bob
    state.live = true
    signInElsewhere(bob.user_id)
    expect(load).not.toHaveBeenCalled()
    const asked = calls.filter((c) => c.path === '/api/v1/auth/tokens').length
    void client.invalidateQueries({ queryKey: ['session'] }) // what focusing the tab does
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    await settle()
    expect(history.location.pathname).toBe('/sign-in')
    expect(calls.filter((c) => c.path === '/api/v1/auth/tokens')).toHaveLength(asked)
  })

  it('does not open it either when another signs in on this page', async () => {
    const { history, user } = await ended({ 'POST /api/v1/auth/sign-in': ok(bob) })
    await user.type(await screen.findByLabelText('Username'), 'bob')
    await user.type(screen.getByLabelText('Password'), 'a long password')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    expect(history.location.pathname).toBe('/sign-in')
  })

  it('remembers it over a reload, and over the trip to an identity provider', async () => {
    sessionStorage.setItem(TAB_KEY, session().user_id)
    const { state } = server()
    state.as = bob
    const { history } = mount(atSignIn)
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    expect(history.location.pathname).toBe('/sign-in')
  })

  it('returns the same person to where they were', async () => {
    sessionStorage.setItem(TAB_KEY, session().user_id)
    server()
    const { history } = mount(atSignIn)
    await screen.findByRole('table', { name: 'Your API tokens' })
    expect(history.location.href).toContain('q=private')
    expect(load).not.toHaveBeenCalled()
  })

  const alice = session().user_id

  /** A link of the first person's, opened in a new tab while signed out, in the browser that last held them. */
  async function newTab(path = OLD) {
    localStorage.setItem(PERSON_KEY, alice)
    const s = server({
      'POST /api/v1/auth/sign-in': () => {
        s.state.live = true
        return ok(s.state.as)
      },
    })
    s.state.live = false
    const page = mount(path)
    await screen.findByRole('heading', { name: 'Sign in' })
    return { ...s, ...page }
  }

  async function signInHere(user: ReturnType<typeof userEvent.setup>) {
    await user.type(await screen.findByLabelText('Username'), 'someone')
    await user.type(screen.getByLabelText('Password'), 'a long password')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
  }

  it('does not open a link opened while signed out for another who signs in on this page', async () => {
    const { state, history, user } = await newTab()
    // What a sign-in that loads a new document (single sign-on) is checked against; nothing of it is in the address.
    expect(sessionStorage.getItem(TAB_KEY)).toBe(alice)
    expect(history.location.href).not.toContain(alice)
    state.as = bob
    await signInHere(user)
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    expect(history.location.pathname).toBe('/sign-in')
  })

  it('does not open it either when another signed in elsewhere first', async () => {
    const { calls, state, client, history } = await newTab()
    state.as = bob
    state.live = true
    signInElsewhere(bob.user_id)
    void client.invalidateQueries({ queryKey: ['session'] })
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    await settle()
    expect(history.location.pathname).toBe('/sign-in')
    expect(calls.filter((c) => c.path === '/api/v1/auth/tokens')).toHaveLength(0)
  })

  it('opens it for the same person', async () => {
    const { history, user } = await newTab()
    await signInHere(user)
    await screen.findByRole('table', { name: 'Your API tokens' })
    expect(history.location.href).toContain('q=private')
    expect(load).not.toHaveBeenCalled()
  })

  it('checks single sign-on against the sign-in entry’s owner, also when the tab has held another since', async () => {
    const s = server()
    s.state.live = false
    // Back to alice's sign-in entry: bob has signed in on this tab and out again since.
    sessionStorage.setItem(TAB_KEY, bob.user_id)
    localStorage.setItem(PERSON_KEY, bob.user_id)
    const history = createMemoryHistory()
    history.replace(atSignIn, { wayBackOwner: alice })
    render(<App history={history} client={makeQueryClient()} />)
    await waitFor(() => expect(sessionStorage.getItem(TAB_KEY)).toBe(alice))
  })

  it.each([
    ['the person the tab held before', session()],
    ['the person the browser holds', bob],
  ])('gives an address to nobody when the tab and the browser name different people: %s gets Home', async (_, who) => {
    // Alice signed out in this tab; bob signed in and out in another, then opened an address of their own here.
    sessionStorage.setItem(TAB_KEY, alice)
    localStorage.setItem(PERSON_KEY, bob.user_id)
    const s = server({ 'POST /api/v1/auth/sign-in': () => ((s.state.live = true), ok(who)) })
    s.state.as = who
    s.state.live = false
    const { history, user } = mount(atSignIn)
    await signInHere(user)
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    await settle()
    expect(history.location.pathname).toBe('/sign-in')
    expect(s.calls.filter((c) => c.path === '/api/v1/auth/tokens')).toHaveLength(0)
  })

  /** Another signs in while this tab waits; it is then taken to Home by the address bar, and Back is pressed. */
  async function backAfter(who: CurrentSession, page: Awaited<ReturnType<typeof newTab>>) {
    page.state.as = who
    page.state.live = true
    window.history.replaceState(null, '', '/') // the document at Home, which is left be
    act(() => page.history.push('/'))
    await waitFor(() => expect(sessionStorage.getItem(TAB_KEY)).toBe(who.user_id))
    await settle()
    const asked = page.calls.filter((c) => c.path === '/api/v1/auth/tokens').length
    act(() => page.history.back())
    await settle()
    return () => page.calls.filter((c) => c.path === '/api/v1/auth/tokens').length - asked
  }

  it.each([
    ['whose page had ended', () => ended()],
    ['which was opened while signed out', () => newTab()],
    ['which was opened at the sign-in address itself', () => newTab(atSignIn)],
  ])('does not give another the first person’s address by Back, in a tab %s', async (_, start) => {
    const page = await start()
    const asked = await backAfter(bob, page)
    expect(page.history.location.pathname).toBe('/')
    expect(asked()).toBe(0)
    expect(load).not.toHaveBeenCalled()
  })

  it('takes the same person back to where they were by Back', async () => {
    const page = await newTab()
    await backAfter(session(), page)
    expect(await screen.findByRole('table', { name: 'Your API tokens' })).toBeInTheDocument()
    expect(page.history.location.href).toContain('q=private')
  })

  it('loads Home once: the new page there is not replaced again, even when the tab cannot write', async () => {
    sessionStorage.setItem(TAB_KEY, session().user_id)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    window.history.replaceState(null, '', '/')
    expect(adoptPerson(bob.user_id)).toBe(true)
    expect(load).not.toHaveBeenCalled()
  })
})

describe('a browser that keeps its storage to itself', () => {
  const refuse = () => {
    throw new DOMException('refused', 'QuotaExceededError')
  }

  it.each([
    ['writing', false],
    ['writing and removing', true],
  ])('does not reload without end when it refuses %s but still reads an earlier id', async (_, removing) => {
    localStorage.setItem(PERSON_KEY, bob.user_id)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse)
    if (removing) vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(refuse)
    const { calls } = server()
    await open()
    await save()
    await save()
    expect(load).not.toHaveBeenCalled()
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(2)
    vi.restoreAllMocks() // the clean-up removes what is stored
  })

  it('works when it cannot even be read', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse)
    server()
    await open()
    await save()
    expect(pageGone()).toBe(false)
  })
})

describe('the other ways a page learns it is not this person’s', () => {
  it('checks again when the browser shows the page from its cache', async () => {
    server()
    await open()
    localStorage.setItem(PERSON_KEY, bob.user_id)
    window.dispatchEvent(new Event('pageshow'))
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('takes no session answer that somebody signed in after', () => {
    resetPagePerson()
    const before = null
    localStorage.setItem(PERSON_KEY, bob.user_id)
    expect(adoptPerson(session().user_id, before)).toBe(false)
    expect(stillThisPersons()).toBe(false)
    expect(load).toHaveBeenCalledTimes(1)
  })
})

describe('after this person signed out here, the next one may be anybody', () => {
  const ways: [string, () => Promise<void>][] = [
    [
      'the account menu',
      async () => {
        const { state } = server({ 'POST /api/v1/auth/sign-out': () => ((state.live = false), none()) })
        const { user } = await open()
        await user.click(screen.getByRole('button', { name: 'Account menu' }))
        await user.click(screen.getByRole('button', { name: 'Sign out' }))
      },
    ],
    [
      'the session list',
      async () => {
        const id = '01JD3Y4C8V9M2Q7W5R6T0XZB01'
        const { state } = server({
          'GET /api/v1/auth/sessions': ok({ items: [sess({ id, current: true })] }),
          ['DELETE /api/v1/auth/sessions/' + id]: () => ((state.live = false), none()),
        })
        render(<App history={createMemoryHistory({ initialEntries: ['/account/sessions'] })} client={makeQueryClient()} />)
        const user = userEvent.setup()
        await user.click(await screen.findByRole('button', { name: 'Sign out of this session' }))
        await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Sign out' }))
      },
    ],
    [
      'disabling your own account',
      async () => {
        const alice = mkUser()
        const other = mkUser({ id: '01JD3Y4C8V9M2Q7W5R6T0XZCAR', username: 'carol' })
        const { state } = server({
          'GET /api/v1/users': ok({ items: [alice, other], next_cursor: null }),
          ['PATCH /api/v1/users/' + alice.id]: () => ((state.live = false), ok({ ...alice, disabled: true, version: 2 })),
        })
        render(<App history={createMemoryHistory({ initialEntries: ['/settings/users'] })} client={makeQueryClient()} />)
        const user = userEvent.setup()
        const trigger = await screen.findByRole('button', { name: 'Actions for alice' })
        await waitClickable(trigger)
        await user.click(trigger)
        await user.click(await screen.findByRole('menuitem', { name: 'Disable' }))
        await user.click(await screen.findByRole('button', { name: 'Disable my account' }))
      },
    ],
  ]

  it.each(ways)('by %s: the sign-in page stays when somebody else signs in elsewhere', async (_, signOut) => {
    await signOut()
    await screen.findByRole('heading', { name: 'Sign in' })
    signInElsewhere(bob.user_id)
    expect(load).not.toHaveBeenCalled()
  })
})
