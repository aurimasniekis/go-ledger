import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findRail, ALL_GRANTS, fail, installApi, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { consent, provider, task } from './fixtures'
import { makeQueryClient } from '@/lib/query'
import { consentStatement, CONSENT_TERMS, termsLabel } from './consents'

afterEach(() => vi.unstubAllGlobals())

const GRANTS = [...ALL_GRANTS, 'integrations:read', 'integrations:write']

/** Every provider and task answers with a default object unless overridden. */
function routes(over: Record<string, Handler> = {}, grants = GRANTS): Record<string, Handler> {
  const r: Record<string, Handler> = { ...signedIn(undefined, grants), 'GET /api/v1/decision-consents': ok({ items: [], next_cursor: null }) }
  for (const p of ['openrouter', 'openai', 'anthropic', 'typesafe']) r['GET /api/v1/decision-providers/' + p] = ok(provider())
  for (const t of ['categorisation', 'label_suggestion', 'alerts', 'payment_matching']) r['GET /api/v1/decision-tasks/' + t] = ok(task())
  return { ...r, ...over }
}
const row = async (name: string) => within(await screen.findByRole('row', { name: new RegExp('^' + name) }))
const at = (tab: 'tasks' | 'consents') => renderApp('/settings/decisions?tab=' + tab)
const editTask = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(await screen.findByRole('button', { name: 'Edit ' + name }))
  return within(await screen.findByRole('dialog', { name: 'Edit ' + name }))
}
const openaiKey = (over = {}) => provider({ api_key_set: true, api_key_source: 'api', api_key_set_at: '2026-11-20T09:00:00Z', sources: { api_key: 'api' }, ...over })
const phone = () => vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))

