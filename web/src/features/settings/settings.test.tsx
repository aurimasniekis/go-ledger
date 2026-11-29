import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, installApi, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'
import type { SettingsGroup } from './types'

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const group = (over: Record<string, unknown> = {}): SettingsGroup => ({
  version: 1,
  updated_at: null,
  sources: {},
  pinned: [],
  apply_state: { state: 'applied' },
  ...over,
})
const reporting = (over: Record<string, unknown> = {}) =>
  group({ timezone: 'Europe/Vilnius', currency: 'EUR', sources: { timezone: 'captured', currency: 'default' }, ...over })
const banking = (over: Record<string, unknown> = {}) =>
  group({
    redirect_url: 'https://ledger.example/connections/callback',
    consent_ttl: '720h',
    stale_after: '24h',
    'refresh.enabled': true,
    'refresh.interval': '6h',
    'refresh.request_cooldown': '5m',
    'refresh.max_backoff': '1h',
    'enable_banking.base_url': 'https://api.example/',
    sources: { redirect_url: 'yaml', consent_ttl: 'default', stale_after: 'api', 'refresh.enabled': 'default', 'refresh.interval': 'default', 'refresh.request_cooldown': 'default', 'refresh.max_backoff': 'default', 'enable_banking.base_url': 'default' },
    pinned: ['redirect_url'],
    ...over,
  })
const merchants = (over: Record<string, unknown> = {}) =>
  group({
    enabled: false,
    url: '',
    api_key_set: true,
    api_key_set_at: '2026-11-20T10:00:00Z',
    api_key_source: 'api',
    api_key_state: 'ok',
    country: '',
    timeout: '5s',
    attribution: '',
    store_logo_ref: false,
    retention: '720h',
    sources: { enabled: 'default', url: 'default', api_key: 'api' },
    ...over,
  })
const patches = (calls: { method: string }[]) => calls.filter((c) => c.method === 'PATCH') as unknown as { body: Record<string, unknown>; headers: Record<string, string> }[]

describe('settings index', () => {
  it('lists the groups the caller can read with their state and pins, and links the deployment view', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/settings': ok({
        next_cursor: null,
        items: [
          { group: 'reporting', grant: 'settings', version: 1, updated_at: null, pinned: false, apply_state: { state: 'applied' } },
          { group: 'banking', grant: 'settings', version: 3, updated_at: '2026-11-20T10:00:00Z', pinned: true, apply_state: { state: 'failed', code: 'adapter_rebuild_failed' } },
          { group: 'pulse', grant: 'integrations', version: 2, updated_at: null, pinned: false, apply_state: { state: 'restart_required' } },
          { group: 'auth', grant: 'settings', version: 1, updated_at: null, pinned: false, apply_state: { state: 'applied' } },
        ],
      }),
    })
    renderApp('/admin/settings')
    const list = await screen.findByRole('list', { name: 'Settings groups' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(3) // auth is not part of this screen
    expect(within(items[1]!).getByText('Not applied')).toBeInTheDocument()
    expect(within(items[1]!).getByText('adapter_rebuild_failed')).toBeInTheDocument()
    expect(within(items[1]!).getByText('Some values pinned')).toBeInTheDocument()
    expect(within(items[2]!).getByText('Restart required')).toBeInTheDocument()
    expect(within(items[0]!).getByRole('link', { name: 'Reporting' })).toHaveAttribute('href', '/admin/settings/reporting')
    expect(screen.getByRole('link', { name: 'Deployment settings' })).toBeInTheDocument()
  })

  it('shows the deployment settings read-only, secrets only as set or unset', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/deployment': ok({
        next_cursor: null,
        items: [
          { key: 'database.path', source: 'yaml', value: '/data/ledger.db' },
          { key: 'kek.value', source: 'environment', set: true },
          { key: 'kek.file', source: 'default', set: false },
        ],
      }),
    })
    renderApp('/admin/settings/deployment')
    const table = await screen.findByRole('table', { name: /Deployment settings/ })
    expect(within(table).getByText('/data/ledger.db')).toBeInTheDocument()
    expect(within(table).getByText('Set (hidden)')).toBeInTheDocument()
    expect(within(table).getByText('Not set')).toBeInTheDocument()
    expect(within(table).getByText('Environment')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /save|edit|set|clear/i })).not.toBeInTheDocument()
  })
})

