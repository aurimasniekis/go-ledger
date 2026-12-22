import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, installApi, ok, renderApp, signedIn } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'
import type { SettingsGroup } from './types'

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

/** A group on a server that refuses a write made on another version, and that somebody else can change. */
function server(name: string, initial: Record<string, unknown>) {
  let current = { version: 1, updated_at: null, sources: {}, pinned: [], apply_state: { state: 'applied' }, ...initial } as SettingsGroup
  const change = (over: Record<string, unknown>) => {
    current = { ...current, ...over, version: current.version + 1 }
  }
  const calls = installApi({
    ...signedIn(),
    'GET /api/v1/settings/auth': ok({ version: 1, sources: {}, pinned: [], apply_state: { state: 'applied' }, 'password.enabled': true }),
    [`GET /api/v1/settings/${name}`]: () => ok(current),
    [`PATCH /api/v1/settings/${name}`]: (req) => {
      if (req.headers['If-Match'] !== `"${current.version}"`) return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: current.version } })
      change(req.body as Record<string, unknown>)
      return ok(current)
    },
  })
  const patches = () => (calls as unknown as { method: string; body: unknown; headers: Record<string, string> }[]).filter((c) => c.method === 'PATCH')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  renderApp(`/admin/settings/${name}`, client)
  /** The page loads the group again, as it does on focus or after another write. */
  const reload = () => act(() => client.invalidateQueries({ queryKey: ['settings', 'group', name] }))
  return { change, patches, reload, user: userEvent.setup() }
}

const elsewhere = () => screen.findByRole('region', { name: 'Changed elsewhere' })
const save = () => screen.getByRole('button', { name: 'Save changes' })

const oidc = { enabled: true, name: 'Example ID', scopes: ['openid', 'email', 'profile'], sources: { scopes: 'api' } }
const alerts = { channels: [], consent_horizon_days: 14, interval: '1h', sources: { interval: 'api', consent_horizon_days: 'default', channels: 'default' } }

