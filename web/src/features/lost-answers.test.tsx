import { act, screen, waitFor, within } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ALL_GRANTS,  fail, installApi, ok, renderApp, sess, signedIn, token, type Handler } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'
import { application, connection } from '@/features/banking/fixtures'
import { commitment } from '@/features/commitments/fixtures'
import { consent, provider, task } from '@/features/decision-settings/fixtures'
import { match, occurrence } from '@/features/matches/fixtures'

// Every confirmation dialog, once: what it says when the answer to its action is lost. A dialog added later goes here.

beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
})
afterEach(() => {
  act(() => onlineManager.setOnline(true))
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const page = (items: unknown[]) => ok({ items, next_cursor: null })
const press = async (user: UserEvent, name: string | RegExp) => user.click(await screen.findByRole('button', { name }))
const pick = async (user: UserEvent, menu: string | RegExp, item: string | RegExp) => {
  await press(user, menu)
  await user.click(await screen.findByRole('menuitem', { name: item }))
}

interface Case {
  dialog: string
  path: string
  grants?: string[]
  routes: Record<string, Handler>
  /** The request whose answer is lost. */
  action: string
  open: (user: UserEvent) => Promise<void>
  confirm: string
  check: string
  /** Its save waits for the network while there is none, and the dialog says so. */
  waits?: boolean
}

const TOKEN = token()
const SESSION = sess({ id: '01JD3Y4C8V9M2Q7W5R6T0XZB02', user_agent: 'Other/2' })
const twoFactor = { 'GET /api/v1/auth/two-factor': ok({ enabled: true, method: 'totp', enabled_at: '2026-11-01T10:00:00Z', recovery_codes_remaining: 3, required: false, pending_enrollment_until: null }) }
const factor = (button: string) => async (user: UserEvent) => {
  await press(user, button)
  await user.type(within(await screen.findByRole('alertdialog')).getByLabelText('Current code from your authenticator'), '123456')
}
const secrets = { version: 1, updated_at: null, pinned: [], apply_state: { state: 'applied' }, enabled: false, url: '', api_key_set: true, api_key_set_at: '2026-11-20T10:00:00Z', api_key_source: 'api', api_key_state: 'ok', country: '', timeout: '5s', sources: { api_key: 'api' } }
const enrichment = { 'GET /api/v1/settings/merchant_enrichment': ok(secrets) }
const decisions: Record<string, Handler> = { 'GET /api/v1/decision-consents': page([consent()]) }
for (const p of ['openrouter', 'openai', 'anthropic', 'typesafe']) decisions['GET /api/v1/decision-providers/' + p] = ok(provider({ api_key_set: true, api_key_source: 'api', sources: { api_key: 'api' } }))
for (const t of ['categorisation', 'label_suggestion', 'alerts', 'payment_matching']) decisions['GET /api/v1/decision-tasks/' + t] = ok(task({ sources: { timeout: 'api' } }))
const app = { ...application({ name: 'personal' }), id: '01JD3Y4C8V9M2Q7W5R6T0XZAP1', source: 'api', version: 2, enabled: true, private_key_state: 'ok', apply_state: { state: 'applied' }, account_access: 'all' }
const apps = { 'GET /api/v1/bank-applications': ok({ items: [app] }), 'GET /api/v1/bank-connections': page([]), 'GET /api/v1/settings/deployment': page([]) }
const bank = connection()
const rule = (over = {}) => ({ id: 'r1', name: 'Streaming', expression: "tx.description contains 'x'", purpose: 'matching', confirming: false, priority: 100, enabled: true, archived: false, archived_at: null, version: 1, created_at: '2026-11-21T10:00:00Z', updated_at: '2026-11-21T10:00:00Z', last_run: null, ...over })
const ruleRoutes = (over = {}) => ({ 'GET /api/v1/rules/r1': ok(rule(over)), 'GET /api/v1/rules': page([rule(over)]) })
const RULES = [...ALL_GRANTS, 'rules:read', 'rules:write']
const merchant = { id: 'm1', display_name: 'Lidl', archived: false, archived_at: null, merged_into: null, aliases: [], usage: { decisions: 0, assignments: 0, merged: 0, transactions: 0 }, version: 1, created_at: '2026-11-21T10:00:00Z', updated_at: '2026-11-21T10:00:00Z' }
const confirmed = match('a', { state: 'confirmed', needs_review: true })

const CASES: Case[] = [
  {
    dialog: 'revoke your token', path: '/account/tokens', routes: { 'GET /api/v1/auth/tokens': page([TOKEN]) }, action: 'DELETE /api/v1/auth/tokens/' + TOKEN.id,
    open: (u) => press(u, /^Revoke/), confirm: 'Revoke token', check: 'It is not known whether this token was revoked: check the list before you try again.',
  },
  {
    dialog: "revoke anybody's token", path: '/admin/tokens', routes: { 'GET /api/v1/tokens': page([TOKEN]), 'GET /api/v1/users': page([]) }, action: 'DELETE /api/v1/tokens/' + TOKEN.id,
    open: (u) => press(u, /^Revoke/), confirm: 'Revoke token', check: 'It is not known whether this token was revoked: check the list before you try again.',
  },
  {
    dialog: 'end a session', path: '/account/sessions', routes: { 'GET /api/v1/auth/sessions': ok({ items: [SESSION] }) }, action: 'DELETE /api/v1/auth/sessions/' + SESSION.id,
    open: (u) => press(u, /^End the session on/), confirm: 'End session', check: 'It is not known whether this session was ended: check the list before you try again.',
  },
  {
    dialog: 'end all other sessions', path: '/account/sessions', routes: { 'GET /api/v1/auth/sessions': ok({ items: [SESSION] }) }, action: 'POST /api/v1/auth/sessions/end-others',
    open: (u) => press(u, 'End all other sessions'), confirm: 'End other sessions', check: 'It is not known whether the other sessions were ended: check the list before you try again.',
  },
  {
    dialog: 'unlink single sign-on', path: '/account/security',
    routes: { ...twoFactor, 'GET /api/v1/auth/oidc/link': ok({ configured: true, linked: true, provider: 'Test IdP', subject: null, email: null, created_at: '2026-11-21T10:00:00Z', last_used_at: null }) },
    action: 'DELETE /api/v1/auth/oidc/link', open: (u) => press(u, 'Unlink'), confirm: 'Unlink', check: 'It is not known whether single sign-on was unlinked: check this page before you try again.',
  },
  {
    dialog: 'turn off two-factor', path: '/account/security', routes: twoFactor, action: 'DELETE /api/v1/auth/two-factor',
    open: factor('Turn off two-factor'), confirm: 'Turn off', check: 'It is not known whether two-factor was turned off: check this page before you try again.',
  },
  {
    dialog: 'replace recovery codes', path: '/account/security', routes: twoFactor, action: 'POST /api/v1/auth/two-factor/recovery-codes',
    open: factor('New recovery codes'), confirm: 'Replace codes', check: 'It is not known whether your codes were replaced, and new ones cannot be shown again. Replace them again before you rely on a recovery code.',
  },
  {
    dialog: 'clear a secret', path: '/admin/settings/merchant_enrichment', routes: enrichment, action: 'PATCH /api/v1/settings/merchant_enrichment',
    open: (u) => press(u, 'Clear API key'), confirm: 'Clear secret', check: 'It is not known whether the secret was cleared: check its row before you try again.',
  },
  {
    dialog: 'reset settings', path: '/admin/settings/merchant_enrichment', routes: enrichment, action: 'DELETE /api/v1/settings/merchant_enrichment',
    open: (u) => press(u, 'Reset stored values'), confirm: 'Reset stored values', check: 'It is not known whether the stored values were reset: check them on this page before you try again.',
  },
  {
    dialog: 'clear a provider key', waits: true, path: '/settings/decisions', routes: decisions, action: 'PATCH /api/v1/decision-providers/openai',
    open: (u) => pick(u, 'Actions for OpenAI', 'Clear stored key'), confirm: 'Clear key', check: "It is not known whether the key was cleared: check the provider's key before you try again.",
  },
  {
    dialog: 'reset a provider', waits: true, path: '/settings/decisions', routes: decisions, action: 'DELETE /api/v1/decision-providers/openai',
    open: (u) => pick(u, 'Actions for OpenAI', /Reset/), confirm: 'Reset', check: 'It is not known whether the provider was reset: check it before you try again.',
  },
  {
    dialog: 'reset a task', waits: true, path: '/settings/decisions?tab=tasks', routes: decisions, action: 'DELETE /api/v1/decision-tasks/alerts',
    open: (u) => pick(u, /^Actions for Alert/, /Reset/), confirm: 'Reset', check: 'It is not known whether the task was reset: check it before you try again.',
  },
  {
    dialog: 'revoke a consent', waits: true, path: '/settings/decisions?tab=consents', routes: decisions, action: `POST /api/v1/decision-consents/${consent().id}/revoke`,
    open: (u) => press(u, /^Revoke/), confirm: 'Revoke consent', check: 'It is not known whether the consent was revoked: treat it as still given until the list shows otherwise.',
  },
  {
    dialog: 'disable a bank application', path: '/admin/bank-applications', routes: apps, action: 'PATCH /api/v1/bank-applications/' + app.name,
    open: (u) => pick(u, /personal, stored here/, /^Disable/), confirm: 'Disable application', check: 'It is not known whether the application was disabled: check the list before you try again.',
  },
  {
    dialog: 'delete a bank application', path: '/admin/bank-applications', routes: apps, action: 'DELETE /api/v1/bank-applications/' + app.name,
    open: (u) => pick(u, /personal, stored here/, /^Delete/), confirm: 'Delete application', check: 'It is not known whether the application was deleted: check the list before you try again.',
  },
  {
    dialog: 'disconnect a bank', path: '/connections', routes: { 'GET /api/v1/bank-connections': page([bank]), 'GET /api/v1/bank-applications': ok({ items: [] }) }, action: `POST /api/v1/bank-connections/${bank.id}/disconnect`,
    open: (u) => pick(u, `Actions for ${bank.institution.name}`, 'Disconnect'), confirm: 'Disconnect bank', check: 'It is not known whether this bank was disconnected: check this page before you try again.',
  },
  {
    dialog: 'delete a commitment', path: '/commitments/c-rent', routes: { 'GET /api/v1/commitments/c-rent': ok(commitment()) }, action: 'DELETE /api/v1/commitments/c-rent',
    open: (u) => press(u, 'Delete commitment'), confirm: 'Delete commitment', check: 'It is not known whether the commitment was deleted: check the list of commitments before you try again.',
  },
  {
    dialog: 'unmatch', path: '/matches', action: 'POST /api/v1/payment-matches/a/unmatch',
    routes: {
      'GET /api/v1/payment-matches': (r) => page(r.query.getAll('state').includes('confirmed') && r.query.get('needs_review') !== 'false' ? [confirmed] : []),
      'GET /api/v1/payment-matches/a': ok(confirmed),
      'GET /api/v1/payment-matches/counts': ok({ to_review: 1, confirmed: 1, closed: 0 }),
      'GET /api/v1/occurrences/occ-a': ok(occurrence('a')),
      'GET /api/v1/commitments/c-a': ok({ id: 'c-a', name: 'Rent' }),
    },
    open: (u) => press(u, 'Unmatch…'),
    confirm: 'Unmatch now', check: 'It is not known whether this was unmatched: check the match and its occurrence before you try again.',
  },
  {
    dialog: 'make a rule confirming', waits: true, path: '/admin/rules/r1', grants: RULES, routes: ruleRoutes(), action: 'PATCH /api/v1/rules/r1',
    open: async (u) => {
      await u.click(await screen.findByRole('switch', { name: 'Confirming' }))
      await press(u, 'Save changes')
    },
    confirm: 'Make it confirming', check: 'It is not known whether the change was saved: check the rule before you try again.',
  },
  {
    dialog: 'unarchive a confirming rule', waits: true, path: '/admin/rules/r1', grants: RULES, routes: ruleRoutes({ archived: true, confirming: true }), action: 'POST /api/v1/rules/r1/unarchive',
    open: (u) => press(u, 'Unarchive'), confirm: 'Unarchive the rule', check: 'It is not known whether the rule was unarchived: check it before you try again.',
  },
  {
    dialog: 'delete a rule', path: '/admin/rules/r1', grants: RULES, routes: ruleRoutes(), action: 'DELETE /api/v1/rules/r1',
    open: (u) => press(u, 'Delete'), confirm: 'Delete rule', check: 'It is not known whether the rule was deleted: check the list of rules before you try again.',
  },
  {
    dialog: 'delete a merchant', path: '/merchants/m1', routes: { 'GET /api/v1/merchants/m1': ok(merchant), 'GET /api/v1/merchants': page([merchant]), 'GET /api/v1/transactions': page([]) }, action: 'DELETE /api/v1/merchants/m1',
    open: (u) => pick(u, /^Actions for Lidl/, /^Delete/), confirm: 'Delete Lidl', check: 'It is not known whether the merchant was deleted: check the list of merchants before you try again.',
  },
]

describe('a confirmation whose answer is lost', () => {
  it.each(CASES)('$dialog: says that it is not confirmed, and what to check', async (c) => {
    const user = userEvent.setup()
    let lost = false
    const calls = installApi({
      ...signedIn(undefined, c.grants),
      ...c.routes,
      [c.action]: () => {
        lost = true
        return fail(500, 'internal', 'boom')
      },
    })
    renderApp(c.path)
    await c.open(user)
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: c.confirm }))
    await waitFor(() => expect(lost, calls.map((x) => x.method + ' ' + x.path).join('\n')).toBe(true))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(`Not confirmed: boom. ${c.check}`)
    expect(dialog).not.toHaveTextContent(/Nothing was changed|failed/i)
  })
})

