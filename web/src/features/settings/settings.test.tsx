import { act, screen, waitFor, within } from '@testing-library/react'
import { asksAndKeeps, closedUnasked, closesAtOnce, discards } from '@/test/close-question'
import userEvent from '@testing-library/user-event'
import { render } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, installApi, none, ok, renderApp, session, signedIn, type Handler, type Reply } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'
import { leavingAsTold, navigation } from '@/lib/oidc'
import { makeQueryClient } from '@/lib/query'
import { GROUPS } from './registry'
import { INDEX_CARDS } from './settings-pages'
import { UnsavedBar } from './shared'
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
    const money = await screen.findByRole('region', { name: 'Money and banks' })
    const row = (name: RegExp) => within(screen.getByRole('main')).getAllByRole('link', { name }).find((l) => l.closest('section, [data-index-row]'))!
    expect(within(money).getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(['/admin/settings/reporting', '/admin/settings/purposes', '/admin/settings/banking', '/admin/bank-applications', '/rates'])
    expect(row(/^Banking/)).toHaveTextContent('Not applied')
    expect(row(/^Banking/)).toHaveTextContent('Some values pinned')
    expect(row(/^Banking/)).toHaveTextContent('Changed 2026-11-20')
    expect(row(/^Pulse events/)).toHaveTextContent('Restart needed')
    // A healthy row says nothing about its state, and a page without a cheap date has no meta line.
    expect(row(/^Reporting/)).toHaveTextContent(/^ReportingTime zone and currency of every total$/)
    expect(row(/^Users/)).toHaveTextContent(/^UsersWho can sign in, and as what$/)
    const band = screen.getByRole('alert')
    expect(band).toHaveTextContent('Banking: the last change is stored but not applied')
    expect(within(band).getByRole('link', { name: 'Open Banking' })).toHaveAttribute('href', '/admin/settings/banking')
    expect(screen.getByRole('link', { name: /^Deployment/ })).toHaveAttribute('href', '/admin/settings/deployment')
  })

  it('has a row for every settings group, each once', () => {
    expect(INDEX_CARDS.flatMap(([, rows]) => rows.flatMap((r) => r.group ?? [])).sort()).toEqual(GROUPS.map((g) => g.name).sort())
  })

  it('reads the exchange-rate row from the rates status, loads no list for a count, and flags a failed refresh', async () => {
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings': ok({ next_cursor: null, items: [] }),
      'GET /api/v1/rates/status': ok({ enabled: true, last_run: { outcome: 'failed' }, last_success_at: new Date(Date.now() - 3 * 3_600_000).toISOString() }),
    })
    renderApp('/admin/settings')
    expect(await screen.findByText('Last refresh failed')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /^Exchange rates.*Refreshed/ })).toHaveTextContent('Refreshed 3 h ago')
    for (const list of ['/users', '/tokens', '/bank-applications', '/bank-account-purposes', '/rates']) expect(calls.some((c) => c.path === '/api/v1' + list)).toBe(false)
  })

  it('leaves out rows and cards the caller cannot read', async () => {
    const calls = installApi({
      ...signedIn(undefined, ['integrations:read']),
      'GET /api/v1/settings': ok({ next_cursor: null, items: [{ group: 'pulse', grant: 'integrations', version: 1, updated_at: null, pinned: false, apply_state: { state: 'applied' } }] }),
    })
    renderApp('/admin/settings')
    const card = await screen.findByRole('region', { name: 'Automation and integrations' })
    expect(within(card).getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(['/settings/decisions', '/admin/settings/pulse'])
    expect(screen.queryByRole('region', { name: 'Money and banks' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'People and access' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /^Deployment/ })).not.toBeInTheDocument()
    expect(calls.some((c) => c.path === '/api/v1/rates/status')).toBe(false)
  })

  it('says when the groups could not be loaded and keeps the other pages reachable', async () => {
    installApi({ ...signedIn(), 'GET /api/v1/settings': fail(400, 'validation_failed', 'boom') })
    renderApp('/admin/settings')
    expect(await screen.findByText('Could not load settings')).toBeInTheDocument()
    expect(screen.getByText(/boom/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'People and access' })).getAllByRole('link')).toHaveLength(3)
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
    expect(within(table).getByText('Set, not shown')).toBeInTheDocument()
    expect(within(table).getByText('Not set')).toBeInTheDocument()
    expect(within(table).getByText('Environment')).toBeInTheDocument()
    expect(within(table).getByText('Environment').closest('[data-chip]')!.querySelector('svg')).toBeNull() // no lock: every key is configuration
    expect(screen.queryByRole('button', { name: /save|edit|set|clear/i })).not.toBeInTheDocument()
    // Find a key: in both the table and the phone's list, with the number found.
    const user = userEvent.setup()
    const find = screen.getByRole('searchbox', { name: 'Find a key' })
    await user.type(find, 'KEK')
    expect(within(table).queryByText('database.path')).not.toBeInTheDocument()
    expect(within(table).getByRole('rowheader', { name: 'Encryption key' })).toBeInTheDocument()
    expect(within(table).getByText('kek.file')).toBeInTheDocument()
    expect(screen.getByText('2 of 3 keys')).toBeInTheDocument()
    await user.type(find, 'zz')
    expect(screen.getByText(/No key contains “KEKzz”/)).toBeInTheDocument()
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
    expect(within(zone.closest('li')!).getByText('Captured at first start')).toBeInTheDocument()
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
    // A pinned value is text, not a greyed input, and says where to change it.
    const redirect = await screen.findByRole('group', { name: 'Redirect URL' })
    expect(redirect).toHaveTextContent('https://ledger.example/connections/callback')
    expect(redirect).toHaveTextContent('Set outside Ledger as banking.redirect_url')
    expect(within(redirect).getByText('Pinned · YAML file')).toBeInTheDocument()
    expect(within(redirect).queryByRole('textbox')).not.toBeInTheDocument()
    const chip = (m: string) => document.querySelector(`[data-member="${m}"] [data-chip]`)
    expect(chip('stale_after')).toHaveTextContent('Stored here')
    expect(document.querySelectorAll('[data-member]')).toHaveLength(8)
    for (const li of document.querySelectorAll('[data-member]')) expect(li.querySelectorAll('[data-chip]')).toHaveLength(1)
    const ttl = screen.getByLabelText('Consent lifetime')
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument()
    await user.clear(ttl)
    await user.type(ttl, '48h')
    expect(screen.getByText('1 unsaved change')).toBeInTheDocument()
    expect(ttl.closest('li')).toHaveTextContent('was 720h')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(1))
    expect(patches(calls)[0]!.body).toEqual({ consent_ttl: '48h' })
    expect(await screen.findByText('Banking settings saved')).toBeInTheDocument()
  })

  it('shows a save as not saved yet while it is pending, and a failed save with its field errors, keeping the edit', async () => {
    const user = userEvent.setup()
    let release: (r: ReturnType<typeof fail>) => void = () => {}
    const h: Handler = () => new Promise((res) => (release = res))
    installApi({ ...signedIn(), 'GET /api/v1/settings/banking': ok(banking()), 'PATCH /api/v1/settings/banking': h })
    renderApp('/admin/settings/banking')
    const ttl = await screen.findByLabelText('Consent lifetime')
    await user.clear(ttl)
    await user.type(ttl, '1000000h')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Not confirmed yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await act(async () => release(fail(400, 'validation_failed', 'invalid', { field: 'banking.consent_ttl', errors: [{ field: 'banking.consent_ttl', message: 'banking.consent_ttl: too long' }] })))
    expect(await screen.findByText('banking.consent_ttl: too long')).toBeInTheDocument()
    expect(screen.getByLabelText('Consent lifetime')).toBeInvalid()
    expect(screen.getByLabelText('Consent lifetime')).toHaveValue('1000000h')
    expect(screen.getByText('1 value needs fixing before you can save')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled()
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
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Stored, but not applied (adapter_rebuild_failed)')
    expect(within(screen.getByRole('region', { name: 'Status' })).getByText('Not applied')).toBeInTheDocument()
  })

  it('offers no editing without the group grant, and never offers the other grant', async () => {
    installApi({ ...signedIn(undefined, ['settings:read', 'integrations:write']), 'GET /api/v1/settings/banking': ok(banking()) })
    renderApp('/admin/settings/banking')
    expect(await screen.findByRole('group', { name: 'Consent lifetime' })).toHaveTextContent('720h')
    expect(within(screen.getByRole('main')).queryByRole('textbox')).not.toBeInTheDocument()
    expect(within(screen.getByRole('main')).queryByRole('switch')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Save changes|Discard|Reset stored values/ })).not.toBeInTheDocument()
    expect(screen.getByRole('note')).toHaveTextContent(/You can read these settings but not change them\. ?Changing needs the settings:write grant\./)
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
    expect(row).toHaveTextContent('Never shown.')
    await user.click(await within(row).findByRole('button', { name: 'Replace API key' }))
    const dlg = await screen.findByRole('dialog', { name: 'Replace API key' })
    const input = within(dlg).getByLabelText('New API key')
    expect(input).toHaveAttribute('type', 'password')
    expect(input).toHaveValue('')
    await user.type(input, SENTINEL)
    await user.click(within(dlg).getByRole('button', { name: 'Save' }))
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

  it('loads the newer version after a conflict, so saving the secret again is accepted', async () => {
    const user = userEvent.setup()
    let current = merchants()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/merchant_enrichment': () => ok(current),
      'PATCH /api/v1/settings/merchant_enrichment': (r) => {
        if (r.headers['If-Match'] === '"9"') return ok((current = merchants({ version: 10 })))
        current = merchants({ version: 9 })
        return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 9 } })
      },
    })
    renderApp('/admin/settings/merchant_enrichment')
    await user.click(await screen.findByRole('button', { name: 'Replace API key' }))
    const dlg = await screen.findByRole('dialog', { name: 'Replace API key' })
    await user.type(within(dlg).getByLabelText('New API key'), SENTINEL)
    await user.click(within(dlg).getByRole('button', { name: 'Save' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('The latest values have been loaded; try again.')
    await waitFor(() => expect(document.querySelector('[data-version="9"]')).not.toBeNull())
    await user.click(within(dlg).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(patches(calls).map((p) => p.headers['If-Match'])).toEqual(['"1"', '"9"'])
  })

  it('keeps the dialog and the typed value out of view when the write fails, with the error shown', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/merchant_enrichment': ok(merchants({ api_key_set: false, api_key_source: undefined, api_key_state: undefined })),
      'PATCH /api/v1/settings/merchant_enrichment': fail(409, 'secret_unreadable', 'a stored secret this group needs cannot be opened'),
    })
    renderApp('/admin/settings/merchant_enrichment')
    await user.click(await screen.findByRole('button', { name: 'Add API key' }))
    const dlg = await screen.findByRole('dialog', { name: 'Add API key' })
    await user.type(within(dlg).getByLabelText('API key'), SENTINEL)
    await user.click(within(dlg).getByRole('button', { name: 'Save' }))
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
    expect(row).toHaveTextContent('Set outside Ledger as LEDGER_EVENTS_PULSE_CREDS. Change it there and restart.')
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
    await user.click(await screen.findByRole('button', { name: 'Add Credentials (.creds content)' }))
    const dlg = await screen.findByRole('dialog')
    const area = within(dlg).getByLabelText(/redentials \(\.creds content\)/)
    expect(area.tagName).toBe('TEXTAREA')
    await user.type(area, 'line1{Enter}line2')
    await user.click(within(dlg).getByRole('button', { name: 'Save' }))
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
    expect(await within(dlg).findByText(/changed since this page was read/)).toBeInTheDocument()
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
    expect(await within(dlg).findByText(/changed since this page was read/)).toBeInTheDocument()
    await waitFor(() => expect(document.querySelector('[data-version="7"]')).toBeInTheDocument())
    await user.click(within(dlg).getByRole('button', { name: 'Reset stored values' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(2))
    const dels = calls.filter((c) => c.method === 'DELETE')
    expect(dels[0]!.headers['If-Match']).toBe('"1"')
    expect(dels[1]!.headers['If-Match']).toBe('"7"')
  })

  it('moves focus to the row\'s Add button after Clear secret, and to the Reset button or heading after Reset', async () => {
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
    const set = await screen.findByRole('button', { name: 'Add API key' })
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
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Banking' })).toHaveFocus())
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
    expect(screen.getByRole('region', { name: 'Where values come from' })).toHaveTextContent('Clear it to go back to the default.')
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

describe('unsaved changes', () => {
  const open = async (patch: Handler = ok(banking({ version: 2 })), path = '/admin/settings/banking') => {
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings': ok({ next_cursor: null, items: [] }),
      'GET /api/v1/settings/banking': ok(banking()),
      'PATCH /api/v1/settings/banking': patch,
    })
    const { unmount } = renderApp(path)
    const ttl = await screen.findByLabelText('Consent lifetime')
    const retype = async (el: HTMLElement, v: string) => {
      await user.clear(el)
      await user.type(el, v)
    }
    return { user, calls, ttl, retype, unmount }
  }
  const bar = () => screen.queryByRole('region', { name: 'Unsaved changes' })

  it('counts changed members, undoes one, and discards the rest without sending anything', async () => {
    const { user, calls, ttl, retype } = await open()
    await retype(ttl, '48h')
    await user.click(screen.getByRole('switch', { name: 'Refresh automatically' }))
    expect(bar()).toHaveTextContent('2 unsaved changes')
    expect(document.querySelectorAll('[data-changed]')).toHaveLength(2)
    expect(document.querySelector('[data-member="refresh.enabled"]')).toHaveTextContent('was On')
    await user.click(screen.getByRole('button', { name: 'Undo the change to Consent lifetime' }))
    expect(ttl).toHaveValue('720h')
    expect(ttl).toHaveFocus()
    expect(bar()).toHaveTextContent('1 unsaved change')
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(bar()).not.toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Refresh automatically' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Refresh automatically' })).toHaveFocus()
    expect(patches(calls)).toHaveLength(0)
  })

  it('typing the saved value back is not a change', async () => {
    const { ttl, retype } = await open()
    await retype(ttl, '48h')
    expect(bar()).toBeInTheDocument()
    await retype(ttl, '720h')
    expect(bar()).not.toBeInTheDocument()
  })

  it('an invalid duration is told under the field and takes focus; Save stays enabled and sends nothing', async () => {
    const { user, calls, ttl, retype } = await open()
    await retype(ttl, '4 hours')
    const save = screen.getByRole('button', { name: 'Save changes' })
    expect(save).toBeEnabled()
    await user.click(save)
    expect(ttl).toHaveFocus()
    expect(ttl).toBeInvalid()
    expect(ttl).toHaveAccessibleDescription(/Write a duration with a unit, such as 30s, 15m or 6h\./)
    expect(bar()).toHaveTextContent('1 value needs fixing before you can save')
    expect(patches(calls)).toHaveLength(0)
  })

  /** A handler whose answers wait: `answer` sends the reply to the oldest request still open. */
  const held = () => {
    const waiting: ((r: Reply) => void)[] = []
    return { handler: (() => new Promise<Reply>((res) => waiting.push(res))) as Handler, answer: (r: Reply) => act(async () => waiting.shift()!(r)), open: () => waiting.length }
  }
  const toSettings = () => within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Settings' })

  it('Undo waits for a running save, which stays counted and guarded, and the next save is sent', async () => {
    const save = held()
    const { user, calls, ttl, retype } = await open(save.handler)
    await retype(ttl, '48h')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const undo = screen.getByRole('button', { name: 'Undo the change to Consent lifetime' })
    expect(undo).toBeDisabled()
    await user.click(undo)
    expect(ttl).toHaveValue('48h')
    expect(bar()).toHaveTextContent(/1 unsaved change.*Not confirmed yet/)
    await user.click(toSettings())
    // It was sent, so nothing says that it would be lost.
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Leave this page?' })).getByRole('button', { name: 'Stay' }))
    await save.answer(fail(500, 'internal_error', 'internal error'))
    expect(await screen.findByRole('button', { name: 'Undo the change to Consent lifetime' })).toBeEnabled()
    await retype(ttl, '96h')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patches(calls).map((p) => p.body)).toEqual([{ consent_ttl: '48h' }, { consent_ttl: '96h' }]))
  })

  it('Reset stored values waits for a running save', async () => {
    const save = held()
    const { user, ttl, retype } = await open(save.handler)
    const reset = screen.getByRole('button', { name: 'Reset stored values' })
    await retype(ttl, '48h')
    expect(reset).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(reset).toBeDisabled()
    await save.answer(fail(500, 'internal_error', 'internal error'))
    await waitFor(() => expect(reset).toBeEnabled())
  })

  it('counts a save until the page has read the group again', async () => {
    const user = userEvent.setup()
    const reread = held()
    let reads = 0
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/banking': (r) => (++reads === 1 ? ok(banking()) : (reread.handler as (q: typeof r) => Promise<Reply>)(r)),
      'PATCH /api/v1/settings/banking': ok(banking({ version: 2, consent_ttl: '48h' })),
    })
    renderApp('/admin/settings/banking')
    const ttl = await screen.findByLabelText('Consent lifetime')
    await user.clear(ttl)
    await user.type(ttl, '48h')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    // The answer is on screen (no row is marked), but the save is not finished: the bar stays and leaving asks.
    await waitFor(() => expect(reread.open()).toBe(1))
    await waitFor(() => expect(document.querySelectorAll('[data-changed]')).toHaveLength(0))
    expect(bar()).toHaveTextContent('1 unsaved change')
    await reread.answer(ok(banking({ version: 2, consent_ttl: '48h' })))
    await waitFor(() => expect(bar()).not.toBeInTheDocument())
  })

  it('keeps a field edited while a save runs, also the saved field itself', async () => {
    const save = held()
    let current = banking()
    const user = userEvent.setup()
    const calls = installApi({ ...signedIn(), 'GET /api/v1/settings/banking': () => ok(current), 'PATCH /api/v1/settings/banking': save.handler })
    renderApp('/admin/settings/banking')
    const ttl = await screen.findByLabelText('Consent lifetime')
    const interval = screen.getByLabelText('Refresh interval')
    await user.clear(ttl)
    await user.type(ttl, '48h')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await user.clear(interval)
    await user.type(interval, '4h')
    await user.type(ttl, '30m')
    current = banking({ version: 2, consent_ttl: '48h' })
    await save.answer(ok(current))
    expect(await screen.findByText('Banking settings saved')).toBeInTheDocument()
    expect(interval).toHaveValue('4h')
    expect(ttl).toHaveValue('48h30m')
    expect(bar()).toHaveTextContent('2 unsaved changes')
    expect(document.querySelector('[data-member="consent_ttl"]')).toHaveTextContent('was 48h')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(2))
    expect(patches(calls)[1]!.body).toEqual({ consent_ttl: '48h30m', 'refresh.interval': '4h' })
    expect(patches(calls)[1]!.headers['If-Match']).toBe('"2"')
  })

  it('moves focus to the first value the server refused, not to a later one or the bar', async () => {
    const refusal = fail(400, 'validation_failed', 'invalid', { errors: [{ field: 'banking.refresh.interval', message: 'too short' }, { field: 'banking.consent_ttl', message: 'too long' }] })
    const { user, ttl, retype } = await open(refusal)
    await retype(ttl, '9000h')
    await retype(screen.getByLabelText('Refresh interval'), '1s')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('too long')).toBeInTheDocument()
    expect(ttl).toHaveFocus()
    // The same refusal again: Save does not leave the person at the bar the second time either.
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(ttl).toHaveFocus())
  })

  it('does not take focus from someone who went on typing when the refusal arrives', async () => {
    const save = held()
    const { user, ttl, retype } = await open(save.handler)
    await retype(ttl, '9000h')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const interval = screen.getByLabelText('Refresh interval')
    await retype(interval, '4h')
    await save.answer(fail(400, 'validation_failed', 'invalid', { errors: [{ field: 'banking.consent_ttl', message: 'too long' }] }))
    expect(await screen.findByText('too long')).toBeInTheDocument()
    expect(interval).toHaveFocus()
  })

  it('Reset stored values keeps unsaved edits, says so, and drops what was said about them', async () => {
    let current = banking()
    const user = userEvent.setup()
    const calls = installApi({
      ...signedIn(),
      'GET /api/v1/settings/banking': () => ok(current),
      'DELETE /api/v1/settings/banking': () => ok((current = banking({ version: 3, stale_after: '12h', sources: { ...banking().sources, stale_after: 'default' } }))),
    })
    renderApp('/admin/settings/banking')
    const ttl = await screen.findByLabelText('Consent lifetime')
    await user.clear(ttl)
    await user.type(ttl, '4 hours')
    await user.clear(screen.getByLabelText('Treat data as stale after')) // clears the stored value, as the reset will
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(ttl).toBeInvalid()
    await user.click(screen.getByRole('button', { name: 'Reset stored values' }))
    const ask = await screen.findByRole('alertdialog')
    expect(ask).toHaveTextContent('Your unsaved changes stay on this page, still unsaved.')
    await user.click(within(ask).getByRole('button', { name: 'Reset stored values' }))
    await waitFor(() => expect(screen.getByLabelText('Treat data as stale after')).toHaveValue('12h'))
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1)
    expect(ttl).toHaveValue('4 hours')
    expect(ttl).not.toBeInvalid()
    expect(screen.queryByText(/Write a duration with a unit/)).not.toBeInTheDocument()
    expect(bar()).toHaveTextContent('1 unsaved change')
  })

  it('says nothing about unsaved changes in the reset question when there are none', async () => {
    const { user } = await open()
    await user.click(screen.getByRole('button', { name: 'Reset stored values' }))
    expect(await screen.findByRole('alertdialog')).not.toHaveTextContent('unsaved')
  })

  it('names the secret in the general failed-apply text only for a group that has one', async () => {
    const failed = { apply_state: { state: 'failed', code: 'adapter_rebuild_failed' } }
    installApi({ ...signedIn(), 'GET /api/v1/settings/banking': ok(banking(failed)), 'GET /api/v1/settings/merchant_enrichment': ok(merchants(failed)) })
    const first = renderApp('/admin/settings/banking')
    expect(await screen.findByRole('alert')).toHaveTextContent('Check the values, then save.')
    first.unmount()
    renderApp('/admin/settings/merchant_enrichment')
    expect(await screen.findByRole('alert')).toHaveTextContent('Check the values, or write the secret again if one is unreadable, then save.')
  })

  it('asks before leaving with changes: Stay keeps them, leaving drops them', async () => {
    const { user, calls, ttl, retype } = await open()
    await retype(ttl, '48h')
    const crumb = within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Settings' })
    await user.click(crumb)
    const dlg = await screen.findByRole('alertdialog', { name: 'Leave without saving?' })
    expect(within(dlg).getByRole('button', { name: 'Stay' })).toHaveFocus()
    expect(within(dlg).getByRole('button', { name: 'Stay' })).toHaveClass('bg-primary')
    expect(within(dlg).getByRole('button', { name: 'Leave without saving' })).not.toHaveClass('bg-primary')
    await user.click(within(dlg).getByRole('button', { name: 'Stay' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(ttl).toHaveValue('48h')
    await user.click(crumb)
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave without saving' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    expect(patches(calls)).toHaveLength(0)
  })

  it.each(['no change', 'after Discard', 'after a save'])('does not ask with %s', async (how) => {
    const { user, ttl, retype } = await open(ok(banking({ version: 2, consent_ttl: '48h' })))
    if (how !== 'no change') await retype(ttl, '48h')
    if (how === 'after Discard') await user.click(screen.getByRole('button', { name: 'Discard' }))
    if (how === 'after a save') {
      await user.click(screen.getByRole('button', { name: 'Save changes' }))
      await screen.findByText('Banking settings saved')
    }
    await waitFor(() => expect(bar()).not.toBeInTheDocument())
    await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Settings' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  // The browser's own prompt on reload is in e2e/settings.spec.ts: a memory history has no beforeunload.

  it('keeps the edit and says so when the session has ended mid-edit', async () => {
    const { user, ttl, retype } = await open(fail(401, 'unauthenticated', 'sign in required'))
    await retype(ttl, '48h')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('sign in required')
    expect(ttl).toHaveValue('48h')
    expect(bar()).toHaveTextContent('Not saved')
  })

  it('asks before signing out, and does not block the redirect to sign-in that follows', async () => {
    const user = userEvent.setup()
    let signed = true
    installApi({
      ...signedIn(),
      'GET /api/v1/auth/session': () => (signed ? ok(session()) : fail(401, 'unauthenticated', 'sign in required')),
      'GET /api/v1/settings/banking': ok(banking()),
      'POST /api/v1/auth/sign-out': () => {
        signed = false
        return none()
      },
    })
    renderApp('/admin/settings/banking')
    await user.type(await screen.findByLabelText('Consent lifetime'), '0m')
    expect(bar()).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Account menu' }))
    await user.click(await screen.findByRole('button', { name: 'Sign out' }))
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Leave without saving?' })).getByRole('button', { name: 'Leave without saving' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
})

describe('the secret Sheet asks before it drops what was typed (C-S10-UI-8)', () => {
  it('asks with a typed secret, and not when empty, on Cancel or after the save', async () => {
    const user = userEvent.setup()
    installApi({
      ...signedIn(),
      'GET /api/v1/settings/merchant_enrichment': ok(merchants()),
      'PATCH /api/v1/settings/merchant_enrichment': ok(merchants({ version: 2 })),
    })
    renderApp('/admin/settings/merchant_enrichment')
    const replace = async () => {
      await user.click(await screen.findByRole('button', { name: 'Replace API key' }))
      return screen.findByRole('dialog', { name: 'Replace API key' })
    }
    await closesAtOnce(user, await replace())

    let sheet = await replace()
    const key = within(sheet).getByLabelText('New API key')
    await user.type(key, 'typed-key')
    await asksAndKeeps(user, sheet, key)
    expect(key).toHaveValue('typed-key')
    await discards(user, sheet)

    sheet = await replace()
    expect(within(sheet).getByLabelText('New API key')).toHaveValue('')
    await user.type(within(sheet).getByLabelText('New API key'), 'typed-key')
    await user.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await closedUnasked(sheet)

    sheet = await replace()
    await user.type(within(sheet).getByLabelText('New API key'), 'typed-key')
    await user.click(within(sheet).getByRole('button', { name: 'Save' }))
    await closedUnasked(sheet)
  })
})

describe('closing the secret Sheet while its save waits or runs (C-S10-UI-10)', () => {
  afterEach(() => act(() => onlineManager.setOnline(true)))
  const PATCH = 'PATCH /api/v1/settings/merchant_enrichment'
  const replace = async (user: ReturnType<typeof userEvent.setup>, routes: Record<string, Handler>) => {
    const calls = installApi({ ...signedIn(), 'GET /api/v1/settings/merchant_enrichment': ok(merchants()), ...routes })
    const client = makeQueryClient()
    renderApp('/admin/settings/merchant_enrichment', client)
    return { calls, client, open: async () => {
      await user.click(await screen.findByRole('button', { name: 'Replace API key' }))
      const sheet = await screen.findByRole('dialog', { name: 'Replace API key' })
      await user.type(within(sheet).getByLabelText('New API key'), 'typed-key')
      return sheet
    } }
  }

  it('a secret dropped while it waited is never sent and is kept nowhere', async () => {
    const user = userEvent.setup()
    const { calls, client, open } = await replace(user, { [PATCH]: ok(merchants({ version: 2 })) })
    const sheet = await open()
    act(() => onlineManager.setOnline(false))
    await user.click(within(sheet).getByRole('button', { name: 'Save' }))
    await within(sheet).findByText('Not confirmed yet')
    await user.keyboard('{Escape}')
    expect(await screen.findByRole('alertdialog', { name: 'Close without saving?' })).toHaveTextContent('it is dropped and never sent')
    await user.click(screen.getByRole('button', { name: 'Close without saving' }))
    await waitFor(() => expect(sheet).not.toBeInTheDocument())
    expect(client.getMutationCache().getAll()).toEqual([])
    await act(async () => onlineManager.setOnline(true))
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(patches(calls)).toEqual([])
  })

  it('a secret that is out is said once it is answered, and is kept nowhere after that', async () => {
    const user = userEvent.setup()
    let answer: (r: Reply) => void = () => {}
    const { client, open } = await replace(user, { [PATCH]: () => new Promise<Reply>((r) => (answer = r)) })
    const sheet = await open()
    await user.click(within(sheet).getByRole('button', { name: 'Save' }))
    await user.click(await within(sheet).findByRole('button', { name: 'Cancel' }))
    const asked = await screen.findByRole('alertdialog', { name: 'Close this form?' })
    expect(asked).not.toHaveTextContent(/lost|without saving/i)
    await user.click(within(asked).getByRole('button', { name: 'Close anyway' }))
    await waitFor(() => expect(sheet).not.toBeInTheDocument())
    // Opened again before the answer: that answer does not close it.
    const next = await open()
    await act(async () => answer(ok(merchants({ version: 2 }))))
    expect((await screen.findAllByText('API key was saved'))[0]).toBeInTheDocument()
    expect(next).toBeInTheDocument()
    await waitFor(() => expect(client.getMutationCache().getAll().filter((m) => m.state.variables === 'typed-key')).toEqual([]))
  })

  it('after a secret is saved with its Sheet closed, the page’s next save is accepted', async () => {
    const user = userEvent.setup()
    let answer: (r: Reply) => void = () => {}
    let current = merchants()
    let secretSent = false
    const { calls, open } = await replace(user, {
      'GET /api/v1/settings/merchant_enrichment': () => ok(current),
      [PATCH]: (r) => {
        if (!secretSent) {
          secretSent = true
          return new Promise<Reply>((res) => (answer = res))
        }
        return r.headers['If-Match'] === `"${current.version}"` ? ok((current = merchants({ version: 3 }))) : fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: current.version } })
      },
    })
    const sheet = await open()
    await user.click(within(sheet).getByRole('button', { name: 'Save' }))
    await user.click(await within(sheet).findByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Close anyway' }))
    await waitFor(() => expect(sheet).not.toBeInTheDocument())
    // An edit made while the answer is out holds the page on the version it was made on.
    await user.type(screen.getByLabelText('Country'), 'LT')
    await act(async () => answer(ok((current = merchants({ version: 2 })))))
    await screen.findAllByText('API key was saved')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patches(calls)).toHaveLength(2))
    expect(patches(calls)[1]!.headers['If-Match']).toBe('"2"')
    expect(screen.queryByText(/changed elsewhere/)).toBeNull()
  })

  const written = (version: number, over: Record<string, unknown> = {}) => merchants({ version, api_key_set: true, api_key_set_at: `2026-11-21T10:0${version}:00Z`, ...over })
  const groupKey = ['settings', 'group', 'merchant_enrichment']

  /** A secret saved with its Sheet closed and no answer yet, on a server that refuses a write made on another version. */
  const secretOut = async () => {
    const server = {
      current: merchants(),
      /** While set, the page cannot load the group again. */
      hang: false,
      answer: (() => {}) as (r: Reply) => void,
      lose: () => {},
    }
    let secretSent = false
    const user = userEvent.setup()
    const { calls, client, open } = await replace(user, {
      'GET /api/v1/settings/merchant_enrichment': () => (server.hang ? new Promise<Reply>(() => {}) : ok(server.current)),
      'GET /api/v1/settings': ok({ items: [{ group: 'merchant_enrichment', grant: 'integrations', version: 1, updated_at: null, pinned: false, apply_state: { state: 'applied' } }], next_cursor: null }),
      [PATCH]: (r) => {
        if (!secretSent) {
          secretSent = true
          return new Promise<Reply>((res, rej) => {
            server.answer = res
            server.lose = () => rej(new TypeError('the connection was reset'))
          })
        }
        const v = (server.current as { version: number }).version
        if (r.headers['If-Match'] !== `"${v}"`) return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: v } })
        return ok((server.current = written(v + 1, { country: (r.body as { country?: string }).country ?? '' })))
      },
    })
    const sheet = await open()
    await user.click(within(sheet).getByRole('button', { name: 'Save' }))
    await user.click(await within(sheet).findByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Close anyway' }))
    await waitFor(() => expect(sheet).not.toBeInTheDocument())
    const savePage = () => user.click(screen.getByRole('button', { name: 'Save changes' }))
    const sentAs = () => patches(calls).map((c) => c.headers['If-Match'])
    return { user, client, server, savePage, sentAs }
  }

  it('Save pressed while the secret is still out is not said to be a change from elsewhere', async () => {
    const { user, server, savePage, sentAs } = await secretOut()
    await user.type(screen.getByLabelText('Country'), 'LT')
    server.current = written(2)
    await savePage()
    expect(await screen.findByText('Not saved: your new API key was on its way too. Save again once it is saved.')).toBeInTheDocument()
    expect(screen.queryByText(/elsewhere/)).toBeNull()
    await act(async () => server.answer(ok(server.current as never)))
    expect(await screen.findByText('Not saved: your new API key was stored first. Save again.')).toBeInTheDocument()
    expect(screen.queryByText(/elsewhere/)).toBeNull()
    expect(screen.getByLabelText('Country')).toHaveValue('LT')
    await savePage()
    await waitFor(() => expect(sentAs()).toEqual(['"1"', '"1"', '"2"']))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('the page left and opened again before the answer saves at the first try', async () => {
    const { user, server, savePage, sentAs } = await secretOut()
    await user.click(screen.getAllByRole('link', { name: 'Settings' }).at(-1)!)
    await waitFor(() => expect(screen.queryByLabelText('Country')).toBeNull())
    await user.click(await screen.findByRole('link', { name: /^Merchant enrichment/ }))
    await user.type(await screen.findByLabelText('Country'), 'LT')
    await act(async () => server.answer(ok((server.current = written(2)))))
    await screen.findAllByText('API key was saved')
    await savePage()
    await waitFor(() => expect(sentAs()).toEqual(['"1"', '"2"']))
    expect(screen.queryByText(/elsewhere/)).toBeNull()
  })

  it('a field edited before the secret’s answer was lost saves at the first try', async () => {
    const { user, server, savePage, sentAs } = await secretOut()
    await user.type(screen.getByLabelText('Country'), 'LT')
    server.current = written(2)
    await act(async () => server.lose())
    await screen.findAllByText('API key is not confirmed as saved')
    await waitFor(() => expect(document.querySelector('[data-version]')).toHaveAttribute('data-version', '2'))
    await savePage()
    await waitFor(() => expect(sentAs()).toEqual(['"1"', '"2"']))
    expect(screen.queryByText(/elsewhere/)).toBeNull()
  })

  it.each([
    ['after the secret was saved', true],
    ['with the secret’s answer lost', false],
  ])('a change from elsewhere %s is still refused', async (_when, answered) => {
    const { user, client, server, savePage } = await secretOut()
    await user.type(screen.getByLabelText('Country'), 'LT')
    if (answered) await act(async () => server.answer(ok((server.current = written(2)))))
    server.current = written(answered ? 3 : 2, { timeout: '9s' })
    if (!answered) await act(async () => server.lose())
    else await savePage()
    if (!answered) {
      await act(() => client.invalidateQueries({ queryKey: groupKey }))
      await savePage()
    }
    expect(await screen.findByText(/these settings were changed elsewhere/)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Changed elsewhere' })).toHaveTextContent('9s')
  })

  it('a secret refused because somebody else wrote it first is listed as written elsewhere', async () => {
    const { user, client, server, savePage } = await secretOut()
    await user.type(screen.getByLabelText('Country'), 'LT')
    server.current = written(2)
    // The other person's version is loaded while our write is still out; the query tells the page on a timer.
    await act(async () => {
      await client.invalidateQueries({ queryKey: groupKey })
      await new Promise((r) => setTimeout(r, 10))
    })
    await act(async () => server.answer(fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 2 } })))
    await screen.findAllByText('API key was not saved')
    await savePage()
    expect(await screen.findByRole('region', { name: 'Changed elsewhere' })).toHaveTextContent('written again or cleared elsewhere')
  })

  const keyUnstored = 'Not saved: these settings changed before this save arrived. Your new API key was sent too and got no answer, so it may be stored. The latest values have not loaded yet; what you typed is kept.'

  it('a secret that never arrived is not said to be stored, also while the group cannot be loaded', async () => {
    const { user, client, server, savePage } = await secretOut()
    await user.type(screen.getByLabelText('Country'), 'LT')
    // Somebody else changes the timeout; the secret's request never gets there.
    server.current = merchants({ version: 2, timeout: '9s' })
    server.hang = true
    await act(async () => server.lose())
    await savePage()
    expect(await screen.findByText(keyUnstored)).toBeInTheDocument()
    expect(screen.queryByText(/stored first/)).toBeNull()
    server.hang = false
    await act(() => client.invalidateQueries({ queryKey: groupKey }))
    expect(await screen.findByText(/these settings were changed elsewhere/)).toBeInTheDocument()
    expect(screen.queryByText(/stored first/)).toBeNull()
  })

  it('a secret whose answer was lost is said to be stored once the loaded group shows it', async () => {
    const { user, client, server, savePage } = await secretOut()
    await user.type(screen.getByLabelText('Country'), 'LT')
    server.current = written(2)
    server.hang = true
    await act(async () => server.lose())
    await savePage()
    expect(await screen.findByText(keyUnstored)).toBeInTheDocument()
    server.hang = false
    await act(() => client.invalidateQueries({ queryKey: groupKey }))
    expect(await screen.findByText('Not saved: your new API key was stored first. Save again.')).toBeInTheDocument()
  })

  it.each([
    ['a member pinned', { pinned: ['timeout'] }],
    ['the source of a value changed', { sources: { enabled: 'api', url: 'default', api_key: 'api' } }],
  ])('%s beside the secret write is not taken for the page’s own: the save stays on the version it was made on', async (_what, over) => {
    const { user, client, server, savePage, sentAs } = await secretOut()
    await user.type(screen.getByLabelText('Country'), 'LT')
    server.current = written(2, over)
    await act(async () => server.lose())
    await act(() => client.invalidateQueries({ queryKey: groupKey }))
    await savePage()
    await waitFor(() => expect(sentAs()).toEqual(['"1"', '"1"']))
  })

  it.each([
    ['no answer', () => new Promise<never>((_, rej) => rej(new TypeError('the connection was reset'))), 'Cannot reach the server. It may be saved: check before you try again.'],
    ['a 5xx', () => fail(503, 'unavailable', 'try later'), 'try later. It may be saved: check before you try again.'],
    ['a refusal', () => fail(422, 'validation_failed', 'not now'), 'not now'],
  ])('the secret’s Sheet after %s says what that leaves open', async (_, reply, words) => {
    const user = userEvent.setup()
    const { open } = await replace(user, { 'GET /api/v1/settings/merchant_enrichment': ok(merchants()), [PATCH]: reply })
    const sheet = await open()
    await user.click(within(sheet).getByRole('button', { name: 'Save' }))
    expect(await within(sheet).findByRole('alert')).toHaveTextContent(words)
    if (words === 'not now') expect(within(sheet).queryByText(/may be saved/)).toBeNull()
  })

  it('two versions on is not explained by the one secret write', async () => {
    const { user, server, savePage } = await secretOut()
    await user.type(screen.getByLabelText('Country'), 'LT')
    server.current = written(3, { timeout: '9s' })
    server.hang = true
    await savePage()
    expect(await screen.findByText(/these settings were changed elsewhere/)).toBeInTheDocument()
    expect(screen.queryByText(/your new API key/)).toBeNull()
  })

  it.each([
    ['a refusal', 400, 'Not saved'],
    ['a 5xx', 500, 'Not confirmed'],
  ])('after %s the unsaved bar says what is known of the save', async (_what, status, badge) => {
    const user = userEvent.setup()
    await replace(user, { [PATCH]: fail(status, 'internal_error', 'internal error') })
    await user.type(await screen.findByLabelText('Country'), 'LT')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const bar = screen.getByRole('region', { name: 'Unsaved changes' })
    await waitFor(() => expect(bar).toHaveTextContent(badge))
    if (status >= 500) {
      expect(bar).not.toHaveTextContent('Not saved')
      expect(screen.getByRole('alert')).toHaveTextContent('It may be saved: check before you try again.')
    }
  })

  it('a late answer does not go over a newer version', async () => {
    const { client, server } = await secretOut()
    server.current = written(3)
    await act(() => client.invalidateQueries({ queryKey: groupKey }))
    server.hang = true
    await act(async () => server.answer(ok(written(2))))
    await screen.findAllByText('API key was saved')
    expect((client.getQueryData(groupKey) as { version: number }).version).toBe(3)
  })

  it('a late answer puts nothing into a cache that signing out has emptied', async () => {
    const { client, server } = await secretOut()
    act(() => client.clear())
    await act(async () => server.answer(ok(written(2))))
    await act(() => new Promise((r) => setTimeout(r, 20)))
    expect(client.getQueryData(groupKey)).toBeUndefined()
    expect(client.getQueryData(['own-secret-writes', 'merchant_enrichment'])).toBeUndefined()
  })

  // The page with changes comes first: the going that was announced counts for one second (lib/oidc).
  it.each([
    ['keeps the browser’s own question while the page has unsaved changes', true],
    ['lets the browser go to the identity provider', false],
  ])('the confirmation it asks for %s', async (_what, edited) => {
    const user = userEvent.setup()
    const { open } = await replace(user, {
      [PATCH]: fail(403, 'reauthentication_required', 'confirm it is you'),
      'GET /api/v1/auth/methods': ok({ password: { enabled: false }, oidc: { enabled: true, name: 'Example ID', authorize_url: '/x' } }),
      'POST /api/v1/auth/oidc/reauthenticate': ok({ authorization_url: '/idp' }),
    })
    const told: boolean[] = []
    const goTo = vi.spyOn(navigation, 'goTo').mockImplementation(() => void told.push(leavingAsTold()))
    if (edited) await user.type(await screen.findByLabelText('Attribution text'), 'x')
    const sheet = await open()
    await user.click(within(sheet).getByRole('button', { name: 'Save' }))
    await user.click(await screen.findByRole('button', { name: 'Continue to your provider' }))
    await waitFor(() => expect(told).toEqual([!edited]))
    goTo.mockRestore()
  })
})

describe('the unsaved bar and what has the focus', () => {
  // The bar starts at 400 px, the focused control at 500.
  it.each([
    ['moves the page for a control of the page', 'page', 1],
    ['leaves the page where it is for a control in a sheet above it', 'sheet', 0],
  ])('%s', (_what, where, moves) => {
    const Page = ({ bar }: { bar: boolean }) => (
      <>
        <main>
          <input aria-label="page" />
          {bar && <UnsavedBar count={1} phase="editing" form="f" onDiscard={() => {}} />}
        </main>
        <div role="dialog">
          <input aria-label="sheet" />
        </div>
      </>
    )
    const { rerender } = render(<Page bar={false} />)
    const field = screen.getByLabelText(where)
    const scroll = vi.fn()
    field.scrollIntoView = scroll
    field.focus()
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return (this === field ? { top: 500, bottom: 540, height: 40 } : { top: 400, bottom: 460, height: 60 }) as DOMRect
    })
    rerender(<Page bar />)
    expect(scroll).toHaveBeenCalledTimes(moves)
    rect.mockRestore()
  })
})
