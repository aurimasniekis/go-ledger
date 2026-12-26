import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { admin, fail, installApi, none, ok, renderApp, session, signedIn } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const status = (over = {}) => ({ enabled: false, method: null, enabled_at: null, recovery_codes_remaining: 0, required: false, pending_enrollment_until: null, ...over })
const CODES = ['AAAA-BBBB-CCCC-DDDD', 'EEEE-FFFF-GGGG-HHHH']

describe('two-factor enrolment', () => {
  it('shows the confirm deadline in UTC with the time left beside it', async () => {
    const user = userEvent.setup()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2026-11-30T12:00:00Z'))
    const until = new Date(Date.now() + 9.5 * 60_000).toISOString()
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/two-factor': () => ok(status()),
      'POST /api/v1/auth/two-factor/totp': ok({ secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/x', expires_at: until }, 201),
    })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: 'Set up an authenticator' }))
    await user.click(screen.getByRole('button', { name: 'Start' }))
    const p = (await screen.findByText(/^Confirm before/)).closest('p')!
    expect(p).toHaveTextContent(/^Confirm before \d{4}-\d\d-\d\d \d\d:\d\d UTC \(/)
    expect(p.querySelector('time [aria-hidden]')).toHaveTextContent('in 9 min')
    expect(within(p).getByText(/^in 9 minutes, \d{4}-\d\d-\d\d \d\d:\d\d UTC$/)).toHaveClass('sr-only')
    expect(p.querySelector('time')).toHaveAttribute('dateTime', until)
    expect(p.querySelector('time')).toHaveAttribute('title', '2026-11-30 12:09 UTC')
  })

  it('shows the key and link, confirms with a code, and shows recovery codes once', async () => {
    const user = userEvent.setup()
    let on = false
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/auth/two-factor': () => ok(on ? status({ enabled: true, method: 'totp', recovery_codes_remaining: 2 }) : status()),
      'POST /api/v1/auth/two-factor/totp': ok({ secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/Ledger:alice?secret=JBSWY3DPEHPK3PXP', expires_at: '2026-11-21T10:10:00Z' }, 201),
      'POST /api/v1/auth/two-factor/totp/confirm': (r) => {
        if ((r.body as { code: string }).code !== '123456') return fail(400, 'invalid_second_factor', 'That code is not valid.')
        on = true
        return ok({ recovery_codes: CODES, sessions_ended: 1 })
      },
    })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: 'Set up an authenticator' }))
    await user.click(screen.getByRole('button', { name: 'Start' }))
    expect(await screen.findByLabelText('Setup key')).toHaveTextContent('JBSWY3DPEHPK3PXP')
    expect(screen.getByText(/does not draw a QR code/)).toBeInTheDocument()
    const code = screen.getByLabelText('Code from your authenticator')
    expect(code).toHaveFocus()
    await user.type(code, '000000{Enter}')
    expect(await screen.findByText('That code is not valid.')).toBeInTheDocument()
    expect(code).toBeInvalid()
    await user.clear(code)
    await user.type(code, '123456{Enter}')
    const dlg = await screen.findByRole('dialog', { name: 'Your recovery codes' })
    for (const c of CODES) expect(within(dlg).getByText(c)).toBeInTheDocument()
    expect(calls.some((c) => c.path.endsWith('/confirm') && c.headers['X-CSRF-Token'] === 'csrf-abc')).toBe(true)
    await user.click(within(dlg).getByRole('button', { name: 'Done' }))
    expect(document.body.textContent).not.toContain(CODES[0])
    // The control that started it is gone; focus lands on the page heading, not the body.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Account security' })).toHaveFocus())
    expect(await screen.findByText('Authenticator app')).toBeInTheDocument()
    // The setup key is gone as well.
    expect(screen.queryByLabelText('Setup key')).not.toBeInTheDocument()
  })

  it('turning two-factor off asks for a current code and is only reported after the server accepts it', async () => {
    const user = userEvent.setup()
    let on = true
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/auth/two-factor': () => ok(on ? status({ enabled: true, method: 'totp', recovery_codes_remaining: 3 }) : status()),
      'DELETE /api/v1/auth/two-factor': (r) => {
        if ((r.body as { current_code?: string } | undefined)?.current_code !== '654321')
          return fail(400, 'invalid_second_factor', 'The current authentication code or recovery code is not valid.', { field: 'current_code' })
        on = false
        return none()
      },
    })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: 'Turn off two-factor' }))
    const dlg = await screen.findByRole('alertdialog')
    expect(dlg).toHaveAccessibleDescription(/recovery codes stop working/)
    // Nothing typed: refused locally, nothing sent, and the focus is on the field each time.
    const off = within(dlg).getByRole('button', { name: 'Turn off' })
    await user.click(off)
    const field = within(dlg).getByLabelText('Current code from your authenticator')
    expect(field).toHaveFocus()
    await user.click(off)
    expect(field).toHaveFocus()
    expect(field).toHaveAccessibleDescription(/Enter the current 6-digit code/)
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    // A wrong code: the error is on the field and the dialog stays open.
    await user.type(field, '000000')
    await user.click(off)
    expect(await within(dlg).findByText('The current authentication code or recovery code is not valid.')).toBeInTheDocument()
    expect(field).toBeInvalid()
    await waitFor(() => expect(field).toHaveFocus())
    expect(screen.getByText('Authenticator app')).toBeInTheDocument()
    await user.clear(field)
    await user.type(field, '654321{Enter}')
    expect(await screen.findByText(/Signing in has no second step/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Account security' })).toHaveFocus())
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.body)).toEqual([{ current_code: '000000' }, { current_code: '654321' }])
  })

  it('replacing recovery codes can be confirmed with a recovery code instead', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/auth/two-factor': ok(status({ enabled: true, method: 'totp', recovery_codes_remaining: 3 })),
      'POST /api/v1/auth/two-factor/recovery-codes': ok({ recovery_codes: CODES }),
    })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: 'New recovery codes' }))
    const dlg = await screen.findByRole('alertdialog')
    await user.type(within(dlg).getByLabelText('Current code from your authenticator'), '12')
    await user.click(within(dlg).getByRole('button', { name: 'Use a recovery code instead' }))
    const rc = within(dlg).getByLabelText('One of your recovery codes')
    // Switching clears what was typed.
    expect(rc).toHaveValue('')
    await user.type(rc, 'WXYZ-WXYZ-WXYZ-WXYZ')
    await user.click(within(dlg).getByRole('button', { name: 'Replace codes' }))
    const shown = await screen.findByRole('dialog', { name: 'Your recovery codes' })
    expect(within(shown).getByText('AAAA-BBBB-CCCC-DDDD')).toBeInTheDocument()
    expect(calls.find((c) => c.path.endsWith('/recovery-codes'))?.body).toEqual({ current_recovery_code: 'WXYZ-WXYZ-WXYZ-WXYZ' })
  })

  it('replacing the authenticator asks for the new code and a current code', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/auth/two-factor': ok(status({ enabled: true, method: 'totp', recovery_codes_remaining: 3 })),
      'POST /api/v1/auth/two-factor/totp': ok({ secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/x', expires_at: '2026-11-21T10:10:00Z' }, 201),
      'POST /api/v1/auth/two-factor/totp/confirm': (r) => {
        const b = r.body as { code: string; current_code?: string }
        if (b.current_code !== '222222')
          return fail(400, 'invalid_second_factor', 'The current authentication code or recovery code is not valid.', { field: 'current_code' })
        return ok({ recovery_codes: CODES, sessions_ended: 0 })
      },
    })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: 'Replace authenticator' }))
    await user.click(screen.getByRole('button', { name: 'Start' }))
    const newCode = await screen.findByLabelText('Code from your new authenticator')
    const current = screen.getByLabelText('Current code from your authenticator')
    await user.type(newCode, '111111{Enter}')
    expect(current).toHaveAccessibleDescription(/Enter the current 6-digit code/)
    expect(calls.some((c) => c.path.endsWith('/confirm'))).toBe(false)
    await user.type(current, '999999{Enter}')
    expect(await screen.findByText('The current authentication code or recovery code is not valid.')).toBeInTheDocument()
    expect(current).toBeInvalid()
    expect(newCode).not.toBeInvalid()
    await user.clear(current)
    await user.type(current, '222222{Enter}')
    expect(await screen.findByRole('dialog', { name: 'Your recovery codes' })).toBeInTheDocument()
    expect(calls.filter((c) => c.path.endsWith('/confirm')).at(-1)?.body).toEqual({ code: '111111', current_code: '222222' })
  })

  it.each([
    ['the first authenticator', false],
    ['a replacement', true],
  ])('asks before the setup key of %s is closed away, and says what is lost', async (_, enabled) => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/two-factor': ok(status({ enabled, recovery_codes_remaining: 3 })),
      'POST /api/v1/auth/two-factor/totp': ok({ secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/x', expires_at: '2026-11-21T10:10:00Z' }, 201),
    })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: enabled ? 'Replace authenticator' : 'Set up an authenticator' }))
    // Enter starts; it does not close the sheet.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toHaveFocus())
    await user.keyboard('{Enter}')
    await screen.findByLabelText('Setup key')
    expect(screen.getByRole('button', { name: enabled ? 'Confirm and replace' : 'Confirm and turn on' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Copy key' }))
    expect(await screen.findByText('Copied to the clipboard.')).toBeInTheDocument()
    expect(await navigator.clipboard.readText()).toBe('JBSWY3DPEHPK3PXP')
    // Nothing was typed, and it asks all the same.
    await user.keyboard('{Escape}')
    const ask = await screen.findByRole('alertdialog', { name: 'Close without saving?' })
    expect(ask).toHaveAccessibleDescription('This setup key is not shown again. To set it up later you start over with a new key.' + (enabled ? ' The authenticator you use now keeps working.' : ''))
    await user.click(within(ask).getByRole('button', { name: 'Keep editing' }))
    expect(screen.getByLabelText('Setup key')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.click(await screen.findByRole('button', { name: 'Close without saving' }))
    await waitFor(() => expect(screen.queryByLabelText('Setup key')).not.toBeInTheDocument())
  })

  const lost = () => Promise.reject(new TypeError('gone'))
  const unavailable = () => fail(503, 'unavailable', 'try later')
  it.each([
    ['a 503 and then a close', unavailable, false],
    ['a lost answer and then a close', lost, false],
    ['a close before the 503', unavailable, true],
    ['a close before the answer is lost', lost, true],
  ])('after %s, the notice about the setup key does not say that it may be saved', async (_, reply, early) => {
    const user = userEvent.setup()
    let answer = () => {}
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/two-factor': ok(status()),
      'POST /api/v1/auth/two-factor/totp': () => (early ? new Promise<void>((r) => (answer = r)).then(reply) : reply()),
    })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: 'Set up an authenticator' }))
    const sheet = screen.getByRole('dialog')
    await user.click(within(sheet).getByRole('button', { name: 'Start' }))
    if (!early) await within(sheet).findByRole('alert')
    await user.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Close anyway' }))
    await waitFor(() => expect(sheet).not.toBeInTheDocument())
    answer()
    const title = (await screen.findAllByText('The setup was not finished'))[0]!
    // Nothing was done: the information sign, never the check mark of a success.
    const notice = title.closest('[data-toast]')!
    expect(notice.querySelector('svg.lucide-info')).not.toBeNull()
    expect(notice.querySelector('svg.lucide-circle-check')).toBeNull()
    expect(screen.getAllByText('You closed the form, so nothing changed. Start again for a new key.')[0]).toBeInTheDocument()
    expect(screen.queryByText(/may be saved|not confirmed/)).not.toBeInTheDocument()
  })

  it('a first enrolment does not ask for a current code', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/two-factor': ok(status()),
      'POST /api/v1/auth/two-factor/totp': ok({ secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/x', expires_at: '2026-11-21T10:10:00Z' }, 201),
    })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: 'Set up an authenticator' }))
    await user.click(screen.getByRole('button', { name: 'Start' }))
    await screen.findByLabelText('Code from your authenticator')
    expect(screen.queryByLabelText('Current code from your authenticator')).not.toBeInTheDocument()
  })

  it('cannot turn off two-factor when the server requires it, and says why', async () => {
    installApi({ ...signedIn(), 'GET /api/v1/auth/two-factor': ok(status({ enabled: true, method: 'totp', required: true, recovery_codes_remaining: 3 })) })
    renderApp('/account/security')
    await screen.findByRole('button', { name: 'Replace authenticator' })
    expect(screen.queryByRole('button', { name: 'Turn off two-factor' })).not.toBeInTheDocument()
    expect(screen.getByText(/requires two-factor, so it can’t be turned off/)).toBeInTheDocument()
  })

  it('lifts the confinement after confirming (the session is refetched)', async () => {
    const user = userEvent.setup()
    let confined = true
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/session': () => ok(session({ two_factor: { enabled: !confined, required: true, enrollment_required: confined } })),
      'GET /api/v1/auth/two-factor': ok(status({ required: true })),
      'POST /api/v1/auth/two-factor/totp': ok({ secret: 'ABCDEFGH', otpauth_uri: 'otpauth://totp/x', expires_at: '2026-11-21T10:10:00Z' }, 201),
      'POST /api/v1/auth/two-factor/totp/confirm': () => {
        confined = false
        return ok({ recovery_codes: CODES })
      },
    })
    renderApp('/account/tokens')
    await user.click(await screen.findByRole('button', { name: 'Set up an authenticator' }))
    await user.click(screen.getByRole('button', { name: 'Start' }))
    await user.type(await screen.findByLabelText('Code from your authenticator'), '123456{Enter}')
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Done' }))
    await user.click(await screen.findByRole('button', { name: 'Account menu' }))
    expect(await screen.findByRole('link', { name: 'Your API tokens' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Change password' })).toBeInTheDocument()
    // No bank return led here, so nothing is said about a bank.
    expect(screen.queryByText(/bank connection/i)).not.toBeInTheDocument()
  })
})

