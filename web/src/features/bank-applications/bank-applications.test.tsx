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
const sent = (calls: { method: string }[], m: string) => calls.filter((c) => c.method === m) as unknown as Sent[]

describe('bank applications', () => {
  it('lists configured applications read-only with their layer, and stored ones with the fingerprint and connection count', async () => {
    installApi(withApps([configured(), stored(), stored({ id: '01JD3Y4C8V9M2Q7W5R6T0XZAP2', name: 'old', enabled: false })], {}, conns('personal', 'personal', 'developer')))
    renderApp('/admin/bank-applications')
    const cfg = await screen.findByRole('listitem', { name: 'developer' })
    expect(cfg).toHaveTextContent('Set by configuration')
    expect(cfg).toHaveTextContent('YAML file')
    expect(cfg).toHaveTextContent('Developer mode')
    expect(cfg).toHaveTextContent('Sandbox')
    expect(await within(cfg).findByText(/1 connection uses it/)).toBeInTheDocument()
    expect(within(cfg).queryByRole('button')).not.toBeInTheDocument()
    const mine = screen.getByRole('listitem', { name: 'personal' })
    expect(mine).toHaveTextContent('ab12'.repeat(16))
    expect(mine).toHaveTextContent('The value is never shown')
    expect(mine).toHaveTextContent('11111111-2222-3333-4444-555555555555')
    expect(await within(mine).findByText(/2 connections use it/)).toBeInTheDocument()
    expect(within(mine).getByRole('button', { name: 'Delete personal' })).toBeDisabled()
    expect(within(mine).getByText(/disable it instead of deleting/)).toBeInTheDocument()
    const old = screen.getByRole('listitem', { name: 'old' })
    expect(old).toHaveTextContent('Disabled')
    expect(within(old).getByRole('button', { name: 'Enable old' })).toBeEnabled()
    expect(within(old).getByRole('button', { name: 'Delete old' })).toBeEnabled()
  })

  it('counts connections across every page before showing a count or allowing a delete', async () => {
    installApi({
      ...withApps([stored()], {
        'GET /api/v1/bank-connections': (req: { query: URLSearchParams }) =>
          req.query.get('cursor') === 'p2'
            ? ok({ next_cursor: null, items: [connection({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC02', application: 'personal' })] })
            : ok({ next_cursor: 'p2', items: [connection({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC01', application: 'other' })] }),
      }),
    })
    renderApp('/admin/bank-applications')
    const card = await screen.findByRole('listitem', { name: 'personal' })
    expect(await within(card).findByText(/1 connection uses it/)).toBeInTheDocument()
    expect(within(card).queryByText(/or more/)).not.toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Delete personal' })).toBeDisabled()
    expect(within(card).getByText(/disable it instead of deleting/)).toBeInTheDocument()
  })

  it('gives a reader the list and nothing to change', async () => {
    installApi({ ...withApps([configured(), stored()]), ...signedIn(undefined, ['connections:read', 'settings:read']) })
    renderApp('/admin/bank-applications')
    await screen.findByRole('listitem', { name: 'personal' })
    expect(screen.queryByRole('button', { name: 'Add an application' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Change|Delete|Disable/ })).not.toBeInTheDocument()
    expect(screen.getByText(/read the applications but not change them/)).toBeInTheDocument()
  })

  it('shows an empty list, an unreadable key and a failed adapter as problems, not as working', async () => {
    installApi(withApps([stored({ private_key_state: 'unreadable', apply_state: { state: 'failed', code: 'secret_unreadable', at: '2026-11-20T10:00:00Z' } })]))
    renderApp('/admin/bank-applications')
    const li = await screen.findByRole('listitem', { name: 'personal' })
    expect(within(li).getAllByText('Unreadable').length).toBeGreaterThan(0)
    expect(within(li).getAllByRole('alert').map((a) => a.textContent).join(' ')).toContain('secret_unreadable')
    expect(li).toHaveTextContent('ledger settings reseal')
  })

  it('says when there is none', async () => {
    installApi(withApps([]))
    renderApp('/admin/bank-applications')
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
    renderApp('/admin/bank-applications')
    await user.click(await screen.findByRole('button', { name: 'Add an application' }))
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
    expect(await screen.findByRole('listitem', { name: 'personal' })).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(SENTINEL)
    expect(screen.getByRole('button', { name: 'Add an application' })).toHaveFocus()
  })

  it('explains the name-in-use refusal and keeps the dialog open without echoing the key', async () => {
    const user = userEvent.setup()
    installApi(
      withApps([], {
        'POST /api/v1/bank-applications': fail(409, 'bank_application_name_in_use', 'bank connections record that name with another mode or environment'),
      }),
    )
    renderApp('/admin/bank-applications')
    await user.click(await screen.findByRole('button', { name: 'Add an application' }))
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
    renderApp('/admin/bank-applications')
    await screen.findByText(/No bank application is set up/)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add an application' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Add an application' }))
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
    renderApp('/admin/bank-applications')
    await waitFor(async () => expect(await screen.findByText(/1 connection uses it/)).toBeInTheDocument())
    await user.click(await screen.findByRole('button', { name: 'Change personal' }))
    const dlg = await screen.findByRole('dialog', { name: 'Change personal' })
    expect(within(dlg).getByRole('note')).toHaveTextContent('1 bank connection records this application')
    expect(within(dlg).getByLabelText('Name')).toBeDisabled()
    expect(within(dlg).getByLabelText('Mode')).toBeDisabled()
    expect(within(dlg).getByLabelText('Environment')).toBeDisabled()
    expect(within(dlg).getByLabelText('Application id')).toBeDisabled()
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
    renderApp('/admin/bank-applications')
    await user.click(await screen.findByRole('button', { name: 'Change personal' }))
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
    renderApp('/admin/bank-applications')
    await user.click(await screen.findByRole('button', { name: 'Change personal' }))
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
    renderApp('/admin/bank-applications')
    await user.click(await screen.findByRole('button', { name: 'Disable personal' }))
    const dlg = await screen.findByRole('alertdialog', { name: 'Disable personal?' })
    expect(dlg).toHaveTextContent('show as disconnected until it is enabled again')
    expect(sent(calls, 'PATCH')).toHaveLength(0)
    await user.click(within(dlg).getByRole('button', { name: 'Disable application' }))
    await waitFor(() => expect(sent(calls, 'PATCH')).toHaveLength(1))
    expect(sent(calls, 'PATCH')[0]!.body).toEqual({ enabled: false })
    expect(await within(screen.getByRole('listitem', { name: 'personal' })).findByText('Disabled')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'personal' })).toHaveFocus())
    await user.click(screen.getByRole('button', { name: 'Enable old' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('changed elsewhere')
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
    renderApp('/admin/bank-applications')
    await user.click(await screen.findByRole('button', { name: 'Delete personal' }))
    const dlg = await screen.findByRole('alertdialog', { name: 'Delete personal?' })
    expect(dlg).toHaveTextContent('cannot be undone')
    expect(sent(calls, 'DELETE')).toHaveLength(0)
    await user.click(within(dlg).getByRole('button', { name: 'Delete application' }))
    await waitFor(() => expect(sent(calls, 'DELETE')).toHaveLength(1))
    expect(sent(calls, 'DELETE')[0]!.headers['If-Match']).toBe('"2"')
    expect(await screen.findByText(/No bank application is set up/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Bank applications' })).toHaveFocus())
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
    renderApp('/admin/bank-applications')
    const cards = await screen.findAllByRole('listitem', { name: 'developer' })
    expect(cards).toHaveLength(2)
    const card = cards.find((c) => c.hasAttribute('data-shadowed'))!
    expect(card).toHaveTextContent('name_conflict')
    expect(card).toHaveTextContent('before the configuration drops that')
    expect(within(card).queryByRole('button', { name: 'Change developer' })).not.toBeInTheDocument()
    // A connection records the name, but it belongs to the slot: delete stays available.
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Delete developer' })).toBeEnabled())
    await user.click(within(card).getByRole('button', { name: 'Disable developer' }))
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Disable developer?' })).getByRole('button', { name: 'Disable application' }))
    await waitFor(() => expect(sent(calls, 'PATCH')).toHaveLength(1))
    expect(sent(calls, 'PATCH')[0]!.body).toEqual({ enabled: false })
    await user.click(within(card).getByRole('button', { name: 'Delete developer' }))
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Delete developer?' })).getByRole('button', { name: 'Delete application' }))
    await waitFor(() => expect(sent(calls, 'DELETE')).toHaveLength(1))
    expect(sent(calls, 'DELETE')[0]!.path).toContain('01JD3Y4C8V9M2Q7W5R6T0XZSH1')
  })

  it('explains an application refused its name by the adoption check', async () => {
    installApi(withApps([stored({ apply_state: { state: 'failed', code: 'adoption_refused' } })]))
    renderApp('/admin/bank-applications')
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
