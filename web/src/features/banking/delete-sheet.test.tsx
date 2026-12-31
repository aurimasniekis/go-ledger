import { act, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryHistory } from '@tanstack/react-router'
import { App } from '@/App'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ALL_GRANTS, fail, installApi, ok, signedIn, type Handler, type Reply } from '@/test/fake-api'
import { apiFetch, setCsrfToken } from '@/lib/api'
import { resetSessionEnd } from '@/lib/session-end'
import { makeQueryClient } from '@/lib/query'
import { QueryObserver } from '@tanstack/react-query'
import { bankDataKey } from '@/features/bank-data/api'
import { application, account, connection } from './fixtures'
import type { PurgePreview } from './purge'

const ID = '01JD3Y4C8V9M2Q7W5R6T0XZC01'
const BANK = 'Sample Savings Bank'
const PREVIEW = `GET /api/v1/bank-connections/${ID}/purge-preview`
const PURGE = `POST /api/v1/bank-connections/${ID}/purge`
const FILE = 'ledger.db.pre-purge-20261221T181004.512345678Z.db'

const counts = {
  deleted: { accounts: 2, transactions: 1284, balances: 418, refresh_runs: 386, merchant_enrichments: 903, derived_assignments: 187, derived_matches: 6, derived_details: 0 },
  removed_decisions: { merchant_decisions: 12, assignments: 38, transfer_marks: 4, bucket_members: 1, account_purposes: 0, transaction_details: 0, income_links: 0 },
  kept_matches: { paid_evidence: 14, within_tolerance: 0, replacing_manual_payments: 0, other_history: 3, closed_suggestions: 1, occurrences: 14 },
  changed: { suggestions_superseded: 2, alerts_resolved: 1, income_arrivals: 0, incomes_without_account: 0 },
}
const target = { connection_id: ID, provider: 'fake', application: 'fake-app', institution: { id: BANK, name: BANK, country: 'DE' } }
const preview = (over: Partial<PurgePreview> = {}) => ({ ...target, ...counts, status: 'disconnected', can_purge: true, refusals: [], confirmation: 'print-1', as_of: '2026-12-21T18:00:00Z', version: 7, ...over })
const refusedPreview = (code: string) => ok(preview({ can_purge: false, refusals: [code], confirmation: null }))
const done = ok({ ...target, ...counts, purged_at: '2026-12-21T18:10:04Z', backup_file: FILE })
const bank = (over: Parameters<typeof connection>[0] = {}) => connection({ institution: target.institution, status: 'disconnected', freshness: 'disconnected', accounts: [account()], ...over })
const zero = Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, Object.fromEntries(Object.keys(v).map((x) => [x, 0]))])) as unknown as typeof counts
/** A connection that breaks: fetch rejects with a TypeError. */
const lost = () => Promise.reject(new TypeError('Failed to fetch'))

/** Answers in order; the last one stays. */
const inTurn = (...replies: Handler[]): Handler => {
  let n = 0
  return (req) => {
    const h = replies[Math.min(n++, replies.length - 1)]!
    return typeof h === 'function' ? h(req) : h
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
  resetSessionEnd()
})

const setup = (routes: Record<string, Handler>, { banks = [bank()], grants = ALL_GRANTS } = {}) => {
  const list = { items: banks }
  const calls = installApi({ ...signedIn(undefined, grants), 'GET /api/v1/bank-connections': () => ok({ items: list.items, next_cursor: null }), [PREVIEW]: ok(preview()), ...routes })
  const client = makeQueryClient()
  const history = createMemoryHistory({ initialEntries: ['/connections'] })
  render(<App history={history} client={client} />)
  return { history, calls, client, list, user: userEvent.setup(), sent: () => calls.filter((c) => c.method + ' ' + c.path === PURGE), reads: () => calls.filter((c) => c.method + ' ' + c.path === PREVIEW) }
}
type Env = ReturnType<typeof setup>
const sheet = () => screen.getByRole('dialog')
const open = async ({ user }: Env, item = /^Delete /) => {
  await user.click(await screen.findByRole('button', { name: 'Actions for ' + BANK }))
  await user.click(await screen.findByRole('menuitem', { name: item }))
  return screen.findByRole('dialog', { name: `Delete ${BANK}?` })
}
const button = (name: string | RegExp) => within(sheet()).getByRole('button', { name })
const confirm = async (env: Env) => {
  await env.user.type(await within(sheet()).findByRole('textbox', { name: /to confirm/ }), BANK)
  await env.user.click(button('Delete bank and data'))
}
const start = async (routes: Record<string, Handler>, opts?: Parameters<typeof setup>[1]) => {
  const env = setup(routes, opts)
  await open(env)
  await confirm(env)
  return env
}

// A 404 that is not Ledger's: a proxy with no route to it, or somebody else's error body.
const foreign = [
  ['without an error body', () => ({ status: 404, json: {} })],
  ['with another code', () => fail(404, 'route_not_found', 'no route')],
] as const

describe('the entry in the menu', () => {
  it('is not there without connections:write', async () => {
    const { user } = setup({}, { grants: ALL_GRANTS.filter((g) => g !== 'connections:write') })
    await user.click(await screen.findByRole('button', { name: 'Actions for ' + BANK }))
    expect(await screen.findByRole('menuitem', { name: 'Connection details' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /Delete/ })).toBeNull()
  })

  it('is off with its reason, and still reachable by keyboard, while only the application is off', async () => {
    const env = setup({}, { banks: [bank({ schedule: { state: 'no_provider', next_attempt_at: null, consecutive_failures: 0 } })] })
    await env.user.click(await screen.findByRole('button', { name: 'Actions for ' + BANK }))
    const item = await screen.findByRole('menuitem', { name: /Only a disconnected bank can be deleted. Disconnect it first./ })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    await env.user.keyboard('{End}')
    expect(item).toHaveFocus()
    await env.user.keyboard('{Enter}')
    expect(env.reads()).toHaveLength(0)
  })
})