describe('change password', () => {
  it('checks the repeat client-side and reports the server result', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/two-factor': ok(status()),
      'PUT /api/v1/auth/password': (r) =>
        (r.body as { password: string }).password.length < 12
          ? fail(400, 'validation_failed', 'password too short', { field: 'password', errors: [{ field: 'password', message: 'must be at least 12 bytes' }] })
          : ok({ sessions_ended: 2 }),
    })
    renderApp('/account/security')
    await user.click(await screen.findByRole('button', { name: 'Change password' }))
    await user.type(await screen.findByLabelText('New password'), 'short')
    await user.type(screen.getByLabelText('Repeat the new password'), 'other{Enter}')
    expect(screen.getByLabelText('Repeat the new password')).toHaveAccessibleDescription('The two passwords do not match.')
    await user.clear(screen.getByLabelText('Repeat the new password'))
    await user.type(screen.getByLabelText('Repeat the new password'), 'short{Enter}')
    expect(await screen.findByText('Must be at least 12 bytes')).toBeInTheDocument()
    expect(screen.getByLabelText('New password')).toBeInvalid()
    await waitFor(() => expect(screen.getByLabelText('New password')).toHaveFocus())
    for (const l of ['New password', 'Repeat the new password']) {
      await user.clear(screen.getByLabelText(l))
      await user.type(screen.getByLabelText(l), 'a much longer password')
    }
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Password changed. 2 other sessions were signed out.')).toBeInTheDocument()
  })

  it('says when it was last changed', async () => {
    installApi({ ...signedIn(), 'GET /api/v1/auth/two-factor': ok(status()) })
    renderApp('/account/security')
    expect((await screen.findByText('Changed')).closest('div')).toHaveTextContent('2026-11-21 10:00 UTC')
  })

  it('offers to set one when the account has none, and keeps single sign-on linked until then', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/me': ok({ ...admin(), password_changed_at: null }),
      'GET /api/v1/auth/two-factor': ok(status()),
      'GET /api/v1/auth/oidc/link': ok({ configured: true, linked: true, provider: 'Test IdP', subject: 's', email: null, created_at: '2026-11-21T10:00:00Z', last_used_at: null }),
    })
    renderApp('/account/security')
    expect(await screen.findByRole('button', { name: 'Set a password' })).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Password' })).getByText('Not set')).toBeInTheDocument()
    expect(await screen.findByText('You sign in with single sign-on only.')).toBeInTheDocument()
    const unlink = await screen.findByRole('button', { name: 'Unlink' })
    expect(unlink).toBeDisabled()
    expect(unlink).toHaveAccessibleDescription('Set a password first: this is your only way to sign in.')
  })

  it('lets single sign-on be unlinked as soon as a password is set', async () => {
    const user = userEvent.setup()
    let at: string | null = null
    installApi({
      ...signedIn(),
      'GET /api/v1/me': () => ok({ ...admin(), password_changed_at: at }),
      'GET /api/v1/auth/two-factor': ok(status()),
      'GET /api/v1/auth/oidc/link': ok({ configured: true, linked: true, provider: 'Test IdP', subject: 's', email: null, created_at: '2026-11-21T10:00:00Z', last_used_at: null }),
      'PUT /api/v1/auth/password': () => {
        at = '2026-11-21T10:05:00Z'
        return ok({ sessions_ended: 0 })
      },
    })
    renderApp('/account/security')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Unlink' })).toBeDisabled())
    await user.click(screen.getByRole('button', { name: 'Set a password' }))
    await user.type(await screen.findByLabelText('New password'), 'a much longer password')
    await user.type(screen.getByLabelText('Repeat the new password'), 'a much longer password{Enter}')
    expect(await screen.findByText('Password set. No other sessions were open.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Unlink' })).toBeEnabled())
    expect(within(screen.getByRole('region', { name: 'Password' })).getByText('Set')).toBeInTheDocument()
  })

  it('keeps single sign-on linked while password sign-in is turned off', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/methods': ok({ password: { enabled: false }, oidc: { enabled: true, display_name: 'Test IdP' } }),
      'GET /api/v1/auth/two-factor': ok(status()),
      'GET /api/v1/auth/oidc/link': ok({ configured: true, linked: true, provider: 'Test IdP', subject: 's', email: null, created_at: '2026-11-21T10:00:00Z', last_used_at: null }),
    })
    renderApp('/account/security')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Unlink' })).toHaveAccessibleDescription(/Password sign-in is turned off/))
    expect(screen.getByRole('button', { name: 'Unlink' })).toBeDisabled()
  })
})
