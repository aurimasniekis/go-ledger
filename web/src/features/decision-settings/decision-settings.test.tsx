import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findRail, ALL_GRANTS, fail, installApi, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { consent, provider, task } from './fixtures'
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
const card = async (name: string) => within(await screen.findByRole('region', { name }))

describe('decision settings page', () => {
  it('is for administrators and offers no write controls to a reader', async () => {
    installApi(routes({}, ['integrations:read']))
    renderApp('/settings/decisions')
    expect(await screen.findByText(/You can read these settings but not change them/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Record a consent/ })).toBeNull()
  })

  it('refuses a person without the integrations grant', async () => {
    installApi(routes({}, ['commitments:read']))
    renderApp('/settings/decisions')
    expect(await screen.findByText(/You are not permitted to see this page/)).toBeInTheDocument()
  })

  it('shows the key status and origin without ever showing a key, and a failed apply', async () => {
    installApi(
      routes({
        'GET /api/v1/decision-providers/openai': ok(provider({ api_key_set: true, api_key_source: 'environment', api_key_state: 'ok', pinned: ['api_key'], sources: { api_key: 'environment' } })),
        'GET /api/v1/decision-providers/anthropic': ok(
          provider({ api_key_set: true, api_key_source: 'api', api_key_set_at: '2026-11-20T09:00:00Z', api_key_state: 'unreadable', sources: { api_key: 'api' }, apply_state: { state: 'failed', code: 'secret_unreadable', at: '2026-11-21T08:00:00Z' } }),
        ),
      }),
    )
    renderApp('/settings/decisions')
    const openai = await card('openai')
    expect(openai.getByTestId('key-status')).toHaveTextContent('set (environment variable)')
    expect(openai.getByTestId('source-api_key')).toHaveTextContent('pinned')
    expect(openai.getByLabelText('New API key')).toBeDisabled()
    const anthropic = await card('anthropic')
    expect(anthropic.getByTestId('key-status')).toHaveTextContent('written 2026-11-20 09:00 UTC')
    expect(within(anthropic.getByTestId('key-status')).getByRole('alert')).toHaveTextContent(/does not open with the key-encryption key/)
    expect(anthropic.getByTestId('apply-note')).toHaveTextContent('no decision task runs until this is fixed (secret_unreadable')
    expect(anthropic.getByText('Not in force')).toBeInTheDocument()
    expect(anthropic.getByLabelText('New API key')).toHaveAttribute('type', 'password')
  })

  it('writes a key once, sends the version, and clears the field afterwards', async () => {
    let version = 1
    const calls = installApi(
      routes({
        'GET /api/v1/decision-providers/openai': () => ok(provider({ version, api_key_set: version > 1, api_key_source: version > 1 ? 'api' : undefined })),
        'PATCH /api/v1/decision-providers/openai': () => {
          version = 2
          return ok(provider({ version: 2, api_key_set: true, api_key_source: 'api' }))
        },
      }),
    )
    renderApp('/settings/decisions')
    const openai = await card('openai')
    const user = userEvent.setup()
    const save = openai.getByRole('button', { name: 'Save changes' })
    expect(save).toBeDisabled()
    await user.type(openai.getByLabelText('New API key'), 'sk-test-value')
    await user.click(save)
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(patch.body).toEqual({ api_key: 'sk-test-value', version: 1 })
    expect(patch.headers['Content-Type']).toBe('application/merge-patch+json')
    expect(await within(await screen.findByRole('region', { name: 'openai' })).findByText(/set \(set here, stored in Ledger\)/)).toBeInTheDocument()
    expect(within(await screen.findByRole('region', { name: 'openai' })).getByLabelText('New API key')).toHaveValue('')
    expect(document.body.textContent).not.toContain('sk-test-value')
  })

  it('names a version conflict and keeps the message across the reload', async () => {
    installApi(routes({ 'PATCH /api/v1/decision-providers/openai': fail(409, 'version_conflict', 'stale') }))
    renderApp('/settings/decisions')
    const openai = await card('openai')
    const user = userEvent.setup()
    await user.type(openai.getByLabelText('New API key'), 'k')
    await user.click(openai.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/this changed elsewhere/)).toBeInTheDocument()
  })

  it('says why Clear stored key is disabled', async () => {
    installApi(routes({ 'GET /api/v1/decision-providers/openai': ok(provider({ api_key_set: true, api_key_source: 'environment', pinned: ['api_key'], sources: { api_key: 'environment' } })) }))
    renderApp('/settings/decisions')
    const openai = await card('openai')
    const clear = openai.getByRole('button', { name: 'Clear stored key' })
    expect(clear).toBeDisabled()
    expect(clear).toHaveAccessibleDescription(/comes from environment variable, outside Ledger/)
    expect((await card('anthropic')).getByRole('button', { name: 'Clear stored key' })).toHaveAccessibleDescription('No key is stored, so there is nothing to clear.')
  })

  it('confirms before clearing a key and says what happens', async () => {
    const calls = installApi(
      routes({
        'GET /api/v1/decision-providers/openai': ok(provider({ api_key_set: true, api_key_source: 'api', sources: { api_key: 'api' } })),
        'PATCH /api/v1/decision-providers/openai': ok(provider()),
      }),
    )
    renderApp('/settings/decisions')
    const openai = await card('openai')
    const user = userEvent.setup()
    await user.click(openai.getByRole('button', { name: 'Clear stored key' }))
    const dlg = await screen.findByRole('alertdialog', { name: 'Clear the openai key?' })
    expect(dlg).toHaveTextContent('Tasks that use this provider stop working')
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
    await user.click(within(dlg).getByRole('button', { name: 'Clear key' }))
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ api_key: null, version: 1 })
  })

  it('shows task sources and what would be sent, to whom, against the consent on record', async () => {
    installApi(
      routes({
        'GET /api/v1/decision-tasks/categorisation': ok(
          task({ enabled: true, provider: 'openrouter', model: 'm-1', fields: ['description', 'amount', 'merchant_name'], effective_fields: ['description', 'amount', 'merchant_name'], effective_fields_by_route: [{ route: 'openrouter:m-1', fields: ['description', 'amount', 'merchant_name'] }], sources: { enabled: 'api', provider: 'yaml', model: 'api', fields: 'api' }, pinned: ['provider'] }),
        ),
        'GET /api/v1/decision-tasks/alerts': ok(task({ enabled: true, provider: 'openai', model: 'm-2', fields: ['description'], effective_fields: ['description'], effective_fields_by_route: [{ route: 'openai:m-2', fields: ['description'] }] })),
        'GET /api/v1/decision-consents': ok({ items: [consent()], next_cursor: null }),
      }),
    )
    renderApp('/settings/decisions')
    const cat = await card('categorisation')
    expect(await cat.findByText(/does not cover merchant_name/)).toBeInTheDocument()
    expect(cat.getByTestId('send-summary')).toHaveTextContent('sends description, amount, merchant_name to openrouter:m-1')
    expect(cat.getByTestId('source-provider')).toHaveTextContent('configuration file · pinned')
    expect(cat.getByLabelText('Provider')).toBeDisabled()
    expect(cat.getByLabelText('Model')).toBeEnabled()
    const alerts = await card('alerts')
    expect(await alerts.findByText(/No active consent for openai and alerts: nothing is sent/)).toBeInTheDocument()
    // Automatic application is offered for categorisation only.
    expect(cat.getByLabelText('Apply suggestions automatically')).toBeInTheDocument()
    expect(alerts.queryByLabelText('Apply suggestions automatically')).toBeNull()
  })

  it('patches only what changed, as typed values', async () => {
    const calls = installApi(routes({ 'PATCH /api/v1/decision-tasks/categorisation': ok(task()) }))
    renderApp('/settings/decisions')
    const cat = await card('categorisation')
    const user = userEvent.setup()
    await user.selectOptions(cat.getByLabelText('Provider'), 'openai')
    await user.type(cat.getByLabelText('Model'), 'gpt-x')
    await user.click(cat.getByRole('checkbox', { name: /description/ }))
    await user.clear(cat.getByLabelText('Requests per month'))
    await user.type(cat.getByLabelText('Requests per month'), '100')
    await user.click(cat.getByRole('button', { name: 'Save changes' }))
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ provider: 'openai', model: 'gpt-x', monthly_requests: 100, fields: ['description'], version: 1 })
  })

  it('shows the auto-apply floor for categorisation only and patches an edited floor as exact text', async () => {
    const calls = installApi(routes({ 'PATCH /api/v1/decision-tasks/categorisation': ok(task()) }))
    renderApp('/settings/decisions')
    const cat = await card('categorisation')
    const alerts = await card('alerts')
    expect(cat.getByLabelText('Auto-apply minimum confidence')).toHaveValue('0.90')
    expect(alerts.queryByLabelText('Auto-apply minimum confidence')).toBeNull()
    const user = userEvent.setup()
    await user.clear(cat.getByLabelText('Auto-apply minimum confidence'))
    await user.type(cat.getByLabelText('Auto-apply minimum confidence'), '0.9001')
    await user.click(cat.getByRole('button', { name: 'Save changes' }))
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ auto_apply_min_confidence: '0.9001', version: 1 })
  })

  it('shows a floor validation error beside the floor', async () => {
    installApi(routes({ 'PATCH /api/v1/decision-tasks/categorisation': fail(400, 'validation_failed', 'invalid', { errors: [{ field: 'decisions.tasks.categorisation.auto_apply_min_confidence', message: 'must be a decimal above 0 and at most 1' }] }) }))
    renderApp('/settings/decisions')
    const cat = await card('categorisation')
    const user = userEvent.setup()
    await user.clear(cat.getByLabelText('Auto-apply minimum confidence'))
    await user.type(cat.getByLabelText('Auto-apply minimum confidence'), '1.5')
    await user.click(cat.getByRole('button', { name: 'Save changes' }))
    expect(await cat.findByText('must be a decimal above 0 and at most 1')).toBeInTheDocument()
    expect(cat.getByLabelText('Auto-apply minimum confidence')).toHaveAttribute('aria-invalid', 'true')
  })

  it('shows a validation error beside its member', async () => {
    installApi(routes({ 'PATCH /api/v1/decision-tasks/alerts': fail(400, 'validation_failed', 'invalid', { errors: [{ field: 'decisions.tasks.alerts.timeout', message: 'timeout must be 1s to 2m' }] }) }))
    renderApp('/settings/decisions')
    const alerts = await card('alerts')
    const user = userEvent.setup()
    await user.clear(alerts.getByLabelText('Time limit per run'))
    await user.type(alerts.getByLabelText('Time limit per run'), '9h')
    await user.click(alerts.getByRole('button', { name: 'Save changes' }))
    expect(await alerts.findByText('timeout must be 1s to 2m')).toBeInTheDocument()
    expect(alerts.getByLabelText('Time limit per run')).toHaveAttribute('aria-invalid', 'true')
  })

  it('lists consents with exact fields, recorded attestations and history, and offers revoke on active ones only', async () => {
    installApi(
      routes({
        'GET /api/v1/decision-consents': ok({
          items: [
            consent(),
            consent({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC02', provider: 'openai', purpose: 'alerts', attestations: [], fields: ['description'], state: 'revoked', revoked_at: '2026-11-21T09:00:00Z', revoked_by: { kind: 'token', user_id: 'u1', via: 'token' } }),
          ],
          next_cursor: null,
        }),
      }),
    )
    renderApp('/settings/decisions')
    const active = await screen.findByTestId('consent-01JD3Y4C8V9M2Q7W5R6T0XZC01')
    expect(active).toHaveTextContent('Sends: description, amount. Nothing else is covered.')
    expect(active).toHaveTextContent('Your recorded statements (not verified by Ledger): Zero-data-retention only.')
    expect(within(active).getByRole('button', { name: /Revoke/ })).toBeInTheDocument()
    const old = screen.getByTestId('consent-01JD3Y4C8V9M2Q7W5R6T0XZC02')
    expect(old).toHaveTextContent('Revoked by an API token 2026-11-21 09:00 UTC')
    expect(old).toHaveTextContent('No statements about the provider were recorded.')
    expect(within(old).queryByRole('button')).toBeNull()
  })

  it('revokes only after a confirmation that says it cannot be reinstated', async () => {
    const calls = installApi(
      routes({
        'GET /api/v1/decision-consents': ok({ items: [consent()], next_cursor: null }),
        'POST /api/v1/decision-consents/01JD3Y4C8V9M2Q7W5R6T0XZC01/revoke': ok(consent({ state: 'revoked' })),
      }),
    )
    renderApp('/settings/decisions')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Revoke/ }))
    const dlg = await screen.findByRole('alertdialog')
    expect(dlg).toHaveTextContent('cannot be reinstated')
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
    expect(screen.getByTestId('revoke-status')).toHaveTextContent('')
    await user.click(within(dlg).getByRole('button', { name: 'Revoke consent' }))
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/revoke'))).toBe(true)
    // The status container is always rendered; success fills it, and focus lands on the Consent heading (the Revoke button is gone).
    await waitFor(() => expect(screen.getByTestId('revoke-status')).toHaveTextContent('Consent revoked'))
    expect(screen.getByTestId('revoke-status')).toHaveTextContent('cannot be recalled')
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Consent' })).toHaveFocus())
    // The next action clears it.
    await user.click(screen.getByRole('button', { name: /Record a consent/ }))
    expect(screen.getByTestId('revoke-status')).toHaveTextContent('')
  })

  it('shows the exact statement while granting and sends fields and attestations as chosen', async () => {
    const calls = installApi(routes({ 'POST /api/v1/decision-consents': ok(consent(), 201) }))
    renderApp('/settings/decisions')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Record a consent/ }))
    const dlg = await screen.findByRole('dialog', { name: 'Record a consent' })
    const submit = within(dlg).getByRole('button', { name: 'Record consent' })
    expect(submit).toBeDisabled()
    await user.click(within(dlg).getByRole('checkbox', { name: /description/ }))
    await user.click(within(dlg).getByRole('checkbox', { name: /zero-data-retention/ }))
    const statement = within(dlg).getByTestId('consent-statement')
    expect(statement).toHaveTextContent('send these fields from each categorisation request to openrouter, a third party outside this machine: description.')
    expect(statement).toHaveTextContent('cannot recall data already sent')
    expect(statement).toHaveTextContent('Ledger cannot verify this')
    expect(submit).toBeDisabled()
    await user.click(within(dlg).getByRole('checkbox', { name: /I have read the statement/ }))
    await user.click(submit)
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ provider: 'openrouter', purpose: 'categorisation', terms: 'ledger-ui-consent-statement-1', fields: ['description'], attestations: ['zdr_only'] })
    // The dialog closes and focus returns to the button that opened it.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(screen.getByRole('button', { name: /Record a consent/ })).toHaveFocus())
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

  it('shows the statement version on a recorded consent', async () => {
    installApi(routes({ 'GET /api/v1/decision-consents': ok({ items: [consent()], next_cursor: null }) }))
    renderApp('/settings/decisions')
    expect(await screen.findByTestId('consent-01JD3Y4C8V9M2Q7W5R6T0XZC01')).toHaveTextContent('Consent statement version 1.')
  })

  it('shows an unknown state, not a guess, when the server reports no effective fields', async () => {
    installApi(
      routes({
        'GET /api/v1/decision-tasks/categorisation': ok(task({ enabled: true, provider: 'openrouter', model: 'm-1', fallback: ['openai:gpt-x'] })),
        'GET /api/v1/decision-consents': ok({ items: [consent()], next_cursor: null }),
      }),
    )
    renderApp('/settings/decisions')
    const cat = await card('categorisation')
    const summary = await cat.findByTestId('send-summary')
    expect(summary).toHaveTextContent('Fields sent: unknown')
    expect(summary).not.toHaveTextContent(/active consent covers/)
    expect(cat.queryByTestId('effective-fields')).toBeNull()
    expect(cat.queryByTestId('fallback-check')).toBeNull()
  })

  it('shows no fields, not an unknown state, when the main route reports an empty list', async () => {
    installApi(
      routes({
        'GET /api/v1/decision-tasks/categorisation': ok(
          task({ enabled: true, provider: 'openrouter', model: 'm-1', fields: [], effective_fields: [], effective_fields_by_route: [{ route: 'openrouter:m-1', fields: [] }] }),
        ),
        'GET /api/v1/decision-consents': ok({ items: [consent()], next_cursor: null }),
      }),
    )
    renderApp('/settings/decisions')
    const cat = await card('categorisation')
    const summary = await cat.findByTestId('send-summary')
    expect(summary).not.toHaveTextContent('Fields sent: unknown')
    expect(summary).not.toHaveAttribute('role', 'status')
    expect(cat.getByTestId('effective-fields')).toHaveTextContent('no fields')
    expect(summary).toHaveTextContent('openrouter:m-1')
  })

  it('shows the API-reported fields for the main route and each fallback, checked against each consent', async () => {
    installApi(
      routes({
        'GET /api/v1/decision-tasks/categorisation': ok(
          task({
            enabled: true, provider: 'openrouter', model: 'm-1', fields: [], fallback: ['openai:gpt-x', 'anthropic:c-1'],
            effective_fields: ['description', 'amount'],
            effective_fields_by_route: [
              { route: 'openrouter:m-1', fields: ['description', 'amount'] },
              { route: 'openai:gpt-x', fields: ['description', 'amount', 'merchant_name'] },
              { route: 'anthropic:c-1', fields: ['description'] },
            ],
          }),
        ),
        'GET /api/v1/decision-consents': ok({ items: [consent(), consent({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC03', provider: 'openai', fields: ['description', 'amount'] })], next_cursor: null }),
      }),
    )
    renderApp('/settings/decisions')
    const cat = await card('categorisation')
    const fb = await cat.findByTestId('fallback-check')
    expect(cat.getByTestId('effective-fields')).toHaveTextContent('description, amount')
    expect(cat.getByTestId('send-summary')).toHaveTextContent('The active consent covers description, amount.')
    expect(fb).toHaveTextContent('openai:gpt-x sends description, amount, merchant_name: the active consent does not cover merchant_name')
    expect(fb).toHaveTextContent('anthropic:c-1 sends description: no active consent, so nothing is sent')
  })

  it('shows a stored provider that is not one of the four, and keeps it unless changed', async () => {
    installApi(routes({ 'GET /api/v1/decision-tasks/alerts': ok(task({ provider: 'mystery', model: 'x' })) }))
    renderApp('/settings/decisions')
    const alerts = await card('alerts')
    const select = alerts.getByLabelText('Provider') as HTMLSelectElement
    expect(select.value).toBe('mystery')
    expect(within(select).getByRole('option', { name: 'unavailable: mystery' })).toBeInTheDocument()
    expect(alerts.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  })

  it('treats a field list as a set: a different order is not a change', async () => {
    installApi(routes({ 'GET /api/v1/decision-tasks/alerts': ok(task({ fields: ['amount', 'description'] })) }))
    renderApp('/settings/decisions')
    const alerts = await card('alerts')
    const user = userEvent.setup()
    await user.click(alerts.getByRole('checkbox', { name: /description/ }))
    await user.click(alerts.getByRole('checkbox', { name: /description/ }))
    expect(alerts.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  })

  it('keeps the saved message after the save changes the version and remounts the form', async () => {
    let version = 1
    installApi(
      routes({
        'GET /api/v1/decision-tasks/alerts': () => ok(task({ version, model: version > 1 ? 'm-9' : '' })),
        'PATCH /api/v1/decision-tasks/alerts': () => {
          version = 2
          return ok(task({ version: 2, model: 'm-9' }))
        },
      }),
    )
    renderApp('/settings/decisions')
    const alerts = await card('alerts')
    const user = userEvent.setup()
    expect(alerts.getByTestId('saved-alerts')).toHaveTextContent('')
    await user.type(alerts.getByLabelText('Model'), 'm-9')
    await user.click(alerts.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(alerts.getByText(/Version 2/)).toBeInTheDocument())
    expect(alerts.getByTestId('saved-alerts')).toHaveTextContent('Saved.')
  })

  it('offers no attestations for another provider and explains consent_exists', async () => {
    installApi(routes({ 'POST /api/v1/decision-consents': fail(409, 'consent_exists', 'exists') }))
    renderApp('/settings/decisions')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Record a consent/ }))
    const dlg = await screen.findByRole('dialog', { name: 'Record a consent' })
    await user.selectOptions(within(dlg).getByLabelText('Provider'), 'openai')
    expect(within(dlg).queryByText(/Your statements about OpenRouter/)).toBeNull()
    await user.click(within(dlg).getByRole('checkbox', { name: /amount/ }))
    await user.click(within(dlg).getByRole('checkbox', { name: /I have read the statement/ }))
    await user.click(within(dlg).getByRole('button', { name: 'Record consent' }))
    expect(await within(dlg).findByText(/an active consent already exists/)).toBeInTheDocument()
  })

  it('says plainly when no consent has ever been recorded', async () => {
    installApi(routes())
    renderApp('/settings/decisions')
    expect(await screen.findByTestId('consents-empty')).toHaveTextContent('nothing is sent to any provider')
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