describe('deleting while the application is off', () => {
  const WORDS = 'Deleting does not end access at your bank.'
  const REST = 'If it is still open, end it there. After deleting, Ledger no longer shows its end date.'

  it('says that deleting ends no access there', async () => {
    const env = setup({ 'GET /api/v1/bank-applications': ok({ items: [] }) })
    const s = await open(env)
    expect(await within(s).findByText(WORDS)).toBeInTheDocument()
    expect(within(s).getByText(REST)).toBeInTheDocument()
    // Under "cannot be undone", not above it (C-BANK-NOAPP-3).
    expect(within(s).getByText('This cannot be undone in Ledger').compareDocumentPosition(within(s).getByText(WORDS)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('does not say it for an entry that never connected', async () => {
    const env = setup({ 'GET /api/v1/bank-applications': ok({ items: [] }), [PREVIEW]: ok(preview(zero)) }, { banks: [bank({ consent_granted_at: null, accounts: [], last_refresh_run: null })] })
    const s = await open(env, /^Delete entry/)
    await within(s).findByText('This entry never connected, so no accounts or transactions are stored for it.')
    expect(within(s).queryByText(WORDS)).toBeNull()
  })

  it('does not say it while the application is on', async () => {
    const env = setup({ 'GET /api/v1/bank-applications': ok({ items: [application({ name: bank().application })] }) })
    const s = await open(env)
    await within(s).findByText('This cannot be undone in Ledger')
    expect(within(s).queryByText(WORDS)).toBeNull()
  })
})

describe('the preview', () => {
  it('says what goes, what changes, what stays and what the backup keeps, before the name', async () => {
    const env = setup({})
    const s = await open(env)
    await within(s).findByText('This cannot be undone in Ledger')
    const text = s.textContent!
    const order = ['This cannot be undone in Ledger', 'Deleted from Ledger', 'Your own work on this data', 'Also deleted: ', 'What changes', '14 payments are locked', 'What stays', 'What is paid stays paid', 'A backup file will still hold this data', 'to confirm']
    expect(order.map((t) => text.indexOf(t))).toEqual(order.map((t) => text.indexOf(t)).sort((a, b) => a - b))
    expect(order.every((t) => text.includes(t))).toBe(true)
    const fold = s.querySelector('details')!
    expect(fold).not.toHaveAttribute('open')
    expect(fold.querySelector('summary')!.textContent).toMatch(/^Also deleted: 1.900 other records$/)
    expect(within(s).queryByText('Account purposes you chose')).toBeNull() // a zero is left out
    expect(button('Delete bank and data')).toBeDisabled()
    expect(within(s).getByText(/^Germany/)).toHaveTextContent(/fake-app.*fetched 2026-11-21/)
  })

  it('names what it does to expected income, before and after, and nothing of it when there is none', async () => {
    const income = { ...counts, removed_decisions: { ...counts.removed_decisions, income_links: 5 }, changed: { ...counts.changed, income_arrivals: 7, incomes_without_account: 1 } }
    const env = setup({ [PREVIEW]: ok(preview(income)), [PURGE]: () => ((env.list.items = []), ok({ ...target, ...income, purged_at: '2026-12-21T18:10:04Z', backup_file: FILE })) })
    const s = await open(env)
    const said = (el: HTMLElement) => {
      expect(within(el).getByText('Answers about your expected income').parentElement).toHaveTextContent('5')
      expect(within(el).getByText('1 expected income loses its account').closest('li')).toHaveTextContent('No outlook counts it until you choose another account.')
      expect(within(el).getByText('7 arrivals of expected income keep only amount, currency and date')).toBeInTheDocument()
    }
    await within(s).findByText('This cannot be undone in Ledger')
    said(s)
    await confirm(env)
    said(await screen.findByRole('dialog', { name: 'Bank deleted' }))
  })

  it('leaves expected income out when the deletion does not touch it', async () => {
    const env = setup({})
    const s = await open(env)
    await within(s).findByText('This cannot be undone in Ledger')
    expect(s).not.toHaveTextContent(/expected income/)
  })

  it('uses the singular for one locked payment', async () => {
    const env = setup({ [PREVIEW]: ok(preview({ kept_matches: { ...counts.kept_matches, paid_evidence: 1 } })) })
    const s = await open(env)
    expect((await within(s).findByText('1 payment is locked')).closest('li')).toHaveTextContent('It can no longer be corrected or undone.')
  })

  it('takes the name without its capitals and outer spaces, and says when it is another one', async () => {
    const env = setup({ [PURGE]: done })
    const s = await open(env)
    const field = await within(s).findByRole('textbox', { name: /to confirm/ })
    await env.user.type(field, 'Sample Bank{Enter}')
    expect(field).toHaveAccessibleDescription(`This is not the bank’s name. Type ${BANK}.`)
    expect(env.sent()).toHaveLength(0)
    await env.user.clear(field)
    await env.user.type(field, '  sample savings BANK ')
    expect(button('Delete bank and data')).toBeEnabled()
  })

  it('asks no name for an entry that never connected, and starts on Cancel', async () => {
    const env = setup({ [PREVIEW]: ok(preview(zero)), [PURGE]: ok({ ...target, ...zero, purged_at: '2026-12-21T18:10:04Z', backup_file: FILE }) }, { banks: [bank({ consent_granted_at: null, accounts: [], last_refresh_run: null })] })
    const s = await open(env, /^Delete entry/)
    expect(await within(s).findByText('This entry never connected, so no accounts or transactions are stored for it.')).toBeInTheDocument()
    await waitFor(() => expect(button('Cancel')).toHaveFocus())
    expect(within(s).queryByRole('textbox')).toBeNull()
    expect(within(s).queryByText('This cannot be undone in Ledger')).toBeNull()
    await env.user.click(button('Delete entry'))
    expect(await screen.findByRole('dialog', { name: 'Entry deleted' })).toHaveTextContent(FILE)
  })

  it('asks for the name when something is stored for an entry that says it never connected', async () => {
    const env = setup({}, { banks: [bank({ consent_granted_at: null })] })
    expect(await within(await open(env, /^Delete entry/)).findByRole('textbox', { name: /to confirm/ })).toBeInTheDocument()
  })

  it('that cannot be read leaves nothing to confirm', async () => {
    const env = setup({ [PREVIEW]: inTurn(fail(400, 'bad_request', 'no'), ok(preview())) })
    const s = await open(env)
    expect(await within(s).findByText('What would be deleted is not loaded')).toBeInTheDocument()
    expect(s).not.toHaveTextContent('Nothing was changed')
    expect(within(s).queryByRole('button', { name: /Delete/ })).toBeNull()
    await env.user.click(button('Try again'))
    expect(await within(sheet()).findByRole('textbox', { name: /to confirm/ })).toBeInTheDocument()
  })

  it.each([
    ['connection_not_disconnected', 'This bank is not disconnected', false],
    ['refresh_in_progress', 'Ledger is busy with this bank', true],
    ['something_new', 'This bank cannot be deleted now', true],
  ])('that would be refused (%s) shows only why', async (code, title, again) => {
    const env = setup({ [PREVIEW]: inTurn(refusedPreview(code), ok(preview())) })
    const s = await open(env)
    expect(await within(s).findByText(title)).toBeInTheDocument()
    if (code === 'connection_not_disconnected') expect(s).toHaveTextContent('Nothing was deleted.')
    if (code === 'something_new') expect(s).not.toHaveTextContent(/Nothing was deleted|Not deleted/)
    expect(within(s).queryByRole('button', { name: /Delete/ })).toBeNull()
    expect(within(s).queryByText('transactions')).toBeNull()
    if (!again) return expect(within(s).queryByRole('button', { name: 'Check again' })).toBeNull()
    await env.user.click(button('Check again'))
    expect(await within(sheet()).findByRole('textbox', { name: /to confirm/ })).toBeInTheDocument()
  })

  // After a reload an earlier deletion may still run, unknown to this page.
  it('does not say while it counts that nothing is deleted yet', async () => {
    const env = setup({ [PREVIEW]: () => new Promise<Reply>(() => {}) })
    const s = await open(env)
    expect(within(s).getByRole('status')).toHaveTextContent(/^Counting what would be deleted\.$/)
  })

  it('is not read again behind the person', async () => {
    const env = setup({})
    await within(await open(env)).findByText('This cannot be undone in Ledger')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      // The library listens on the window, where the document's event arrives only if it bubbles.
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
    })
    expect(env.reads()).toHaveLength(1)
  })
})

describe('the answer to a deletion', () => {
  it('200: names the backup file, and nothing read before stays in the cache', async () => {
    const env = setup({ [PURGE]: () => ((env.list.items = []), done) })
    env.client.setQueryData([...bankDataKey, 'accounts'], ['old'])
    env.client.setQueryData(['outlook', 'x'], ['old'])
    env.client.setQueryData(['cash-flow', 'current'], ['old'])
    env.client.setQueryData(['payment-matches', 'one', 'x'], ['old'])
    await open(env)
    await confirm(env)
    const s = await screen.findByRole('dialog', { name: 'Bank deleted' })
    expect(within(s).getByRole('heading', { name: BANK + ' is deleted' })).toHaveFocus()
    expect(s).toHaveTextContent(FILE)
    expect(s).toHaveTextContent('2026-12-21 18:10 UTC')
    expect(env.sent()).toHaveLength(1)
    expect(env.sent()[0]!.body).toEqual({ confirmation: 'print-1', version: 7 })
    const kept = env.client.getQueryCache().getAll().map((q) => q.queryKey[0])
    for (const k of ['bank-data', 'outlook', 'cash-flow', 'payment-matches']) expect(kept).not.toContain(k)
    expect(screen.queryByText(BANK, { selector: 'h3' })).toBeNull()
    await env.user.click(button('Done'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // The row and its menu button are gone, and with the last bank the list too: the page's title has the focus.
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus())
  })

  it('a second press or Enter sends nothing more, and the sheet cannot be closed meanwhile', async () => {
    let answer: (r: Reply) => void = () => {}
    const env = setup({ [PURGE]: () => new Promise<Reply>((r) => (answer = r)) })
    const s = await open(env)
    await env.user.type(await within(s).findByRole('textbox', { name: /to confirm/ }), BANK)
    const go = button('Delete bank and data')
    act(() => {
      go.click()
      go.click()
    })
    await env.user.keyboard('{Enter}{Enter}')
    const running = await screen.findByRole('dialog', { name: 'Deleting ' + BANK })
        expect(within(running).queryByRole('button', { name: 'Close' })).toBeNull()
    await env.user.keyboard('{Escape}{Enter}')
    expect(running).toBeInTheDocument()
    expect(env.sent()).toHaveLength(1)
    answer(done)
    expect(await screen.findByRole('dialog', { name: 'Bank deleted' })).toBeInTheDocument()
    expect(env.sent()).toHaveLength(1)
  })

  it.each(['purge_preview_changed', 'version_conflict'])('409 %s: shows the new preview, marks what differs and confirms that one', async (code) => {
    const later = preview({ confirmation: 'print-2', version: 8, deleted: { ...counts.deleted, derived_matches: 5 }, kept_matches: { ...counts.kept_matches, paid_evidence: 15 } })
    const env = await start({ [PREVIEW]: inTurn(ok(preview()), ok(later)), [PURGE]: inTurn(fail(409, code, 'changed'), done) })
    expect(await within(sheet()).findByText(/the ones that differ are marked/)).toBeInTheDocument()
    const s = sheet()
    expect(s).toHaveTextContent('Not deleted: something changed since you looked')
    expect(within(s).getByText('15 payments are locked')).toHaveTextContent('was 14, now 15')
    expect(within(s).getByText('What is paid stays paid')).toHaveTextContent('was 14, now 15')
    expect(s.querySelector('details')).toHaveAttribute('open')
    expect(within(s).getByRole('textbox')).toHaveValue('')
    expect(button('Delete bank and data')).toBeDisabled()
    await confirm(env)
    await screen.findByRole('dialog', { name: 'Bank deleted' })
    expect(env.sent().map((c) => c.body)).toEqual([{ confirmation: 'print-1', version: 7 }, { confirmation: 'print-2', version: 8 }])
  })

  it('409 with the same counts says that something behind them changed', async () => {
    await start({ [PURGE]: fail(409, 'purge_preview_changed', 'changed') })
    expect(await within(sheet()).findByText(/The counts are the same, but something behind them is not/)).toBeInTheDocument()
  })

  it('409 whose new preview cannot be read offers no confirmation', async () => {
    await start({ [PREVIEW]: inTurn(ok(preview()), fail(400, 'bad_request', 'no')), [PURGE]: fail(409, 'purge_preview_changed', 'changed') })
    expect(await within(sheet()).findByText('The new figures are needed before you can confirm again.')).toBeInTheDocument()
    expect(within(sheet()).queryByRole('button', { name: /Delete/ })).toBeNull()
  })

  it.each([
    ['refresh_in_progress', 'Ledger is busy with this bank'],
    ['connection_not_disconnected', 'This bank is not disconnected'],
  ])('409 %s: nothing was deleted and nothing can be confirmed', async (code, title) => {
    await start({ [PURGE]: fail(409, code, 'no') })
    expect(await within(sheet()).findByText(title)).toBeInTheDocument()
    expect(within(sheet()).queryByRole('button', { name: /Delete/ })).toBeNull()
  })

  it('503 purge_backup_failed: a certain refusal, and the name stays', async () => {
    await start({ [PURGE]: fail(503, 'purge_backup_failed', 'the backup failed') })
    expect(await within(sheet()).findByText(/^Not deleted: the backup before the deletion could not be written/)).toBeInTheDocument()
    expect(within(sheet()).getByRole('textbox')).toHaveValue(BANK)
  })

  it('503 dependency_unavailable: the host command with the bank’s ID', async () => {
    await start({ [PURGE]: fail(503, 'dependency_unavailable', 'too slow') })
    const s = await screen.findByRole('dialog', { name: 'Not deleted' })
    expect(within(s).getByRole('heading', { name: 'This has to be done on the host' })).toHaveFocus()
    expect(within(s).getByText(`ledger purge connection --confirm ${ID} ${ID}`)).toBeInTheDocument()
  })

  it('404: says only that it is no longer in Ledger, and drops what was read', async () => {
    const env = setup({ [PURGE]: fail(404, 'not_found', 'no such bank connection') })
    env.client.setQueryData([...bankDataKey, 'accounts'], ['old'])
    await open(env)
    await confirm(env)
    const s = await screen.findByRole('dialog', { name: 'No longer in Ledger' })
    expect(within(s).getByRole('heading', { name: BANK + ' is no longer in Ledger' })).toHaveFocus()
    expect(s).not.toHaveTextContent(/somewhere else|from here/)
    expect(env.client.getQueryData([...bankDataKey, 'accounts'])).toBeUndefined()
  })

  it.each(foreign)('a 404 %s does not say that the bank is gone: the deletion is not confirmed', async (_, reply) => {
    await start({ [PURGE]: reply })
    expect(await screen.findByRole('dialog', { name: 'Not confirmed' })).toBeInTheDocument()
    expect(screen.queryByText(/no longer in Ledger/)).not.toBeInTheDocument()
  })

  it.each(foreign)('a 404 %s for the preview does not say that the bank is gone', async (_, reply) => {
    const env = setup({ [PREVIEW]: reply })
    await open(env)
    expect(await within(sheet()).findByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByText(/no longer in Ledger/)).not.toBeInTheDocument()
  })

  it.each([
    [403, 'forbidden', 'you do not hold the connections:write grant'],
    [429, 'rate_limited', 'too many requests'],
  ])('%i %s: says the server’s words', async (status, code, message) => {
    await start({ [PURGE]: fail(status, code, message) })
    expect(await within(sheet()).findByRole('alert')).toHaveTextContent('Your request was refused: ' + message)
    expect(sheet()).not.toHaveTextContent(/nothing changed|Not deleted/)
  })

  it('403 reauthentication_required: the prompt names the deletion, and confirming sends the same preview once', async () => {
    const env = await start({ [PURGE]: inTurn(fail(403, 'reauthentication_required', 'recent'), done), 'POST /api/v1/auth/reauthenticate': inTurn(fail(403, 'invalid_credentials', 'The password is not correct.'), ok({})) })
    const prompt = await screen.findByRole('dialog', { name: 'Confirm your password' })
    expect(prompt).toHaveAccessibleDescription(`Deleting ${BANK} needs your password again. The deletion starts when you confirm.`)
    const field = within(prompt).getByLabelText('Password')
    await env.user.type(field, 'wrong')
    await env.user.click(within(prompt).getByRole('button', { name: 'Confirm and delete' }))
    expect(await within(prompt).findByText('The password is not correct.')).toBeInTheDocument()
    expect(env.sent()).toHaveLength(1)
    await env.user.type(field, 'right{Enter}')
    await screen.findByRole('dialog', { name: 'Bank deleted' })
    expect(env.sent()).toHaveLength(2)
    expect(env.sent()[1]!.body).toEqual(env.sent()[0]!.body)
  })

  it('403 reauthentication_required, cancelled: not carried out, and not an error', async () => {
    const env = await start({ [PURGE]: fail(403, 'reauthentication_required', 'recent') })
    await env.user.click(within(await screen.findByRole('dialog', { name: 'Confirm your password' })).getByRole('button', { name: 'Cancel' }))
    const words = await screen.findByText('Your request was not carried out: the password check was cancelled.')
    expect(words.closest('[role="alert"]')).toBeNull()
    expect(within(sheet()).getByRole('textbox')).toHaveValue(BANK)
    expect(env.sent()).toHaveLength(1)
  })

  it('403 reauthentication_required with an identity provider says that the person starts again', async () => {
    await start({ [PURGE]: fail(403, 'reauthentication_required', 'recent'), 'GET /api/v1/auth/methods': ok({ password: { enabled: false }, oidc: { enabled: true, name: null, authorize_url: '/x' } }) })
    expect(await screen.findByRole('dialog', { name: 'Confirm with your identity provider' })).toHaveAccessibleDescription(/then open Delete again and confirm it there/)
  })
})

describe('an answer that does not say what happened', () => {
  const BROKE = 'The connection to Ledger broke before its answer came.'
  const ERROR = 'Ledger answered with an error that does not say whether the bank was deleted.'
  const proxy = (status: number): Reply => ({ status, json: {} })
  it.each<[string, Handler, string]>([
    ['no answer', lost, BROKE],
    ['500', fail(500, 'internal', 'internal error'), ERROR],
    ['502 of a proxy', proxy(502), ERROR],
    ['503 of a proxy', proxy(503), ERROR],
    ['503 with another code', fail(503, 'bank_unavailable', 'x'), ERROR],
    ['408 of a proxy', proxy(408), ERROR],
  ])('%s: neither deleted nor not deleted', async (_, reply, text) => {
    const env = await start({ [PURGE]: reply })
    const s = await screen.findByRole('dialog', { name: 'Not confirmed' })
    expect(within(s).getByRole('heading', { name: `It is not known whether ${BANK} was deleted` })).toHaveFocus()
    expect(s).toHaveTextContent(text)
    expect(s).not.toHaveTextContent(/is deleted|Not deleted|may be deleted/)
    expect(env.sent()).toHaveLength(1)
    // Closing reads the list of banks again.
    const reads = () => env.calls.filter((c) => c.path === '/api/v1/bank-connections').length
    await waitFor(() => expect(env.client.isFetching()).toBe(0))
    const before = reads()
    await env.user.click(within(s).getAllByRole('button', { name: 'Close' })[0]!)
    await waitFor(() => expect(reads()).toBeGreaterThan(before))
  })

  it('checked and gone: deleted, without the counts', async () => {
    const env = await start({ [PURGE]: lost, [PREVIEW]: inTurn(ok(preview()), fail(404, 'not_found', 'no such bank connection')) })
    await env.user.click(await screen.findByRole('button', { name: 'Check now' }))
    const s = await screen.findByRole('dialog', { name: 'No longer in Ledger' })
    expect(s).toHaveTextContent(/Checked 20.* UTC: the bank is no longer in Ledger. The counts and the name of the backup file did not reach this page./)
    expect(s).toHaveTextContent('A backup file still holds its data')
  })

  it.each<[string, Handler, string]>([
    ['no answer', lost, 'Ledger still cannot be reached'],
    ['500', fail(500, 'internal', 'x'), 'Ledger answered with an error'],
  ])('checked with %s: still not known', async (_, reply, text) => {
    const env = await start({ [PURGE]: lost, [PREVIEW]: inTurn(ok(preview()), reply, ok(preview())) })
    await env.user.click(await screen.findByRole('button', { name: 'Check now' }))
    expect(await within(sheet()).findByRole('alert')).toHaveTextContent(text + ', so it is still not known.')
    expect(screen.getByRole('dialog', { name: 'Not confirmed' })).toBeInTheDocument()
    expect(env.sent()).toHaveLength(1)
  })

  it('checked and still there: a fresh preview, an empty name, and only a new confirmation sends again', async () => {
    const env = await start({
      [PURGE]: inTurn(lost, fail(404, 'not_found', 'no such bank connection')),
      [PREVIEW]: inTurn(ok(preview()), ok(preview({ confirmation: 'print-2' })), ok(preview({ confirmation: 'print-3' }))),
    })
    await env.user.click(await screen.findByRole('button', { name: 'Check now' }))
    expect(await within(sheet()).findByText(/^Still in Ledger, checked 20.* UTC$/)).toBeInTheDocument()
    expect(within(sheet()).getByRole('textbox')).toHaveValue('')
    await env.user.click(button('Check again'))
    await waitFor(() => expect(env.reads()).toHaveLength(3))
    expect(env.sent()).toHaveLength(1)
    await within(sheet()).findByRole('button', { name: 'Check again' })
    await confirm(env)
    // The first request may have done it after all, so this is not "somewhere else".
    expect(await screen.findByRole('dialog', { name: 'No longer in Ledger' })).toHaveTextContent('did not reach this page')
    expect(env.sent()[1]!.body).toEqual({ confirmation: 'print-3', version: 7 })
  })
})

it('does not start a deletion while the browser reports no network, nor keep one for later', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  try {
    const env = setup({ [PURGE]: done })
    const s = await open(env)
    await env.user.type(await within(s).findByRole('textbox', { name: /to confirm/ }), BANK + '{Enter}')
    expect(button('Delete bank and data')).toBeDisabled()
    expect(s).toHaveTextContent('This browser reports no network.')
    online.mockReturnValue(true)
    act(() => void window.dispatchEvent(new Event('online')))
    await waitFor(() => expect(button('Delete bank and data')).toBeEnabled())
    expect(env.sent()).toHaveLength(0)
  } finally {
    online.mockRestore()
  }
})

it('leaving while it runs asks, and the result comes as a notice', async () => {
  let answer: (r: Reply) => void = () => {}
  const env = await start({ [PURGE]: () => new Promise<Reply>((r) => (answer = r)) })
  await screen.findByRole('dialog', { name: 'Deleting ' + BANK })
  act(() => void document.querySelector<HTMLAnchorElement>('[data-shell="rail"] a[href="/transactions"]')!.click())
  const ask = await screen.findByRole('alertdialog', { name: 'Close this form?' })
  expect(ask).toHaveTextContent('The deletion was sent and cannot be stopped from here.')
  await env.user.click(within(ask).getByRole('button', { name: 'Close anyway' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await act(async () => answer(done))
  // Inside the notice on the screen: the toast has a second copy of its words for screen readers.
  const notice = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-toast]')
    expect(el).not.toBeNull()
    return el!
  })
  expect(notice).toHaveTextContent(BANK + ' was deleted')
  expect(notice).toHaveTextContent(FILE)
  expect(env.sent()).toHaveLength(1)
})

/** Longer than it takes for the sheet to say that the deletion runs. */
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 400)))
const notice = async () => {
  await waitFor(() => expect(document.querySelector('[data-toast]')).not.toBeNull())
  return document.querySelector<HTMLElement>('[data-toast]')!
}
const goTo = (path: string) => act(() => void document.querySelector<HTMLAnchorElement>(`[data-shell="rail"] a[href="${path}"]`)!.click())
const reauth = () => fail(403, 'reauthentication_required', 'recent')
/** The answer is lost, then Ledger is asked and still has the bank. */
const lostThenStill = async (...after: Handler[]) => {
  const env = await start({ [PURGE]: inTurn(lost, ...after) })
  await env.user.click(await screen.findByRole('button', { name: 'Check now' }))
  await within(sheet()).findByText(/^Still in Ledger, checked/)
  return env
}
const cancelPrompt = async (env: Env) => env.user.click(within(await screen.findByRole('dialog', { name: 'Confirm your password' })).getByRole('button', { name: 'Cancel' }))

