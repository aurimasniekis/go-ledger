import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, installApi, ok, renderApp, signedIn } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'
import { leavingAsTold, navigation } from '@/lib/oidc'
import type { SettingsGroup } from './types'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setCsrfToken(null)
})

const group = (over: Record<string, unknown> = {}): SettingsGroup => ({ version: 1, updated_at: null, sources: {}, pinned: [], apply_state: { state: 'applied' }, ...over })
const auth = (over: Record<string, unknown> = {}) =>
  group({
    'password.enabled': true,
    'password.min_length': 12,
    'session.idle_timeout': '30m',
    'session.absolute_timeout': '12h',
    'session.reauth_window': '5m',
    'sign_in.account_max_failures': 5,
    'sign_in.address_max_failures': 20,
    'sign_in.window': '15m',
    'sign_in.device_cookie_ttl': '720h',
    require_2fa: false,
    sources: { 'password.enabled': 'default', 'password.min_length': 'api', 'session.idle_timeout': 'yaml' },
    pinned: ['session.idle_timeout'],
    ...over,
  })
const oidc = (over: Record<string, unknown> = {}) =>
  group({
    enabled: true,
    name: 'Example ID',
    issuer: 'https://id.example',
    client_id: 'ledger',
    client_secret_set: true,
    client_secret_set_at: '2026-11-20T10:00:00Z',
    client_secret_source: 'api',
    client_secret_state: 'ok',
    redirect_url: 'https://ledger.example/auth/oidc/callback',
    scopes: ['openid', 'email'],
    require_2fa: false,
    clock_skew: '1m',
    'provisioning.enabled': false,
    'provisioning.role': 'read-only',
    sources: { enabled: 'api', client_id: 'api', scopes: 'api', client_secret: 'api' },
    ...over,
  })
const alerts = (over: Record<string, unknown> = {}) =>
  group({ channels: [], consent_horizon_days: 14, interval: '1h', sources: { channels: 'default', consent_horizon_days: 'default', interval: 'default' }, ...over })
const patches = (calls: { method: string }[]) => calls.filter((c) => c.method === 'PATCH') as unknown as { body: Record<string, unknown>; headers: Record<string, string> }[]

