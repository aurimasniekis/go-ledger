import { act, screen, waitFor, within } from '@testing-library/react'
import { onlineManager, QueryClient } from '@tanstack/react-query'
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
const me = { id: '01JD3Y4C8V9M2Q7W5R6T0XZBNA', username: 'alice', display_name: 'Alice', role: 'administrator', disabled: false, disabled_at: null, two_factor_enabled: false, sso_linked: false, last_sign_in_at: null, password_changed_at: null, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z', version: 1 }
const other = { ...me, id: '01JD3Y4C8V9M2Q7W5R6T0XZBOB', username: 'carol' }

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
  {
    dialog: 'disable your own account', path: '/admin/users', routes: { 'GET /api/v1/users': page([me, other]), ['GET /api/v1/users/' + me.id]: ok(me) }, action: 'PATCH /api/v1/users/' + me.id,
    open: (u) => pick(u, 'Actions for alice', 'Disable'), confirm: 'Disable my account', check: 'It is not known whether your account was disabled: reload the page to check.',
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

  const waitingCases = CASES.filter((c) => c.waits)
  /** Presses confirm while there is no network. */
  const confirmOffline = async (user: UserEvent, c: Case) => {
    await c.open(user)
    const dialog = await screen.findByRole('alertdialog')
    act(() => onlineManager.setOnline(false))
    await user.click(within(dialog).getByRole('button', { name: c.confirm }))
    await within(dialog).findByText(WAITING)
    return dialog
  }

  it.each(waitingCases.flatMap((c) => ['Cancel', 'Escape'].map((by) => ({ ...c, by }))))('$dialog: $by gives it up, and it is never sent', async (c) => {
    const user = userEvent.setup()
    const calls = installApi({ ...signedIn(undefined, c.grants), ...c.routes, [c.action]: fail(500, 'internal', 'boom') })
    renderApp(c.path)
    const dialog = await confirmOffline(user, c)
    if (c.by === 'Cancel') await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    else await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await act(async () => onlineManager.setOnline(true))
    await new Promise((r) => setTimeout(r, 50))
    expect(calls.filter((x) => `${x.method} ${x.path}` === c.action)).toHaveLength(0)
  })

  it.each(waitingCases)('$dialog: opens again as new, and sends once', async (c) => {
    const user = userEvent.setup()
    const calls = installApi({ ...signedIn(undefined, c.grants), ...c.routes, [c.action]: fail(500, 'internal', 'boom') })
    renderApp(c.path)
    const first = await confirmOffline(user, c)
    await user.click(within(first).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await act(async () => onlineManager.setOnline(true))
    // The rule's form keeps what was typed, so its question is asked by the same button.
    if (c.dialog === 'make a rule confirming') await press(user, 'Save changes')
    else await c.open(user)
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).queryByText(WAITING)).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: c.confirm }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Not confirmed: boom.')
    expect(calls.filter((x) => `${x.method} ${x.path}` === c.action)).toHaveLength(1)
  })

  it.each(waitingCases)('$dialog: a second try after a lost answer is not offered as cancelled', async (c) => {
    const user = userEvent.setup()
    const calls = installApi({ ...signedIn(undefined, c.grants), ...c.routes, [c.action]: fail(500, 'internal', 'boom') })
    const sent = () => calls.filter((x) => `${x.method} ${x.path}` === c.action)
    renderApp(c.path)
    await c.open(user)
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: c.confirm }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Not confirmed: boom.')
    act(() => onlineManager.setOnline(false))
    await user.click(within(dialog).getByRole('button', { name: c.confirm }))
    await within(dialog).findByText(WAITING)
    expect(within(dialog).getByRole('alert')).toHaveTextContent(`Not confirmed: an earlier try got no answer. ${c.check} Closing drops only the try that waits.`)
    expect(within(dialog).queryByRole('button', { name: 'Cancel' })).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await act(async () => onlineManager.setOnline(true))
    await new Promise((r) => setTimeout(r, 50))
    expect(sent()).toHaveLength(1)
  })

  it.each(waitingCases)('$dialog: once the request is out, Cancel and Escape do nothing', async (c) => {
    const user = userEvent.setup()
    const calls = installApi({ ...signedIn(undefined, c.grants), ...c.routes, [c.action]: () => new Promise<never>(() => {}) })
    renderApp(c.path)
    const dialog = await confirmOffline(user, c)
    await act(async () => onlineManager.setOnline(true))
    await waitFor(() => expect(calls.some((x) => `${x.method} ${x.path}` === c.action)).toBe(true))
    await waitFor(() => expect(within(dialog).queryByText(WAITING)).toBeNull())
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  const EARLIER = /an earlier try got no answer/
  const waitingAgain = async (user: UserEvent, dialog: HTMLElement, confirm: string) => {
    act(() => onlineManager.setOnline(false))
    await user.click(within(dialog).getByRole('button', { name: confirm }))
    await within(dialog).findByText(WAITING)
  }
  /** The waiting try is the only one of its question: it can be cancelled, and nothing is said about an earlier one. */
  const expectCancel = (dialog: HTMLElement) => {
    expect(within(dialog).queryByText(EARLIER)).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled()
    expect(within(dialog).queryByRole('button', { name: 'Close' })).toBeNull()
  }
  /** Loses the answer to the first try and closes the question. */
  const loseAndClose = async (user: UserEvent, confirm: string) => {
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: confirm }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Not confirmed:')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  }

  it('a lost archive is not an earlier try of unarchiving, though one save does both', async () => {
    const user = userEvent.setup()
    let archived = false
    const now = () => rule({ confirming: true, archived, version: archived ? 2 : 1 })
    installApi({
      ...signedIn(undefined, RULES),
      'GET /api/v1/rules/r1': () => ok(now()),
      'GET /api/v1/rules': () => page([now()]),
      'POST /api/v1/rules/r1/archive': () => {
        archived = true
        return fail(502, 'bad_gateway', 'boom')
      },
    })
    renderApp('/admin/rules/r1')
    await press(user, 'Archive')
    await press(user, 'Unarchive')
    const dialog = await screen.findByRole('alertdialog')
    await waitingAgain(user, dialog, 'Unarchive the rule')
    expectCancel(dialog)
  })

  it.each([
    { how: 'found done', keyAfter: false, said: undefined },
    { how: 'found changed', keyAfter: true, said: 'Not reset:' },
  ])('a lost reset is over once what stands has been read ($how)', async ({ keyAfter, said }) => {
    const user = userEvent.setup()
    const key = { api_key_set: true, api_key_source: 'api', sources: { api_key: 'api' } } as const
    let stored = provider({ ...key })
    const c = byName('reset a provider')
    installApi({
      ...signedIn(), ...c.routes,
      'GET /api/v1/decision-providers/openai': () => ok(stored),
      [c.action]: () => {
        stored = keyAfter ? provider({ ...key, version: 2 }) : provider({ version: 2 })
        return fail(502, 'bad_gateway', 'boom')
      },
    })
    const client = new QueryClient()
    renderApp(c.path, client)
    await c.open(user)
    const first = await screen.findByRole('alertdialog')
    await user.click(within(first).getByRole('button', { name: 'Reset' }))
    expect(await within(first).findByRole('alert')).toHaveTextContent('Not confirmed:')
    await waitFor(() => expect(client.isFetching()).toBe(0))
    // The press that finds the newer version reads what stands.
    await user.click(within(first).getByRole('button', { name: 'Reset' }))
    if (said) {
      await within(first).findByText(said, { exact: false })
      await waitingAgain(user, first, 'Reset')
      expectCancel(first)
      return
    }
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    // A new key is stored, and the reset is asked for again.
    stored = provider({ ...key, version: 3 })
    await act(() => client.invalidateQueries())
    await c.open(user)
    const second = await screen.findByRole('alertdialog')
    await waitingAgain(user, second, 'Reset')
    expectCancel(second)
  })

  it.each(['make a rule confirming', 'unarchive a confirming rule'])('%s: closing over a lost answer reads the rule again', async (name) => {
    const user = userEvent.setup()
    const c = byName(name)
    const calls = installApi({ ...signedIn(undefined, c.grants), ...c.routes, [c.action]: fail(502, 'bad_gateway', 'boom') })
    const reads = () => calls.filter((x) => x.method === 'GET' && x.path === '/api/v1/rules/r1').length
    // Nothing is read again by itself when the network returns: only what the dialog asks for.
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    renderApp(c.path, client)
    await c.open(user)
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: c.confirm }))
    await within(dialog).findByText(/Not confirmed:/)
    await waitFor(() => expect(client.isFetching()).toBe(0))
    await waitingAgain(user, dialog, c.confirm)
    const before = reads()
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await act(async () => onlineManager.setOnline(true))
    await waitFor(() => expect(reads()).toBeGreaterThan(before))
  })

  it('a lost revocation belongs to its consent, not to the next one asked about', async () => {
    const user = userEvent.setup()
    const c = byName('revoke a consent')
    const other = consent({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC02', provider: 'openai' })
    installApi({ ...signedIn(), ...c.routes, 'GET /api/v1/decision-consents': page([consent(), other]), [c.action]: fail(502, 'bad_gateway', 'boom') })
    renderApp(c.path)
    const revoke = (provider: string) => press(user, new RegExp('^Revoke the ' + provider))
    await revoke('OpenRouter')
    await loseAndClose(user, c.confirm)

    await revoke('OpenAI')
    const second = await screen.findByRole('alertdialog')
    await waitingAgain(user, second, c.confirm)
    expectCancel(second)
    await user.click(within(second).getByRole('button', { name: 'Cancel' }))
    await act(async () => onlineManager.setOnline(true))

    await revoke('OpenRouter')
    const again = await screen.findByRole('alertdialog')
    await waitingAgain(user, again, c.confirm)
    expect(within(again).getByRole('alert')).toHaveTextContent(EARLIER)
  })

  // The press and the network's return in one turn: the screen still says that it waits.
  it.each(waitingCases)('$dialog: a Cancel as the network returns either drops the try or does nothing', async (c) => {
    const user = userEvent.setup()
    const calls = installApi({ ...signedIn(undefined, c.grants), ...c.routes, [c.action]: () => new Promise<never>(() => {}) })
    const sent = () => calls.filter((x) => `${x.method} ${x.path}` === c.action).length
    renderApp(c.path)
    const dialog = await confirmOffline(user, c)
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' })
    await act(async () => {
      onlineManager.setOnline(true)
      cancel.click()
    })
    await new Promise((r) => setTimeout(r, 50))
    expect(sent()).toBe(screen.queryByRole('alertdialog') ? 1 : 0)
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
    ['an answer cut off half way', { cut: true }, `${lost}there is no connection to the server. ${c.check}`],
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

// A second press, or a request the browser sent twice, meets a newer version that may be the person's own doing.

const byName = (dialog: string) => CASES.find((c) => c.dialog === dialog)!
const MOVED = fail(409, 'version_conflict', 'the object was changed by another request')
const off = { api_key_set: false, api_key_source: undefined, api_key_state: undefined, sources: {} }
const gone = { ...bank, status: 'disconnected', version: bank.version + 1 }
const unmatched = { ...confirmed, state: 'rejected', needs_review: false, version: confirmed.version + 1, history: [{ ...confirmed.history[0], action: 'unmatched' }] }
const BANK = `GET /api/v1/bank-connections/${bank.id}`

/** The reads that show the wanted state, and what is then said. */
const STANDS: { dialog: string; read: Record<string, Handler>; said: string }[] = [
  { dialog: 'disconnect a bank', read: { [BANK]: ok(gone) }, said: 'This bank is already disconnected.' },
  { dialog: 'clear a secret', read: { 'GET /api/v1/settings/merchant_enrichment': ok({ ...secrets, ...off, version: 2 }) }, said: 'The API key is already cleared.' },
  { dialog: 'reset settings', read: { 'GET /api/v1/settings/merchant_enrichment': ok({ ...secrets, ...off, version: 2 }) }, said: 'These settings already hold no values stored here.' },
  { dialog: 'clear a provider key', read: { 'GET /api/v1/decision-providers/openai': ok(provider({ ...off, version: 2 })) }, said: 'The OpenAI key is already cleared.' },
  { dialog: 'reset a provider', read: { 'GET /api/v1/decision-providers/openai': ok(provider({ ...off, version: 2 })) }, said: 'OpenAI is already at its defaults.' },
  { dialog: 'reset a task', read: { 'GET /api/v1/decision-tasks/alerts': ok(task({ sources: {}, version: 2 })) }, said: 'Alert wording is already at its defaults.' },
  { dialog: 'disable a bank application', read: { 'GET /api/v1/bank-applications/personal': ok({ ...app, enabled: false, version: 3 }) }, said: 'personal is already disabled.' },
  { dialog: 'delete a bank application', read: { 'GET /api/v1/bank-applications/personal': fail(404, 'not_found', 'no such application') }, said: 'There is no bank application called personal any more. It was deleted or renamed: check the list.' },
  { dialog: 'make a rule confirming', read: { 'GET /api/v1/rules/r1': ok(rule({ confirming: true, version: 2 })) }, said: 'This rule is already confirming.' },
  { dialog: 'unarchive a confirming rule', read: { 'GET /api/v1/rules/r1': ok(rule({ confirming: true, version: 2 })) }, said: 'This rule is already unarchived.' },
  { dialog: 'unmatch', read: { 'GET /api/v1/payment-matches/a': ok(unmatched) }, said: 'This match is already unmatched.' },
]

/** The same, with nothing changed that was asked for. */
const UNCHANGED: Record<string, Record<string, Handler>> = { 'disconnect a bank': { [BANK]: ok(bank) }, 'disable a bank application': { 'GET /api/v1/bank-applications/personal': ok(app) } }

async function pressConfirm(c: Case, routes: Record<string, Handler>) {
  const user = userEvent.setup()
  const calls = installApi({ ...signedIn(undefined, c.grants), ...c.routes, ...routes })
  renderApp(c.path)
  await c.open(user)
  const dialog = await screen.findByRole('alertdialog')
  const confirm = () => user.click(within(dialog).getByRole('button', { name: c.confirm }))
  return { user, dialog, confirm, sent: () => calls.filter((x) => `${x.method} ${x.path}` === c.action) }
}

describe('a confirmation refused for a newer version', () => {
  // The first press can meet it: a browser sends a request again when a reused connection is reset.
  it.each(STANDS)('$dialog: says that the wanted state already stands, and ends the question', async ({ dialog, read, said }) => {
    const c = byName(dialog)
    let moved = false
    const after = Object.fromEntries(
      Object.entries(read).map(([k, v]): [string, Handler] => [k, (r) => {
        const h = (moved ? v : c.routes[k]) ?? fail(404, 'not_found', k)
        return typeof h === 'function' ? h(r) : h
      }]),
    )
    const p = await pressConfirm(c, { ...after, [c.action]: () => ((moved = true), MOVED) })
    await p.confirm()
    expect(await screen.findByText(said)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(p.sent()).toHaveLength(1)
  })

  it.each(STANDS.filter((s) => !s.dialog.startsWith('delete')))('$dialog: otherwise says what stands, blaming nobody', async ({ dialog }) => {
    const c = byName(dialog)
    const p = await pressConfirm(c, { ...UNCHANGED[dialog], [c.action]: MOVED })
    await p.confirm()
    const alert = await within(p.dialog).findByRole('alert')
    expect(alert).toHaveTextContent(/^Not [a-z ]+: .+ changed since this page was read\. /)
    expect(alert).not.toHaveTextContent(/someone|elsewhere/i)
    expect(p.sent()).toHaveLength(1)
  })

  it('says "Not confirmed" when what stands cannot be read', async () => {
    const c = byName('disconnect a bank')
    const p = await pressConfirm(c, { [BANK]: fail(500, 'internal', 'boom'), [c.action]: MOVED })
    await p.confirm()
    expect(await within(p.dialog).findByRole('alert')).toHaveTextContent(`Not confirmed: the latest state could not be read. ${c.check}`)
  })

  it('reads before it sends a version that moved since a try with no answer', async () => {
    const c = byName('disconnect a bank')
    let stored = false
    const p = await pressConfirm(c, {
      'GET /api/v1/bank-connections': () => page([stored ? gone : bank]),
      [BANK]: () => ok(stored ? gone : bank),
      [c.action]: () => ((stored = true), { cut: true }),
    })
    await p.confirm()
    await within(p.dialog).findByRole('alert')
    await p.confirm()
    expect(await screen.findByText('This bank is already disconnected.')).toBeInTheDocument()
    expect(p.sent()).toHaveLength(1)
  })
})

// A question is answered for the version it was asked about. These follow the list behind them, which can move on.
const newer = { ...bank, version: bank.version + 1 }
const theirs = {
  provider: provider({ api_key_set: true, api_key_source: 'api', sources: { api_key: 'api' }, version: 2 }),
  task: task({ sources: { timeout: 'api' }, version: 2 }),
  app: { ...app, version: 3 },
  match: { ...confirmed, version: confirmed.version + 1 },
  merchant: { ...merchant, version: 2 },
  me: { ...me, version: 2 },
}
const appNow = 'GET /api/v1/bank-applications/' + app.name
/** What each read answers once somebody else has changed the object. */
const MOVED_ON: Record<string, Record<string, Handler>> = {
  'disconnect a bank': { 'GET /api/v1/bank-connections': page([newer]), [BANK]: ok(newer) },
  'clear a provider key': { 'GET /api/v1/decision-providers/openai': ok(theirs.provider) },
  'reset a provider': { 'GET /api/v1/decision-providers/openai': ok(theirs.provider) },
  'reset a task': { 'GET /api/v1/decision-tasks/alerts': ok(theirs.task) },
  'disable a bank application': { 'GET /api/v1/bank-applications': ok({ items: [theirs.app] }), [appNow]: ok(theirs.app) },
  'delete a bank application': { 'GET /api/v1/bank-applications': ok({ items: [theirs.app] }), [appNow]: ok(theirs.app) },
  unmatch: {
    'GET /api/v1/payment-matches': (r) => page(r.query.getAll('state').includes('confirmed') && r.query.get('needs_review') !== 'false' ? [theirs.match] : []),
    'GET /api/v1/payment-matches/a': ok(theirs.match),
  },
  'delete a merchant': { 'GET /api/v1/merchants/m1': ok(theirs.merchant), 'GET /api/v1/merchants': page([theirs.merchant]) },
  'disable your own account': { 'GET /api/v1/users': page([theirs.me, other]), ['GET /api/v1/users/' + me.id]: ok(theirs.me) },
}
const SAID = /^Not [a-z ]+: .+ changed since this page was read\. /

async function behind(name: string, action: Handler) {
  const c = byName(name)
  const at = { moved: false, down: false }
  const reads = Object.fromEntries(
    Object.entries(MOVED_ON[name]!).map(([k, v]): [string, Handler] => [k, (r) => {
      if (at.down) return fail(500, 'internal', 'down')
      const h = (at.moved ? v : c.routes[k]) ?? fail(404, 'not_found', k)
      return typeof h === 'function' ? h(r) : h
    }]),
  )
  const user = userEvent.setup()
  const calls = installApi({ ...signedIn(undefined, c.grants), ...c.routes, ...reads, [c.action]: action })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  renderApp(c.path, client)
  await c.open(user)
  const dialog = await screen.findByRole('alertdialog')
  return {
    c,
    at,
    dialog,
    confirm: () => user.click(within(dialog).getByRole('button', { name: c.confirm })),
    reread: () => act(() => client.invalidateQueries()),
    sent: () => calls.filter((x) => `${x.method} ${x.path}` === c.action),
  }
}

describe('a confirmation never takes a newer version without saying so', () => {
  it.each(Object.keys(MOVED_ON))('%s: refused and not read, then pressed again', async (name) => {
    const p = await behind(name, () => {
      p.at.moved = p.at.down = true
      return MOVED
    })
    await p.confirm()
    const alert = await within(p.dialog).findByRole('alert')
    expect(alert).toHaveTextContent(`Not confirmed: the latest state could not be read. ${p.c.check}`)
    p.at.down = false
    await p.reread()
    await p.confirm()
    await waitFor(() => expect(within(p.dialog).getByRole('alert')).toHaveTextContent(SAID))
    expect(p.sent()).toHaveLength(1)
  })

  it.each(Object.keys(MOVED_ON))('%s: the list behind the question is read again', async (name) => {
    const p = await behind(name, fail(409, 'conflict', 'The server said no.'))
    p.at.moved = true
    await p.reread()
    await p.confirm()
    expect(await within(p.dialog).findByRole('alert')).toHaveTextContent(SAID)
    expect(p.sent()).toHaveLength(0)
    // Said once: the next press is about what was said.
    await p.confirm()
    await waitFor(() => expect(within(p.dialog).getByRole('alert')).toHaveTextContent('The server said no.'))
    expect(p.sent()).toHaveLength(1)
  })
})

describe('after a lost answer', () => {
  it.each(['make a rule confirming', 'unarchive a confirming rule'])('%s: the rule is read again, and the page shows it', async (name) => {
    const c = byName(name)
    let stored = false
    const before = c.routes['GET /api/v1/rules/r1']!
    const p = await pressConfirm(c, {
      'GET /api/v1/rules/r1': () => (stored ? ok(rule({ confirming: true, version: 2 })) : (before as ReturnType<typeof ok>)),
      [c.action]: () => ((stored = true), fail(502, 'bad_gateway', 'boom')),
    })
    await p.confirm()
    expect(await screen.findByText('Your earlier save was stored. There is nothing left to save.')).toBeInTheDocument()
    expect(screen.queryByText(/This rule is archived/)).toBeNull()
    expect(screen.getByRole('main', { hidden: true })).not.toHaveTextContent('It may be saved')
    await p.confirm()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(p.sent()).toHaveLength(1)
  })

  it('a rule page gives the dialog\'s instruction, not another', async () => {
    const c = byName('unarchive a confirming rule')
    const p = await pressConfirm(c, { [c.action]: fail(502, 'bad_gateway', 'boom') })
    await p.confirm()
    await within(p.dialog).findByRole('alert')
    expect(screen.getByRole('main', { hidden: true })).not.toHaveTextContent('reload the rule')
  })

  it('unmatch: the card that replaces the match says that it was unmatched', async () => {
    const c = byName('unmatch')
    let stored = false
    const list = c.routes['GET /api/v1/payment-matches'] as Extract<Handler, (...a: never[]) => unknown>
    const p = await pressConfirm(c, {
      'GET /api/v1/payment-matches': (r) => (stored ? page([]) : list(r)),
      'GET /api/v1/payment-matches/a': () => ok(stored ? unmatched : confirmed),
      [c.action]: () => ((stored = true), { cut: true }),
    })
    await p.confirm()
    expect(await screen.findByText('Your Unmatch got no answer. The match is unmatched now, perhaps by it.')).toBeInTheDocument()
    expect(screen.getByRole('main')).not.toHaveTextContent(/elsewhere|Nothing was done/)
  })

  it('delete a bank application: keeps the name, and the focus goes to the heading', async () => {
    const c = byName('delete a bank application')
    let stored = false
    const p = await pressConfirm(c, { 'GET /api/v1/bank-applications': () => ok({ items: stored ? [] : [app] }), [c.action]: () => ((stored = true), { cut: true }) })
    await p.confirm()
    await within(p.dialog).findByRole('alert')
    await waitFor(() => expect(screen.queryByRole('button', { name: /personal, stored here/, hidden: true })).toBeNull())
    expect(p.dialog).toHaveAccessibleName('Delete personal?')
    await p.user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Bank applications' })).toHaveFocus())
  })

  // The page holds its version while something is typed: an edit must not ride on a version nobody has looked at.
  it('a settings form with unsaved edits still meets its conflict', async () => {
    const c = byName('clear a secret')
    let stored = false
    const later = { ...secrets, ...off, version: 3, url: 'https://theirs.example', sources: { url: 'api' } }
    const user = userEvent.setup()
    installApi({ ...signedIn(), 'GET /api/v1/settings/merchant_enrichment': () => ok(stored ? later : secrets), 'PATCH /api/v1/settings/merchant_enrichment': () => ((stored = true), MOVED) })
    renderApp(c.path)
    await user.type(await screen.findByRole('textbox', { name: /Country/ }), 'LV')
    await c.open(user)
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: c.confirm }))
    expect(await screen.findByText('The API key is already cleared.')).toBeInTheDocument()
    expect(await screen.findByRole('region', { name: 'Changed elsewhere' })).toHaveTextContent('https://theirs.example')
    expect(screen.getByRole('textbox', { name: /Country/ })).toHaveValue('LV')
  })

  it('end a commitment that already ends on the date asked for: says so', async () => {
    const user = userEvent.setup()
    let stored = false
    installApi({
      ...signedIn(),
      'GET /api/v1/commitments/c-rent': () => ok(commitment(stored ? { end_date: '2099-01-31', version: commitment().version + 1 } : {})),
      'PATCH /api/v1/commitments/c-rent': () => ((stored = true), MOVED),
    })
    renderApp('/commitments/c-rent')
    await press(user, 'End commitment')
    const dialog = await screen.findByRole('dialog')
    await user.clear(within(dialog).getByLabelText('End date'))
    await user.type(within(dialog).getByLabelText('End date'), '2099-01-31')
    await user.click(within(dialog).getByRole('button', { name: 'End commitment' }))
    expect(await screen.findByText(`${commitment().name} already ends on 2099-01-31.`)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