const WAITING = 'Waiting for the network: this try has not been sent yet.'

describe('a confirmation while its save waits for the network', () => {
  it.each(CASES.filter((c) => c.waits))('$dialog: says that it has not been sent', async (c) => {
    const user = userEvent.setup()
    const calls = installApi({ ...signedIn(undefined, c.grants), ...c.routes, [c.action]: fail(500, 'internal', 'boom') })
    const sent = () => calls.filter((x) => `${x.method} ${x.path}` === c.action)
    renderApp(c.path)
    await c.open(user)
    const dialog = await screen.findByRole('alertdialog')
    act(() => onlineManager.setOnline(false))
    await user.click(within(dialog).getByRole('button', { name: c.confirm }))
    expect(await within(dialog).findByText(WAITING)).toBeInTheDocument()
    expect(sent()).toHaveLength(0)
    await act(async () => onlineManager.setOnline(true))
    await waitFor(() => expect(sent()).toHaveLength(1))
    await waitFor(() => expect(within(dialog).queryByText(WAITING)).toBeNull())
  })

  it('end a commitment: says that it has not been sent', async () => {
    const user = userEvent.setup()
    const calls = installApi({ ...signedIn(), 'GET /api/v1/commitments/c-rent': ok(commitment()), 'PATCH /api/v1/commitments/c-rent': fail(500, 'internal', 'boom') })
    renderApp('/commitments/c-rent')
    await press(user, 'End commitment')
    const dialog = await screen.findByRole('dialog')
    const date = within(dialog).getByLabelText('End date')
    await user.clear(date)
    await user.type(date, '2099-01-31')
    act(() => onlineManager.setOnline(false))
    await user.click(within(dialog).getByRole('button', { name: 'End commitment' }))
    expect(await within(dialog).findByText(WAITING)).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
    await act(async () => onlineManager.setOnline(true))
    expect(await within(dialog).findByText(/^Not confirmed: boom\./)).toBeInTheDocument()
  })
})

// The one rule behind all of them: only an answer that does not say what became of the request is "not confirmed".
describe('what counts as a lost answer in a confirmation', () => {
  const c = CASES[0]!
  const lost = 'Not confirmed: '
  it.each<[string, Handler, string]>([
    ['no answer', () => Promise.reject(new TypeError('the connection was reset')), `${lost}there is no connection to the server. ${c.check}`],
    ['a 404 that is not Ledger\'s', { status: 404, json: {} }, `${lost}The request failed. ${c.check}`],
    ['a refusal', fail(409, 'conflict', 'The server said no.'), 'The server said no.'],
  ])('%s', async (_, reply, said) => {
    const user = userEvent.setup()
    installApi({ ...signedIn(), ...c.routes, [c.action]: reply })
    renderApp(c.path)
    await c.open(user)
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: c.confirm }))
    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent(said)
    if (!said.startsWith(lost)) expect(alert).not.toHaveTextContent('Not confirmed')
  })
})