describe('an edit of a settings group that was changed elsewhere', () => {
  it('does not put back a scope someone removed when the person saves again after the refusal', async () => {
    const { change, patches, user } = server('oidc', oidc)
    await user.type(await screen.findByLabelText('Scopes'), ', groups')
    change({ scopes: ['openid', 'email'] })
    await user.click(save())
    const note = await elsewhere()
    expect(note).toHaveTextContent('Scopes. Now openid, email (was openid, email, profile). With your changes: openid, email, groups.')
    expect(screen.getByLabelText('Scopes')).toHaveValue('openid, email, groups')
    await user.click(save())
    await waitFor(() => expect(patches()).toHaveLength(2))
    expect(patches()[1]).toMatchObject({ headers: { 'If-Match': '"2"' }, body: { scopes: ['openid', 'email', 'groups'] } })
  })

  it('refuses a save over a change that was loaded in the background, and lets the person decide', async () => {
    const { change, patches, reload, user } = server('alerts', alerts)
    const interval = await screen.findByLabelText('Check for alerts every')
    await user.clear(interval)
    await user.type(interval, '2h')
    change({ interval: '6h', consent_horizon_days: 30 })
    await reload()
    // The page stays on the version the edit was made on.
    expect(screen.getByLabelText('Warn about a consent ending within (days)')).toHaveValue('14')
    await user.click(save())
    const note = await elsewhere()
    expect(patches()).toHaveLength(1)
    expect(patches()[0]).toMatchObject({ headers: { 'If-Match': '"1"' } })
    expect(note).toHaveTextContent('Check for alerts every. Now 6h (was 1h). You had: 2h.')
    expect(note).toHaveTextContent('Warn about a consent ending within (days). Now 30 (was 14).')
    // Both the value they did not touch and the one both changed show the server's.
    expect(screen.getByLabelText('Check for alerts every')).toHaveValue('6h')
    expect(screen.getByLabelText('Warn about a consent ending within (days)')).toHaveValue('30')
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument()

    await user.click(within(note).getByRole('button', { name: 'Use mine for Check for alerts every' }))
    expect(screen.getByLabelText('Check for alerts every')).toHaveValue('2h')
    await user.click(save())
    await waitFor(() => expect(patches()).toHaveLength(2))
    expect(patches()[1]).toMatchObject({ headers: { 'If-Match': '"2"' }, body: { interval: '2h' } })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Changed elsewhere' })).not.toBeInTheDocument())
  })

  it('still offers the person’s own value after a second refusal in a row', async () => {
    const { change, patches, user } = server('alerts', alerts)
    const interval = await screen.findByLabelText('Check for alerts every')
    const days = screen.getByLabelText('Warn about a consent ending within (days)')
    await user.clear(interval)
    await user.type(interval, '2h')
    change({ interval: '6h' })
    await user.click(save())
    expect(await elsewhere()).toHaveTextContent('You had: 2h.')

    // The value waits while something else is saved, and that is refused as well.
    await user.type(days, '0')
    change({ interval: '12h' })
    await user.click(save())
    await waitFor(() => expect(screen.getByRole('region', { name: 'Changed elsewhere' })).toHaveTextContent('Check for alerts every. Now 12h (was 6h). You had: 2h.'))
    expect(days).toHaveValue('140')
    await user.click(screen.getByRole('button', { name: 'Use mine for Check for alerts every' }))
    await user.click(save())
    await waitFor(() => expect(patches()).toHaveLength(3))
    expect(patches()[2]).toMatchObject({ headers: { 'If-Match': '"3"' }, body: { interval: '2h', consent_horizon_days: 140 } })
  })

  it('follows the server while nothing is edited, and again after the edits are discarded', async () => {
    const { change, patches, reload, user } = server('alerts', alerts)
    const interval = await screen.findByLabelText('Check for alerts every')
    change({ interval: '6h' })
    await reload()
    await waitFor(() => expect(interval).toHaveValue('6h'))

    await user.type(screen.getByLabelText('Warn about a consent ending within (days)'), '0')
    change({ interval: '12h' })
    await reload()
    expect(interval).toHaveValue('6h')
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(interval).toHaveValue('12h'))
    expect(screen.queryByRole('region', { name: 'Changed elsewhere' })).not.toBeInTheDocument()
    expect(patches()).toHaveLength(0)
  })

  it('saves on the new version after writing a secret of its own, with no conflict of its own making', async () => {
    const { patches, user } = server('merchant_enrichment', { enabled: false, url: '', api_key_set: false, country: '', timeout: '5s' })
    await user.type(await screen.findByLabelText('Country'), 'LT')
    await user.click(screen.getByRole('button', { name: 'Add API key' }))
    await user.type(within(await screen.findByRole('dialog')).getByLabelText('API key'), 'k-example')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByLabelText('Country')).toHaveValue('LT')
    await user.click(save())
    await waitFor(() => expect(patches()).toHaveLength(2))
    expect(patches()[1]).toMatchObject({ headers: { 'If-Match': '"2"' }, body: { country: 'LT' } })
    expect(screen.queryByRole('region', { name: 'Changed elsewhere' })).not.toBeInTheDocument()
  })

  it('refuses a secret written over one that changed while its sheet was open', async () => {
    const { change, patches, reload, user } = server('merchant_enrichment', { enabled: false, url: '', api_key_set: true, api_key_set_at: '2026-11-20T10:00:00Z', api_key_source: 'api', api_key_state: 'ok', country: '', timeout: '5s' })
    await user.click(await screen.findByRole('button', { name: 'Replace API key' }))
    await user.type(within(await screen.findByRole('dialog')).getByLabelText('New API key'), 'k-example')
    change({ api_key_set_at: '2026-11-21T10:00:00Z' })
    await reload()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/changed elsewhere. The latest values have been loaded/)).toBeInTheDocument()
    expect(patches()[0]).toMatchObject({ headers: { 'If-Match': '"1"' } })
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(patches()).toHaveLength(2))
    expect(patches()[1]).toMatchObject({ headers: { 'If-Match': '"2"' } })
  })
})