describe('sign-in settings', () => {
  it('lists the sign-in, single sign-on and alert groups on the settings screen, with the related screens', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/settings': ok({
        next_cursor: null,
        items: ['auth', 'oidc', 'alerts'].map((g) => ({ group: g, grant: 'settings', version: 1, updated_at: null, pinned: false, apply_state: { state: 'applied' } })),
      }),
    })
    renderApp('/admin/settings')
    const people = await screen.findByRole('region', { name: 'People and access' })
    expect(within(people).getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(['/admin/users', '/admin/roles', '/admin/settings/auth', '/admin/settings/oidc', '/admin/tokens'])
    const automation = screen.getByRole('region', { name: 'Automation and integrations' })
    expect(within(automation).getByRole('link', { name: /^Alerts/ })).toHaveAttribute('href', '/admin/settings/alerts')
    expect(within(automation).getByRole('link', { name: /^Decision settings/ })).toHaveAttribute('href', '/settings/decisions')
    expect(within(screen.getByRole('region', { name: 'Money and banks' })).getByRole('link', { name: /^Bank applications/ })).toHaveAttribute('href', '/admin/bank-applications')
  })

  it('asks before turning password sign-in off, sends nothing until confirmed, and then sends only that change', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/auth': ok(auth()),
      'PATCH /api/v1/settings/auth': ok(auth({ version: 2, 'password.enabled': false })),
    })
    renderApp('/admin/settings/auth')
    expect(await screen.findByText(/can be turned off only while single sign-on works for you/)).toBeInTheDocument()
    await user.click(await screen.findByRole('switch', { name: 'Password sign-in' }))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const dlg = await screen.findByRole('alertdialog', { name: 'Turn off password sign-in?' })
    expect(dlg).toHaveTextContent('LEDGER_AUTH_PASSWORD_ENABLED=true')
    expect(dlg).toHaveTextContent('ledger auth recovery-sign-in')
    expect(patches(calls)).toHaveLength(0)
    await user.click(within(dlg).getByRole('button', { name: 'Keep password sign-in' }))
    expect(patches(calls)).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Turn off password sign-in' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(1))
    expect(patches(calls)[0]!.body).toEqual({ 'password.enabled': false })
    expect(patches(calls)[0]!.headers['If-Match']).toBe('"1"')
  })

  it('turning password sign-in on is not confirmed, and numbers and pins behave', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/auth': ok(auth({ 'password.enabled': false, sources: { 'password.enabled': 'api', 'session.idle_timeout': 'yaml' } })),
      'PATCH /api/v1/settings/auth': ok(auth({ version: 2 })),
    })
    renderApp('/admin/settings/auth')
    const idle = await screen.findByRole('group', { name: 'Sign out after idle for' }) // pinned by YAML
    expect(within(idle).getByText('Pinned · YAML file')).toBeInTheDocument()
    expect(within(idle).queryByRole('textbox')).not.toBeInTheDocument()
    await user.click(screen.getByRole('switch', { name: 'Password sign-in' }))
    const min = screen.getByLabelText('Shortest password')
    await user.clear(min)
    await user.type(min, '14')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(1))
    expect(patches(calls)[0]!.body).toEqual({ 'password.enabled': true, 'password.min_length': 14 })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('explains a lock-out refusal and offers the single-sign-on re-authentication that the guard asks for', async () => {
    const user = userEvent.setup()
    const told: boolean[] = []
    const goTo = vi.spyOn(navigation, 'goTo').mockImplementation(() => void told.push(leavingAsTold()))
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/auth': ok(auth()),
      'PATCH /api/v1/settings/auth': fail(400, 'validation_failed', 'invalid', {
        errors: [
          {
            field: 'auth.password.enabled',
            message:
              'can only be false while single sign-on is usable by you: otherwise this write could lock everyone out (ADR-0066 point 19a); from a session, the recent authentication must be a single sign-on: sign in with it, or re-authenticate with it, then repeat the write',
          },
        ],
      }),
      'POST /api/v1/auth/oidc/reauthenticate': ok({ authorization_url: 'https://id.example/authorize?x=1' }),
    })
    renderApp('/admin/settings/auth')
    await user.click(await screen.findByRole('switch', { name: 'Password sign-in' }))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Turn off password sign-in' }))
    const help = await screen.findByText(/this write could lock everyone out\./)
    expect(help).toBeInTheDocument()
    expect(screen.getByText(/a password check does not count/)).toBeInTheDocument()
    expect(screen.getAllByText(/must be a single sign-on/).length).toBeGreaterThan(0) // the server's own text stays visible
    await user.click(screen.getByRole('button', { name: 'Re-authenticate with single sign-on' }))
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://id.example/authorize?x=1'))
    expect(told).toEqual([true]) // the text beside it says the form will be empty: the browser does not ask again
    const post = calls.find((c) => c.path === '/api/v1/auth/oidc/reauthenticate')!
    expect(post.body).toEqual({ return_to: '/admin/settings/auth' })
    expect(screen.getByRole('switch', { name: 'Password sign-in' })).not.toBeChecked() // the edit stays for another try
  })

  it('shows the four rotation steps on the single sign-on page and keeps the credentials editable while passwords are on', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/oidc': ok(oidc()),
      'GET /api/v1/settings/auth': ok(auth()),
      'PATCH /api/v1/settings/oidc': ok(oidc({ version: 2, scopes: ['openid', 'email', 'profile'] })),
    })
    renderApp('/admin/settings/oidc')
    const steps = await screen.findByRole('list', { name: 'Changing the client credentials, in four steps' })
    expect(within(steps).getAllByRole('listitem')).toHaveLength(4)
    await waitFor(() => expect(steps).toHaveTextContent('It is on now'))
    expect(steps.closest('details')).toHaveTextContent('LEDGER_AUTH_PASSWORD_ENABLED=true')
    expect(steps.closest('details')).not.toHaveAttribute('open') // a disclosure; open while password sign-in is off
    expect(within(steps).getByRole('button', { name: 'Re-authenticate with single sign-on' })).toBeInTheDocument()
    const scopes = screen.getByLabelText('Scopes')
    expect(scopes).toHaveValue('openid, email')
    expect(scopes).toBeEnabled()
    await user.clear(scopes)
    await user.type(scopes, 'openid email profile')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(1))
    expect(patches(calls)[0]!.body).toEqual({ scopes: ['openid', 'email', 'profile'] })
  })

  it('opens the other sign-in page without the edits made on this one, though both have a setting of the same name', async () => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), 'GET /api/v1/settings/oidc': ok(oidc()), 'GET /api/v1/settings/auth': ok(auth()) })
    renderApp('/admin/settings/oidc')
    await user.click(await screen.findByRole('switch', { name: 'Require two-factor authentication after single sign-on' }))
    const steps = screen.getByRole('list', { name: 'Changing the client credentials, in four steps' })
    await user.click(within(steps).getByRole('link', { name: 'Sign-in and sessions' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave without saving' }))
    expect(await screen.findByRole('switch', { name: 'Require two-factor authentication' })).not.toBeChecked()
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument()
  })

  it('locks the client credentials while password sign-in is off, but not the other single sign-on settings', async () => {
    installApi({ ...signedIn(), 'GET /api/v1/settings/oidc': ok(oidc()), 'GET /api/v1/settings/auth': ok(auth({ 'password.enabled': false })) })
    renderApp('/admin/settings/oidc')
    expect((await screen.findByText(/Password sign-in is off, so the client ID/)).closest('[role=alert]')).not.toBeNull()
    for (const name of ['Client ID', 'Redirect URL', 'Scopes']) expect(within(screen.getByRole('group', { name })).queryByRole('textbox')).not.toBeInTheDocument()
    const secret = screen.getByRole('group', { name: 'Client secret' })
    expect(within(secret).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Provider name shown on the sign-in page')).toBeEnabled()
    expect(screen.getByLabelText('Allowed clock difference')).toBeEnabled()
    expect(screen.getByText(/It is off now: do this first/)).toBeInTheDocument()
  })

  it('names the credential refusal and the way forward when the server still refuses', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/oidc': ok(oidc()),
      'GET /api/v1/settings/auth': ok(auth()), // stale: the screen thought passwords were on
      'PATCH /api/v1/settings/oidc': fail(409, 'passwords_required_for_credential_change', 'the single sign-on client credentials cannot change while password sign-in is disabled', {
        errors: [{ field: 'auth.oidc.client_id', message: 'cannot change while password sign-in is disabled' }],
      }),
    })
    renderApp('/admin/settings/oidc')
    const id = await screen.findByLabelText('Client ID')
    await user.clear(id)
    await user.type(id, 'ledger-2')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const help = await screen.findByText('Nothing was changed.')
    expect(help.closest('[data-guard-help]')).toHaveTextContent('Turn password sign-in on first')
    expect(within(help.closest('[data-guard-help]') as HTMLElement).getByRole('link', { name: 'Open the sign-in settings' })).toHaveAttribute('href', '/admin/settings/auth')
    expect(screen.getByLabelText('Client ID')).toHaveValue('ledger-2')
  })

  const SENTINEL = 'oidc-secret-sentinel-DO-NOT-SHOW-9876'
  it('writes the client secret without ever showing it, and shows an unreadable one as a failure', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/oidc': ok(oidc()),
      'GET /api/v1/settings/auth': ok(auth()),
      'PATCH /api/v1/settings/oidc': ok(oidc({ version: 2 })),
    })
    renderApp('/admin/settings/oidc')
    const row = await screen.findByRole('group', { name: 'Client secret' })
    expect(row).toHaveTextContent('Never shown.')
    await user.click(within(row).getByRole('button', { name: 'Replace Client secret' }))
    const dlg = await screen.findByRole('dialog', { name: 'Replace client secret' })
    const input = within(dlg).getByLabelText('New client secret')
    expect(input).toHaveAttribute('type', 'password')
    await user.type(input, SENTINEL)
    await user.click(within(dlg).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(patches(calls)[0]!.body).toEqual({ client_secret: SENTINEL })
    expect(document.body.textContent).not.toContain(SENTINEL)
  })

  it('shows an unreadable client secret', async () => {
    installApi({ ...signedIn(), 'GET /api/v1/settings/oidc': ok(oidc({ client_secret_state: 'unreadable' })), 'GET /api/v1/settings/auth': ok(auth()) })
    renderApp('/admin/settings/oidc')
    const row = await screen.findByRole('group', { name: 'Client secret' })
    expect(within(row).getByText('Unreadable')).toBeInTheDocument()
    expect(within(row).getByRole('alert')).toHaveTextContent('nothing falls back to another source')
  })

  it('edits the alert channels as a list and the thresholds as numbers', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/alerts': ok(alerts()),
      'PATCH /api/v1/settings/alerts': ok(alerts({ version: 2, channels: ['pulse'], consent_horizon_days: 30 })),
    })
    renderApp('/admin/settings/alerts')
    const channels = await screen.findByLabelText('Also send new alerts to')
    expect(channels).toHaveValue('')
    expect(screen.getByText(/nothing leaves this machine/)).toBeInTheDocument()
    await user.type(channels, 'pulse')
    const days = screen.getByLabelText('Warn about a consent ending within (days)')
    await user.clear(days)
    await user.type(days, '30')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(1))
    expect(patches(calls)[0]!.body).toEqual({ channels: ['pulse'], consent_horizon_days: 30 })
  })

  it('shows the server field error under the setting it names', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/alerts': ok(alerts()),
      'PATCH /api/v1/settings/alerts': fail(400, 'validation_failed', 'invalid', { errors: [{ field: 'alerts.consent_horizon_days', message: 'must be between 1 and 365' }] }),
    })
    renderApp('/admin/settings/alerts')
    const days = await screen.findByLabelText('Warn about a consent ending within (days)')
    await user.clear(days)
    await user.type(days, '900')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('must be between 1 and 365')).toBeInTheDocument()
    expect(days).toHaveAttribute('aria-invalid', 'true')
  })

  it('offers no editing and no re-authentication button to a reader', async () => {
    installApi({ ...signedIn(undefined, ['settings:read']), 'GET /api/v1/settings/oidc': ok(oidc()), 'GET /api/v1/settings/auth': ok(auth()) })
    renderApp('/admin/settings/oidc')
    const steps = await screen.findByRole('list', { name: 'Changing the client credentials, in four steps' })
    expect(within(steps).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument()
  })
})
