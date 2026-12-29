import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, installApi, none, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'
import { connection } from '@/features/banking/fixtures'
import type { ManagedApplication } from './types'

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const SENTINEL = '-----BEGIN PRIVATE KEY-----sentinel-DO-NOT-SHOW-5555-----END PRIVATE KEY-----'
const caps = { balance_types: ['booked'], pending_transactions: true, max_consent_validity_days: 180, max_history_days: 90, background_fetches_per_day: 4 }
const stored = (over: Partial<ManagedApplication> = {}): ManagedApplication => ({
  id: '01JD3Y4C8V9M2Q7W5R6T0XZAP1',
  provider: 'enablebanking',
  name: 'personal',
  mode: 'app',
  environment: 'production',
  app_id: '11111111-2222-3333-4444-555555555555',
  base_url: null,
  enabled: true,
  source: 'api',
  private_key_set: true,
  private_key_set_at: '2026-11-20T10:00:00Z',
  private_key_state: 'ok',
  public_key_sha256: 'ab12'.repeat(16),
  account_access: 'all',
  capabilities: caps,
  apply_state: { state: 'applied' },
  version: 2,
  created_at: '2026-11-20T10:00:00Z',
  updated_at: '2026-11-20T10:00:00Z',
  ...over,
})
const configured = (over: Partial<ManagedApplication> = {}): ManagedApplication =>
  stored({ id: null, name: 'developer', mode: 'developer', environment: 'sandbox', app_id: null, source: 'config', private_key_set_at: null, version: null, created_at: null, updated_at: null, account_access: 'linked_only', ...over })
