import { screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, installApi, none, ok, renderApp, sess, session, signedIn } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const A = '01JD3Y4C8V9M2Q7W5R6T0XZB01'
const B = '01JD3Y4C8V9M2Q7W5R6T0XZB02'

// A 404 that is not Ledger's: a proxy with no route to it, or somebody else's error body.
const foreign = [
  ['without an error body', () => ({ status: 404, json: {} })],
  ['with another code', () => fail(404, 'route_not_found', 'no route')],
] as const

describe('sessions', () => {
  it('says when a session ends: when idle, and at the latest', async () => {
    installApi({ ...signedIn(), 'GET /api/v1/auth/sessions': ok({ items: [sess({ id: A, current: true, idle_expires_at: '2026-11-30T12:30:00Z', expires_at: '2026-11-30T17:01:00Z' })] }) })
    renderApp('/account/sessions')
    expect(await screen.findByText('2026-11-30 12:30 UTC if idle')).toBeInTheDocument()
    expect(screen.getByText(/^Latest/)).toHaveTextContent('Latest 2026-11-30 17:01 UTC')
    expect(screen.getByText('You are not signed in anywhere else.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'End all other sessions' })).not.toBeInTheDocument()
  })

  it('names the browser and keeps the raw text beside it', async () => {
    const ua = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0'
    installApi({ ...signedIn(), 'GET /api/v1/auth/sessions': ok({ items: [sess({ id: B, user_agent: 'Other/2' }), sess({ id: A, current: true, user_agent: ua })] }) })
    renderApp('/account/sessions')
    expect(await screen.findByText('Firefox 146 on Linux')).toHaveAttribute('title', ua)
    expect(screen.getByText('Unknown browser')).toHaveAttribute('title', 'Other/2')
    // This session comes first, whatever the server's order.
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('This session')
  })

  it.each([
    ['an administrator', undefined],
    ['a read-only user', ['commitments:read']],
  ])('ends all other sessions for %s after asking, and says how many', async (_, grants) => {
    const user = userEvent.setup()
    let ended = false
    const calls = installApi({
      ...signedIn(undefined, grants),
      'GET /api/v1/auth/sessions': () => ok({ items: [sess({ id: A, current: true }), ...(ended ? [] : [sess({ id: B }), sess({ id: 'x3' })])] }),
      'POST /api/v1/auth/sessions/end-others': () => {
        ended = true
        return ok({ sessions_ended: 2 })
      },
    })
    renderApp('/account/sessions')
    await user.click(await screen.findByRole('button', { name: 'End all other sessions' }))
    const dlg = await screen.findByRole('alertdialog', { name: 'End all other sessions?' })
    expect(dlg).toHaveAccessibleDescription(/This one stays signed in.*API tokens.*keep working/)
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
    await user.click(within(dlg).getByRole('button', { name: 'End other sessions' }))
    expect(await screen.findByText('2 other sessions were ended.')).toBeInTheDocument()
    expect(await screen.findByText('You are not signed in anywhere else.')).toBeInTheDocument()
    // The button that asked is gone; focus is on the page heading.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sessions' })).toHaveFocus())
  })

  it('keeps the question open with the error when the others could not be ended', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/sessions': ok({ items: [sess({ id: A, current: true }), sess({ id: B })] }),
      'POST /api/v1/auth/sessions/end-others': fail(503, 'unavailable', 'database is busy'),
    })
    renderApp('/account/sessions')
    await user.click(await screen.findByRole('button', { name: 'End all other sessions' }))
    await user.click(await screen.findByRole('button', { name: 'End other sessions' }))
    expect(await within(screen.getByRole('alertdialog')).findByRole('alert')).toHaveTextContent('database is busy')
    expect(screen.queryByText(/sessions were ended\./)).not.toBeInTheDocument()
  })

  it('lists sessions, marks the current one and ends another after confirmation', async () => {
    const user = userEvent.setup()
    let ended = false
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/auth/sessions': () => ok({ items: [sess({ id: A, current: true }), ...(ended ? [] : [sess({ id: B, user_agent: 'Other/2', address: '198.51.100.7' })])] }),
      ['DELETE /api/v1/auth/sessions/' + B]: () => {
        ended = true
        return none()
      },
    })
    renderApp('/account/sessions')
    expect(await screen.findByText('This session')).toBeInTheDocument()
    expect(screen.getByTitle('Other/2')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /End the session on Unknown browser from 198.51.100.7/ }))
    const dlg = await screen.findByRole('alertdialog', { name: 'End this session?' })
    await user.click(within(dlg).getByRole('button', { name: 'End session' }))
    expect(await screen.findByRole('heading', { name: 'Sessions' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTitle('Other/2')).not.toBeInTheDocument())
    expect(calls.find((c) => c.method === 'DELETE')!.headers['X-CSRF-Token']).toBe('csrf-abc')
  })

  it('ending the current session signs out and goes to sign-in', async () => {
    const user = userEvent.setup()
    let out = false
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/session': () => (out ? fail(401, 'unauthenticated', 'sign in') : ok(session())),
      'GET /api/v1/auth/sessions': ok({ items: [sess({ id: A, current: true })] }),
      ['DELETE /api/v1/auth/sessions/' + A]: () => {
        out = true
        return none()
      },
    })
    renderApp('/account/sessions')
    await user.click(await screen.findByRole('button', { name: 'Sign out of this session' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    expect(await screen.findByText('You signed out.')).toBeInTheDocument()
  })

  it('takes a session that had already ended off the list', async () => {
    const user = userEvent.setup()
    let gone = false
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/sessions': () => ok({ items: [sess({ id: A, current: true }), ...(gone ? [] : [sess({ id: B, user_agent: 'Other/2' })])] }),
      ['DELETE /api/v1/auth/sessions/' + B]: () => {
        gone = true
        return fail(404, 'not_found', 'no such session')
      },
    })
    renderApp('/account/sessions')
    await user.click(await screen.findByRole('button', { name: /End the session on/ }))
    const ask = await screen.findByRole('alertdialog')
    await user.click(within(ask).getByRole('button', { name: 'End session' }))
    expect(await within(ask).findByRole('alert')).toHaveTextContent('no such session')
    await waitFor(() => expect(screen.queryByTitle('Other/2')).not.toBeInTheDocument())
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }))
    // The button that asked went with the row.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sessions' })).toHaveFocus())
  })

  it.each(foreign)('does not take a session for ended on a 404 %s', async (_, reply) => {
    const user = userEvent.setup()
    const calls = installApi({ ...signedIn(), 'GET /api/v1/auth/sessions': ok({ items: [sess({ id: B, user_agent: 'Other/2' })] }), ['DELETE /api/v1/auth/sessions/' + B]: reply })
    renderApp('/account/sessions')
    await user.click(await screen.findByRole('button', { name: /End the session on/ }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'End session' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Not confirmed')
    // The list is read again, to be checked; the row is still in it.
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path === '/api/v1/auth/sessions')).toHaveLength(2))
    expect(screen.getByTitle('Other/2')).toBeInTheDocument()
  })

  it('shows a failed end-session without removing the row', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/sessions': ok({ items: [sess({ id: B, user_agent: 'Other/2' })] }),
      ['DELETE /api/v1/auth/sessions/' + B]: fail(404, 'not_found', 'no such session'),
    })
    renderApp('/account/sessions')
    await user.click(await screen.findByRole('button', { name: /End the session on/ }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'End session' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('no such session')
    expect(screen.getByTitle('Other/2')).toBeInTheDocument()
  })
})