describe('decision settings page', () => {
  it('says that it is read-only, offers no write control, and opens every value as text', async () => {
    const reader = ['integrations:read']
    installApi(routes({ 'GET /api/v1/decision-tasks/categorisation': ok(task({ provider: 'openai', model: 'm-1', capability: 'decide', sources: { provider: 'yaml', timeout: 'api' }, pinned: ['provider'] })) }, reader))
    renderApp('/settings/decisions')
    const user = userEvent.setup()
    expect(await screen.findByText('You can read these settings but not change them.')).toBeInTheDocument()
    expect(screen.getByText('integrations:write')).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Actions' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^(Edit|Add key|Actions)/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Consents' }))
    expect(await screen.findByTestId('consents-empty')).toHaveTextContent('nothing is sent to any provider')
    expect(screen.queryByRole('button', { name: /Record a consent/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Tasks' }))
    await user.click(await screen.findByRole('button', { name: 'Categorisation' }))
    const sheet = await screen.findByRole('dialog', { name: 'Categorisation' })
    expect(within(sheet).queryByRole('textbox')).toBeNull()
    expect(within(sheet).queryByRole('button', { name: 'Save changes' })).toBeNull()
    expect(sheet.querySelector('[data-member="provider"]')).toHaveTextContent('OpenAIPinned · YAML file')
    expect(sheet.querySelector('[data-origin="timeout"]')).toHaveTextContent('Stored here')
    expect(sheet).toHaveTextContent('Capability: decide')
  })

  it('refuses a person without the integrations grant', async () => {
    installApi(routes({}, ['commitments:read']))
    renderApp('/settings/decisions')
    expect(await screen.findByText(/You are not permitted to see this page/)).toBeInTheDocument()
  })

  it('takes the segment from the address, and an unknown one is the first', async () => {
    installApi(routes())
    renderApp('/settings/decisions?tab=nonsense')
    const user = userEvent.setup()
    expect(await screen.findByRole('table', { name: 'Decision providers' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tasks' }))
    expect(await screen.findByRole('table', { name: 'Decision tasks' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tasks' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('shows the key status and origin without ever showing a key, and a failed apply once', async () => {
    const failed = { apply_state: { state: 'failed' as const, code: 'secret_unreadable', at: '2026-11-21T08:00:00Z' } }
    installApi(
      routes({
        'GET /api/v1/decision-providers/openrouter': ok(provider({ allowed_upstreams: ['mistral'], ...failed })),
        'GET /api/v1/decision-providers/openai': ok(openaiKey({ api_key_source: 'environment', api_key_set_at: null, pinned: ['api_key'], sources: { api_key: 'environment' }, ...failed })),
        'GET /api/v1/decision-providers/anthropic': ok(openaiKey({ api_key_state: 'unreadable', ...failed })),
      }),
    )
    renderApp('/settings/decisions')
    const openai = await row('OpenAI')
    expect(openai.getByText('Key set')).toBeInTheDocument()
    expect(openai.getByText('Set outside Ledger')).toBeInTheDocument()
    expect(openai.getByText('Pinned · Environment')).toBeInTheDocument()
    const anthropic = await row('Anthropic')
    expect(anthropic.getByText('Key unreadable')).toBeInTheDocument()
    expect(anthropic.getByText('Written 2026-11-20 09:00 UTC')).toBeInTheDocument()
    expect((await row('TypeSafe')).getByText('No task can use it')).toBeInTheDocument()
    expect((await row('OpenRouter')).getByText('Forwards only to mistral')).toBeInTheDocument()
    const bands = screen.getAllByRole('alert')
    expect(bands).toHaveLength(1)
    expect(bands[0]).toHaveTextContent('the last change is stored but not applied (secret_unreadable)')
    expect(bands[0]).toHaveTextContent('No decision task runs until this is fixed. Write the Anthropic key again, or run ledger settings reseal on the host.')
    expect(bands[0]).toHaveTextContent('Checked 2026-11-21 08:00 UTC')
  })

  it('says that a stored key cannot be opened even when the last change was applied', async () => {
    installApi(routes({ 'GET /api/v1/decision-providers/anthropic': ok(openaiKey({ api_key_state: 'unreadable' })) }))
    renderApp('/settings/decisions')
    expect(await screen.findByRole('alert')).toHaveTextContent('Anthropic: the stored key can’t be opened')
  })

  it('names the tasks that chose a provider, fallbacks included, and does not guess when a task is missing', async () => {
    installApi(
      routes({
        'GET /api/v1/decision-tasks/categorisation': ok(task({ provider: 'openrouter', model: 'm', fallback: ['anthropic:c-1'] })),
        'GET /api/v1/decision-tasks/alerts': ok(task({ provider: 'openrouter', model: 'm' })),
      }),
    )
    const view = renderApp('/settings/decisions')
    expect(await (await row('OpenRouter')).findByText('Categorisation, Alert wording')).toBeInTheDocument()
    expect((await row('Anthropic')).getByText('Categorisation')).toBeInTheDocument()
    expect((await row('OpenAI')).getByText('No task')).toBeInTheDocument()
    view.unmount()
    installApi(routes({ 'GET /api/v1/decision-tasks/alerts': fail(400, 'broken', 'no') }))
    renderApp('/settings/decisions')
    expect(await (await row('OpenAI')).findByText(/Not known/)).toBeInTheDocument()
  })

  it('keeps the other providers usable when one cannot be read', async () => {
    installApi(routes({ 'GET /api/v1/decision-providers/openai': fail(400, 'broken', 'no such thing') }))
    renderApp('/settings/decisions')
    expect(await screen.findByText('Could not load OpenAI settings')).toBeInTheDocument()
    expect(screen.getByText(/no such thing/)).toBeInTheDocument()
    expect((await row('Anthropic')).getByRole('button', { name: 'Add key for Anthropic' })).toBeEnabled()
    expect(screen.queryByRole('row', { name: /^OpenAI/ })).toBeNull()
  })

  it('writes a key once, sends the version, and forgets it when the sheet closes', async () => {
    let version = 1
    const calls = installApi(
      routes({
        'GET /api/v1/decision-providers/openai': () => ok(version > 1 ? openaiKey({ version }) : provider({ version })),
        'PATCH /api/v1/decision-providers/openai': () => {
          version = 2
          return ok(openaiKey({ version: 2 }))
        },
      }),
    )
    renderApp('/settings/decisions')
    const user = userEvent.setup()
    await user.click((await row('OpenAI')).getByRole('button', { name: 'Add key for OpenAI' }))
    const sheet = within(await screen.findByRole('dialog', { name: 'Add a key for OpenAI' }))
    const field = sheet.getByLabelText('API key')
    expect(field).toHaveAttribute('type', 'password')
    expect(field).toHaveFocus()
    expect(sheet.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    await user.type(field, 'sk-test-value{Enter}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(patch.body).toEqual({ api_key: 'sk-test-value', version: 1 })
    expect(patch.headers['Content-Type']).toBe('application/merge-patch+json')
    const openai = await row('OpenAI')
    expect(openai.getByText('Key set')).toBeInTheDocument()
    // The same button, now named Edit, has the focus back; the sheet it opens starts empty.
    expect(openai.getByRole('button', { name: 'Edit OpenAI' })).toHaveFocus()
    await user.click(openai.getByRole('button', { name: 'Edit OpenAI' }))
    expect(within(await screen.findByRole('dialog', { name: 'Edit OpenAI' })).getByLabelText('New API key')).toHaveValue('')
    expect(document.body.innerHTML).not.toContain('sk-test-value')
  })

  it('refuses to save over a change made elsewhere, keeps what was typed and saves on the newer version', async () => {
    let version = 1
    let upstreams = ['mistral']
    const calls = installApi(
      routes({
        'GET /api/v1/decision-providers/openrouter': () => ok(provider({ version, allowed_upstreams: upstreams })),
        'PATCH /api/v1/decision-providers/openrouter': () => {
          if (version === 1) {
            version = 2
            upstreams = ['anthropic']
            return fail(409, 'version_conflict', 'stale')
          }
          return ok(openaiKey({ version: 3, allowed_upstreams: upstreams }))
        },
      }),
    )
    renderApp('/settings/decisions')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit OpenRouter' }))
    const sheet = within(await screen.findByRole('dialog', { name: 'Edit OpenRouter' }))
    await user.type(sheet.getByLabelText('New API key'), 'k')
    await user.click(sheet.getByRole('button', { name: 'Save changes' }))
    expect(await sheet.findByText(/this changed elsewhere/)).toBeInTheDocument()
    await waitFor(() => expect(sheet.getByLabelText('Allowed upstream providers')).toHaveValue('anthropic'))
    expect(sheet.getByLabelText('New API key')).toHaveValue('k')
    await user.click(sheet.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([
      { api_key: 'k', version: 1 },
      { api_key: 'k', version: 2 },
    ])
  })

  it('says that an earlier save of the providers was stored when its answer was lost', async () => {
    let version = 1
    let upstreams = ['mistral']
    installApi(
      routes({
        'GET /api/v1/decision-providers/openrouter': () => ok(provider({ version, allowed_upstreams: upstreams })),
        'PATCH /api/v1/decision-providers/openrouter': (r) => {
          const body = r.body as { version: number; allowed_upstreams: string[] }
          if (body.version !== version) return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: version } })
          version++
          upstreams = body.allowed_upstreams
          throw new TypeError('Failed to fetch')
        },
      }),
    )
    renderApp('/settings/decisions')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit OpenRouter' }))
    const sheet = within(await screen.findByRole('dialog', { name: 'Edit OpenRouter' }))
    await user.type(sheet.getByLabelText('Allowed upstream providers'), '{Enter}anthropic')
    await user.click(sheet.getByRole('button', { name: 'Save changes' }))
    await sheet.findByRole('alert')
    await user.click(sheet.getByRole('button', { name: 'Save changes' }))
    expect(await sheet.findByText('Your earlier save was stored. There is nothing left to save.')).toBeInTheDocument()
    expect(sheet.queryByText(/changed elsewhere/i)).toBeNull()
  })

  it('saves providers put back to what they were after a lost answer', async () => {
    let version = 1
    let upstreams = ['mistral']
    const calls = installApi(
      routes({
        'GET /api/v1/decision-providers/openrouter': () => ok(provider({ version, allowed_upstreams: upstreams })),
        'PATCH /api/v1/decision-providers/openrouter': (r) => {
          const body = r.body as { version: number; allowed_upstreams: string[] }
          if (body.version !== version) return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: version } })
          version++
          upstreams = body.allowed_upstreams
          if (version === 2) throw new TypeError('Failed to fetch')
          return ok(provider({ version, allowed_upstreams: upstreams }))
        },
      }),
    )
    renderApp('/settings/decisions')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit OpenRouter' }))
    const sheet = within(await screen.findByRole('dialog', { name: 'Edit OpenRouter' }))
    const field = () => sheet.getByLabelText('Allowed upstream providers')
    const press = () => user.click(sheet.getByRole('button', { name: 'Save changes' }))
    await user.type(field(), '{Enter}anthropic')
    await press()
    await sheet.findByRole('alert')
    await user.clear(field())
    await user.type(field(), 'mistral')
    await press()
    expect(await sheet.findByText('Your earlier save was stored. What you changed after it is not saved yet: save again.')).toBeInTheDocument()
    await press()
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH').at(-1)!.body).toEqual({ allowed_upstreams: ['mistral'], version: 2 }))
  })

  it('still offers to save providers put back, when that save lost its answer too', async () => {
    let version = 1
    installApi(
      routes({
        'GET /api/v1/decision-providers/openrouter': () => ok(provider({ version, allowed_upstreams: version === 1 ? ['mistral'] : ['mistral', 'anthropic'] })),
        'PATCH /api/v1/decision-providers/openrouter': () => {
          // The first is stored, the second refused for the older version; neither answer arrives.
          version = 2
          throw new TypeError('Failed to fetch')
        },
      }),
    )
    renderApp('/settings/decisions')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit OpenRouter' }))
    const sheet = within(await screen.findByRole('dialog', { name: 'Edit OpenRouter' }))
    const field = () => sheet.getByLabelText('Allowed upstream providers')
    const press = () => user.click(sheet.getByRole('button', { name: 'Save changes' }))
    await user.type(field(), '{Enter}anthropic')
    await press()
    await sheet.findByRole('alert')
    await user.clear(field())
    await user.type(field(), 'mistral')
    await press()
    await waitFor(() => expect(sheet.getByRole('button', { name: 'Save changes' })).toBeEnabled())
  })

  it('leaves Clear out when no key is stored here, and shows a pinned key as text', async () => {
    installApi(routes({ 'GET /api/v1/decision-providers/openai': ok(openaiKey({ api_key_source: 'environment', api_key_set_at: null, pinned: ['api_key'], sources: { api_key: 'environment' } })) }))
    renderApp('/settings/decisions')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Actions for OpenAI' }))
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Reset to defaults'])
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Edit OpenAI' }))
    const sheet = within(await screen.findByRole('dialog', { name: 'Edit OpenAI' }))
    expect(sheet.getByText('The key is set by configuration and cannot be changed here.')).toBeInTheDocument()
    expect(sheet.queryByLabelText(/API key/)).toBeNull()
    expect(sheet.queryByRole('button', { name: 'Save changes' })).toBeNull()
  })

  it('confirms before clearing a key, says what happens, explains a refusal and gives focus back', async () => {
    let refuse = true
    const calls = installApi(
      routes({
        'GET /api/v1/decision-providers/openai': ok(openaiKey()),
        'PATCH /api/v1/decision-providers/openai': () => (refuse ? fail(400, 'validation_failed', 'invalid', { errors: [{ field: 'decisions.providers.openai.api_key', message: 'an enabled task uses this provider' }] }) : ok(openaiKey())),
      }),
    )
    renderApp('/settings/decisions')
    const user = userEvent.setup()
    const menu = await screen.findByRole('button', { name: 'Actions for OpenAI' })
    await user.click(menu)
    await user.click(await screen.findByRole('menuitem', { name: 'Clear stored key' }))
    const dlg = await screen.findByRole('alertdialog', { name: 'Clear the OpenAI key?' })
    expect(dlg).toHaveTextContent('Tasks that use this provider stop working')
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
    await user.click(within(dlg).getByRole('button', { name: 'Clear key' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('an enabled task uses this provider')
    refuse = false
    await user.click(within(dlg).getByRole('button', { name: 'Clear key' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([{ api_key: null, version: 1 }, { api_key: null, version: 1 }])
    await waitFor(() => expect(menu).toHaveFocus())
  })

  it('resets a provider with the version it was shown at', async () => {
    const calls = installApi(routes({ 'GET /api/v1/decision-providers/openai': ok(openaiKey({ version: 7 })), 'DELETE /api/v1/decision-providers/openai': ok(provider()) }))
    renderApp('/settings/decisions')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Actions for OpenAI' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Reset to defaults' }))
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Reset OpenAI to its defaults?' })).getByRole('button', { name: 'Reset' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'DELETE')?.headers['If-Match']).toBe('"7"'))
  })
})

describe('decision tasks', () => {
  const sending = (over: Parameters<typeof task>[0] = {}) =>
    task({ enabled: true, provider: 'openrouter', model: 'm-1', effective_fields_by_route: [{ route: 'openrouter:m-1', fields: ['description', 'amount'] }], ...over })

  it('shows what is sent, to whom, against the consent on record, in words', async () => {
    installApi(
      routes({
        'GET /api/v1/decision-tasks/categorisation': ok(sending({ effective_fields_by_route: [{ route: 'openrouter:m-1', fields: ['description', 'amount', 'merchant_name'] }], auto_apply: true })),
        'GET /api/v1/decision-tasks/label_suggestion': ok(sending({ enabled: false, monthly_requests: 1000, retries: 0 })),
        'GET /api/v1/decision-tasks/alerts': ok(sending({ provider: 'openai', model: 'm-2', effective_fields_by_route: [{ route: 'openai:m-2', fields: [] }] })),
        'GET /api/v1/decision-consents': ok({ items: [consent()], next_cursor: null }),
      }),
    )
    at('tasks')
    const cat = await row('Categorisation')
    expect(await cat.findByText('Consent lacks Merchant name: refused')).toBeInTheDocument()
    expect(cat.getByTestId('send-summary')).toHaveTextContent('Description, Amount, Merchant name')
    expect(cat.getByText('openrouter:m-1')).toBeInTheDocument()
    expect(cat.getByText('Applies at 0.90 confidence or more')).toBeInTheDocument()
    const alerts = await row('Alert wording')
    expect(alerts.getByText('No active consent: nothing is sent')).toBeInTheDocument()
    expect(alerts.getByTestId('send-summary')).toHaveTextContent('No fields')
    const labels = await row('Label suggestions')
    expect(labels.getByText('Off')).toBeInTheDocument()
    expect(labels.getByTestId('send-summary')).toHaveTextContent('When on: Description, Amount')
    expect(labels.getByText(/^1.000 a month · 30s · no retry$/)).toBeInTheDocument()
    expect((await row('Payment matching')).getByTestId('send-summary')).toHaveTextContent('Nothing is sent')
  })

  it('checks each fallback against its own consent, and says it once when every route is covered alike', async () => {
    installApi(
      routes({
        'GET /api/v1/decision-tasks/categorisation': ok(
          sending({
            fallback: ['openai:gpt-x', 'anthropic:c-1'],
            effective_fields_by_route: [
              { route: 'openrouter:m-1', fields: ['description', 'amount'] },
              { route: 'openai:gpt-x', fields: ['description', 'amount', 'merchant_name'] },
              { route: 'anthropic:c-1', fields: ['description'] },
            ],
          }),
        ),
        'GET /api/v1/decision-tasks/alerts': ok(sending({ fallback: ['openai:m-2'], effective_fields_by_route: [{ route: 'openrouter:m-1', fields: ['amount'] }, { route: 'openai:m-2', fields: ['amount'] }] })),
        // The list comes in two pages: nothing is said about a missing consent before the last one.
        'GET /api/v1/decision-consents': (r) =>
          r.query.get('cursor')
            ? ok({ items: [consent({ id: 'c3', provider: 'openai', fields: ['description', 'amount'] }), consent({ id: 'c4', provider: 'openai', purpose: 'alerts' })], next_cursor: null })
            : ok({ items: [consent(), consent({ id: 'c2', purpose: 'alerts' })], next_cursor: 'next' }),
      }),
    )
    at('tasks')
    const cat = await row('Categorisation')
    await cat.findByText('No active consent: nothing is sent')
    const route = (r: string) => within(cat.getByTestId('send-summary').querySelector<HTMLElement>('[data-route="' + r + '"]')!)
    expect(route('openrouter:m-1').getByText('Consent covers this')).toBeInTheDocument()
    expect(route('openai:gpt-x').getByText('Consent lacks Merchant name: refused')).toBeInTheDocument()
    expect(route('openai:gpt-x').getByText('Then to openai:gpt-x:')).toBeInTheDocument()
    expect(route('anthropic:c-1').getByText('No active consent: nothing is sent')).toBeInTheDocument()
    const alerts = await row('Alert wording')
    expect(alerts.getAllByText('Consent covers this')).toHaveLength(1)
    expect(alerts.getByText('Then openai:m-2')).toBeInTheDocument()
  })

  it('shows an unknown state, not a guess, when the server reports no effective fields', async () => {
    installApi(routes({ 'GET /api/v1/decision-tasks/categorisation': ok(task({ enabled: true, provider: 'openrouter', model: 'm-1', fields: ['amount'], fallback: ['openai:gpt-x'] })), 'GET /api/v1/decision-consents': ok({ items: [consent()], next_cursor: null }) }))
    at('tasks')
    const summary = (await row('Categorisation')).getByTestId('send-summary')
    expect(summary).toHaveTextContent('Fields sent: unknown')
    expect(summary).toHaveAttribute('role', 'status')
    expect(summary).not.toHaveTextContent(/Consent covers|Amount/)
  })

  it('does not say that a consent is missing when the consents could not be read', async () => {
    installApi(routes({ 'GET /api/v1/decision-tasks/categorisation': ok(sending()), 'GET /api/v1/decision-consents': fail(400, 'broken', 'no') }))
    at('tasks')
    expect(await (await row('Categorisation')).findByText(/Consent not checked/)).toBeInTheDocument()
    expect(screen.queryByText(/No active consent/)).toBeNull()
  })

  it('patches only what changed, as typed values, and announces the save', async () => {
    const calls = installApi(routes({ 'PATCH /api/v1/decision-tasks/categorisation': ok(task()) }))
    at('tasks')
    const user = userEvent.setup()
    const cat = await editTask(user, 'Categorisation')
    await user.click(cat.getByRole('switch', { name: 'Ask for suggestions' }))
    await user.selectOptions(cat.getByLabelText('Provider'), 'openai')
    await user.type(cat.getByLabelText('Model'), 'gpt-x')
    await user.click(cat.getByRole('checkbox', { name: 'Description' }))
    await user.clear(cat.getByLabelText('Requests a month'))
    await user.type(cat.getByLabelText('Requests a month'), '100')
    await user.click(cat.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ enabled: true, provider: 'openai', model: 'gpt-x', monthly_requests: 100, fields: ['description'], version: 1 })
    expect(await screen.findByText(/Categorisation saved\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit Categorisation' })).toHaveFocus()
  })

  it('gives an example model name of the chosen provider', async () => {
    installApi(routes())
    at('tasks')
    const user = userEvent.setup()
    const cat = await editTask(user, 'Categorisation')
    for (const [provider, example] of [['anthropic', 'claude-haiku-5-5'], ['openai', 'gpt-6-luna'], ['openrouter', 'anthropic/claude-sonnet-4.5'], ['typesafe', 'jev-1.14.0']] as const) {
      await user.selectOptions(cat.getByLabelText('Provider'), provider)
      expect(cat.getByLabelText('Model')).toHaveAccessibleDescription(new RegExp('for example ' + example))
    }
  })

  it('removes a cleared provider and model, but never sends a number that is not one', async () => {
    const calls = installApi(routes({ 'GET /api/v1/decision-tasks/alerts': ok(task({ provider: 'openai', model: 'm-2' })), 'PATCH /api/v1/decision-tasks/alerts': ok(task()) }))
    at('tasks')
    const user = userEvent.setup()
    const alerts = await editTask(user, 'Alert wording')
    await user.selectOptions(alerts.getByLabelText('Provider'), '')
    await user.clear(alerts.getByLabelText('Model'))
    await user.clear(alerts.getByLabelText('Retries'))
    await user.click(alerts.getByRole('button', { name: 'Save changes' }))
    expect(await alerts.findByText('Enter a whole number.')).toBeInTheDocument()
    await waitFor(() => expect(alerts.getByLabelText('Retries')).toHaveFocus())
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
    await user.type(alerts.getByLabelText('Retries'), '2')
    await user.click(alerts.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ provider: null, model: null, retries: 2, version: 1 }))
  })

  it('has the automatic application for categorisation only, and sends an edited floor as exact text', async () => {
    const calls = installApi(routes({ 'PATCH /api/v1/decision-tasks/categorisation': ok(task()) }))
    at('tasks')
    const user = userEvent.setup()
    const alerts = await editTask(user, 'Alert wording')
    expect(alerts.queryByLabelText('Lowest confidence')).toBeNull()
    expect(alerts.queryByRole('checkbox', { name: 'Apply suggestions automatically' })).toBeNull()
    await user.click(alerts.getByRole('button', { name: 'Cancel' }))
    const cat = await editTask(user, 'Categorisation')
    expect(cat.getByRole('checkbox', { name: 'Apply suggestions automatically' })).toBeInTheDocument()
    expect(cat.getByLabelText('Lowest confidence')).toHaveValue('0.90')
    await user.clear(cat.getByLabelText('Lowest confidence'))
    await user.type(cat.getByLabelText('Lowest confidence'), '0.9001')
    await user.click(cat.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ auto_apply_min_confidence: '0.9001', version: 1 }))
  })

  it('puts a refusal beside its member with the focus there, and one about anything else on the form', async () => {
    let errors = [
      { field: 'decisions.tasks.alerts.timeout', message: 'timeout must be 1s to 2m' },
      { field: 'decisions.providers.openai.api_key', message: 'openai has no key' },
    ]
    installApi(routes({ 'PATCH /api/v1/decision-tasks/alerts': () => fail(400, 'validation_failed', 'invalid', { errors }) }))
    at('tasks')
    const user = userEvent.setup()
    const alerts = await editTask(user, 'Alert wording')
    await user.clear(alerts.getByLabelText('Time limit per run'))
    await user.type(alerts.getByLabelText('Time limit per run'), '9h')
    await user.click(alerts.getByRole('button', { name: 'Save changes' }))
    const limit = alerts.getByLabelText('Time limit per run')
    await waitFor(() => expect(limit).toHaveFocus())
    expect(limit).toHaveAttribute('aria-invalid', 'true')
    expect(limit).toHaveAccessibleDescription(/timeout must be 1s to 2m/)
    expect(limit).toHaveValue('9h')
    expect(alerts.getByRole('alert')).toHaveTextContent('openai has no key')
    errors = [{ field: 'decisions.tasks.alerts.fields[0]', message: 'not a field' }]
    await user.click(alerts.getByRole('button', { name: 'Save changes' }))
    expect(await alerts.findByText('not a field')).toBeInTheDocument()
    expect(alerts.getByRole('group', { name: 'What it sends' })).toHaveAccessibleDescription('not a field')
    await waitFor(() => expect(alerts.getByRole('checkbox', { name: 'Description' })).toHaveFocus())
  })

  it('shows a pinned member as text with its source, and the rest as fields', async () => {
    installApi(routes({ 'GET /api/v1/decision-tasks/categorisation': ok(task({ provider: 'openrouter', model: 'm-1', sources: { provider: 'yaml', model: 'api' }, pinned: ['decisions.tasks.categorisation.provider'] })) }))
    at('tasks')
    const cat = await editTask(userEvent.setup(), 'Categorisation')
    expect(cat.queryByLabelText('Provider')).toBeNull()
    expect(cat.getByText('Provider', { selector: 'p' }).parentElement).toHaveTextContent('OpenRouterPinned · YAML file')
    expect(cat.getByLabelText('Model')).toBeEnabled()
  })

  it('shows a stored provider that is not one of the four, and keeps it unless changed', async () => {
    installApi(routes({ 'GET /api/v1/decision-tasks/alerts': ok(task({ provider: 'mystery', model: 'x' })) }))
    at('tasks')
    expect((await row('Alert wording')).getByText(/this build has no such provider/)).toBeInTheDocument()
    const alerts = await editTask(userEvent.setup(), 'Alert wording')
    expect(alerts.getByLabelText('Provider')).toHaveValue('mystery')
    expect(alerts.getByRole('option', { name: 'unavailable: mystery' })).toBeInTheDocument()
    expect(alerts.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  })

  it('treats a field list as a set: a different order is not a change', async () => {
    installApi(routes({ 'GET /api/v1/decision-tasks/alerts': ok(task({ fields: ['amount', 'description'] })) }))
    at('tasks')
    const user = userEvent.setup()
    const alerts = await editTask(user, 'Alert wording')
    await user.click(alerts.getByRole('checkbox', { name: 'Amount' }))
    expect(alerts.getByRole('button', { name: 'Save changes' })).toBeEnabled()
    await user.click(alerts.getByRole('checkbox', { name: 'Amount' }))
    expect(alerts.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  })
})

/** A task that another person changes: `theirs` is what each GET answers from the first refusal on. */
function contested(first: Parameters<typeof task>[0], ...theirs: Parameters<typeof task>[0][]) {
  let version = 1
  let current = task({ version, ...first })
  const client = makeQueryClient()
  const change = (over: Parameters<typeof task>[0]) => {
    version++
    current = task({ ...current, ...over, version })
  }
  const calls = installApi(
    routes({
      'GET /api/v1/decision-tasks/categorisation': () => ok(current),
      'PATCH /api/v1/decision-tasks/categorisation': (r) => {
        const next = theirs.shift()
        if (next) change(next)
        return (r.body as { version: number }).version === version ? ok(task({ ...current, version: version + 1 })) : fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: version } })
      },
    }),
  )
  renderApp('/settings/decisions?tab=tasks', client)
  const patches = () => calls.filter((c) => c.method === 'PATCH').map((c) => c.body)
  return { patches, change, reload: () => client.invalidateQueries({ queryKey: ['decision-settings'] }) }
}

describe('two people change one task', () => {
  const save = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Save changes' }))

  it('does not put back a field the other person stopped sending', async () => {
    const { patches } = contested({ fields: ['description', 'amount'] }, { fields: ['amount'], timeout: '45s' })
    const user = userEvent.setup()
    const cat = await editTask(user, 'Categorisation')
    await user.click(cat.getByRole('checkbox', { name: 'Currency' }))
    await save(user)
    expect(await cat.findByText(/The latest values have been loaded; review them/)).toBeInTheDocument()
    const list = cat.getByRole('region', { name: 'Changed elsewhere' })
    expect(list.querySelector('[data-changed="fields"]')).toHaveTextContent('Fields. Description was removed. With your changes: Amount, Currency.')
    // One that this person left alone is told too, and the form has it.
    expect(list.querySelector('[data-changed="timeout"]')).toHaveTextContent('Time limit per run. Now 45s (was 30s).')
    expect(cat.getByLabelText('Time limit per run')).toHaveValue('45s')
    expect(cat.getByRole('checkbox', { name: 'Description' })).not.toBeChecked()
    expect(cat.getByRole('checkbox', { name: 'Currency' })).toBeChecked()
    await save(user)
    await waitFor(() => expect(patches()).toHaveLength(2))
    expect(patches()).toEqual([
      { fields: ['description', 'amount', 'currency'], version: 1 },
      { fields: ['amount', 'currency'], version: 2 },
    ])
  })

  it('takes the other person’s value where both changed one, and keeps yours beside it to choose', async () => {
    const { patches } = contested({ model: 'm-1' }, { model: 'm-theirs' })
    const user = userEvent.setup()
    const cat = await editTask(user, 'Categorisation')
    const model = cat.getByLabelText('Model')
    await user.clear(model)
    await user.type(model, 'm-mine')
    await save(user)
    await waitFor(() => expect(model).toHaveValue('m-theirs'))
    const row = cat.getByRole('region', { name: 'Changed elsewhere' })
    expect(row).toHaveTextContent('Model. Now m-theirs (was m-1). You had: m-mine.')
    // Nothing is left to save until the person decides.
    expect(cat.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    await user.click(cat.getByRole('button', { name: 'Use mine for Model' }))
    expect(model).toHaveValue('m-mine')
    expect(row).toHaveTextContent('Saving replaces that with yours: m-mine.')
    await user.click(cat.getByRole('button', { name: 'Use the newer value for Model' }))
    expect(model).toHaveValue('m-theirs')
    await user.click(cat.getByRole('button', { name: 'Use mine for Model' }))
    await save(user)
    await waitFor(() => expect(patches().at(-1)).toEqual({ model: 'm-mine', version: 2 }))
  })

  it('knows its own save again when the answer was lost, with the values as the server writes them', async () => {
    let current = task({ version: 1, model: 'm-1', timeout: '30s' })
    installApi(
      routes({
        'GET /api/v1/decision-tasks/categorisation': () => ok(current),
        'PATCH /api/v1/decision-tasks/categorisation': (r) => {
          const { version, ...body } = r.body as { version: number }
          if (version !== current.version) return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: current.version } })
          // A removed model reads as empty.
          current = task({ ...current, ...body, model: '', timeout: '1m30s', version: version + 1 })
          throw new TypeError('Failed to fetch')
        },
      }),
    )
    renderApp('/settings/decisions?tab=tasks')
    const user = userEvent.setup()
    const cat = await editTask(user, 'Categorisation')
    const timeout = cat.getByLabelText('Time limit per run')
    await user.clear(timeout)
    await user.type(timeout, '90s')
    await user.clear(cat.getByLabelText('Model'))
    await save(user)
    await cat.findByRole('alert')
    // Typed after the save: it is not in what was sent.
    await user.type(cat.getByLabelText('Retries'), '1')
    await save(user)
    expect(await cat.findByText('Your earlier save was stored. What you changed after it is not saved yet: save again.')).toBeInTheDocument()
    expect(timeout).toHaveValue('1m30s')
    expect(cat.queryByText(/changed elsewhere/i)).toBeNull()
  })

  it('stays on the version it was opened with, and takes a newer one over once for each refusal', async () => {
    const { patches, change, reload } = contested({})
    const user = userEvent.setup()
    const cat = await editTask(user, 'Categorisation')
    await user.type(cat.getByLabelText('Model'), 'm-1')
    change({ timeout: '40s' })
    await reload()
    // A reload behind the form is not taken over: the save is refused instead of winning.
    expect(cat.getByLabelText('Time limit per run')).toHaveValue('30s')
    await save(user)
    await waitFor(() => expect(cat.getByLabelText('Time limit per run')).toHaveValue('40s'))
    change({ timeout: '50s' })
    await reload()
    expect(cat.getByLabelText('Time limit per run')).toHaveValue('40s')
    await save(user)
    await waitFor(() => expect(cat.getByLabelText('Time limit per run')).toHaveValue('50s'))
    await save(user)
    await waitFor(() => expect(patches()).toEqual([1, 2, 3].map((version) => ({ model: 'm-1', version }))))
  })

  it('says so while the latest values could not be loaded', async () => {
    let gone = false
    installApi(
      routes({
        'GET /api/v1/decision-tasks/alerts': () => (gone ? fail(400, 'broken', 'no') : ok(task())),
        'PATCH /api/v1/decision-tasks/alerts': () => {
          gone = true
          return fail(409, 'version_conflict', 'stale')
        },
      }),
    )
    at('tasks')
    const user = userEvent.setup()
    const alerts = await editTask(user, 'Alert wording')
    await user.type(alerts.getByLabelText('Model'), 'm-1')
    await save(user)
    expect(await alerts.findByText(/The latest values have not loaded yet; what you typed is kept/)).toBeInTheDocument()
    expect(alerts.getByLabelText('Model')).toHaveValue('m-1')
  })

  it('drops an edit of a member that configuration has set meanwhile', async () => {
    let pinned: string[] = []
    const calls = installApi(
      routes({
        'GET /api/v1/decision-tasks/alerts': () => ok(task({ model: pinned.length ? 'm-config' : '', pinned })),
        'PATCH /api/v1/decision-tasks/alerts': (r) => {
          if ('model' in (r.body as object)) {
            pinned = ['decisions.tasks.alerts.model']
            return fail(409, 'setting_pinned', 'pinned')
          }
          return ok(task({ version: 2 }))
        },
      }),
    )
    at('tasks')
    const user = userEvent.setup()
    const alerts = await editTask(user, 'Alert wording')
    await user.type(alerts.getByLabelText('Model'), 'm-1')
    await user.clear(alerts.getByLabelText('Retries'))
    await user.type(alerts.getByLabelText('Retries'), '2')
    await save(user)
    expect(await alerts.findByText(/a member you changed is set by configuration/)).toBeInTheDocument()
    await waitFor(() => expect(alerts.queryByLabelText('Model')).toBeNull())
    expect(alerts.getByText('m-config')).toBeInTheDocument()
    await save(user)
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH').at(-1)!.body).toEqual({ retries: 2, version: 1 }))
  })
})

