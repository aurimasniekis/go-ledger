import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryHistory } from '@tanstack/react-router'
import { focusManager, onlineManager } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/App'
import { setCsrfToken } from '@/lib/api'
import { newPage, resetPagePerson } from '@/lib/page-person'
import { makeQueryClient } from '@/lib/query'
import { noteRefusal, resetSessionEnd, sessionEnd } from '@/lib/session-end'
import { waitClickable } from '@/test/clickable'
import { fail, installApi, ok, session, signedIn, user as listed, type Handler } from '@/test/fake-api'

// A save that waits for the network when the session ends is never sent, and never dropped without being named.

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
  resetSessionEnd()
  resetPagePerson()
  localStorage.clear()
  sessionStorage.clear()
  setCsrfToken(null)
})

const BOB = listed({ id: '01JD3Y4C8V9M2Q7W5R6T0XZBOB', username: 'bob', role: 'read-only' })
const OTHER = session({ user_id: '01JD3Y4C8V9M2Q7W5R6T0XZCAR', csrf_token: 'csrf-carol' })
const WRITE = 'PATCH /api/v1/users/' + BOB.id

async function open(write: Handler = ok({ ...BOB, disabled: true, version: 2 })) {
  const state = { live: true, as: session() }
  const calls = installApi({
    ...signedIn(),
    'GET /api/v1/auth/session': () => (state.live ? ok(state.as) : fail(401, 'unauthenticated', 'authentication required')),
    'GET /api/v1/users': ok({ items: [listed(), BOB], next_cursor: null }),
    'GET /api/v1/auth/methods': ok({ password: { enabled: true }, oidc: { enabled: false, name: null, authorize_url: null } }),
    'POST /api/v1/auth/sign-in': () => ((state.live = true), ok(state.as)),
    [WRITE]: write,
  })
  const client = makeQueryClient()
  const history = createMemoryHistory({ initialEntries: ['/settings/users'] })
  render(<App history={history} client={client} />)
  const user = userEvent.setup()
  await screen.findByRole('table', { name: 'Users' })
  const writes = () => calls.filter((c) => c.method !== 'GET' && !c.path.includes('/auth/'))
  const end = async () => {
    state.live = false
    await act(() => client.invalidateQueries({ queryKey: ['session'] }))
  }
  return { client, user, state, writes, end, history }
}

/** A press with no form and nothing typed: disabling bob. */
async function disableBob(user: ReturnType<typeof userEvent.setup>) {
  const trigger = await screen.findByRole('button', { name: 'Actions for bob' })
  await waitClickable(trigger)
  await user.click(trigger)
  await user.click(await screen.findByRole('menuitem', { name: 'Disable' }))
}
const notice = async () => (await screen.findByText('Your session ended')).closest<HTMLElement>('[data-session-ended]')!
const NAMED = 'Was waiting to be sent, and is not saved: The disabling of bob.'
const UNKNOWN = 'Was waiting to be sent, and Ledger does not know if it was saved: The disabling of bob. Check after you sign in.'
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 100)))

/** Signs in again from the held page, and waits for the page that follows. */
async function signInAgain(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(await notice()).getByRole('button', { name: 'Sign in again' }))
  await user.type(await screen.findByLabelText('Username'), 'someone')
  await user.type(screen.getByLabelText('Password'), 'a long password')
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
}

