import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ALL_GRANTS, fail, installApi, ok, renderApp, signedIn, type Handler, type Reply } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { bankDataKey } from '@/features/bank-data/api'
import { account, connection } from './fixtures'
import type { PurgePreview } from './purge'

const ID = '01JD3Y4C8V9M2Q7W5R6T0XZC01'
const BANK = 'Sample Savings Bank'
const PREVIEW = `GET /api/v1/bank-connections/${ID}/purge-preview`
const PURGE = `POST /api/v1/bank-connections/${ID}/purge`
const FILE = 'ledger.db.pre-purge-20261221T181004.512345678Z.db'

const counts = {
  deleted: { accounts: 2, transactions: 1284, balances: 418, refresh_runs: 386, merchant_enrichments: 903, derived_assignments: 187, derived_matches: 6 },
  removed_decisions: { merchant_decisions: 12, assignments: 38, transfer_marks: 4, bucket_members: 1, account_purposes: 0 },
  kept_matches: { paid_evidence: 14, within_tolerance: 0, replacing_manual_payments: 0, other_history: 3, closed_suggestions: 1, occurrences: 14 },
  changed: { suggestions_superseded: 2, alerts_resolved: 1 },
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
})

const setup = (routes: Record<string, Handler>, { banks = [bank()], grants = ALL_GRANTS } = {}) => {
  const list = { items: banks }
  const calls = installApi({ ...signedIn(undefined, grants), 'GET /api/v1/bank-connections': () => ok({ items: list.items, next_cursor: null }), [PREVIEW]: ok(preview()), ...routes })
  const client = makeQueryClient()
  renderApp('/connections', client)
  return { calls, client, list, user: userEvent.setup(), sent: () => calls.filter((c) => c.method + ' ' + c.path === PURGE), reads: () => calls.filter((c) => c.method + ' ' + c.path === PREVIEW) }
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
    const item = await screen.findByRole('menuitem', { name: /Turn its application on, then disconnect it/ })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    await env.user.keyboard('{End}')
    expect(item).toHaveFocus()
    await env.user.keyboard('{Enter}')
    expect(env.reads()).toHaveLength(0)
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
    expect(within(s).queryByRole('button', { name: /Delete/ })).toBeNull()
    await env.user.click(button('Try again'))
    expect(await within(sheet()).findByRole('textbox', { name: /to confirm/ })).toBeInTheDocument()
  })

  it.each([
    ['connection_not_disconnected', 'This bank is not disconnected', false],
    ['refresh_in_progress', 'A refresh of this bank is still running', true],
    ['something_new', 'This bank cannot be deleted now', true],
  ])('that would be refused (%s) shows only why', async (code, title, again) => {
    const env = setup({ [PREVIEW]: inTurn(refusedPreview(code), ok(preview())) })
    const s = await open(env)
    expect(await within(s).findByText(title)).toBeInTheDocument()
    expect(s).toHaveTextContent('Nothing was deleted.')
    expect(within(s).queryByRole('button', { name: /Delete/ })).toBeNull()
    expect(within(s).queryByText('transactions')).toBeNull()
    if (!again) return expect(within(s).queryByRole('button', { name: 'Check again' })).toBeNull()
    await env.user.click(button('Check again'))
    expect(await within(sheet()).findByRole('textbox', { name: /to confirm/ })).toBeInTheDocument()
  })

  it('is not read again behind the person', async () => {
    const env = setup({})
    await within(await open(env)).findByText('This cannot be undone in Ledger')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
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
    ['refresh_in_progress', 'A refresh of this bank is still running'],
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

  it('404: gone before the confirmation, and not from here', async () => {
    await start({ [PURGE]: fail(404, 'not_found', 'no such bank connection') })
    expect(await screen.findByRole('dialog', { name: 'No longer in Ledger' })).toHaveTextContent('It was deleted somewhere else before you confirmed. Nothing was deleted from here.')
  })

  it.each([
    [403, 'forbidden', 'you do not hold the connections:write grant'],
    [429, 'rate_limited', 'too many requests'],
  ])('%i %s: says the server’s words', async (status, code, message) => {
    await start({ [PURGE]: fail(status, code, message) })
    expect(await within(sheet()).findByRole('alert')).toHaveTextContent('Not deleted, and nothing changed: ' + message)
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

  it('403 reauthentication_required, cancelled: not deleted, and not an error', async () => {
    const env = await start({ [PURGE]: fail(403, 'reauthentication_required', 'recent') })
    await env.user.click(within(await screen.findByRole('dialog', { name: 'Confirm your password' })).getByRole('button', { name: 'Cancel' }))
    const words = await screen.findByText('Not deleted. The password check was cancelled.')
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
  expect(await screen.findByText(BANK + ' was deleted')).toBeInTheDocument()
  expect(screen.getByText(new RegExp(FILE))).toBeInTheDocument()
  expect(env.sent()).toHaveLength(1)
})