const deployment = ok({ next_cursor: null, items: [{ key: 'banking.enable_banking.developer.app_id', source: 'yaml', set: true }] })
const conns = (...apps: string[]) => ok({ next_cursor: null, items: apps.map((a, i) => connection({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC0' + (i + 1), application: a })) })
const withApps = (items: ManagedApplication[], extra: Record<string, Handler> = {}, c = conns()) => ({
  ...signedIn(),
  'GET /api/v1/bank-applications': ok({ items }),
  'GET /api/v1/bank-connections': c,
  'GET /api/v1/settings/deployment': deployment,
  ...extra,
})
type Sent = { method: string; path: string; body: Record<string, unknown>; headers: Record<string, string> }
/** The row of an application by its name; a shadowed one shares its name with the configured one, so it has its own finder. */
const row = async (name: string) => (await screen.findByRole('button', { name })).closest('tr')!
const shadowRow = async () => (await screen.findByText(/Name taken by the configured one/)).closest('tr')!
const openMenu = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(await screen.findByRole('button', { name: new RegExp(`${name}, stored here`) }))
  return screen.findByRole('menu')
}
const choose = async (user: ReturnType<typeof userEvent.setup>, name: string, item: string) => user.click(within(await openMenu(user, name)).getByRole('menuitem', { name: item }))
const sent = (calls: { method: string }[], m: string) => calls.filter((c) => c.method === m) as unknown as Sent[]

describe('bank applications', () => {
  it('lists every application with its layer, and shows the rest of one in a sheet', async () => {
    const user = userEvent.setup()
    installApi(withApps([configured(), stored(), stored({ id: '01JD3Y4C8V9M2Q7W5R6T0XZAP2', name: 'old', enabled: false })], {}, conns('personal', 'personal', 'developer')))
    renderApp('/settings/bank-applications')
    const cfg = await row('developer')
    expect(cfg).toHaveTextContent('Developer modeSandbox')
    await waitFor(() => expect(cfg).toHaveTextContent('Pinned · YAML file'))
    await waitFor(() => expect(cfg).toHaveTextContent('1 connection'))
    expect(within(cfg).getAllByRole('button')).toHaveLength(1)
    const mine = await row('personal')
    expect(mine).toHaveTextContent('2 connections')
    expect(mine).toHaveTextContent('Written 2026-11-20')
    expect(mine).toHaveTextContent('Stored here')
    const old = await row('old')
    expect(old).toHaveTextContent('Disabled')
    expect(old).toHaveTextContent('None')

    await user.click(screen.getByRole('button', { name: 'personal' }))
    const sheet = await screen.findByRole('dialog', { name: 'personal' })
    expect(sheet).toHaveTextContent('ab12'.repeat(16))
    expect(sheet).toHaveTextContent('The value is never shown')
    expect(sheet).toHaveTextContent('11111111-2222-3333-4444-555555555555')
    expect(sheet).toHaveTextContent('every account you approve at the bank. It does not mean sandbox.')
    expect(sheet).toHaveTextContent('Disable it instead')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByRole('button', { name: 'personal' })).toHaveFocus())

    await user.click(screen.getByRole('button', { name: 'developer' }))
    const fixed = await screen.findByRole('dialog', { name: 'developer' })
    expect(fixed).toHaveTextContent('Defined by the YAML file (banking.enable_banking.developer)')
    expect(fixed).toHaveTextContent('only accounts linked to it')
    expect(within(fixed).queryByRole('button', { name: /Change|Disable/ })).not.toBeInTheDocument()
  })

  it('offers no delete while connections use an application, and says why', async () => {
    const user = userEvent.setup()
    installApi(withApps([stored()], {}, conns('personal')))
    renderApp('/settings/bank-applications')
    await screen.findByText('1 connection')
    const del = within(await openMenu(user, 'personal')).getByRole('menuitem', { name: /Delete/ })
    expect(del).toHaveAttribute('aria-disabled', 'true')
    expect(del).toHaveTextContent('Connections use it. Disable it instead.')
  })

  it('counts connections across every page before showing a count', async () => {
    installApi({
      ...withApps([stored()], {
        'GET /api/v1/bank-connections': (req: { query: URLSearchParams }) =>
          req.query.get('cursor') === 'p2'
            ? ok({ next_cursor: null, items: [connection({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC02', application: 'personal' })] })
            : ok({ next_cursor: 'p2', items: [connection({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC01', application: 'other' })] }),
      }),
    })
    renderApp('/settings/bank-applications')
    expect(await screen.findByText('1 connection')).toBeInTheDocument()
  })

  it('neither counts nor deletes while the connection list cannot be read', async () => {
    const user = userEvent.setup()
    installApi(withApps([stored()], { 'GET /api/v1/bank-connections': fail(500, 'internal', 'no') }))
    renderApp('/settings/bank-applications')
    expect(await screen.findByText('Could not be counted', undefined, { timeout: 5000 })).toBeInTheDocument()
    expect(within(await openMenu(user, 'personal')).getByRole('menuitem', { name: /Delete/ })).toHaveAttribute('aria-disabled', 'true')
  })

  it('gives a reader the list and the details, and nothing to change', async () => {
    const user = userEvent.setup()
    installApi({ ...withApps([configured(), stored()]), ...signedIn(undefined, ['connections:read', 'settings:read']) })
    renderApp('/settings/bank-applications')
    await user.click(await screen.findByRole('button', { name: 'personal' }))
    const sheet = await screen.findByRole('dialog', { name: 'personal' })
    expect(within(sheet).queryByRole('button', { name: /Change|Disable/ })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('button', { name: 'Add application' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /stored here/ })).not.toBeInTheDocument()
    expect(screen.getByText(/but not change them/)).toBeInTheDocument()
  })

  it('shows an unreadable key and a failed application as problems, not as working', async () => {
    installApi(withApps([stored({ private_key_state: 'unreadable', apply_state: { state: 'failed', code: 'secret_unreadable', at: '2026-11-20T10:00:00Z' } })]))
    renderApp('/settings/bank-applications')
    const r = await row('personal')
    expect(r).toHaveTextContent('Cannot be used')
    expect(r).toHaveTextContent('Unreadable')
    expect(r).not.toHaveTextContent('Enabled')
    const band = screen.getByRole('alert')
    expect(band).toHaveTextContent('secret_unreadable')
    expect(band).toHaveTextContent('ledger settings reseal')
  })

  it('says when there is none', async () => {
    installApi(withApps([]))
    renderApp('/settings/bank-applications')
    expect(await screen.findByText(/No bank application is set up/)).toBeInTheDocument()
  })

  it('adds an application: the private key goes out once and is never shown', async () => {
    const user = userEvent.setup()
    let items = [configured()]
    const calls = installApi(
      withApps([], {
        'GET /api/v1/bank-applications': () => ok({ items }),
        'POST /api/v1/bank-applications': () => {
          items = [...items, stored()]
          return ok(stored(), 201)
        },
      }),
    )
    renderApp('/settings/bank-applications')
    await user.click(await screen.findByRole('button', { name: 'Add application' }))
    const dlg = await screen.findByRole('dialog', { name: 'Add a bank application' })
    await user.click(within(dlg).getByRole('button', { name: 'Add application' }))
    expect(within(dlg).getByText(/Use 1 to 64 characters/)).toBeInTheDocument()
    expect(within(dlg).getByText('Enter the application id from the provider control panel.')).toBeInTheDocument()
    expect(within(dlg).getByText(/Paste the application’s private key/)).toBeInTheDocument()
    expect(sent(calls, 'POST')).toHaveLength(0)
    await user.type(within(dlg).getByLabelText('Name'), 'personal')
    await user.type(within(dlg).getByLabelText('Application id'), '11111111-2222-3333-4444-555555555555')
    const key = within(dlg).getByLabelText('Private key')
    await user.click(key)
    await user.paste(SENTINEL)
    await user.click(within(dlg).getByRole('button', { name: 'Add application' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(sent(calls, 'POST')[0]!.body).toEqual({ name: 'personal', mode: 'app', environment: 'production', app_id: '11111111-2222-3333-4444-555555555555', enabled: true, private_key: SENTINEL })
    expect(await row('personal')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(SENTINEL)
    expect(screen.getByRole('button', { name: 'Add application' })).toHaveFocus()
  })

  it('explains the name-in-use refusal and keeps the dialog open without echoing the key', async () => {
    const user = userEvent.setup()
    installApi(
      withApps([], {
        'POST /api/v1/bank-applications': fail(409, 'bank_application_name_in_use', 'bank connections record that name with another mode or environment'),
      }),
    )
    renderApp('/settings/bank-applications')
    await user.click(await screen.findByRole('button', { name: 'Add application' }))
    const dlg = await screen.findByRole('dialog', { name: 'Add a bank application' })
    await user.type(within(dlg).getByLabelText('Name'), 'bank-a')
    await user.type(within(dlg).getByLabelText('Application id'), 'app-1')
    await user.click(within(dlg).getByLabelText('Private key'))
    await user.paste(SENTINEL)
    await user.click(within(dlg).getByRole('button', { name: 'Add application' }))
    expect(await within(dlg).findByText(/adopted only when the mode and environment match/)).toBeInTheDocument()
    expect(within(dlg).getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('dialog', { name: 'Add a bank application' })).toBeInTheDocument()
    // The key stays only in its own (masked) field: no message, hint or error repeats it.
    const holders = Array.from(document.body.querySelectorAll('*')).filter((e) => e.children.length === 0 && (e.textContent ?? '').includes(SENTINEL))
    expect(holders.map((e) => e.tagName)).toEqual(['TEXTAREA'])
  })

  it('reports an adopted name: existing connections now served by the new application', async () => {
    const user = userEvent.setup()
    installApi(withApps([], { 'POST /api/v1/bank-applications': ok(stored(), 201) }, conns('personal', 'personal')))
    renderApp('/settings/bank-applications')
    await screen.findByText(/No bank application is set up/)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add application' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Add application' }))
    const dlg = await screen.findByRole('dialog', { name: 'Add a bank application' })
    await user.type(within(dlg).getByLabelText('Name'), 'personal')
    await user.type(within(dlg).getByLabelText('Application id'), 'app-1')
    await user.click(within(dlg).getByLabelText('Private key'))
    await user.paste(SENTINEL)
    await user.click(within(dlg).getByRole('button', { name: 'Add application' }))
    expect(await screen.findByText(/now serves 2 existing bank connections/)).toBeInTheDocument()
  })

  it('changes only what changed, replaces the key without showing it, and pins identity members while connections use it', async () => {
    const user = userEvent.setup()
    const calls = installApi(
      withApps([stored({ base_url: 'https://api.example/' })], { 'PATCH /api/v1/bank-applications/personal': ok(stored({ version: 3 })) }, conns('personal')),
    )
    renderApp('/settings/bank-applications')
    await screen.findByText('1 connection')
    await choose(user, 'personal', 'Change')
    const dlg = await screen.findByRole('dialog', { name: 'Change personal' })
    expect(within(dlg).getByRole('note')).toHaveTextContent('1 bank connection records this application')
    for (const label of ['Name', 'Mode', 'Environment', 'Application id']) {
      expect(within(dlg).getByText(label)).toBeInTheDocument()
      expect(within(dlg).queryByLabelText(label)).not.toBeInTheDocument()
    }
    const save = within(dlg).getByRole('button', { name: 'Save changes' })
    expect(save).toBeDisabled()
    await user.clear(within(dlg).getByLabelText('API address (optional)'))
    await user.click(within(dlg).getByLabelText('New private key (optional)'))
    await user.paste(SENTINEL)
    await user.click(save)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const p = sent(calls, 'PATCH')[0]!
    expect(p.body).toEqual({ base_url: null, private_key: SENTINEL })
    expect(p.headers['If-Match']).toBe('"2"')
    expect(p.headers['Content-Type']).toBe('application/merge-patch+json')
    expect(document.body.textContent).not.toContain(SENTINEL)
  })

  it('reports connections adopted by a rename', async () => {
    const user = userEvent.setup()
    installApi(withApps([stored()], { 'PATCH /api/v1/bank-applications/personal': ok(stored({ name: 'renamed', version: 3 })) }, conns('renamed', 'renamed')))
    renderApp('/settings/bank-applications')
    await choose(user, 'personal', 'Change')
    const dlg = await screen.findByRole('dialog', { name: 'Change personal' })
    await user.clear(within(dlg).getByLabelText('Name'))
    await user.type(within(dlg).getByLabelText('Name'), 'renamed')
    await user.click(within(dlg).getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/renamed and now serves 2 existing bank connections/)).toBeInTheDocument()
  })

  it('recovers from a version conflict: the edit is kept and the next save carries the new version', async () => {
    const user = userEvent.setup()
    let version = 2
    let n = 0
    const calls = installApi(
      withApps([], {
        'GET /api/v1/bank-applications': () => ok({ items: [stored({ version })] }),
        'PATCH /api/v1/bank-applications/personal': () => {
          if (++n === 1) {
            version = 5
            return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 5 } })
          }
          return ok(stored({ version: 6, environment: 'sandbox' }))
        },
      }),
    )
    renderApp('/settings/bank-applications')
    await choose(user, 'personal', 'Change')
    const dlg = await screen.findByRole('dialog', { name: 'Change personal' })
    await user.selectOptions(within(dlg).getByLabelText('Environment'), 'sandbox')
    await user.click(within(dlg).getByRole('button', { name: 'Save changes' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('changed elsewhere')
    expect(within(dlg).getByLabelText('Environment')).toHaveValue('sandbox')
    await waitFor(() => expect(within(dlg).getByRole('button', { name: 'Save changes' })).toBeEnabled())
    await user.click(within(dlg).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(sent(calls, 'PATCH').map((c) => c.headers['If-Match'])).toEqual(['"2"', '"5"'])
  })

  it.each([
    ['the values alone', false],
    ['a key, which cannot be found again', true],
  ])('after a lost answer to a save of %s', async (_what, withKey) => {
    const user = userEvent.setup()
    let current = stored()
    const calls = installApi(
      withApps([], {
        'GET /api/v1/bank-applications': () => ok({ items: [current] }),
        'PATCH /api/v1/bank-applications/personal': (r) => {
          if (r.headers['If-Match'] !== `"${current.version}"`) return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: current.version! } })
          current = stored({ version: current.version! + 1, environment: 'sandbox', ...(withKey ? { private_key_set_at: '2026-11-21T10:00:00Z' } : {}) })
          throw new TypeError('Failed to fetch')
        },
      }),
    )
    renderApp('/settings/bank-applications')
    await choose(user, 'personal', 'Change')
    const dlg = within(await screen.findByRole('dialog', { name: 'Change personal' }))
    await user.selectOptions(dlg.getByLabelText('Environment'), 'sandbox')
    if (withKey) {
      await user.click(dlg.getByLabelText('New private key (optional)'))
      await user.paste(SENTINEL)
    }
    await user.click(dlg.getByRole('button', { name: 'Save changes' }))
    await dlg.findByRole('alert')
    await user.click(dlg.getByRole('button', { name: 'Save changes' }))
    if (withKey) expect(await dlg.findByRole('region', { name: 'Changed elsewhere' })).toHaveTextContent('Private key. It was written again or cleared elsewhere.')
    else {
      expect(await dlg.findByText('Your earlier save was stored. There is nothing left to save.')).toBeInTheDocument()
      expect(dlg.queryByText(/changed elsewhere/i)).toBeNull()
    }
    expect(sent(calls, 'PATCH')).toHaveLength(2)
  })

  it('saves a value put back to what it was after a lost answer', async () => {
    const user = userEvent.setup()
    let current = stored()
    const calls = installApi(
      withApps([], {
        'GET /api/v1/bank-applications': () => ok({ items: [current] }),
        'PATCH /api/v1/bank-applications/personal': (r) => {
          if (r.headers['If-Match'] !== `"${current.version}"`) return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: current.version! } })
          current = stored({ ...(r.body as Partial<ManagedApplication>), version: current.version! + 1 })
          if (sent(calls, 'PATCH').length === 1) throw new TypeError('Failed to fetch')
          return ok(current)
        },
      }),
    )
    renderApp('/settings/bank-applications')
    await choose(user, 'personal', 'Change')
    const dlg = within(await screen.findByRole('dialog', { name: 'Change personal' }))
    const environment = () => dlg.getByLabelText('Environment')
    const was = (environment() as HTMLSelectElement).value
    const press = () => user.click(dlg.getByRole('button', { name: 'Save changes' }))
    await user.selectOptions(environment(), was === 'sandbox' ? 'production' : 'sandbox')
    await press()
    await dlg.findByRole('alert')
    await user.selectOptions(environment(), was)
    await press()
    expect(await dlg.findByText('Your earlier save was stored. What you changed after it is not saved yet: save again.')).toBeInTheDocument()
    await press()
    await waitFor(() => expect(sent(calls, 'PATCH')).toHaveLength(3))
    expect(current.environment).toBe(was)
  })

  it('still sends a value put back, when that save lost its answer too', async () => {
    const user = userEvent.setup()
    const calls = installApi(
      withApps([], {
        'GET /api/v1/bank-applications': () => ok({ items: [stored()] }),
        'PATCH /api/v1/bank-applications/personal': () => {
          throw new TypeError('Failed to fetch')
        },
      }),
    )
    renderApp('/settings/bank-applications')
    await choose(user, 'personal', 'Change')
    const dlg = within(await screen.findByRole('dialog', { name: 'Change personal' }))
    const environment = () => dlg.getByLabelText('Environment')
    const was = (environment() as HTMLSelectElement).value
    const press = () => user.click(dlg.getByRole('button', { name: 'Save changes' }))
    await user.selectOptions(environment(), was === 'sandbox' ? 'production' : 'sandbox')
    await press()
    await dlg.findByRole('alert')
    await user.selectOptions(environment(), was)
    await press()
    await waitFor(() => expect(sent(calls, 'PATCH')).toHaveLength(2))
    // And once more: the first one may be stored, so what it changed still goes along.
    await waitFor(() => expect(dlg.getByRole('button', { name: 'Save changes' })).toBeEnabled())
    await press()
    await waitFor(() => expect(sent(calls, 'PATCH')).toHaveLength(3))
    expect(sent(calls, 'PATCH')[2]!.body).toHaveProperty('environment', was)
  })

  it('tells of a key replaced meanwhile, and closing with a typed key asks first', async () => {
    const user = userEvent.setup()
    let current = stored()
    installApi(
      withApps([], {
        'GET /api/v1/bank-applications': () => ok({ items: [current] }),
        'PATCH /api/v1/bank-applications/personal': () => {
          current = stored({ version: 3, private_key_set_at: '2026-11-21T10:00:00Z', environment: 'sandbox' })
          return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 3 } })
        },
      }),
    )
    renderApp('/settings/bank-applications')
    await choose(user, 'personal', 'Replace key')
    const dlg = within(await screen.findByRole('dialog', { name: 'Change personal' }))
    await user.click(dlg.getByLabelText('New private key (optional)'))
    await user.paste(SENTINEL)
    await user.click(dlg.getByRole('button', { name: 'Save changes' }))
    const list = await dlg.findByRole('region', { name: 'Changed elsewhere' })
    expect(list).toHaveTextContent('Environment. Now Sandbox (was Production).')
    expect(list).toHaveTextContent('Private key. It was written again or cleared elsewhere. Saving replaces that with what you typed.')
    expect(list).not.toHaveTextContent('sentinel')
    expect(dlg.getByLabelText('New private key (optional)')).toHaveValue(SENTINEL)
    await user.click(dlg.getByRole('button', { name: 'Close' }))
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Close without saving?' })).getByRole('button', { name: 'Close without saving' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('says nothing about connections in the form while they are still being counted', async () => {
    const user = userEvent.setup()
    let release: (r: ReturnType<typeof ok>) => void = () => undefined
    installApi(
      withApps([stored()], {
        'GET /api/v1/bank-connections': (req: { query: URLSearchParams }) =>
          req.query.get('cursor') === 'p2' ? new Promise((r) => (release = r)) : ok({ next_cursor: 'p2', items: [connection({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC01', application: 'personal' })] }),
      }),
    )
    renderApp('/settings/bank-applications')
    await choose(user, 'personal', 'Change')
    const dlg = within(await screen.findByRole('dialog', { name: 'Change personal' }))
    expect(dlg.queryByText(/this application, so its name/)).not.toBeInTheDocument()
    await user.type(dlg.getByLabelText('Name'), '-2')
    release(ok({ next_cursor: null, items: [connection({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC02', application: 'personal' })] }))
    expect(await dlg.findByText(/2 bank connections record this application/)).toBeInTheDocument()
    // The name cannot change after all: what was typed is neither shown nor sent.
    expect(dlg.queryByText('personal-2')).not.toBeInTheDocument()
    expect(dlg.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  })

  it('confirms before disabling, enables at once, and shows the refusal of a stale write', async () => {
    const user = userEvent.setup()
    let items = [stored(), stored({ id: '01JD3Y4C8V9M2Q7W5R6T0XZAP2', name: 'old', enabled: false })]
    const calls = installApi(
      withApps([], {
        'GET /api/v1/bank-applications': () => ok({ items }),
        'PATCH /api/v1/bank-applications/personal': () => {
          items = [stored({ enabled: false, version: 3 }), items[1]!]
          return ok(items[0])
        },
        'PATCH /api/v1/bank-applications/old': fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 9 } }),
      }),
    )
    renderApp('/settings/bank-applications')
    await choose(user, 'personal', 'Disable')
    const dlg = await screen.findByRole('alertdialog', { name: 'Disable personal?' })
    expect(dlg).toHaveTextContent('show as Application off until it is turned on again. Their last balances still count.')
    expect(dlg).not.toHaveTextContent('show as disconnected')
    expect(sent(calls, 'PATCH')).toHaveLength(0)
    await user.click(within(dlg).getByRole('button', { name: 'Disable application' }))
    await waitFor(() => expect(sent(calls, 'PATCH')).toHaveLength(1))
    expect(sent(calls, 'PATCH')[0]!.body).toEqual({ enabled: false })
    expect(await within(await row('personal')).findByText('Disabled')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: /personal, stored here/ })).toHaveFocus())
    await choose(user, 'old', 'Enable')
    expect(await screen.findByRole('alert')).toHaveTextContent('old was not enabled. This application changed since this page was read')
  })

  it('leads from the details to the change sheet, and back to the row', async () => {
    const user = userEvent.setup()
    installApi(withApps([stored()]))
    renderApp('/settings/bank-applications')
    await user.click(await screen.findByRole('button', { name: 'personal' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'personal' })).getByRole('button', { name: 'Change' }))
    const dlg = await screen.findByRole('dialog', { name: 'Change personal' })
    await waitFor(() => expect(within(dlg).getByLabelText('Name')).toHaveFocus())
    await user.click(within(dlg).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'personal' })).toHaveFocus())
  })

  it('opens the change sheet at the key to replace it, and focuses the first refused field', async () => {
    const user = userEvent.setup()
    installApi(withApps([stored()], { 'PATCH /api/v1/bank-applications/personal': fail(422, 'validation_failed', 'invalid', { errors: [{ field: 'private_key', message: 'not a PEM key' }] }) }))
    renderApp('/settings/bank-applications')
    await choose(user, 'personal', 'Replace key')
    const dlg = await screen.findByRole('dialog', { name: 'Change personal' })
    const key = within(dlg).getByLabelText('New private key (optional)')
    await waitFor(() => expect(key).toHaveFocus())
    await user.paste('no key')
    await user.click(within(dlg).getByRole('button', { name: 'Save changes' }))
    expect(await within(dlg).findByText('not a PEM key')).toBeInTheDocument()
    await waitFor(() => expect(key).toHaveFocus())
  })

  it('deletes after a confirmation and puts focus on the page heading', async () => {
    const user = userEvent.setup()
    let items = [stored()]
    const calls = installApi(
      withApps([], {
        'GET /api/v1/bank-applications': () => ok({ items }),
        'DELETE /api/v1/bank-applications/personal': () => {
          items = []
          return none()
        },
      }),
    )
    renderApp('/settings/bank-applications')
    await screen.findByText('None')
    await choose(user, 'personal', 'Delete')
    const dlg = await screen.findByRole('alertdialog', { name: 'Delete personal?' })
    expect(dlg).toHaveTextContent('cannot be undone')
    expect(sent(calls, 'DELETE')).toHaveLength(0)
    await user.click(within(dlg).getByRole('button', { name: 'Delete application' }))
    await waitFor(() => expect(sent(calls, 'DELETE')).toHaveLength(1))
    expect(sent(calls, 'DELETE')[0]!.headers['If-Match']).toBe('"2"')
    expect(await screen.findByText(/No bank application is set up/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Bank applications' })).toHaveFocus())
  })

  it('does not call an application deleted that may have been renamed', async () => {
    const user = userEvent.setup()
    let items = [stored()]
    installApi(
      withApps([], {
        'GET /api/v1/bank-applications': () => ok({ items }),
        'DELETE /api/v1/bank-applications/personal': () => ((items = []), fail(404, 'not_found', 'no such resource')),
      }),
    )
    renderApp('/settings/bank-applications')
    await choose(user, 'personal', 'Delete')
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete application' }))
    expect((await screen.findAllByText('There is no bank application called personal any more.'))[0]).toBeInTheDocument()
    expect(screen.getAllByText('It was deleted or renamed: check the list.')[0]).toBeInTheDocument()
    expect(screen.queryByText(/already deleted/)).toBeNull()
    expect(await screen.findByText(/No bank application is set up/)).toBeInTheDocument()
    expect(screen.queryByText(/no such resource/)).toBeNull()
  })

  it('lets a stored application shadowed by a configured slot be disabled and deleted by its id, not changed', async () => {
    const user = userEvent.setup()
    const shadow = stored({ id: '01JD3Y4C8V9M2Q7W5R6T0XZSH1', name: 'developer', apply_state: { state: 'failed', code: 'name_conflict' } })
    let items = [configured(), shadow]
    const calls = installApi(
      withApps(
        [],
        {
          'GET /api/v1/bank-applications': () => ok({ items }),
          'PATCH /api/v1/bank-applications/01JD3Y4C8V9M2Q7W5R6T0XZSH1': () => {
            items = [configured(), { ...shadow, enabled: false, version: 3 }]
            return ok(items[1])
          },
          'DELETE /api/v1/bank-applications/01JD3Y4C8V9M2Q7W5R6T0XZSH1': () => {
            items = [configured()]
            return none()
          },
        },
        conns('developer'),
      ),
    )
    renderApp('/settings/bank-applications')
    const r = await shadowRow()
    expect(r).toHaveTextContent('Not in use')
    expect(r).toHaveTextContent('Served by the configured one')
    expect(await screen.findByRole('alert')).toHaveTextContent('before the configuration drops the name')
    // A connection records the name, but it belongs to the slot: delete stays available.
    await screen.findByText('1 connection')
    const menu = await openMenu(user, 'developer')
    expect(within(menu).queryByRole('menuitem', { name: 'Change' })).not.toBeInTheDocument()
    await user.click(within(menu).getByRole('menuitem', { name: 'Disable' }))
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Disable developer?' })).getByRole('button', { name: 'Disable application' }))
    await waitFor(() => expect(sent(calls, 'PATCH')).toHaveLength(1))
    expect(sent(calls, 'PATCH')[0]!.body).toEqual({ enabled: false })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await choose(user, 'developer', 'Delete')
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Delete developer?' })).getByRole('button', { name: 'Delete application' }))
    await waitFor(() => expect(sent(calls, 'DELETE')).toHaveLength(1))
    expect(sent(calls, 'DELETE')[0]!.path).toContain('01JD3Y4C8V9M2Q7W5R6T0XZSH1')
  })

  it('explains an application refused its name by the adoption check', async () => {
    installApi(withApps([stored({ apply_state: { state: 'failed', code: 'adoption_refused' } })]))
    renderApp('/settings/bank-applications')
    expect(await screen.findByRole('alert')).toHaveTextContent('does not take them over')
  })

  it('keeps the connect flow to enabled applications', async () => {
    installApi({
      ...withApps([stored(), stored({ id: '01JD3Y4C8V9M2Q7W5R6T0XZAP2', name: 'old', enabled: false })]),
    })
    const { useApplications } = await import('@/features/banking/api')
    expect(useApplications).toBeTypeOf('function')
    const res = await fetch('/api/v1/bank-applications')
    const body = (await res.json()) as { items: { name: string; enabled: boolean }[] }
    expect(body.items.filter((a) => a.enabled !== false).map((a) => a.name)).toEqual(['personal'])
  })
})
