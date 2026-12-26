import { render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryHistory } from '@tanstack/react-router'
import { App } from '@/App'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, installApi, ok, renderApp, session, signedIn } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

describe('required-2FA gate', () => {
  const confined = session({ two_factor: { enabled: false, required: true, enrollment_required: true } })

  it('sends a confined session to enrolment and offers nothing else', async () => {
    installApi({
      ...signedIn(confined),
      'GET /api/v1/auth/two-factor': ok({ enabled: false, method: null, enabled_at: null, recovery_codes_remaining: 0, required: true, pending_enrollment_until: null }),
    })
    renderApp('/account/tokens')
    const heading = await screen.findByRole('heading', { name: 'Account security' })
    expect(screen.getByRole('note')).toHaveTextContent('requires two-factor');
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument()
    // The shell focuses the heading a frame after the navigation; a menu opened before that closes again.
    await waitFor(() => expect(heading).toHaveFocus())
    await userEvent.click(screen.getByRole('button', { name: 'Account menu' }))
    expect(screen.queryByRole('navigation', { name: 'Account' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Sessions' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Password' })).not.toBeInTheDocument()
  })

  it('tells a confined session that the bank connection was not completed, without keeping the code', async () => {
    // A redirect loop ends in React's update limit, which the router catches: only the console and the requests tell.
    const errors = vi.spyOn(console, 'error')
    const calls = installApi({
      ...signedIn(confined),
      'GET /api/v1/auth/two-factor': ok({ enabled: false, method: null, enabled_at: null, recovery_codes_remaining: 0, required: true, pending_enrollment_until: null }),
    })
    const history = createMemoryHistory({ initialEntries: ['/connections/callback?state=S3CRET&code=C0DE'] })
    render(<App history={history} />)
    expect(await screen.findByRole('heading', { name: 'Account security' })).toBeInTheDocument()
    expect(screen.getAllByRole('note').map((n) => n.textContent).join(' ')).toMatch(/bank connection was not completed/)
    expect(decodeURIComponent(history.location.href)).not.toMatch(/S3CRET|C0DE/)
    expect(history.location.pathname).toBe('/account/security')
    expect(calls.filter((c) => c.path === '/api/v1/bank-connections/complete')).toHaveLength(0)
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
  })

  const notEnrolled = ok({ enabled: false, method: null, enabled_at: null, recovery_codes_remaining: 0, required: true, pending_enrollment_until: null })
  const open = (path: string) => {
    const calls = installApi({ ...signedIn(confined), 'GET /api/v1/auth/two-factor': notEnrolled })
    const history = createMemoryHistory({ initialEntries: [path] })
    render(<App history={history} />)
    return { calls, history }
  }

  it.each(['/account/security/', '/account/security//', '/account/security/?x=1', '/Account/Security/'])('shows enrolment at %s', async (path) => {
    open(path)
    expect(await screen.findByRole('button', { name: 'Set up an authenticator' })).toBeInTheDocument()
    expect(screen.getByRole('note')).toHaveTextContent('requires two-factor')
    expect(screen.queryByRole('heading', { name: 'Password' })).not.toBeInTheDocument()
  })

  // A doubled slash is the same page to the router, which tidies the address.
  it.each(['//account/security', '/account//security', '/account/%73ecurity', '/account/tokens/', '/connections/'])(
    'ends on the enrolment page from %s and opens nothing else',
    async (path) => {
      const { calls, history } = open(path)
      expect(await screen.findByRole('button', { name: 'Set up an authenticator' })).toBeInTheDocument()
      await waitFor(() => expect(history.location.pathname).toBe('/account/security'))
      onlyEnrolmentAsked(calls)
    },
  )

  // Lookalikes that match no page are behind the gate like every address: they lead to enrolment and ask for nothing else.
  it.each(['/account/security/x', '/account/security.', '/account/securityx', '/account%2Fsecurity', '/account/security%2F', '/account/security%2F..%2Ftokens', '/account/security%3F', '/account/security/../tokens'])(
    'keeps %s closed',
    async (path) => {
      const { calls, history } = open(path)
      expect(await screen.findByRole('button', { name: 'Set up an authenticator' })).toBeInTheDocument()
      await waitFor(() => expect(history.location.pathname).toBe('/account/security'))
      expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument()
      onlyEnrolmentAsked(calls)
    },
  )

  const onlyEnrolmentAsked = (calls: { path: string }[]) => {
    expect(screen.queryByRole('heading', { name: 'Password' })).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument()
    const allowed = ['/api/v1/auth/session', '/api/v1/me', '/api/v1/auth/two-factor', '/api/v1/auth/methods']
    expect(calls.map((c) => c.path).filter((p) => !allowed.includes(p))).toEqual([])
  }

  it('once two-factor is set up after a bank return, says the connection has to be started again and links to Connections', async () => {
    const user = userEvent.setup()
    let pending = true
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/auth/session': () => ok(session({ two_factor: { enabled: !pending, required: true, enrollment_required: pending } })),
      'GET /api/v1/auth/two-factor': notEnrolled,
      'POST /api/v1/auth/two-factor/totp': ok({ secret: 'ABCDEFGH', otpauth_uri: 'otpauth://totp/x', expires_at: '2026-11-21T10:10:00Z' }, 201),
      'POST /api/v1/auth/two-factor/totp/confirm': () => {
        pending = false
        return ok({ recovery_codes: ['AAAA-BBBB-CCCC-DDDD'] })
      },
    })
    const history = createMemoryHistory({ initialEntries: ['/connections/callback?state=S3CRET&code=C0DE'] })
    render(<App history={history} />)
    const enrol = await screen.findByRole('button', { name: 'Set up an authenticator' })
    expect(screen.getAllByRole('note').map((n) => n.textContent).join(' ')).toMatch(/Set up an authenticator, then start connecting/)
    await user.click(enrol)
    await user.click(screen.getByRole('button', { name: 'Start' }))
    await user.type(await screen.findByLabelText('Code from your authenticator'), '123456{Enter}')
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Done' }))
    const link = await within(await screen.findByRole('note')).findByRole('link', { name: 'Connections' })
    expect(link).toHaveAttribute('href', '/connections')
    const note = screen.getByRole('note')
    expect(note).toHaveTextContent('The bank connection was not finished and has to be started again from Connections.')
    expect(note).not.toHaveTextContent(/authenticator|two-factor|connected/i)
    // The code went nowhere: not into a request's address or body, nor back into the address.
    expect(JSON.stringify(calls.map((c) => [c.path, String(c.query), c.body]))).not.toMatch(/S3CRET|C0DE/)
    expect(history.location.href).not.toMatch(/S3CRET|C0DE/)
    // Told once: coming back to this entry later, perhaps after the bank was connected, must not say it again.
    await waitFor(() => expect(history.location.state).not.toHaveProperty('bankIncomplete'))
    expect(note).toBeInTheDocument()
    await user.click(link)
    await waitFor(() => expect(history.location.pathname).toBe('/connections'))
    history.back()
    await screen.findByRole('heading', { name: 'Account security' })
    expect(screen.queryByText(/bank connection was not/i)).not.toBeInTheDocument()
  })

  it('moves to enrolment when a request answers two_factor_enrollment_required', async () => {
    let confinedNow = false
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/session': () => ok(confinedNow ? confined : session()),
      'GET /api/v1/auth/sessions': () => {
        confinedNow = true
        return fail(403, 'two_factor_enrollment_required', 'Set up two-factor authentication first.')
      },
      'GET /api/v1/auth/two-factor': ok({ enabled: false, method: null, enabled_at: null, recovery_codes_remaining: 0, required: true, pending_enrollment_until: null }),
    })
    renderApp('/account/sessions')
    expect(await screen.findByRole('heading', { name: 'Account security' })).toBeInTheDocument()
  })
})

