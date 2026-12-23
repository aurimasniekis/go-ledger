import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory } from '@tanstack/react-router'
import { MutationObserver, onlineManager } from '@tanstack/react-query'
import { App } from '@/App'
import { apiFetch, setCsrfToken } from '@/lib/api'
import { newPage, PERSON_KEY } from '@/lib/page-person'
import { makeQueryClient } from '@/lib/query'
import { resetSessionEnd } from '@/lib/session-end'
import { fail, installApi, ok, session, signedIn, token, type Handler } from '@/test/fake-api'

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