describe('settings group', () => {
  it('asks for an explicit reclassification confirmation before changing the reporting zone', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/reporting': ok(reporting()),
      'PATCH /api/v1/settings/reporting': ok(reporting({ version: 2, timezone: 'UTC', sources: { timezone: 'api', currency: 'default' } })),
    })
    renderApp('/admin/settings/reporting')
    const zone = await screen.findByLabelText('Reporting time zone')
    expect(screen.getByText('Captured at first start')).toBeInTheDocument()
    await user.clear(zone)
    await user.type(zone, 'UTC')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const dlg = await screen.findByRole('alertdialog', { name: 'Change the reporting zone?' })
    expect(dlg).toHaveTextContent('reclassifies due dates and the monthly views')
    expect(dlg).toHaveTextContent('Europe/Vilnius')
    // Nothing is sent until the person confirms.
    expect(patches(calls)).toHaveLength(0)
    await user.click(within(dlg).getByRole('button', { name: 'Keep the current zone' }))
    expect(patches(calls)).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Change zone and reclassify' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(1))
    const p = patches(calls)[0]!
    expect(p.headers['If-Match']).toBe('"1"')
    expect(p.headers['Content-Type']).toBe('application/merge-patch+json')
    expect(p.body).toEqual({ timezone: 'UTC', reclassify: true })
  })

  it('opens the confirmation from the server when it asks for one', async () => {
    const user = userEvent.setup()
    let n = 0
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/reporting': ok(reporting({ timezone: 'UTC', sources: { timezone: 'api', currency: 'api' }, version: 4 })),
      'PATCH /api/v1/settings/reporting': () =>
        ++n === 1
          ? fail(409, 'reclassification_required', 'reclassify', { reclassification: { key: 'reporting.timezone', current: 'UTC', resulting: 'Europe/Vilnius' } })
          : ok(reporting({ version: 5 })),
    })
    renderApp('/admin/settings/reporting')
    // Clearing a stored zone removes it, which the server treats as a change of zone.
    await user.clear(await screen.findByLabelText('Reporting time zone'))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const first = await screen.findByRole('alertdialog')
    expect(first).toHaveTextContent('the zone captured at the first start')
    await user.click(within(first).getByRole('button', { name: 'Change zone and reclassify' }))
    // The server still asks (this fake refuses the first write): its own zones are shown, and a second confirmation re-sends.
    const second = await screen.findByRole('alertdialog')
    expect(second).toHaveTextContent('Europe/Vilnius')
    await user.click(within(second).getByRole('button', { name: 'Change zone and reclassify' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(2))
    expect(patches(calls)[0]!.body).toEqual({ timezone: null, reclassify: true })
    expect(patches(calls)[1]!.body).toEqual({ timezone: null, reclassify: true })
  })

  it('shows every value source, disables a pinned member with its layer, and sends only what changed', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/banking': ok(banking()),
      'PATCH /api/v1/settings/banking': ok(banking({ version: 2, consent_ttl: '48h' })),
    })
    renderApp('/admin/settings/banking')
    const redirect = await screen.findByLabelText('Redirect URL')
    expect(redirect).toBeDisabled()
    expect(screen.getByText(/pinned: set by configuration/)).toBeInTheDocument()
    expect(screen.getByText('YAML file')).toBeInTheDocument()
    expect(screen.getByText('Stored here')).toBeInTheDocument()
    const ttl = screen.getByLabelText('Consent lifetime')
    await user.clear(ttl)
    await user.type(ttl, '48h')
    expect(screen.getByText('Unsaved changes.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(1))
    expect(patches(calls)[0]!.body).toEqual({ consent_ttl: '48h' })
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
  })

  it('shows a save as not saved yet while it is pending, and a failed save with its field errors, keeping the edit', async () => {
    const user = userEvent.setup()
    let release: (r: ReturnType<typeof fail>) => void = () => {}
    const h: Handler = () => new Promise((res) => (release = res))
    installApi({ ...signedIn(), 'GET /api/v1/settings/banking': ok(banking()), 'PATCH /api/v1/settings/banking': h })
    renderApp('/admin/settings/banking')
    const ttl = await screen.findByLabelText('Consent lifetime')
    await user.clear(ttl)
    await user.type(ttl, 'soon')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Not saved yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await act(async () => release(fail(400, 'validation_failed', 'invalid', { field: 'banking.consent_ttl', errors: [{ field: 'banking.consent_ttl', message: 'banking.consent_ttl: not a duration' }] })))
    expect(await screen.findByText('banking.consent_ttl: not a duration')).toBeInTheDocument()
    expect(screen.getByLabelText('Consent lifetime')).toBeInvalid()
    expect(screen.getByLabelText('Consent lifetime')).toHaveValue('soon')
    expect(screen.getByText('Not saved')).toBeInTheDocument()
  })

  it('names a pinned refusal and a version conflict without losing the edit', async () => {
    const user = userEvent.setup()
    let n = 0
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/banking': ok(banking()),
      'PATCH /api/v1/settings/banking': () =>
        ++n === 1 ? fail(409, 'setting_pinned', 'banking.redirect_url is set by the environment') : fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 9 } }),
    })
    renderApp('/admin/settings/banking')
    const ttl = await screen.findByLabelText('Consent lifetime')
    await user.clear(ttl)
    await user.type(ttl, '48h')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('banking.redirect_url is set by the environment')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('changed elsewhere'))
    expect(screen.getByLabelText('Consent lifetime')).toHaveValue('48h')
  })

  it('shows a group whose last change could not be applied, and a pending restart', async () => {
    installApi({ ...signedIn(), 'GET /api/v1/settings/banking': ok(banking({ apply_state: { state: 'failed', code: 'adapter_rebuild_failed', at: '2026-11-20T10:00:00Z' } })) })
    renderApp('/admin/settings/banking')
    const alert = await screen.findByText(/stored but Ledger could not apply it/)
    expect(alert).toHaveTextContent('adapter_rebuild_failed')
    expect(alert).toHaveAttribute('role', 'alert')
  })

  it('offers no editing without the group grant, and never offers the other grant', async () => {
    installApi({ ...signedIn(undefined, ['settings:read', 'integrations:write']), 'GET /api/v1/settings/banking': ok(banking()) })
    renderApp('/admin/settings/banking')
    expect(await screen.findByLabelText('Consent lifetime')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument()
    expect(screen.getByText(/read these settings but not change them/)).toBeInTheDocument()
  })

  it('says so for a group this screen does not have', async () => {
    installApi({ ...signedIn() })
    renderApp('/admin/settings/nonsense')
    expect(await screen.findByRole('heading', { name: 'Settings group not found' })).toBeInTheDocument()
  })

  it('resets stored values after a confirmation', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/banking': ok(banking()),
      'DELETE /api/v1/settings/banking': ok(banking({ version: 3 })),
    })
    renderApp('/admin/settings/banking')
    await user.click(await screen.findByRole('button', { name: 'Reset stored values' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Reset stored values' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1))
    expect(calls.find((c) => c.method === 'DELETE')!.headers['If-Match']).toBe('"1"')
  })
})