describe('data of another segment', () => {
  it('does not say that a consent covers a task when the consents could not be refreshed', async () => {
    let down = false
    const client = makeQueryClient()
    installApi(
      routes({
        'GET /api/v1/decision-tasks/categorisation': ok(task({ enabled: true, provider: 'openrouter', model: 'm', effective_fields_by_route: [{ route: 'openrouter:m', fields: ['amount'] }] })),
        'GET /api/v1/decision-consents': () => (down ? fail(400, 'broken', 'no') : ok({ items: [consent()], next_cursor: null })),
      }),
    )
    renderApp('/settings/decisions?tab=tasks', client)
    const cat = await row('Categorisation')
    expect(await cat.findByText('Consent covers this')).toBeInTheDocument()
    down = true
    await client.invalidateQueries({ queryKey: ['decision-settings'] })
    expect(await cat.findByText('Consent not checked: the consents could not be refreshed')).toBeInTheDocument()
    expect(cat.queryByText('Consent covers this')).toBeNull()
    expect(screen.getByText(/Could not refresh consents; showing data from/)).toBeInTheDocument()
    down = false
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await cat.findByText('Consent covers this')).toBeInTheDocument()
  })

  it('says on every segment that the tasks could not be refreshed, and that Chosen by is older', async () => {
    let down = false
    const client = makeQueryClient()
    installApi(routes({ 'GET /api/v1/decision-tasks/alerts': () => (down ? fail(400, 'broken', 'no') : ok(task({ provider: 'openai', model: 'm' }))) }))
    renderApp('/settings/decisions', client)
    expect(await (await row('OpenAI')).findByText('Alert wording')).toBeInTheDocument()
    down = true
    await client.invalidateQueries({ queryKey: ['decision-settings'] })
    expect(await (await row('OpenAI')).findByText('When last read: the tasks could not be refreshed')).toBeInTheDocument()
    for (const tab of ['Providers', 'Tasks', 'Consents']) {
      await userEvent.click(screen.getByRole('button', { name: tab }))
      expect(await screen.findByText(/Could not refresh Alert wording settings/)).toBeInTheDocument()
    }
  })

  it('gives a fallback without a consent its own line, also when it sends the same fields', async () => {
    installApi(
      routes({
        'GET /api/v1/decision-tasks/categorisation': ok(
          task({ enabled: true, provider: 'openrouter', model: 'm', fallback: ['openai:x'], effective_fields_by_route: [{ route: 'openrouter:m', fields: ['amount'] }, { route: 'openai:x', fields: ['amount'] }] }),
        ),
        'GET /api/v1/decision-consents': ok({ items: [consent()], next_cursor: null }),
      }),
    )
    at('tasks')
    const cat = await row('Categorisation')
    expect(await cat.findByText('Consent covers this')).toBeInTheDocument()
    expect(cat.getByText('No active consent: nothing is sent')).toBeInTheDocument()
  })
})

