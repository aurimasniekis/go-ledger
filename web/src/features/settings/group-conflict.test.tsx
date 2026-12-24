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
  /** The next write's answer is lost: 'stored' after it was saved, 'dropped' before it arrived. */
  let losing: 'stored' | 'dropped' | undefined
  /** While set, a GET answers with this: a reload that has not caught up yet. */
  let lagging: SettingsGroup | undefined
  const calls = installApi({
    ...signedIn(),
    'GET /api/v1/settings/auth': ok({ version: 1, sources: {}, pinned: [], apply_state: { state: 'applied' }, 'password.enabled': true }),
    [`GET /api/v1/settings/${name}`]: () => ok(lagging ?? current),
    [`DELETE /api/v1/settings/${name}`]: (req) => {
      if (req.headers['If-Match'] !== `"${current.version}"`) return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: current.version } })
      change({})
      return ok(current)
    },
    [`PATCH /api/v1/settings/${name}`]: (req) => {
      const how = losing
      losing = undefined
      // A refusal's answer can be lost too.
      if (req.headers['If-Match'] !== `"${current.version}"`) {
        if (how) throw new TypeError('Failed to fetch')
        return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: current.version } })
      }
      if (how !== 'dropped') change(req.body as Record<string, unknown>)
      if (how) throw new TypeError('Failed to fetch')
      return ok(current)
    },
  })
  const sentAs = (method: string) => (calls as unknown as { method: string; body: unknown; headers: Record<string, string> }[]).filter((c) => c.method === method)
  const patches = () => sentAs('PATCH')
  const lag = () => {
    lagging = current
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  renderApp(`/admin/settings/${name}`, client)
  /** The page loads the group again, as it does on focus or after another write. */
  const reload = () =>
    act(async () => {
      await client.invalidateQueries({ queryKey: ['settings', 'group', name] })
      // The query tells the page on a timer: without this, "nothing changed" would hold before it was told.
      await new Promise((r) => setTimeout(r, 10))
    })
  const lose = (how: 'stored' | 'dropped') => {
    losing = how
  }
  return { change, lose, patches, sentAs, lag, reload, user: userEvent.setup() }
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
    expect(note).toHaveTextContent('Scopes. profile was removed. With your changes: openid, email, groups.')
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
    expect(await screen.findByText(/written again or cleared elsewhere. Saving now replaces that/)).toBeInTheDocument()
    expect(patches()[0]).toMatchObject({ headers: { 'If-Match': '"1"' } })
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(patches()).toHaveLength(2))
    expect(patches()[1]).toMatchObject({ headers: { 'If-Match': '"2"' } })
  })
})

const secretSet = { enabled: false, url: '', api_key_set: true, api_key_set_at: '2026-11-20T10:00:00Z', api_key_source: 'api', api_key_state: 'ok', country: '', timeout: '5s', sources: { api_key: 'api' } }
const crumb = () => within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Settings' })
const leaveQuestion = () => screen.queryByRole('alertdialog', { name: 'Leave without saving?' })
const interval = () => screen.getByLabelText('Check for alerts every')
const days = () => screen.getByLabelText('Warn about a consent ending within (days)')
const keep = () => screen.queryByRole('button', { name: 'Keep the newer value for Check for alerts every' })
const mine = () => screen.queryByRole('button', { name: 'Use mine for Check for alerts every' })

/** The person sets the interval to 2h, somebody else to 6h, and the save is refused: only the offer of 2h is left. */
async function offeredInterval() {
  const s = server('alerts', alerts)
  await s.user.clear(await screen.findByLabelText('Check for alerts every'))
  await s.user.type(interval(), '2h')
  s.change({ interval: '6h' })
  await s.user.click(save())
  await elsewhere()
  return s
}