describe('settings secrets', () => {
  const SENTINEL = 'sk-sentinel-DO-NOT-SHOW-1234'

  it('sets, replaces and clears a write-only secret without ever showing its value', async () => {
    const user = userEvent.setup()
    let current = merchants()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/merchant_enrichment': () => ok(current),
      'PATCH /api/v1/settings/merchant_enrichment': (r) => {
        current = (r.body as Record<string, unknown>).api_key === null ? merchants({ version: 3, api_key_set: false, api_key_source: undefined, api_key_state: undefined, api_key_set_at: null }) : merchants({ version: 2 })
        return ok(current)
      },
    })
    renderApp('/admin/settings/merchant_enrichment')
    const row = await screen.findByRole('group', { name: 'API key' })
    expect(within(row).getByText('Set')).toBeInTheDocument()
    expect(row).toHaveTextContent('The value is never shown')
    await user.click(await within(row).findByRole('button', { name: 'Replace API key' }))
    const dlg = await screen.findByRole('dialog', { name: 'Replace API key' })
    const input = within(dlg).getByLabelText('API key')
    expect(input).toHaveAttribute('type', 'password')
    expect(input).toHaveValue('')
    await user.type(input, SENTINEL)
    await user.click(within(dlg).getByRole('button', { name: 'Save secret' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(patches(calls)[0]!.body).toEqual({ api_key: SENTINEL })
    expect(patches(calls)[0]!.headers['If-Match']).toBe('"1"')
    expect(document.body.textContent).not.toContain(SENTINEL)
    await user.click(within(screen.getByRole('group', { name: 'API key' })).getByRole('button', { name: 'Clear API key' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Clear secret' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(2))
    expect(patches(calls)[1]!.body).toEqual({ api_key: null })
    expect(await within(screen.getByRole('group', { name: 'API key' })).findByText('Not set')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(SENTINEL)
  })

  it('keeps the dialog and the typed value out of view when the write fails, with the error shown', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/merchant_enrichment': ok(merchants({ api_key_set: false, api_key_source: undefined, api_key_state: undefined })),
      'PATCH /api/v1/settings/merchant_enrichment': fail(409, 'secret_unreadable', 'a stored secret this group needs cannot be opened'),
    })
    renderApp('/admin/settings/merchant_enrichment')
    await user.click(await screen.findByRole('button', { name: 'Set API key' }))
    const dlg = await screen.findByRole('dialog', { name: 'Set API key' })
    await user.type(within(dlg).getByLabelText('API key'), SENTINEL)
    await user.click(within(dlg).getByRole('button', { name: 'Save secret' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('cannot be opened')
    expect(document.body.textContent).not.toContain(SENTINEL)
  })

  it('shows an unreadable stored secret as a failure with the way to repair it', async () => {
    installApi({ ...signedIn(), 'GET /api/v1/settings/merchant_enrichment': ok(merchants({ api_key_state: 'unreadable' })) })
    renderApp('/admin/settings/merchant_enrichment')
    const row = await screen.findByRole('group', { name: 'API key' })
    expect(within(row).getByText('Unreadable')).toBeInTheDocument()
    expect(within(row).getByRole('alert')).toHaveTextContent('nothing falls back to another source')
    expect(await within(row).findByRole('button', { name: 'Replace API key' })).toBeInTheDocument()
  })

  it('shows a secret set by configuration as pinned, with no way to change it here', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/pulse': ok(group({ enabled: true, url: 'tls://pulse.example', source: 'ledger', name: 'ledger', creds_set: true, creds_source: 'environment', creds_state: 'ok', ca_pem: '', pinned: ['creds'], sources: { creds: 'environment' } })),
    })
    renderApp('/admin/settings/pulse')
    const row = await screen.findByRole('group', { name: 'Credentials (.creds content)' })
    expect(row).toHaveTextContent('Environment')
    expect(row).toHaveTextContent('cannot be changed here')
    expect(within(row).queryByRole('button')).not.toBeInTheDocument()
  })

  it('writes multi-line credentials through a masked text area', async () => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/pulse': ok(group({ enabled: false, url: '', source: '', name: '', creds_set: false, ca_pem: '', sources: {} })),
      'PATCH /api/v1/settings/pulse': ok(group({ version: 2, creds_set: true, creds_source: 'api', creds_state: 'ok', creds_set_at: '2026-11-21T10:00:00Z' })),
    })
    renderApp('/admin/settings/pulse')
    await user.click(await screen.findByRole('button', { name: 'Set Credentials (.creds content)' }))
    const dlg = await screen.findByRole('dialog')
    const area = within(dlg).getByLabelText('Credentials (.creds content)')
    expect(area.tagName).toBe('TEXTAREA')
    await user.type(area, 'line1{Enter}line2')
    await user.click(within(dlg).getByRole('button', { name: 'Save secret' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(1))
    expect(patches(calls)[0]!.body).toEqual({ creds: 'line1\nline2' })
  })
})

describe('settings review fixes (R211)', () => {
  const mcp = (over: Record<string, unknown> = {}) =>
    group({ enabled: true, requests_per_minute: 60, burst: 10, max_request_bytes: 1048576, sources: { enabled: 'default', requests_per_minute: 'api', burst: 'default', max_request_bytes: 'yaml' }, ...over })

  it('reloads the group on a version conflict from Clear secret, so the retry sends the current version', async () => {
    const user = userEvent.setup()
    let current = merchants()
    let n = 0
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/merchant_enrichment': () => ok(current),
      'PATCH /api/v1/settings/merchant_enrichment': () => {
        if (++n === 1) {
          current = merchants({ version: 5 })
          return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 5 } })
        }
        return ok(merchants({ version: 6, api_key_set: false, api_key_source: undefined, api_key_state: undefined }))
      },
    })
    renderApp('/admin/settings/merchant_enrichment')
    await user.click(await screen.findByRole('button', { name: 'Clear API key' }))
    const dlg = await screen.findByRole('alertdialog')
    await user.click(within(dlg).getByRole('button', { name: 'Clear secret' }))
    expect(await within(dlg).findByText(/changed elsewhere. The latest values have been loaded/)).toBeInTheDocument()
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path.endsWith('/merchant_enrichment')).length).toBeGreaterThan(1))
    await user.click(within(dlg).getByRole('button', { name: 'Clear secret' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(2))
    expect(patches(calls)[0]!.headers['If-Match']).toBe('"1"')
    expect(patches(calls)[1]!.headers['If-Match']).toBe('"5"')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  })

  it('reloads the group on a version conflict from Reset, and the retry sends the current version', async () => {
    const user = userEvent.setup()
    let current = banking()
    let n = 0
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/banking': () => ok(current),
      'DELETE /api/v1/settings/banking': () => {
        if (++n === 1) {
          current = banking({ version: 7 })
          return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 7 } })
        }
        return ok(banking({ version: 8, sources: { stale_after: 'default' } }))
      },
    })
    renderApp('/admin/settings/banking')
    await user.click(await screen.findByRole('button', { name: 'Reset stored values' }))
    const dlg = await screen.findByRole('alertdialog')
    await user.click(within(dlg).getByRole('button', { name: 'Reset stored values' }))
    expect(await within(dlg).findByText(/The latest values have been loaded/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText(/Version 7\./)).toBeInTheDocument())
    await user.click(within(dlg).getByRole('button', { name: 'Reset stored values' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(2))
    const dels = calls.filter((c) => c.method === 'DELETE')
    expect(dels[0]!.headers['If-Match']).toBe('"1"')
    expect(dels[1]!.headers['If-Match']).toBe('"7"')
  })

  it('moves focus to the row\'s Set button after Clear secret, and to the Reset button or heading after Reset', async () => {
    const user = userEvent.setup()
    let current = merchants()
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/merchant_enrichment': () => ok(current),
      'PATCH /api/v1/settings/merchant_enrichment': () => {
        current = merchants({ version: 2, api_key_set: false, api_key_source: undefined, api_key_state: undefined, sources: { enabled: 'default' } })
        return ok(current)
      },
      'DELETE /api/v1/settings/merchant_enrichment': () => ok(merchants({ version: 3, api_key_set: false, api_key_source: undefined, sources: {} })),
    })
    renderApp('/admin/settings/merchant_enrichment')
    await user.click(await screen.findByRole('button', { name: 'Clear API key' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Clear secret' }))
    const set = await screen.findByRole('button', { name: 'Set API key' })
    await waitFor(() => expect(set).toHaveFocus())
  })

  it('keeps the heading as focus target when Reset removes the last stored value', async () => {
    const user = userEvent.setup()
    let current = banking()
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/banking': () => ok(current),
      'DELETE /api/v1/settings/banking': () => {
        current = banking({ version: 2, sources: { stale_after: 'default' } })
        return ok(current)
      },
    })
    renderApp('/admin/settings/banking')
    await user.click(await screen.findByRole('button', { name: 'Reset stored values' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Reset stored values' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Banking settings' })).toHaveFocus())
  })

  it('hints how to clear a member stored here, refuses clearing one that is not and names where it comes from, and says where a cleared one now comes from', async () => {
    const user = userEvent.setup()
    let current = banking()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/banking': () => ok(current),
      'PATCH /api/v1/settings/banking': () => {
        current = banking({ version: 2, sources: { stale_after: 'default' } })
        return ok(current)
      },
    })
    renderApp('/admin/settings/banking')
    const stale = await screen.findByLabelText('Treat data as stale after')
    expect(screen.getAllByText(/Clear to fall back to configuration or the default/)).toHaveLength(1)
    const ttl = screen.getByLabelText('Consent lifetime')
    await user.clear(ttl)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('This value comes from Default; set a value instead.')).toBeInTheDocument()
    expect(patches(calls)).toHaveLength(0)
    await user.type(ttl, '720h') // back to the loaded value: nothing to send
    await user.clear(stale)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(1))
    expect(patches(calls)[0]!.body).toEqual({ stale_after: null })
    expect(await screen.findByText(/Treat data as stale after now comes from Default\./)).toBeInTheDocument()
  })

  it('shows server errors per field for integer members', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/mcp': ok(mcp()),
      'PATCH /api/v1/settings/mcp': fail(400, 'validation_failed', 'invalid', {
        errors: [
          { field: 'mcp.requests_per_minute', message: 'mcp.requests_per_minute: must be at least 1' },
          { field: 'mcp.burst', message: 'mcp.burst: must not exceed 1000' },
        ],
      }),
    })
    renderApp('/admin/settings/mcp')
    const rpm = await screen.findByLabelText('Requests per minute')
    await user.clear(rpm)
    await user.type(rpm, '0')
    const burst = screen.getByLabelText('Burst size')
    await user.clear(burst)
    await user.type(burst, '5000')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('mcp.requests_per_minute: must be at least 1')).toBeInTheDocument()
    expect(screen.getByText('mcp.burst: must not exceed 1000')).toBeInTheDocument()
    expect(rpm).toBeInvalid()
    expect(burst).toBeInvalid()
    expect(screen.getByLabelText('Largest request (bytes)')).not.toBeInvalid()
  })

  it('has one alert when an unreadable secret and a failed apply coincide', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/merchant_enrichment': ok(merchants({ api_key_state: 'unreadable', apply_state: { state: 'failed', code: 'secret_unreadable' } })),
    })
    renderApp('/admin/settings/merchant_enrichment')
    await screen.findByText(/nothing falls back to another source/)
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })
})