describe('a deletion from this page whose answer is not known', () => {
  const EARLIER = 'It is still not known what became of your earlier request: it may still finish.'

  it('is remembered when the sheet is closed and opened again, and a bank that is gone then may have been deleted by it', async () => {
    let gone = false
    const env = await start({ [PURGE]: lost, [PREVIEW]: () => (gone ? fail(404, 'not_found', 'x') : ok(preview())) })
    const lostSheet = await screen.findByRole('dialog', { name: 'Not confirmed' })
    await env.user.click(within(lostSheet).getAllByRole('button', { name: 'Close' })[0]!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    gone = true
    await env.user.click(await screen.findByRole('button', { name: 'Actions for ' + BANK }))
    await env.user.click(await screen.findByRole('menuitem', { name: /^Delete / }))
    const s = await screen.findByRole('dialog', { name: 'No longer in Ledger' })
    expect(s).toHaveTextContent('did not reach this page')
    expect(s).not.toHaveTextContent(/somewhere else|from here|Nothing was deleted/)
  })

  it('opened again with the bank still there says that the earlier request may finish', async () => {
    const env = await start({ [PURGE]: lost })
    await env.user.click(within(await screen.findByRole('dialog', { name: 'Not confirmed' })).getAllByRole('button', { name: 'Close' })[0]!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const s = await open(env)
    expect(await within(s).findByText(/^Still in Ledger, checked/)).toBeInTheDocument()
    expect(s).toHaveTextContent('If your earlier request is still running, it can still finish.')
    expect(within(sheet()).getByRole('textbox')).toHaveValue('')
    expect(env.sent()).toHaveLength(1)
  })

  it('is remembered over a sheet closed while it still ran', async () => {
    let answer: (r: Reply) => void = () => {}
    const env = await start({ [PURGE]: () => new Promise<Reply>((r) => (answer = r)) })
    await screen.findByRole('dialog', { name: 'Deleting ' + BANK })
    goTo('/transactions')
    await env.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Close anyway' }))
    act(() => env.history.back())
    const s = await open(env)
    expect(await within(s).findByText(/^Still in Ledger, checked/)).toBeInTheDocument()
    await act(async () => answer(done))
  })

  it('409 refresh_in_progress to a new request: Ledger is busy, and nothing about "not deleted"', async () => {
    const env = await lostThenStill(fail(409, 'refresh_in_progress', 'x'))
    await confirm(env)
    const s = sheet()
    expect(await within(s).findByText('Ledger is busy with this bank')).toBeInTheDocument()
    expect(sheet()).toHaveTextContent('A refresh or a deletion of it is running. ' + EARLIER)
    expect(sheet()).not.toHaveTextContent(/Nothing was deleted|Not deleted/)
    // Checked again and still there: the question of the first one is not answered by that.
    await env.user.click(button('Check again'))
    expect(await within(sheet()).findByText(/^Still in Ledger, checked/)).toBeInTheDocument()
  })

  it.each([
    ['connection_not_disconnected', 'This bank is not disconnected'],
    ['something_new', 'This bank cannot be deleted now'],
  ])('a refusal of the bank (%s) after an unconfirmed deletion says that it is still not known, never that nothing was deleted', async (code, title) => {
    let refuse = false
    const env = await start({ [PURGE]: lost, [PREVIEW]: () => (refuse ? refusedPreview(code) : ok(preview())) })
    const lostSheet = await screen.findByRole('dialog', { name: 'Not confirmed' })
    await env.user.click(within(lostSheet).getAllByRole('button', { name: 'Close' })[0]!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    refuse = true
    const s = await open(env)
    expect(await within(s).findByText(title)).toBeInTheDocument()
    expect(s).toHaveTextContent(EARLIER)
    expect(s).not.toHaveTextContent(/Nothing was deleted|Not deleted/)
  })

  it.each<[string, Handler, string]>([
    ['a cancelled password check', reauth(), 'Your new request was not carried out: the password check was cancelled.'],
    ['403', fail(403, 'forbidden', 'you do not hold the connections:write grant'), 'Your new request was refused: you do not hold the connections:write grant.'],
    ['429', fail(429, 'rate_limited', 'too many requests.'), 'Your new request was refused: too many requests.'],
    ['401', fail(401, 'invalid_token', 'the token is not valid'), 'Your new request was refused: the token is not valid.'],
  ])('%s speaks only of the new request', async (name, reply, text) => {
    const env = await lostThenStill(reply)
    await confirm(env)
    if (name.startsWith('a cancelled')) await cancelPrompt(env)
    expect(await within(sheet()).findByText(new RegExp('^' + text.replace(/\./g, '\\.')))).toHaveTextContent(EARLIER)
    expect(sheet()).not.toHaveTextContent(/Not deleted|[Nn]othing was deleted|nothing changed/)
    expect(within(sheet()).getByRole('button', { name: 'Check again' })).toBeInTheDocument()
  })

  it.each<[number, string, string | RegExp]>([
    [409, 'purge_preview_changed', 'Not deleted: something changed since you looked'],
    [503, 'purge_backup_failed', /^Not deleted: the backup before the deletion/],
    [503, 'dependency_unavailable', 'This has to be done on the host'],
    [409, 'version_conflict', 'Not deleted: something changed since you looked'],
    [409, 'connection_not_disconnected', 'This bank is not disconnected'],
  ])('%i %s is answered after the earlier one has ended', async (status, code, text) => {
    const env = await lostThenStill(fail(status, code, 'x'))
    await confirm(env)
    expect(await within(sheet()).findByText(text)).toBeInTheDocument()
    expect(sheet()).not.toHaveTextContent('earlier request')
  })

  it('that only a refresh stood in the way of is not remembered when there was none before it', async () => {
    const env = await start({ [PURGE]: fail(403, 'forbidden', 'no') })
    await within(sheet()).findByRole('alert')
    await env.user.click(button('Cancel'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const s = await open(env)
    await within(s).findByText('This cannot be undone in Ledger')
  })

  it('that was answered after the sheet was opened again gives its result, not "gone"', async () => {
    let answer: (r: Reply) => void = () => {}
    let gone = false
    const env = await start({ [PURGE]: inTurn(() => new Promise<Reply>((r) => (answer = r))), [PREVIEW]: () => (gone ? fail(404, 'not_found', 'x') : ok(preview())) })
    await screen.findByRole('dialog', { name: 'Deleting ' + BANK })
    goTo('/transactions')
    await env.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Close anyway' }))
    act(() => env.history.back())
    await within(await open(env)).findByText(/^Still in Ledger/)
    await act(async () => answer(done))
    gone = true
    await env.user.click(button('Check again'))
    expect(await screen.findByRole('dialog', { name: 'Bank deleted' })).toHaveTextContent(FILE)
  })

  it('and a new one refused after the sheet was closed: the notice does not say "not deleted"', async () => {
    let answer: (r: Reply) => void = () => {}
    const env = await lostThenStill(() => new Promise<Reply>((r) => (answer = r)))
    await confirm(env)
    await screen.findByRole('dialog', { name: 'Deleting ' + BANK })
    goTo('/transactions')
    await env.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Close anyway' }))
    await act(async () => answer(fail(409, 'refresh_in_progress', 'x') as Reply))
    const t = await notice()
    expect(t).toHaveTextContent(`It is not known whether ${BANK} was deleted`)
    expect(t).not.toHaveTextContent('was not deleted')
  })

  // The earlier request may have deleted the bank, so none of these may say that nothing was deleted or changed.
  const NOTHING = /[Nn]othing (was|is|has been|changed)|Not deleted/

  it('a new request is refused and the check after it fails: still "Not confirmed"', async () => {
    let down = false
    const env = await start({ [PURGE]: inTurn(lost, fail(403, 'forbidden', 'no')), [PREVIEW]: () => (down ? fail(500, 'internal', 'x') : ok(preview())) })
    await env.user.click(await screen.findByRole('button', { name: 'Check now' }))
    await within(sheet()).findByText(/^Still in Ledger, checked/)
    await confirm(env)
    await within(sheet()).findByText(/^Your new request was refused/)
    down = true
    await env.user.click(button('Check again'))
    const s = await screen.findByRole('dialog', { name: 'Not confirmed' })
    expect(await within(s).findByRole('alert')).toHaveTextContent('Ledger answered with an error, so it is still not known.')
    expect(s).toHaveTextContent(`It is not known whether ${BANK} was deleted`)
    expect(s).not.toHaveTextContent(NOTHING)
    down = false
    await env.user.click(button('Check now'))
    expect(await within(sheet()).findByText(/^Still in Ledger, checked/)).toBeInTheDocument()
  })

  it('and while it is checked again it does not say that nothing is deleted', async () => {
    let answers: Handler = ok(preview())
    const env = await start({ [PURGE]: inTurn(lost, fail(429, 'rate_limited', 'too many requests')), [PREVIEW]: (req) => (typeof answers === 'function' ? answers(req) : answers) })
    await env.user.click(await screen.findByRole('button', { name: 'Check now' }))
    await within(sheet()).findByText(/^Still in Ledger, checked/)
    await confirm(env)
    await within(sheet()).findByText(/^Your new request was refused/)
    answers = fail(500, 'internal', 'x')
    await env.user.click(button('Check again'))
    await within(await screen.findByRole('dialog', { name: 'Not confirmed' })).findByRole('alert')
    answers = () => new Promise<Reply>(() => {})
    await env.user.click(button('Check now'))
    expect(await within(sheet()).findByRole('button', { name: 'Checking…' })).toBeInTheDocument()
    expect(sheet()).not.toHaveTextContent(NOTHING)
  })

  const provider = { 'GET /api/v1/auth/methods': ok({ password: { enabled: false }, oidc: { enabled: true, name: null, authorize_url: '/x' } }) }
  it('the identity provider question for a new request does not say that nothing was deleted', async () => {
    const env = await start({ [PURGE]: inTurn(lost, reauth()), ...provider })
    await env.user.click(await screen.findByRole('button', { name: 'Check now' }))
    await within(sheet()).findByText(/^Still in Ledger, checked/)
    await confirm(env)
    const prompt = await screen.findByRole('dialog', { name: 'Confirm with your identity provider' })
    expect(prompt).toHaveAccessibleDescription(/^Deleting a bank needs a recent sign-in, so this request deletes nothing\. You go to your provider and come back to Bank connections; then open Delete again and confirm it there\./)
    expect(prompt).not.toHaveTextContent(NOTHING)
  })

  /** The page's token is refused twice, with a new one read in between: `apiFetch` gives up with its own words. */
  const outOfDate = () => {
    let reads = 0
    const signed = signedIn()['GET /api/v1/auth/session'] as Reply
    return { 'GET /api/v1/auth/session': () => ({ ...signed, json: { ...(signed.json as object), csrf_token: 'csrf-' + reads++ } }) }
  }
  const stale = () => fail(403, 'csrf_failed', 'missing or invalid CSRF token')

  it('a new request refused for an old sign-in of the page does not say that nothing was changed', async () => {
    const env = await start({ [PURGE]: inTurn(lost, stale()), ...outOfDate() })
    await env.user.click(await screen.findByRole('button', { name: 'Check now' }))
    await within(sheet()).findByText(/^Still in Ledger, checked/)
    await confirm(env)
    expect(await within(sheet()).findByText(/^Your new request was refused: This page’s sign-in was out of date\. It is still not known/)).toBeInTheDocument()
    expect(sheet()).not.toHaveTextContent(NOTHING)
  })

  it('nor does the password question', async () => {
    const env = await start({ [PURGE]: reauth(), 'POST /api/v1/auth/reauthenticate': stale(), ...outOfDate() })
    const prompt = await screen.findByRole('dialog', { name: 'Confirm your password' })
    await env.user.type(within(prompt).getByLabelText('Password'), 'right{Enter}')
    expect(await within(prompt).findByRole('alert')).toHaveTextContent('This page’s sign-in was out of date. Try again.')
  })

  it('a 200 that is not Ledger’s is not a deletion', async () => {
    await start({ [PURGE]: { status: 200, json: {} } })
    expect(await screen.findByRole('dialog', { name: 'Not confirmed' })).toHaveTextContent('Ledger answered with an error that does not say whether the bank was deleted.')
  })

  it('the identity provider question for a first request does not say that nothing has been deleted', async () => {
    await start({ [PURGE]: reauth(), ...provider })
    const prompt = await screen.findByRole('dialog', { name: 'Confirm with your identity provider' })
    expect(prompt).toHaveAccessibleDescription(/^Deleting a bank needs a recent sign-in, so this request deletes nothing\. You go to your provider and come back to Bank connections; then open Delete again and confirm it there\./)
    expect(prompt).not.toHaveTextContent(NOTHING)
  })

  it('nor does the identity provider question say that nothing was changed for an old sign-in of the page', async () => {
    const env = await start({ [PURGE]: reauth(), 'POST /api/v1/auth/oidc/reauthenticate': stale(), ...outOfDate(), ...provider })
    const prompt = await screen.findByRole('dialog', { name: 'Confirm with your identity provider' })
    await env.user.click(within(prompt).getByRole('button', { name: 'Continue to your provider' }))
    expect(await within(prompt).findByRole('alert')).toHaveTextContent('This page’s sign-in was out of date. Try again.')
  })

  it('a first request refused for an old sign-in of the page does not say that nothing was changed', async () => {
    await start({ [PURGE]: stale(), ...outOfDate() })
    expect(await within(sheet()).findByRole('alert')).toHaveTextContent('Your request was refused: This page’s sign-in was out of date. Try again.')
    expect(sheet()).not.toHaveTextContent(NOTHING)
  })

  const leftWhileOut = async (env: Env) => {
    await screen.findByRole('dialog', { name: 'Deleting ' + BANK })
    goTo('/transactions')
    await env.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Close anyway' }))
  }

  // No earlier request is known to this page, but one from before a reload may still run.
  it.each<[string, number, string, string]>([
    ['403', 403, 'forbidden', `The request to delete ${BANK} was not carried out`],
    ['429', 429, 'rate_limited', `The request to delete ${BANK} was not carried out`],
    ['a failed backup', 503, 'purge_backup_failed', BANK + ' was not deleted'],
  ])('left before %s was answered: the notice says only what is known', async (_, status, code, title) => {
    let answer: (r: Reply) => void = () => {}
    const env = await start({ [PURGE]: () => new Promise<Reply>((r) => (answer = r)) })
    await leftWhileOut(env)
    await act(async () => answer(fail(status, code, 'the server’s words') as Reply))
    const t = await notice()
    expect(t).toHaveTextContent(title)
    expect(t).toHaveTextContent('the server’s words')
    if (code !== 'purge_backup_failed') expect(t).not.toHaveTextContent(NOTHING)
  })

  it('left before an old sign-in was refused: the notice does not say that nothing was changed', async () => {
    let answer: (r: Reply) => void = () => {}
    const env = await start({ [PURGE]: inTurn(stale(), () => new Promise<Reply>((r) => (answer = r))), ...outOfDate() })
    await leftWhileOut(env)
    await act(async () => answer(stale() as Reply))
    const t = await notice()
    expect(t).toHaveTextContent('This page’s sign-in was out of date. Try again.')
    expect(t).not.toHaveTextContent(NOTHING)
  })

  it('says in the sheet and in the notice after leaving that a listed bank has not been deleted so far', async () => {
    let drop: (e: Error) => void = () => {}
    const env = await start({ [PURGE]: inTurn(lost, () => new Promise<Reply>((_, r) => (drop = r))) })
    expect(await screen.findByRole('dialog', { name: 'Not confirmed' })).toHaveTextContent('If it is still listed, it has not been deleted so far, and your request may still finish.')
    await env.user.click(button('Check now'))
    await within(sheet()).findByText(/^Still in Ledger, checked/)
    await confirm(env)
    await leftWhileOut(env)
    await act(async () => drop(new TypeError('Failed to fetch')))
    expect(await notice()).toHaveTextContent('If it is still listed, it has not been deleted so far, and your request may still finish.')
  })
})

describe('what is dropped and what is not', () => {
  const OLD = [[...bankDataKey, 'accounts'], ['outlook', 'x']]
  it('after a lost answer, everything read before; what the settings page wrote stays', async () => {
    const env = setup({ [PURGE]: lost })
    for (const k of OLD) env.client.setQueryData(k, ['old'])
    env.client.setQueryData(['own-secret-writes', 'x'], ['mine'])
    await open(env)
    await confirm(env)
    await screen.findByRole('dialog', { name: 'Not confirmed' })
    for (const k of OLD) expect(env.client.getQueryData(k)).toBeUndefined()
    expect(env.client.getQueryData(['own-secret-writes', 'x'])).toEqual(['mine'])
  })

  it('a query on the screen is emptied while it loads again, and the bank leaves the list before the list is read', async () => {
    let answered = false
    const env = setup({ [PURGE]: () => ((answered = true), done), 'GET /api/v1/bank-connections': () => (answered ? new Promise<Reply>(() => {}) : ok({ items: [bank()], next_cursor: null })) })
    let n = 0
    const stop = new QueryObserver(env.client, { queryKey: ['outlook', 'mounted'], queryFn: () => (n++ === 0 ? Promise.resolve('old') : new Promise<string>(() => {})), staleTime: Infinity }).subscribe(() => {})
    await open(env)
    await confirm(env)
    await screen.findByRole('dialog', { name: 'Bank deleted' })
    expect(env.client.getQueryData(['outlook', 'mounted'])).toBeUndefined()
    await env.user.click(button('Done'))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Actions for ' + BANK })).toBeNull())
    stop()
  })
})

describe('the password question', () => {
  it('has its general words again for the next request', async () => {
    const env = await start({ [PURGE]: reauth(), 'POST /api/v1/other': reauth() })
    await cancelPrompt(env)
    await within(sheet()).findByText('Your request was not carried out: the password check was cancelled.')
    void apiFetch('/api/v1/other', { method: 'POST' }).catch(() => {})
    const prompt = await screen.findByRole('dialog', { name: 'Confirm your password' })
    expect(prompt).toHaveAccessibleDescription(/^This action needs a recent password check/)
    expect(within(prompt).getByRole('button', { name: 'Confirm' })).toBeInTheDocument()
  })

  it('shows no running deletion while it is asked, and shows it once it is answered', async () => {
    let answer: (r: Reply) => void = () => {}
    const env = await start({ [PURGE]: inTurn(reauth(), () => new Promise<Reply>((r) => (answer = r))), 'POST /api/v1/auth/reauthenticate': ok({}) })
    const prompt = await screen.findByRole('dialog', { name: 'Confirm your password' })
    await settle()
    expect(screen.queryByText('Backup first, then the deletion')).toBeNull()
    await env.user.type(within(prompt).getByLabelText('Password'), 'right{Enter}')
    expect(await screen.findByRole('dialog', { name: 'Deleting ' + BANK })).toBeInTheDocument()
    await act(async () => answer(done))
  })

  it('is given up when the person leaves the page: nothing is deleted behind them', async () => {
    const env = await start({ [PURGE]: inTurn(reauth(), done) })
    await screen.findByRole('dialog', { name: 'Confirm your password' })
    goTo('/transactions')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(env.sent()).toHaveLength(1)
    // The request was given up and refused, so nothing about it is left unknown.
    act(() => env.history.back())
    const s = await open(env)
    expect(await within(s).findByText('This cannot be undone in Ledger')).toBeInTheDocument()
    expect(s).not.toHaveTextContent('earlier request')
  })

  it('does not open for a sheet closed before the server asked for it', async () => {
    let answer: (r: Reply) => void = () => {}
    const env = await start({ [PURGE]: () => new Promise<Reply>((r) => (answer = r)) })
    await screen.findByRole('dialog', { name: 'Deleting ' + BANK })
    goTo('/transactions')
    await env.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Close anyway' }))
    await act(async () => answer(reauth() as Reply))
    expect(await notice()).toHaveTextContent(`The request to delete ${BANK} was not carried out`)
    expect(screen.queryByRole('dialog', { name: 'Confirm your password' })).toBeNull()
    expect(env.sent()).toHaveLength(1)
  })
})

describe('after a refusal for a refresh', () => {
  it('asks the name again over marked figures, and confirms only the new preview', async () => {
    const later = preview({ confirmation: 'print-2', deleted: { ...counts.deleted, derived_matches: 7 } })
    let release: (r: Reply) => void = () => {}
    const env = await start({ [PREVIEW]: inTurn(ok(preview()), () => new Promise<Reply>((r) => (release = r))), [PURGE]: inTurn(fail(409, 'refresh_in_progress', 'x'), done) })
    await env.user.click(await within(sheet()).findByRole('button', { name: 'Check again' }))
    // The old preview is still on the screen: nothing on it can be confirmed.
    expect(within(sheet()).queryByRole('button', { name: /Delete/ })).toBeNull()
    await act(async () => release(ok(later) as Reply))
    expect(await within(sheet()).findByText('New figures since you confirmed')).toBeInTheDocument()
    expect(sheet().querySelector('details')).toHaveTextContent('was 6')
    expect(within(sheet()).getByRole('textbox')).toHaveValue('')
    expect(button('Delete bank and data')).toBeDisabled()
    expect(env.sent()).toHaveLength(1)
  })

  it('a preview that is being checked cannot be confirmed', async () => {
    const env = await start({ [PURGE]: lost, [PREVIEW]: inTurn(ok(preview()), ok(preview()), () => new Promise<Reply>(() => {})) })
    await env.user.click(await screen.findByRole('button', { name: 'Check now' }))
    await env.user.click(await within(sheet()).findByRole('button', { name: 'Check again' }))
    await env.user.type(within(sheet()).getByRole('textbox'), BANK + '{Enter}')
    expect(button('Delete bank and data')).toBeDisabled()
    expect(env.sent()).toHaveLength(1)
  })
})

it('a session that ends while the deletion is out keeps the page and says so', async () => {
  let live = true
  const env = await start({
    [PURGE]: () => new Promise<Reply>(() => {}),
    'GET /api/v1/auth/session': () => (live ? (signedIn()['GET /api/v1/auth/session'] as Reply) : (fail(401, 'unauthenticated', 'x') as Reply)),
  })
  await screen.findByRole('dialog', { name: 'Deleting ' + BANK })
  live = false
  await act(() => env.client.invalidateQueries({ queryKey: ['session'] }))
  await waitFor(() => expect(document.querySelector('[data-session-ended]')).toHaveTextContent(`The deletion of ${BANK} was sent, and its result was not known when your session ended.`))
})