describe('a save waiting when the session ends', () => {
  it('keeps the page and names it, and is not sent after the same person signs in', async () => {
    const { user, writes, end, history } = await open()
    act(() => onlineManager.setOnline(false))
    await disableBob(user)
    await end()
    expect(await notice()).toHaveTextContent(NAMED)
    expect(await notice()).not.toHaveTextContent('Your changes on this page')
    // The network returns while the page is kept.
    act(() => onlineManager.setOnline(true))
    await settle()
    expect(writes()).toEqual([])
    await signInAgain(user)
    await screen.findByRole('table', { name: 'Users' })
    await settle()
    expect(writes()).toEqual([])
    expect(history.location.pathname).toBe('/settings/users')
  })

  it('is not sent as another person who signs in afterwards', async () => {
    const { user, state, writes, end } = await open()
    vi.spyOn(newPage, 'load').mockImplementation(() => {})
    act(() => onlineManager.setOnline(false))
    await disableBob(user)
    await end()
    expect(await notice()).toHaveTextContent(NAMED)
    state.as = OTHER
    await signInAgain(user)
    act(() => onlineManager.setOnline(true))
    await settle()
    expect(writes()).toEqual([])
  })

  it('is named beside the typed text that was not saved', async () => {
    const { user, end } = await open()
    act(() => onlineManager.setOnline(false))
    await user.click(screen.getByRole('button', { name: 'Add user' }))
    const dlg = within(await screen.findByRole('dialog', { name: 'Add a user' }))
    await user.type(dlg.getByLabelText('Username'), 'carol')
    await user.click(dlg.getByRole('button', { name: 'Add user' }))
    await end()
    expect(await notice()).toHaveTextContent('Your changes on this page were not saved.')
    expect(await notice()).toHaveTextContent('Was waiting to be sent, and is not saved: The user.')
  })

  it('is named when it is sent as the network returns and refused for the ended session', async () => {
    const refused = fail(401, 'unauthenticated', 'authentication required')
    const { user, state, writes } = await open(() => ((state.live = false), refused))
    act(() => onlineManager.setOnline(false))
    await disableBob(user)
    act(() => onlineManager.setOnline(true))
    expect(await notice()).toHaveTextContent(NAMED)
    expect(writes()).toHaveLength(1)
  })

  // The network returns, the save goes out, and the window's read is refused before the save is answered.
  async function refusedReadFirst() {
    let answer!: (end: 'saved' | 'refused' | 'lost') => void
    const slow = new Promise<'saved' | 'refused' | 'lost'>((r) => (answer = r))
    const opened = await open(async () => {
      const end = await slow
      if (end === 'lost') throw new TypeError('Failed to fetch')
      return end === 'saved' ? ok({ ...BOB, disabled: true, version: 2 }) : fail(401, 'unauthenticated', 'authentication required')
    })
    const { user, state, writes, client } = opened
    act(() => onlineManager.setOnline(false))
    await disableBob(user)
    act(() => onlineManager.setOnline(true))
    await waitFor(() => expect(writes()).toHaveLength(1))
    state.live = false
    // The session is older than its stale time when the person comes back to the window.
    await act(() => client.invalidateQueries({ queryKey: ['session'], refetchType: 'none' }))
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    expect(await notice()).toHaveTextContent(UNKNOWN)
    expect(await notice()).not.toHaveTextContent('is not saved')
    return { ...opened, answer: async (end: 'saved' | 'refused' | 'lost') => (await act(async () => answer(end)), await settle()) }
  }

  it('is named when a read is refused while it is out, without claiming it was not saved', async () => {
    const { answer } = await refusedReadFirst()
    await answer('lost')
    expect(await notice()).toHaveTextContent(UNKNOWN)
    expect(await notice()).not.toHaveTextContent('is not saved')
  })

  it('moves to not saved when its own refusal arrives on the held page, and is named once', async () => {
    const { answer } = await refusedReadFirst()
    await answer('refused')
    expect(await notice()).toHaveTextContent(NAMED)
    expect(await notice()).not.toHaveTextContent('does not know')
    expect((await notice()).textContent!.match(/disabling of bob/g)).toHaveLength(1)
  })

  it('is no longer named when its own answer says it was saved', async () => {
    const { answer } = await refusedReadFirst()
    await answer('saved')
    expect(await notice()).not.toHaveTextContent('disabling of bob')
  })

  it('is named as not known, not as not saved, by a lost answer after a refusal elsewhere', async () => {
    const client = makeQueryClient()
    onlineManager.setOnline(false)
    const save = client.getMutationCache().build(client, { mutationFn: () => Promise.reject(new TypeError('Failed to fetch')), meta: { what: 'The merchant' } })
    const done = save.execute(undefined).catch(() => {})
    // The session has been refused elsewhere when the save goes out, and before the page has taken it in.
    noteRefusal('authentication required')
    onlineManager.setOnline(true)
    await client.resumePausedMutations()
    await done
    expect(sessionEnd().notSaved).toEqual([])
    expect(sessionEnd().notKnown).toEqual(['The merchant'])
  })

  it('leaves for sign-in at once when nothing waits', async () => {
    const { user, end, history } = await open()
    await disableBob(user)
    await settle()
    await end()
    await waitFor(() => expect(history.location.pathname).toBe('/sign-in'))
    expect(screen.queryByText('Your session ended', { selector: '[data-session-ended] p' })).toBeNull()
  })
})