describe('closing a form with unsaved changes', () => {
  const question = () => screen.findByRole('alertdialog', { name: 'Close without saving?' })

  it('asks on Escape and on the close button, and Keep editing goes back to the field', async () => {
    installApi(routes())
    at('tasks')
    const user = userEvent.setup()
    const alerts = await editTask(user, 'Alert wording')
    await user.type(alerts.getByLabelText('Model'), 'm-1')
    await user.keyboard('{Escape}')
    const dlg = within(await question())
    expect(dlg.getByRole('button', { name: 'Keep editing' })).toHaveFocus()
    // Staying is the safe choice: it has the primary fill, dropping the changes is outlined.
    expect(dlg.getByRole('button', { name: 'Keep editing' })).toHaveClass('bg-primary')
    expect(dlg.getByRole('button', { name: 'Close without saving' })).not.toHaveClass('bg-primary')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(alerts.getByLabelText('Model')).toHaveFocus())
    expect(alerts.getByLabelText('Model')).toHaveValue('m-1')
    await user.click(alerts.getByRole('button', { name: 'Close' }))
    await user.click(within(await question()).getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(alerts.getByLabelText('Model')).toHaveFocus())
    await user.keyboard('{Escape}')
    await user.click(within(await question()).getByRole('button', { name: 'Close without saving' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit Alert wording' })).toHaveFocus())
    expect((await editTask(user, 'Alert wording')).getByLabelText('Model')).toHaveValue('')
  })

  it('closes at once without changes, after one is taken back, and on Cancel', async () => {
    installApi(routes())
    at('tasks')
    const user = userEvent.setup()
    let alerts = await editTask(user, 'Alert wording')
    await user.type(alerts.getByLabelText('Model'), 'm')
    await user.clear(alerts.getByLabelText('Model'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    alerts = await editTask(user, 'Alert wording')
    await user.type(alerts.getByLabelText('Model'), 'm')
    await user.click(alerts.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('asks for the consent form too', async () => {
    installApi(routes())
    at('consents')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Record a consent' }))
    await user.click(await screen.findByRole('checkbox', { name: 'Amount' }))
    await user.keyboard('{Escape}')
    await user.click(within(await question()).getByRole('button', { name: 'Keep editing' }))
    expect(screen.getByRole('checkbox', { name: 'Amount' })).toBeChecked()
  })
})

describe('consents', () => {
  it('lists exact fields, recorded statements and history, and offers revoke on active ones only', async () => {
    installApi(
      routes({
        'GET /api/v1/decision-consents': ok({
          items: [
            consent(),
            consent({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC02', provider: 'openai', purpose: 'alerts', attestations: [], fields: ['description'], terms: 'other', state: 'revoked', revoked_at: '2026-11-21T09:00:00Z', revoked_by: { kind: 'token', user_id: 'u1', via: 'token' } }),
          ],
          next_cursor: null,
        }),
      }),
    )
    at('consents')
    const active = await screen.findByRole('row', { name: /^OpenRouter/ })
    expect(active).toHaveTextContent('for Categorisation')
    expect(active).toHaveTextContent('Description, Amount')
    expect(active).toHaveTextContent('Your statement, not checked: Zero-data-retention only')
    expect(active).toHaveTextContent('By a person · statement version 1')
    expect(within(active).getByRole('button', { name: 'Revoke the OpenRouter consent for Categorisation' })).toBeInTheDocument()
    const old = screen.getByRole('row', { name: /^OpenAI/ })
    expect(old).toHaveTextContent('Revoked2026-11-21 09:00 UTCBy an API token')
    expect(old).toHaveTextContent('text other')
    expect(within(old).queryByRole('button')).toBeNull()
  })

  it('revokes only after a confirmation that says it cannot be reinstated', async () => {
    let state: 'active' | 'revoked' = 'active'
    const calls = installApi(
      routes({
        'GET /api/v1/decision-consents': () => ok({ items: [consent({ state })], next_cursor: null }),
        'POST /api/v1/decision-consents/01JD3Y4C8V9M2Q7W5R6T0XZC01/revoke': () => {
          state = 'revoked'
          return ok(consent({ state }))
        },
      }),
    )
    at('consents')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Revoke/ }))
    const dlg = await screen.findByRole('alertdialog')
    expect(dlg).toHaveTextContent('cannot be reinstated')
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
    const status = screen.getByTestId('revoke-status')
    expect(status).toBeEmptyDOMElement()
    await user.click(within(dlg).getByRole('button', { name: 'Revoke consent' }))
    // The Revoke button is gone with the consent: focus lands on the words that say what happened.
    await waitFor(() => expect(status).toHaveFocus())
    expect(status).toHaveTextContent('Consent revoked')
    expect(status).toHaveTextContent('cannot be recalled')
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Revoke/ })).toBeNull())
    // The next action clears it.
    await user.click(screen.getByRole('button', { name: 'Record a consent' }))
    expect(status).toBeEmptyDOMElement()
  })

  it('shows the exact statement while granting and sends fields and statements as chosen', async () => {
    const calls = installApi(routes({ 'POST /api/v1/decision-consents': ok(consent(), 201) }))
    at('consents')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Record a consent' }))
    const sheet = within(await screen.findByRole('dialog', { name: 'Record a consent' }))
    const submit = sheet.getByRole('button', { name: 'Record consent' })
    expect(submit).toBeDisabled()
    await user.click(sheet.getByRole('checkbox', { name: 'Description' }))
    await user.click(sheet.getByRole('checkbox', { name: /zero-data-retention/ }))
    const statement = sheet.getByTestId('consent-statement')
    expect(statement).toHaveTextContent('Consent statement version 1: this exact text is what you accept')
    expect(statement).toHaveTextContent(consentStatement('openrouter', 'categorisation', ['description'], ['zdr_only']))
    expect(submit).toBeDisabled()
    await user.click(sheet.getByRole('checkbox', { name: /I have read the statement/ }))
    await user.click(submit)
    // The sheet closes and focus returns to the button that opened it.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ provider: 'openrouter', purpose: 'categorisation', terms: 'ledger-ui-consent-statement-1', fields: ['description'], attestations: ['zdr_only'] })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Record a consent' })).toHaveFocus())
  })

  it('offers no statements for another provider and explains consent_exists', async () => {
    installApi(routes({ 'POST /api/v1/decision-consents': fail(409, 'consent_exists', 'exists') }))
    at('consents')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Record a consent' }))
    const sheet = within(await screen.findByRole('dialog', { name: 'Record a consent' }))
    await user.selectOptions(sheet.getByLabelText('Provider'), 'openai')
    expect(sheet.queryByText(/Your statements about OpenRouter/)).toBeNull()
    await user.click(sheet.getByRole('checkbox', { name: 'Amount' }))
    await user.click(sheet.getByRole('checkbox', { name: /I have read the statement/ }))
    await user.click(sheet.getByRole('button', { name: 'Record consent' }))
    expect(await sheet.findByText(/an active consent already exists/)).toBeInTheDocument()
    expect(sheet.getByRole('checkbox', { name: 'Amount' })).toBeChecked()
  })

  it('pins the consent statement template: any wording change bumps the version', () => {
    expect(CONSENT_TERMS).toBe('ledger-ui-consent-statement-1')
    expect(termsLabel(CONSENT_TERMS)).toBe('Consent statement version 1')
    expect(termsLabel('something-else')).toBe('Consent text something-else')
    expect(consentStatement('openai', 'alerts', ['description', 'amount'], [])).toBe(
      'I allow Ledger to send these fields from each alerts request to openai, a third party outside this machine: description, amount. Nothing else is covered: account numbers (IBAN), counterparty names and balances are never sent, and sending anything more needs a new consent. Revoking this consent stops future sends only; it cannot recall data already sent.',
    )
    expect(consentStatement('openrouter', 'categorisation', ['description'], ['zdr_only'])).toBe(
      'I allow Ledger to send these fields from each categorisation request to openrouter, a third party outside this machine: description. Nothing else is covered: account numbers (IBAN), counterparty names and balances are never sent, and sending anything more needs a new consent. Revoking this consent stops future sends only; it cannot recall data already sent. I state that: I have limited routing to zero-data-retention endpoints. Ledger cannot verify this.',
    )
  })

  it('lists the same facts as blocks on a phone', async () => {
    phone()
    installApi(routes({ 'GET /api/v1/decision-consents': ok({ items: [consent()], next_cursor: null }) }))
    at('consents')
    const item = within(await screen.findByRole('list', { name: 'Consents, active and revoked' })).getByRole('listitem')
    expect(within(item).getAllByRole('term').map((t) => t.textContent)).toEqual(['State', 'May send', 'Granted'])
    expect(within(item).getByRole('button', { name: /Revoke/ })).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('is reachable from the Settings screen, through Settings in the rail, for administrators', async () => {
    installApi(routes({ 'GET /api/v1/occurrences/summary': ok({ month: '2026-11', as_of: '2026-11-21', items: [], totals: [], freshness: { computed_at: '2026-11-21T10:00:00Z', occurrences_changed_at: null, bank: { available: false, note: '' } } }) }))
    renderApp('/month')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Account menu' }))
    expect(screen.queryByRole('link', { name: 'Decision settings' })).toBeNull() // one place for it: under Settings
    await user.click(await within(await findRail()).findByRole('link', { name: 'Settings' }))
    // The Settings page is loaded on demand. Until it is shown, the pages row still sits under the old page's title and is about to be replaced.
    await screen.findByRole('heading', { level: 1, name: 'Settings' })
    await user.click(await screen.findByRole('link', { name: 'Decision settings' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Decision settings' })).toBeInTheDocument()
  })
})