describe('a value of the person’s own that waits after a refused save', () => {
  it('keeps the page on its version while it waits', async () => {
    const { change, reload } = await offeredInterval()
    change({ interval: '12h' })
    await reload()
    expect(interval()).toHaveValue('6h')
    expect(mine()).toBeInTheDocument()
  })

  it('is asked about before leaving', async () => {
    const { user } = await offeredInterval()
    await user.click(crumb())
    expect(await screen.findByRole('alertdialog', { name: 'Leave without saving?' })).toBeInTheDocument()
  })

  it('can be given up for the newer value: the page follows reloads again and leaving asks nothing', async () => {
    const { change, patches, reload, user } = await offeredInterval()
    await user.click(keep()!)
    expect(interval()).toHaveValue('6h')
    expect(interval()).toHaveFocus()
    expect(mine()).not.toBeInTheDocument()
    expect(keep()).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Changed elsewhere' })).toHaveTextContent('Check for alerts every. Now 6h (was 1h).')
    expect(screen.getByRole('alert')).toHaveTextContent('see what changed below')

    change({ interval: '12h' })
    await reload()
    await waitFor(() => expect(interval()).toHaveValue('12h'))
    // The list went with the reload, and so does the message that pointed at it, also once something else is edited.
    expect(screen.queryByRole('region', { name: 'Changed elsewhere' })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.type(days(), '0')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const bar = screen.getByRole('region', { name: 'Unsaved changes' })
    expect(bar).toHaveTextContent('1 unsaved change')
    expect(bar).not.toHaveTextContent('Not saved')
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await user.click(crumb())
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    expect(patches()).toHaveLength(1)
  })

  it('given up, leaves other unsaved changes as they are', async () => {
    const { patches, user } = await offeredInterval()
    await user.type(days(), '0')
    await user.click(keep()!)
    expect(days()).toHaveValue('140')
    await user.click(crumb())
    expect(await screen.findByRole('alertdialog', { name: 'Leave without saving?' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Stay' }))
    await waitFor(() => expect(leaveQuestion()).not.toBeInTheDocument())
    await user.click(save())
    await waitFor(() => expect(patches()).toHaveLength(2))
    expect(patches()[1]!.body).toEqual({ consent_horizon_days: 140 })
  })

  it('is not replaced by "Keep the newer value" while the field holds a third value', async () => {
    const { user } = await offeredInterval()
    await user.clear(interval())
    await user.type(interval(), '3h')
    expect(keep()).not.toBeInTheDocument()
    expect(mine()).toBeInTheDocument()
  })
})

describe('what a refused save takes over', () => {
  it('waits for a reload that has caught up with the version the refusal names', async () => {
    const { change, lag, reload, user } = server('alerts', alerts)
    await user.clear(await screen.findByLabelText('Check for alerts every'))
    await user.type(interval(), '2h')
    change({ interval: '6h' })
    await reload()
    lag()
    change({ interval: '12h' })
    await user.click(save())
    expect(await screen.findByText(/The latest values have not loaded yet/)).toBeInTheDocument()
    expect(interval()).toHaveValue('2h')
    expect(screen.queryByRole('region', { name: 'Changed elsewhere' })).not.toBeInTheDocument()
  })

  it('points at no list when only the version had moved', async () => {
    const { change, reload, user } = server('alerts', alerts)
    await user.clear(await screen.findByLabelText('Check for alerts every'))
    await user.type(interval(), '2h')
    change({})
    await user.click(save())
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('review them and save again'))
    await user.clear(interval())
    await user.type(interval(), '1h')
    expect(screen.getByRole('alert')).toHaveTextContent('The latest values have been loaded.')
    expect(screen.getByRole('alert')).not.toHaveTextContent('see what changed below')
    // The next reload is followed, and the message goes.
    change({ interval: '6h' })
    await reload()
    await waitFor(() => expect(interval()).toHaveValue('6h'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('says in the secret sheet that the secret is not set once it was cleared elsewhere', async () => {
    const { change, user } = server('merchant_enrichment', secretSet)
    await user.click(await screen.findByRole('button', { name: 'Replace API key' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('New API key'), 'k-example')
    change({ api_key_set: false, api_key_set_at: null, api_key_source: undefined })
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByText(/written again or cleared elsewhere/)).toBeInTheDocument()
    expect(within(dialog).getByText('Current secret').nextElementSibling).toHaveTextContent('Not set')
    // Nothing is set, so there is no source to name.
    expect(within(dialog).queryByText('Source')).not.toBeInTheDocument()
  })

  it('lists a secret that was written elsewhere', async () => {
    const { change, user } = server('merchant_enrichment', secretSet)
    await user.type(await screen.findByLabelText('Country'), 'LT')
    change({ api_key_set_at: '2026-11-21T10:00:00Z' })
    await user.click(save())
    expect(await elsewhere()).toHaveTextContent('API key. It was written again or cleared elsewhere.')
  })

  it('lists an edit of a member that the configuration sets by now, though its value is the same', async () => {
    const { change, user } = server('alerts', alerts)
    await user.clear(await screen.findByLabelText('Check for alerts every'))
    await user.type(interval(), '2h')
    change({ pinned: ['interval'] })
    await user.click(save())
    expect(await elsewhere()).toHaveTextContent('Check for alerts every. You had: 2h. It can no longer be changed here, so that is not saved.')
  })

  it('says in the secret sheet that the secret itself was replaced', async () => {
    const { change, user } = server('merchant_enrichment', secretSet)
    await user.click(await screen.findByRole('button', { name: 'Replace API key' }))
    await user.type(within(await screen.findByRole('dialog')).getByLabelText('New API key'), 'k-example')
    change({ api_key_set_at: '2026-11-21T10:00:00Z' })
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await within(screen.getByRole('dialog')).findByText(/the API key was written again or cleared elsewhere. Saving now replaces that/)).toBeInTheDocument()
  })
})

describe('Clear and Reset with a reload while their question is open', () => {
  it.each([
    ['Clear', 'PATCH', 'Clear API key', 'Clear secret'],
    ['Reset', 'DELETE', 'Reset stored values', 'Reset stored values'],
  ])('%s names the version it was asked on, and the new one only after the refusal', async (_name, method, open, confirm) => {
    const { change, sentAs, reload, user } = server('merchant_enrichment', secretSet)
    await user.click(await screen.findByRole('button', { name: open }))
    const dialog = await screen.findByRole('alertdialog')
    change({ country: 'LV' })
    await reload()
    await user.click(within(dialog).getByRole('button', { name: confirm }))
    expect(await within(dialog).findByText(/changed elsewhere. The latest values have been loaded/)).toBeInTheDocument()
    expect(sentAs(method).map((c) => c.headers['If-Match'])).toEqual(['"1"'])
    await user.click(within(dialog).getByRole('button', { name: confirm }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(sentAs(method).map((c) => c.headers['If-Match'])).toEqual(['"1"', '"2"'])
  })
})

describe('a save after one whose answer was lost', () => {
  const interval = () => screen.getByRole('textbox', { name: 'Check for alerts every' })
  const noted = () => waitFor(() => expect(document.querySelector('[data-stored-note]')).not.toBeNull()).then(() => document.querySelector('[data-stored-note]')!)
  const retype = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
    await user.clear(interval())
    await user.type(interval(), text)
  }
  const lost = async (how: 'stored' | 'dropped', over = alerts) => {
    const s = server('alerts', over)
    await screen.findByRole('textbox', { name: 'Check for alerts every' })
    await retype(s.user, '3h')
    s.lose(how)
    await s.user.click(save())
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('It may be saved: check before you try again.'))
    return s
  }

  it('says that it was stored, also when the server writes the value in another way', async () => {
    const s = await lost('stored')
    s.change({ interval: '3h0m0s' })
    await s.user.click(save())
    expect(await noted()).toHaveTextContent('Your earlier save was stored. There is nothing left to save.')
    expect(document.querySelector('[data-stored-note]')).toHaveFocus()
    expect(screen.getByRole('main')).not.toHaveTextContent(/changed elsewhere|Not saved|Not confirmed/i)
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull()
    expect(interval()).toHaveValue('3h0m0s')
    // Nothing was sent again by itself.
    expect(s.patches()).toHaveLength(2)
  })

  it('keeps what was typed since, on the stored save', async () => {
    const s = await lost('stored')
    await retype(s.user, '4h')
    await s.user.click(save())
    expect(await noted()).toHaveTextContent('Your earlier save was stored. What you changed after it is not saved yet: save again.')
    expect(interval()).toHaveValue('4h')
    await s.user.click(save())
    await waitFor(() => expect(s.patches()).toHaveLength(3))
    expect(s.patches()[2]).toMatchObject({ body: { interval: '4h' } })
    expect(s.patches()[2]!.headers['If-Match']).toBe('"2"')
    await waitFor(() => expect(document.querySelector('[data-stored-note]')).toBeNull())
  })

  it('lists what somebody else changed besides', async () => {
    const s = await lost('stored')
    s.change({ consent_horizon_days: 30 })
    await s.user.click(save())
    expect(await noted()).toHaveTextContent('Your earlier save was stored. Something else was changed elsewhere: see below.')
    const list = await elsewhere()
    expect(list).toHaveTextContent('Now 30 (was 14).')
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)
  })

  it('refuses and lists another value, whether or not the lost save was stored', async () => {
    const s = await lost('dropped')
    s.change({ interval: '6h' })
    await s.user.click(save())
    expect(await elsewhere()).toHaveTextContent('Check for alerts every. Now 6h (was 1h). You had: 3h.')
    expect(document.querySelector('[data-stored-note]')).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('Not saved: these settings were changed elsewhere.')
  })

  it('does not take a value for its own that it typed but never sent', async () => {
    const s = await lost('dropped')
    await retype(s.user, '6h')
    s.change({ interval: '6h' })
    await s.user.click(save())
    expect(await elsewhere()).toHaveTextContent('Check for alerts every. Now 6h (was 1h).')
    expect(document.querySelector('[data-stored-note]')).toBeNull()
  })

  it('knows a removed value again', async () => {
    const s = server('alerts', { ...alerts, interval: '2h' })
    await screen.findByRole('textbox', { name: 'Check for alerts every' })
    await s.user.clear(interval())
    s.lose('dropped')
    await s.user.click(save())
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('It may be saved'))
    s.change({ interval: '1h', sources: { ...alerts.sources, interval: 'default' } })
    await s.user.click(save())
    expect(await noted()).toHaveTextContent('Your earlier save was stored.')
  })

  it.each([
    ['before', false],
    ['after', true],
  ])('saves a value put back to what it was, typed %s the page loaded the stored one', async (_when, reloaded) => {
    const s = await lost('stored')
    if (reloaded) await s.reload()
    await retype(s.user, '1h')
    await s.user.click(save())
    expect(await noted()).toHaveTextContent('Your earlier save was stored. What you changed after it is not saved yet: save again.')
    expect(interval()).toHaveValue('1h')
    await s.user.click(save())
    await waitFor(() => expect(s.patches()).toHaveLength(3))
    expect(s.patches()[2]).toMatchObject({ body: { interval: '1h' } })
    expect(s.patches()[2]!.headers['If-Match']).toBe('"2"')
  })

  it('keeps the bar with Save after two lost answers, the value put back', async () => {
    const s = await lost('stored')
    await retype(s.user, '1h')
    s.lose('dropped')
    await s.user.click(save())
    await waitFor(() => expect(s.patches()).toHaveLength(2))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('It may be saved'))
    await s.user.click(save())
    expect(await noted()).toHaveTextContent('Your earlier save was stored.')
    expect(interval()).toHaveValue('1h')
  })

  it('removes a value that a lost save may have stored where there was none', async () => {
    const s = server('alerts', alerts)
    const channels = await screen.findByLabelText('Also send new alerts to')
    await s.user.type(channels, 'pulse')
    s.lose('dropped')
    await s.user.click(save())
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('It may be saved'))
    await s.user.clear(channels)
    await s.user.click(save())
    await waitFor(() => expect(s.patches()).toHaveLength(2))
    expect(s.patches()[1]).toMatchObject({ body: { channels: null } })
  })

  it('does not take a removal for stored while the value is still stored here', async () => {
    const s = server('alerts', { ...alerts, interval: '2h' })
    await screen.findByRole('textbox', { name: 'Check for alerts every' })
    await s.user.clear(interval())
    s.lose('dropped')
    await s.user.click(save())
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('It may be saved'))
    s.change({ consent_horizon_days: 30 })
    await s.user.click(save())
    expect(await elsewhere()).toHaveTextContent('Now 30 (was 14).')
    expect(document.querySelector('[data-stored-note]')).toBeNull()
  })

  it('does not take a list with a repeated name for another one', async () => {
    const s = server('oidc', oidc)
    const scopes = await screen.findByLabelText('Scopes')
    await s.user.clear(scopes)
    await s.user.type(scopes, 'openid openid')
    s.lose('dropped')
    await s.user.click(save())
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('It may be saved'))
    s.change({ scopes: ['openid', 'email'] })
    await s.user.click(save())
    expect(await elsewhere()).toHaveTextContent('Scopes.')
    expect(document.querySelector('[data-stored-note]')).toBeNull()
  })

  it('claims nothing until the latest values are here', async () => {
    const s = server('alerts', alerts)
    await screen.findByRole('textbox', { name: 'Check for alerts every' })
    s.lag()
    await retype(s.user, '3h')
    s.lose('stored')
    await s.user.click(save())
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('It may be saved'))
    await s.user.click(save())
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Not confirmed: these settings changed since, perhaps by your earlier save.'))
    expect(screen.queryByText(/changed elsewhere/)).toBeNull()
  })
})