describe('re-authentication prompt', () => {
  it('asks for the password, then runs the action again', async () => {
    const user = userEvent.setup()
    let needs = true
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/auth/two-factor': ok({ enabled: true, method: 'totp', enabled_at: '2026-11-01T10:00:00Z', recovery_codes_remaining: 4, required: false, pending_enrollment_until: null }),
      'POST /api/v1/auth/reauthenticate': () => {
        needs = false
        return ok({ authenticated_at: 'x', recent_auth_until: 'y' })
      },
      'POST /api/v1/auth/two-factor/recovery-codes': () =>
        needs ? fail(403, 'reauthentication_required', 'Confirm your password.') : ok({ recovery_codes: ['AAAA-BBBB-CCCC-DDDD'] }),
    })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: 'New recovery codes' }))
    await user.type(await screen.findByLabelText('Current code from your authenticator'), '123456')
    await user.click(await screen.findByRole('button', { name: 'Replace codes' }))
    const dlg = await screen.findByRole('dialog', { name: 'Confirm your password' })
    expect(dlg).toHaveAccessibleDescription(/has not been made yet/)
    await user.type(within(dlg).getByLabelText('Password'), 'pw{Enter}')
    // The original request ran again and its result is shown.
    expect(await screen.findByRole('dialog', { name: 'Your recovery codes' })).toBeInTheDocument()
    expect(screen.getByText('AAAA-BBBB-CCCC-DDDD')).toBeInTheDocument()
    const posts = calls.filter((c) => c.path.endsWith('recovery-codes'))
    expect(posts).toHaveLength(2)
    expect(posts[0]!.headers['X-CSRF-Token']).toBe('csrf-abc')
  })

  it('keeps the action undone when the prompt is cancelled', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/two-factor': ok({ enabled: true, method: 'totp', enabled_at: null, recovery_codes_remaining: 4, required: false, pending_enrollment_until: null }),
      'POST /api/v1/auth/two-factor/recovery-codes': fail(403, 'reauthentication_required', 'Confirm your password.'),
    })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: 'New recovery codes' }))
    await user.type(await screen.findByLabelText('Current code from your authenticator'), '123456')
    await user.click(await screen.findByRole('button', { name: 'Replace codes' }))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog', { name: 'Your recovery codes' })).not.toBeInTheDocument()
    expect(await screen.findByRole('alert')).toHaveTextContent('Confirm your password.')
  })
})
