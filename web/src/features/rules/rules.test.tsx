import { act, screen, waitFor, within } from '@testing-library/react'
import { onlineManager, QueryClient } from '@tanstack/react-query'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ALL_GRANTS, fail, installApi, ok, none, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { ruleKey } from './api'
import { compilePosition, isSensitive, offsetOf } from './problems'
import type { MatchingRule, MatchingRuleLastRun } from './types'
import { runCounts } from './last-run'
import { GROUP_SEPARATOR as G } from '@/lib/format'
import { plainText } from '@/test/plain-text'

afterEach(() => {
  act(() => onlineManager.setOnline(true))
  vi.unstubAllGlobals()
})

const GRANTS = [...ALL_GRANTS, 'rules:read', 'rules:write']
const now = '2026-11-21T10:00:00Z'
const rule = (over: Partial<MatchingRule> = {}): MatchingRule => ({
  id: '01JD3Y4C8V9M2Q7W5R6T0XZR01',
  name: 'Streaming',
  expression: "lowercase(tx.description) contains 'netflix'",
  purpose: 'matching',
  confirming: false,
  priority: 100,
  enabled: true,
  archived: false,
  archived_at: null,
  version: 1,
  created_at: now,
  updated_at: now,
  last_run: null,
  ...over,
})
const page = (items: MatchingRule[]) => ok({ items, next_cursor: null })
const routes = (over: Record<string, Handler> = {}, grants = GRANTS): Record<string, Handler> => ({ ...signedIn(undefined, grants), ...over })
type User = ReturnType<typeof userEvent.setup>
const URL1 = 'GET /api/v1/rules/01JD3Y4C8V9M2Q7W5R6T0XZR01'
const ID1 = '01JD3Y4C8V9M2Q7W5R6T0XZR01'

// A 404 that is not Ledger's: a proxy with no route to it, or somebody else's error body.
const foreign = [
  ['without an error body', () => ({ status: 404, json: {} })],
  ['with another code', () => fail(404, 'route_not_found', 'no route')],
] as const

describe('helpers', () => {
  it('reads the position of a compile error and maps it to an offset', () => {
    expect(compilePosition('unexpected token EOF (line 2, column 14)')).toEqual({ line: 2, column: 14 })
    expect(compilePosition('expression must be at most 1000 bytes')).toBeNull()
    expect(offsetOf('ab\ncde\nf', 2, 3)).toBe(5)
    expect(offsetOf('ab', 1, 99)).toBe(2)
  })
  it('knows which writes are sensitive, as the server does', () => {
    const cur = { confirming: false, expression: 'true', priority: 100, enabled: true }
    expect(isSensitive(null, { ...cur, confirming: true })).toBe(true)
    expect(isSensitive(null, cur)).toBe(false)
    expect(isSensitive(cur, { ...cur, expression: 'false', priority: 1 })).toBe(false)
    expect(isSensitive(cur, { ...cur, confirming: true })).toBe(true)
    const conf = { ...cur, confirming: true }
    expect(isSensitive(conf, { ...conf, expression: 'false' })).toBe(true)
    expect(isSensitive(conf, { ...conf, priority: 5 })).toBe(true)
    expect(isSensitive(conf, { ...conf, enabled: false })).toBe(false)
    expect(isSensitive({ ...conf, enabled: false }, conf)).toBe(true)
    expect(isSensitive(conf, { ...conf, confirming: false })).toBe(false)
  })
})

describe('rules list', () => {
  it('is for administrators: a person without rules:read sees no rule', async () => {
    const calls = installApi(routes({}, ['commitments:read']))
    renderApp('/admin/rules')
    expect(await screen.findByText(/You are not permitted to see this page/)).toBeInTheDocument()
    expect(calls.some((c) => c.path === '/api/v1/rules')).toBe(false)
  })

  it('lists rules in evaluation order with their state, and offers no write control to a reader', async () => {
    installApi(
      routes(
        {
          'GET /api/v1/rules': page([
            rule({ id: '01JD3Y4C8V9M2Q7W5R6T0XZR02', name: 'Late', priority: 200, confirming: true }),
            rule({ id: '01JD3Y4C8V9M2Q7W5R6T0XZR03', name: 'Off', priority: 5, enabled: false }),
            rule(),
          ]),
        },
        ['rules:read'],
      ),
    )
    renderApp('/admin/rules')
    const list = await screen.findByRole('table', { name: /^Matching rules, active/ })
    const items = within(list).getAllByRole('row').slice(1)
    expect(items.map((i) => within(i).getByRole('link').textContent)).toEqual(['Off', 'Streaming', 'Late'])
    expect(items[0]).toHaveTextContent(/^5\s*Off\s*Disabled, not evaluated/)
    expect(items[1]).toHaveTextContent('Suggests only')
    expect(items[2]).toHaveTextContent('Confirming')
    expect(screen.queryByRole('link', { name: 'New rule' })).toBeNull()
    expect(screen.getByText(/You can read these rules but not change them/)).toBeInTheDocument()
    expect(screen.getByTestId('rules-run-state')).toHaveTextContent('rules_incomplete')
    expect(screen.getByTestId('rules-run-state')).not.toHaveTextContent('does not report')
  })

  it('shows whether the last matching run hit its bound, or that it is not known (X2d)', async () => {
    const run = { candidates: 1, confirmed: 0, suggested: 1, dropped: 0, skipped: 0, rules_incomplete: true, rules_incomplete_reasons: ['time_limit'] }
    installApi(routes({ 'GET /api/v1/rules': page([]), 'GET /api/v1/payment-matching/runs/latest': ok({ ran: true, at: '2026-11-29T10:00:00Z', run }) }))
    renderApp('/admin/rules')
    const note = await screen.findByTestId('rules-incomplete')
    expect(note).toHaveTextContent('10 seconds')
    // The page's integrity signal is a toned notice with an icon and a title, not body text.
    expect(note).toHaveAttribute('data-tone', 'stale')
    expect(note).toHaveTextContent(/^Rules incomplete/)
    expect(note.querySelector('svg')).not.toBeNull()
  })

  it('makes a failed run an error notice and an unreadable state a stale one, each with an icon', async () => {
    installApi(routes({ 'GET /api/v1/rules': page([]), 'GET /api/v1/payment-matching/runs/latest': ok({ ran: true, failed: true, at: '2026-11-29T10:00:00Z', run: null }) }))
    const first = renderApp('/admin/rules')
    const failed = await screen.findByTestId('rules-run-failed')
    expect(failed).toHaveAttribute('data-tone', 'error')
    expect(failed).toHaveTextContent(/^Last matching run failed/)
    expect(failed.querySelector('svg')).not.toBeNull()
    first.unmount()
    installApi(routes({ 'GET /api/v1/rules': page([]), 'GET /api/v1/payment-matching/runs/latest': fail(500, 'internal', 'boom') }))
    renderApp('/admin/rules', new QueryClient({ defaultOptions: { queries: { retry: false } } }))
    const unreadable = await screen.findByTestId('rules-run-unreadable')
    expect(unreadable).toHaveAttribute('data-tone', 'stale')
    expect(unreadable.querySelector('svg')).not.toBeNull()
  })

  it('says it is not known before any run since the server started', async () => {
    installApi(routes({ 'GET /api/v1/rules': page([]), 'GET /api/v1/payment-matching/runs/latest': ok({ ran: false, at: null, run: null }) }))
    renderApp('/admin/rules')
    const unknown = await screen.findByTestId('rules-run-unknown')
    expect(unknown).toHaveTextContent('Unknown since the server started')
    expect(unknown).toHaveAttribute('data-tone', 'quiet')
  })

  it('filters by archived state and name on the server', async () => {
    const calls = installApi(routes({ 'GET /api/v1/rules': page([]) }))
    renderApp('/admin/rules')
    expect(await screen.findByText('No rules yet')).toBeInTheDocument()
    expect(calls.find((c) => c.path === '/api/v1/rules')!.query.get('archived')).toBe('false')
    const user = userEvent.setup()
    await user.click(within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: 'All' }))
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/v1/rules').some((c) => !c.query.has('archived'))).toBe(true))
    await user.type(screen.getByLabelText('Name starts with'), 'Str')
    await waitFor(() => expect(calls.some((c) => c.query.get('name[prefix]') === 'Str')).toBe(true))
  })

  it('keeps the rules and says they are stale when a refresh fails', async () => {
    let n = 0
    installApi(routes({ 'GET /api/v1/rules': () => (n++ === 0 ? page([rule()]) : fail(500, 'internal', 'boom')) }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    renderApp('/admin/rules', client)
    expect(await screen.findByText('Streaming')).toBeInTheDocument()
    await client.refetchQueries({ queryKey: ['rules'] })
    expect(await screen.findByText(/Could not refresh rules; showing data from/)).toBeInTheDocument()
    expect(screen.getByText('Streaming')).toBeInTheDocument()
  })
})

describe('new rule', () => {
  it('shows a compile error with its line and column and moves the caret there', async () => {
    installApi(
      routes({
        'POST /api/v1/rules': fail(400, 'validation_failed', 'invalid', { errors: [{ field: 'expression', message: 'unexpected token EOF (line 1, column 10)' }] }),
      }),
    )
    renderApp('/admin/rules/new')
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('Name'), 'Bad')
    await user.type(screen.getByLabelText('Expression'), 'tx.status ==')
    await user.click(screen.getByRole('button', { name: 'Create rule' }))
    expect(await screen.findByText('unexpected token EOF (line 1, column 10)')).toBeInTheDocument()
    expect(screen.getByLabelText('Expression')).toHaveAttribute('aria-invalid', 'true')
    await user.click(screen.getByRole('button', { name: 'Go to line 1, column 10' }))
    const ta = screen.getByLabelText('Expression') as HTMLTextAreaElement
    expect(ta).toHaveFocus()
    expect(ta.selectionStart).toBe(9)
  })

  it('checks local rules before sending, then creates and opens the rule', async () => {
    const created = rule({ id: '01JD3Y4C8V9M2Q7W5R6T0XZR09', name: 'New one', priority: 7 })
    const calls = installApi(routes({ 'POST /api/v1/rules': ok(created, 201), ['GET /api/v1/rules/' + created.id]: ok(created) }))
    renderApp('/admin/rules/new')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Create rule' }))
    expect(screen.getByText('Enter a name for the rule.')).toBeInTheDocument()
    expect(screen.getByText('Enter the expression.')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
    await user.type(screen.getByLabelText('Name'), '  New one ')
    await user.type(screen.getByLabelText('Expression'), 'true')
    await user.clear(screen.getByLabelText('Priority'))
    await user.type(screen.getByLabelText('Priority'), '7')
    await user.click(screen.getByRole('button', { name: 'Create rule' }))
    expect(await screen.findByRole('heading', { name: /New one/ })).toBeInTheDocument()
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'New one', expression: 'true', confirming: false, enabled: true, priority: 7 })
    expect(screen.getByTestId('rule-notice')).toHaveTextContent('The rule was created.')
  })

  it('asks before creating a confirming rule, and explains the sensitive write', async () => {
    const created = rule({ id: '01JD3Y4C8V9M2Q7W5R6T0XZR09', name: 'Sure', confirming: true })
    const calls = installApi(routes({ 'POST /api/v1/rules': ok(created, 201), ['GET /api/v1/rules/' + created.id]: ok(created) }))
    renderApp('/admin/rules/new')
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('Name'), 'Sure')
    await user.type(screen.getByLabelText('Expression'), 'true')
    await user.click(screen.getByLabelText(/^Confirming/))
    expect(screen.getByText(/This change is sensitive/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Create rule' }))
    const dlg = await screen.findByRole('alertdialog')
    expect(dlg).toHaveTextContent('A description is never proof of a payment')
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
    await user.click(within(dlg).getByRole('button', { name: 'Make it confirming' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ confirming: true }))
  })

  it('names the root token when the server refuses a sensitive write', async () => {
    installApi(routes({ 'POST /api/v1/rules': fail(403, 'root_token_required', 'needs the root token') }))
    renderApp('/admin/rules/new')
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('Name'), 'Sure')
    await user.type(screen.getByLabelText('Expression'), 'true')
    await user.click(screen.getByLabelText(/^Confirming/))
    await user.click(screen.getByRole('button', { name: 'Create rule' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Make it confirming' }))
    expect(await screen.findByText(/needs the root token; a session or an ordinary token is not enough/)).toBeInTheDocument()
  })
})

describe('edit rule', () => {
  it('sends only the changed members with the version it saw', async () => {
    const calls = installApi(
      routes({
        [URL1]: ok(rule()),
        ['PATCH /api/v1/rules/' + ID1]: ok(rule({ name: 'Streaming services', version: 2 })),
        'GET /api/v1/rules': page([]),
      }),
    )
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    const save = await screen.findByRole('button', { name: 'Save changes' })
    expect(save).toBeDisabled()
    await user.clear(screen.getByLabelText('Name'))
    await user.type(screen.getByLabelText('Name'), 'Streaming services')
    await user.click(save)
    expect(await screen.findByTestId('rule-notice')).toHaveTextContent('Saved. The rule is at version 2.')
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(patch.body).toEqual({ name: 'Streaming services' })
    expect(patch.headers['If-Match']).toBe('"1"')
    expect(patch.headers['Content-Type']).toBe('application/merge-patch+json')
    expect(screen.queryByText(/This change is sensitive/)).toBeNull()
  })

  it('warns before changing the expression of a confirming rule, and asks in the same dialog before sending it', async () => {
    const calls = installApi(routes({ [URL1]: ok(rule({ confirming: true })), ['PATCH /api/v1/rules/' + ID1]: ok(rule({ confirming: true, expression: 'true', version: 2 })), 'GET /api/v1/rules': page([]) }))
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    const ta = await screen.findByLabelText('Expression')
    await user.clear(ta)
    await user.type(ta, 'true')
    expect(screen.getByText(/This change is sensitive/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const dlg = await screen.findByRole('alertdialog')
    expect(dlg).toHaveTextContent('Change this confirming rule?')
    expect(dlg).toHaveTextContent('A description is never proof of a payment')
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
    await user.click(within(dlg).getByRole('button', { name: 'Save the change' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ expression: 'true' }))
  })

  it('asks before enabling a confirming rule, and not before an edit that is not sensitive', async () => {
    const calls = installApi(
      routes({ [URL1]: ok(rule({ confirming: true, enabled: false })), ['PATCH /api/v1/rules/' + ID1]: ok(rule({ confirming: true, enabled: true, version: 2 })), 'GET /api/v1/rules': page([]) }),
    )
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    // Enabled and Confirming are switches (spec v1 4.14), read out as on or off.
    const enabled = await screen.findByRole('switch', { name: 'Enabled' })
    expect(enabled).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('switch', { name: 'Confirming' })).toHaveAttribute('aria-checked', 'true')
    await user.click(enabled)
    expect(enabled).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Save the change' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ enabled: true }))
  })

  it('renames a confirming rule without a dialog', async () => {
    const calls = installApi(routes({ [URL1]: ok(rule({ confirming: true })), ['PATCH /api/v1/rules/' + ID1]: ok(rule({ confirming: true, name: 'New', version: 2 })), 'GET /api/v1/rules': page([]) }))
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    const name = await screen.findByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'New')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ name: 'New' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it.each([
    ['nothing else', {}],
    ['something else too', { priority: 7 }],
  ])('after a lost answer to a stored save, with %s changed elsewhere', async (_what, theirs) => {
    let current = rule()
    const calls = installApi(
      routes({
        [URL1]: () => ok(current),
        ['PATCH /api/v1/rules/' + ID1]: (r) => {
          if (r.headers['If-Match'] !== `"${current.version}"`) return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: current.version } })
          current = rule({ ...(r.body as object), ...theirs, version: 2 })
          throw new TypeError('Failed to fetch')
        },
      }),
    )
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await user.clear(await screen.findByLabelText('Name'))
    await user.type(screen.getByLabelText('Name'), 'My edit')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText(/Not confirmed/)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    if ('priority' in theirs) expect(await screen.findByTestId('conflict')).toHaveTextContent('Your earlier save was stored, and this rule has changed since too: it is now at version 2')
    else {
      expect(await screen.findByText('Your earlier save was stored. There is nothing left to save.')).toBeInTheDocument()
      expect(screen.queryByTestId('conflict')).toBeNull()
      expect(screen.getByRole('main')).not.toHaveTextContent(/changed elsewhere|Not confirmed/)
    }
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2)
  })

  it('saves a name put back to what it was after a lost answer', async () => {
    let current = rule()
    const calls = installApi(
      routes({
        [URL1]: () => ok(current),
        ['PATCH /api/v1/rules/' + ID1]: (r) => {
          if (r.headers['If-Match'] !== `"${current.version}"`) return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: current.version } })
          current = rule({ ...(r.body as object), version: current.version + 1 })
          if (current.version === 2) throw new TypeError('Failed to fetch')
          return ok(current)
        },
      }),
    )
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    const name = async (to: string) => {
      await user.clear(screen.getByLabelText('Name'))
      await user.type(screen.getByLabelText('Name'), to)
    }
    const press = () => user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByLabelText('Name')
    await name('My edit')
    await press()
    await screen.findByText(/Not confirmed/)
    await name(rule().name)
    await press()
    expect(await screen.findByText('Your earlier save was stored. What you changed after it is not saved yet: save again.')).toBeInTheDocument()
    await press()
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(3))
    expect(calls.filter((c) => c.method === 'PATCH').at(-1)).toMatchObject({ headers: { 'If-Match': '"2"' }, body: { name: rule().name } })
  })

  it.each([
    ['two lost answers', ['My edit', rule().name]],
    ['three lost answers', ['My edit', 'Another', rule().name]],
  ])('can still save after %s in a row, the first of them stored', async (_what, names) => {
    let current = rule()
    let sends = 0
    const calls = installApi(
      routes({
        [URL1]: () => ok(current),
        ['PATCH /api/v1/rules/' + ID1]: (r) => {
          const stale = r.headers['If-Match'] !== `"${current.version}"`
          if (!stale) current = rule({ ...(r.body as object), version: current.version + 1 })
          if (++sends <= names.length) throw new TypeError('Failed to fetch')
          return stale ? fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: current.version } }) : ok(current)
        },
      }),
    )
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await screen.findByLabelText('Name')
    const press = () => user.click(screen.getByRole('button', { name: 'Save changes' }))
    for (const [i, to] of names.entries()) {
      await user.clear(screen.getByLabelText('Name'))
      await user.type(screen.getByLabelText('Name'), to)
      await press()
      await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(i + 1))
    }
    // The name typed is the opened one, and Ledger holds the first edit.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled())
    await press()
    await screen.findByText(/Your earlier save was stored/)
    await press()
    await waitFor(() => expect(current.name).toBe(rule().name))
  })

  it('has nothing left to save once the value put back is accepted after a lost one', async () => {
    const current = rule()
    let sends = 0
    const calls = installApi(
      routes({
        [URL1]: () => ok(current),
        // The first save never arrives; the second changes nothing, so the version stays.
        ['PATCH /api/v1/rules/' + ID1]: () => {
          if (++sends === 1) throw new TypeError('Failed to fetch')
          return ok(current)
        },
      }),
    )
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await user.clear(await screen.findByLabelText('Name'))
    await user.type(screen.getByLabelText('Name'), 'My edit')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText(/Not confirmed/)
    await user.clear(screen.getByLabelText('Name'))
    await user.type(screen.getByLabelText('Name'), rule().name)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled())
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2)
  })

  it.each([
    ['is stored', false],
    ['is refused, as somebody else changed the rule', true],
  ])('says nothing about a newer version while a save is out, and what is true once it %s', async (_what, theirs) => {
    let current = rule()
    let answer = () => {}
    const held = new Promise<void>((r) => (answer = r))
    const calls = installApi(
      routes({
        [URL1]: () => ok(current),
        ['PATCH /api/v1/rules/' + ID1]: async (r) => {
          current = theirs ? rule({ name: 'Renamed elsewhere', version: 2 }) : rule({ ...(r.body as object), version: 2 })
          const mine = current
          await held
          return theirs ? fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 2 } }) : ok(mine)
        },
      }),
    )
    const client = new QueryClient()
    renderApp('/admin/rules/' + ID1, client)
    const user = userEvent.setup()
    await user.clear(await screen.findByLabelText('Name'))
    await user.type(screen.getByLabelText('Name'), 'My edit')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1))
    // As when the window gets the focus: the read overtakes the save's answer.
    await client.refetchQueries({ queryKey: ruleKey(ID1) })
    expect(client.getQueryData(ruleKey(ID1))).toMatchObject({ version: 2 })
    // The read is on the page by now: its observers are told on a timer.
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('conflict')).toBeNull()
    expect(screen.getByRole('main')).not.toHaveTextContent('Nothing was saved')
    answer()
    if (theirs) expect(await screen.findByTestId('conflict')).toHaveTextContent('it is now at version 2, and your edits were made on version 1. Nothing was saved.')
    else {
      expect(await screen.findByTestId('rule-notice')).toHaveTextContent('Saved. The rule is at version 2.')
      expect(screen.queryByTestId('conflict')).toBeNull()
    }
  })

  it('does not say that nothing was saved while an earlier save has no answer', async () => {
    let current = rule()
    installApi(
      routes({
        [URL1]: () => ok(current),
        // Lost on the way back, and what stands afterwards is somebody else's.
        ['PATCH /api/v1/rules/' + ID1]: () => {
          current = rule({ name: 'Renamed elsewhere', version: 3 })
          throw new TypeError('Failed to fetch')
        },
      }),
    )
    const client = new QueryClient()
    renderApp('/admin/rules/' + ID1, client)
    const user = userEvent.setup()
    await user.clear(await screen.findByLabelText('Name'))
    await user.type(screen.getByLabelText('Name'), 'My edit')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText(/Not confirmed/)
    await client.refetchQueries({ queryKey: ruleKey(ID1) })
    const box = await screen.findByTestId('conflict')
    expect(box).toHaveTextContent('it is now at version 3, and your edits were made on version 1. Your earlier save got no answer, so it may have been stored.')
    expect(box).not.toHaveTextContent('Nothing was saved')
  })

  it('reports somebody else’s change that no save of this form met, without saying that nothing was saved', async () => {
    let current = rule()
    installApi(routes({ [URL1]: () => ok(current) }))
    const client = new QueryClient()
    renderApp('/admin/rules/' + ID1, client)
    await screen.findByLabelText('Name')
    current = rule({ name: 'Renamed elsewhere', version: 2 })
    await client.refetchQueries({ queryKey: ruleKey(ID1) })
    const box = await screen.findByTestId('conflict')
    expect(box).toHaveTextContent('it is now at version 2, and your edits were made on version 1. Your edits are kept below')
    expect(box).not.toHaveTextContent('Nothing was saved')
  })

  it('does not say beside "Saved" that nothing was saved, when somebody else changed the rule after it', async () => {
    let current = rule()
    let answer = () => {}
    const held = new Promise<void>((r) => (answer = r))
    const calls = installApi(
      routes({
        [URL1]: () => ok(current),
        ['PATCH /api/v1/rules/' + ID1]: async (r) => {
          const mine = rule({ ...(r.body as object), version: 2 })
          // Stored, and changed by somebody else before the answer arrives.
          current = rule({ ...mine, priority: 7, version: 3 })
          await held
          return ok(mine)
        },
      }),
    )
    const client = new QueryClient()
    renderApp('/admin/rules/' + ID1, client)
    const user = userEvent.setup()
    await user.clear(await screen.findByLabelText('Name'))
    await user.type(screen.getByLabelText('Name'), 'My edit')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1))
    await client.refetchQueries({ queryKey: ruleKey(ID1) })
    answer()
    expect(await screen.findByTestId('rule-notice')).toHaveTextContent('Saved. The rule is at version 2.')
    await client.refetchQueries({ queryKey: ruleKey(ID1) })
    const box = await screen.findByTestId('conflict')
    expect(box).toHaveTextContent('it is now at version 3, and your edits were made on version 2.')
    expect(box).not.toHaveTextContent('Nothing was saved')
  })

  it('never has the newer-version alert on the page during a plain save, not even for a moment', async () => {
    let current = rule()
    installApi(routes({ [URL1]: () => ok(current), ['PATCH /api/v1/rules/' + ID1]: (r) => ok((current = rule({ ...(r.body as object), version: 2 }))), 'GET /api/v1/rules': page([]) }))
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await user.clear(await screen.findByLabelText('Name'))
    await user.type(screen.getByLabelText('Name'), 'My edit')
    let seen = 0
    const watch = new MutationObserver(() => void (screen.queryByTestId('conflict') && seen++))
    watch.observe(document.body, { subtree: true, childList: true })
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByTestId('rule-notice')
    await new Promise((r) => setTimeout(r, 50))
    watch.disconnect()
    expect(seen).toBe(0)
  })

  it('keeps what was typed while a save was out, as a change on the new version', async () => {
    let current = rule()
    let answer = () => {}
    const held = new Promise<void>((r) => (answer = r))
    const calls = installApi(
      routes({
        [URL1]: () => ok(current),
        ['PATCH /api/v1/rules/' + ID1]: async (r) => {
          current = rule({ ...current, ...(r.body as object), version: current.version + 1 })
          const mine = current
          await held
          return ok(mine)
        },
        'GET /api/v1/rules': page([]),
      }),
    )
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    const name = await screen.findByLabelText('Name')
    await user.clear(name)
    // The server trims the name: what it answers is taken, since nothing was typed there since.
    await user.type(name, 'My edit ')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1))
    await user.clear(screen.getByLabelText('Priority'))
    await user.type(screen.getByLabelText('Priority'), '7')
    answer()
    expect(await screen.findByTestId('rule-notice')).toHaveTextContent('Saved. The rule is at version 2.')
    expect(screen.getByLabelText('Priority')).toHaveValue('7')
    expect(screen.getByLabelText('Name')).toHaveValue('My edit')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2))
    expect(calls.filter((c) => c.method === 'PATCH')[1]).toMatchObject({ headers: { 'If-Match': '"2"' }, body: { priority: 7 } })
  })

  it.each([
    ['the expression', { confirming: true }, async (user: User) => user.type(screen.getByLabelText('Expression'), ' and true'), 'Change this confirming rule?'],
    ['the Confirming switch', {}, async (user: User) => user.click(screen.getByRole('switch', { name: 'Confirming' })), 'Make this rule confirming?'],
    ['the priority, to what is no number', { confirming: true }, async (user: User) => user.type(screen.getByLabelText('Priority'), 'x'), null],
  ])('sends what was on the screen at the press of a save that waited for the network, though %s was changed meanwhile', async (_what, over, change, question) => {
    let current = rule(over)
    const calls = installApi(
      routes({
        [URL1]: () => ok(current),
        ['PATCH /api/v1/rules/' + ID1]: (r) => ok((current = rule({ ...current, ...(r.body as object), version: current.version + 1 }))),
        'GET /api/v1/rules': page([]),
      }),
    )
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await user.clear(await screen.findByLabelText('Name'))
    await user.type(screen.getByLabelText('Name'), 'New name')
    act(() => onlineManager.setOnline(false))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByRole('button', { name: 'Saving…' })
    await change(user)
    act(() => onlineManager.setOnline(true))
    expect(await screen.findByTestId('rule-notice')).toHaveTextContent('Saved. The rule is at version 2.')
    const sent = () => calls.filter((c) => c.method === 'PATCH')
    expect(sent().map((c) => c.body)).toEqual([{ name: 'New name' }])
    // What was changed meanwhile is still there, not saved: the next press checks it and asks.
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    if (question) expect(await screen.findByRole('alertdialog')).toHaveTextContent(question)
    else expect(await screen.findByText(/The priority is a whole number/)).toBeInTheDocument()
    expect(sent()).toHaveLength(1)
  })

  it('keeps what was typed while an Archive waited for the network', async () => {
    let current = rule()
    installApi(
      routes({
        [URL1]: () => ok(current),
        ['POST /api/v1/rules/' + ID1 + '/archive']: () => ok((current = rule({ archived: true, archived_at: now, version: 2 }))),
        'GET /api/v1/rules': page([]),
      }),
    )
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await screen.findByLabelText('Name')
    act(() => onlineManager.setOnline(false))
    await user.click(screen.getByRole('button', { name: 'Archive' }))
    await screen.findByRole('button', { name: 'Saving…' })
    await user.type(screen.getByLabelText('Name'), ' two')
    act(() => onlineManager.setOnline(true))
    expect(await screen.findByTestId('rule-notice')).toHaveTextContent('The rule is archived')
    expect(screen.getByLabelText('Name')).toHaveValue('Streaming two')
  })

  it('creates the rule that was on the screen at the press, though it waited for the network', async () => {
    const calls = installApi(routes({ 'POST /api/v1/rules': (r) => ok(rule(r.body as Partial<MatchingRule>), 201), [URL1]: ok(rule()) }))
    renderApp('/admin/rules/new')
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('Name'), 'Mine')
    await user.type(screen.getByLabelText('Expression'), 'true')
    act(() => onlineManager.setOnline(false))
    await user.click(screen.getByRole('button', { name: 'Create rule' }))
    await screen.findByRole('button', { name: 'Saving…' })
    await user.click(screen.getByRole('switch', { name: 'Confirming' }))
    act(() => onlineManager.setOnline(true))
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ name: 'Mine', expression: 'true', confirming: false }))
  })

  it('keeps the edits on a version conflict and loads the current version only on request', async () => {
    let current = rule()
    const calls = installApi(
      routes({
        [URL1]: () => ok(current),
        ['PATCH /api/v1/rules/' + ID1]: () => {
          current = rule({ name: 'Renamed elsewhere', version: 2 })
          return fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 2 } })
        },
      }),
    )
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await user.clear(await screen.findByLabelText('Name'))
    await user.type(screen.getByLabelText('Name'), 'My edit')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    const box = await screen.findByTestId('conflict')
    expect(box).toHaveTextContent('now at version 2')
    expect(screen.getByLabelText('Name')).toHaveValue('My edit')
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1)
    await user.click(within(box).getByRole('button', { name: /Load the current version/ }))
    expect(screen.getByLabelText('Name')).toHaveValue('Renamed elsewhere')
    expect(screen.queryByTestId('conflict')).toBeNull()
  })

  it('archives and unarchives with the version, and says what archiving does', async () => {
    let r = rule()
    const calls = installApi(
      routes({
        [URL1]: () => ok(r),
        ['POST /api/v1/rules/' + ID1 + '/archive']: () => ok((r = rule({ archived: true, archived_at: now, version: 2 }))),
        ['POST /api/v1/rules/' + ID1 + '/unarchive']: () => ok((r = rule({ version: 3 }))),
        'GET /api/v1/rules': page([]),
      }),
    )
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Archive' }))
    expect(await screen.findByTestId('rule-notice')).toHaveTextContent('no longer evaluated')
    expect(calls.find((c) => c.path.endsWith('/archive'))!.headers['If-Match']).toBe('"1"')
    await user.click(screen.getByRole('button', { name: 'Unarchive' }))
    expect(await screen.findByTestId('rule-notice')).toHaveTextContent('active again')
    expect(calls.find((c) => c.path.endsWith('/unarchive'))!.headers['If-Match']).toBe('"2"')
  })

  it('asks before unarchiving a confirming rule', async () => {
    const archivedRule = rule({ confirming: true, archived: true, archived_at: now, version: 2 })
    const calls = installApi(routes({ [URL1]: ok(archivedRule), ['POST /api/v1/rules/' + ID1 + '/unarchive']: ok(rule({ confirming: true, version: 3 })), 'GET /api/v1/rules': page([]) }))
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Unarchive' }))
    const dlg = await screen.findByRole('alertdialog')
    expect(dlg).toHaveTextContent('Unarchive this confirming rule?')
    expect(calls.some((c) => c.path.endsWith('/unarchive'))).toBe(false)
    await user.click(within(dlg).getByRole('button', { name: 'Unarchive the rule' }))
    await waitFor(() => expect(calls.find((c) => c.path.endsWith('/unarchive'))!.headers['If-Match']).toBe('"2"'))
  })

  it('deletes only after a confirmation that names what stays', async () => {
    const calls = installApi(routes({ [URL1]: ok(rule()), ['DELETE /api/v1/rules/' + ID1]: none(), 'GET /api/v1/rules': page([]) }))
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    const dlg = await screen.findByRole('alertdialog')
    expect(dlg).toHaveTextContent('unattributed')
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    await user.click(within(dlg).getByRole('button', { name: 'Delete rule' }))
    expect(await screen.findByText('No rules yet')).toBeInTheDocument()
    expect(calls.find((c) => c.method === 'DELETE')!.headers['If-Match']).toBe('"1"')
    expect(screen.getByRole('heading', { name: 'Matching rules' })).toHaveFocus()
  })

  it('says that the rule was already deleted, and goes to the list', async () => {
    installApi(routes({ [URL1]: ok(rule()), ['DELETE /api/v1/rules/' + ID1]: fail(404, 'not_found', 'no such resource'), 'GET /api/v1/rules': page([]) }))
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete rule' }))
    expect((await screen.findAllByText(rule().name + ' was already deleted'))[0]).toBeInTheDocument()
    expect(await screen.findByText('No rules yet')).toBeInTheDocument()
  })

  it.each(foreign)('does not call a rule not found on a 404 %s', async (_, reply) => {
    installApi(routes({ [URL1]: reply }))
    renderApp('/admin/rules/' + ID1)
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Rule not found' })).not.toBeInTheDocument()
  })

  it('says so when the rule does not exist, and is read-only without rules:write', async () => {
    installApi(routes({ [URL1]: fail(404, 'not_found', 'no rule') }))
    renderApp('/admin/rules/' + ID1)
    expect(await screen.findByRole('heading', { name: 'Rule not found' })).toBeInTheDocument()
    vi.unstubAllGlobals()
    installApi(routes({ [URL1]: ok(rule()) }, ['rules:read']))
    renderApp('/admin/rules/' + ID1)
    expect(await screen.findAllByText(/You can read this rule but not change it/)).not.toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Run on this pair' })).toBeDisabled()
  })
})

describe('dry run', () => {
  it('is off without rules:write: the sample fields and the button are disabled', async () => {
    installApi(routes({ [URL1]: ok(rule()) }, [...ALL_GRANTS, 'rules:read']))
    renderApp('/admin/rules/' + ID1)
    const amount = await screen.findByLabelText('Amount')
    expect(amount).toBeDisabled()
    expect(screen.getByLabelText('Due date')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Run on this pair' })).toBeDisabled()
    expect(screen.getByText(/needs the rules:write grant/)).toBeInTheDocument()
  })

  it('asks about the unsaved expression and the sample pair, and shows the answer in words', async () => {
    let answer: unknown = { matched: true, error: null }
    const calls = installApi(routes({ [URL1]: ok(rule()), 'POST /api/v1/rules/evaluate': () => ok(answer) }))
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await user.clear(await screen.findByLabelText('Expression'))
    await user.type(screen.getByLabelText('Expression'), 'true')
    await user.type(screen.getByLabelText('Amount'), '12.50')
    await user.type(screen.getByLabelText('Description'), 'NETFLIX')
    await user.type(screen.getByLabelText('Commitment name'), 'Streaming')
    await user.click(screen.getByRole('button', { name: 'Run on this pair' }))
    expect(await screen.findByTestId('dry-run-result')).toHaveTextContent('This rule would suggest this pair.')
    const body = calls.find((c) => c.path.endsWith('/evaluate'))!.body as { expression: string; transaction: Record<string, string>; occurrence: Record<string, string> }
    expect(body.expression).toBe('true')
    expect(body.transaction).toMatchObject({ amount: '12.50', description: 'NETFLIX', status: 'booked' })
    expect(body.occurrence.commitment).toBe('Streaming')
    answer = { matched: false, error: null }
    await user.click(screen.getByRole('button', { name: 'Run on this pair' }))
    await waitFor(() => expect(screen.getByTestId('dry-run-result')).toHaveTextContent('does not match this pair'))
    answer = { matched: false, error: 'decimal_cmp: the first argument is not a decimal amount' }
    await user.click(screen.getByRole('button', { name: 'Run on this pair' }))
    await waitFor(() => expect(screen.getByTestId('dry-run-result')).toHaveTextContent('Could not be judged for this pair: decimal_cmp'))
  })

  it.each([
    ['Run on this pair', fail(403, 'forbidden', 'The server said no.'), 'Not checked: The server said no.'],
    ['Run on this pair', fail(500, 'internal', 'boom'), 'Not checked: boom.'],
    ['Check that it compiles', fail(500, 'internal', 'boom'), 'Not checked: boom.'],
  ])('%s saves nothing, so a failure says nothing about a change', async (button, reply, said) => {
    installApi(routes({ [URL1]: ok(rule()), 'POST /api/v1/rules/evaluate': reply }))
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: button }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(said)
    expect(alert).not.toHaveTextContent(/changed|saved|confirmed|unknown/i)
  })

  it('puts a compile error of the dry run beside the expression, and checks an expression on its own', async () => {
    installApi(
      routes({
        [URL1]: ok(rule()),
        'POST /api/v1/rules/evaluate': (req) =>
          (req.body as { expression: string }).expression === 'true' ? ok({ matched: false, error: null }) : fail(400, 'validation_failed', 'invalid', { errors: [{ field: 'expression', message: 'function len is not allowed (line 1, column 1)' }] }),
      }),
    )
    renderApp('/admin/rules/' + ID1)
    const user = userEvent.setup()
    const ta = await screen.findByLabelText('Expression')
    await user.clear(ta)
    await user.type(ta, 'len(x)')
    await user.click(screen.getByRole('button', { name: 'Run on this pair' }))
    expect(await screen.findByText('function len is not allowed (line 1, column 1)')).toBeInTheDocument()
    expect(screen.queryByTestId('dry-run-result')).toBeNull()
    await user.clear(ta)
    await user.type(ta, 'true')
    await user.click(screen.getByRole('button', { name: 'Check that it compiles' }))
    expect(await screen.findByTestId('expression-ok')).toHaveTextContent('That says nothing about which pairs it matches')
    expect(screen.queryByText(/function len is not allowed/)).toBeNull()
  })
})

describe('each rule\'s last run (ADR-0106)', () => {
  const run = (over: Partial<MatchingRuleLastRun> = {}): MatchingRuleLastRun => ({ at: '2026-11-21T09:30:00Z', rule_version: 1, outcome: 'complete', evaluated: 120, matched: 3, errors: 0, reasons: [], ...over })
  const R = (n: string, name: string, over: Partial<MatchingRule>) => rule({ id: '01JD3Y4C8V9M2Q7W5R6T0XZR' + n, name, ...over })
  const RULES = [
    R('11', 'Never', { priority: 1, last_run: null }),
    R('12', 'Done', { priority: 2, last_run: run() }),
    R('13', 'Partly', { priority: 3, last_run: run({ outcome: 'incomplete', matched: 7, errors: 2, reasons: ['evaluation_budget', 'evaluation_errors'] }) }),
    R('14', 'Broken', { priority: 4, last_run: run({ outcome: 'failed', evaluated: null, matched: null, errors: null, reasons: ['not_compiled'] }) }),
    R('15', 'Changed', { priority: 5, version: 3, last_run: run({ rule_version: 2, evaluated: 1, matched: 1 }) }),
  ]
  const cell = (row: HTMLElement) => within(row).getByTestId('rule-last-run')

  it('groups the evaluation budget in the About text as a count', async () => {
    installApi(routes({ 'GET /api/v1/rules': page(RULES) }, ['rules:read']))
    renderApp('/admin/rules')
    const state = await screen.findByTestId('rules-run-state')
    expect(state).toHaveTextContent('at most 100 000 rule evaluations')
    // The group separator is an element of its own (components/count.tsx), so it keeps its visible gap in prose.
    expect(Array.from(state.querySelectorAll('span'), (s) => s.textContent)).toContain('\u202f')
  })

  it('words the counts, a lower bound when incomplete, none when failed', () => {
    expect(plainText(runCounts(run())!)).toBe('Matched 3 of 120 pairs the rule was asked about')
    expect(plainText(runCounts(run({ evaluated: 1, matched: 0, errors: 1 }))!)).toBe('Matched 0 of 1 pair the rule was asked about, 1 error')
    expect(plainText(runCounts(run({ outcome: 'incomplete', evaluated: 2000, matched: 7, errors: 2 }))!)).toBe(`Matched at least 7 of 2${G}000 pairs the rule was asked about, 2 errors`)
    expect(runCounts(run({ outcome: 'failed', evaluated: null, matched: null, errors: null }))).toBeNull()
  })

  it('shows each outcome in the Last run column, and "Never run" for null', async () => {
    installApi(routes({ 'GET /api/v1/rules': page(RULES) }, ['rules:read']))
    renderApp('/admin/rules')
    const table = await screen.findByRole('table', { name: /^Matching rules, active/ })
    expect(within(table).getByRole('columnheader', { name: 'Last run' })).toBeInTheDocument()
    const rows = within(table).getAllByRole('row').slice(1)
    expect(cell(rows[0]!)).toHaveTextContent(/^Never run$/)
    expect(cell(rows[0]!)).toHaveAttribute('data-outcome', 'never')
    expect(cell(rows[1]!)).toHaveTextContent('Complete· 2026-11-21 09:30 UTCMatched 3 of 120 pairs the rule was asked about.')
    expect(cell(rows[2]!)).toHaveTextContent(
      `Incomplete· 2026-11-21 09:30 UTCMatched at least 7 of 120 pairs the rule was asked about, 2 errors. Because the run reached its limit of 100 000 rule evaluations first; it failed on some pairs (each counted as no match).`,
    )
    expect(cell(rows[3]!)).toHaveTextContent('Failed· 2026-11-21 09:30 UTCBecause its expression no longer compiles, so it was not evaluated.')
    // The budget's group separator is its own element, so it keeps a visible gap (components/count.tsx).
    expect(Array.from(cell(rows[2]!).querySelectorAll('span'), (s) => s.textContent)).toContain('\u202f')
    expect(cell(rows[3]!)).not.toHaveTextContent(/Matched/)
    expect(cell(rows[4]!)).toHaveTextContent('Before your last change: it ran version 2.')
    expect(cell(rows[1]!)).not.toHaveTextContent(/Before your last change/)
  })

  it('names a run that ended with an error', async () => {
    installApi(routes({ 'GET /api/v1/rules': page([R('16', 'Whole run', { last_run: run({ outcome: 'failed', evaluated: null, matched: null, errors: null, reasons: ['run_failed'] }) })]) }, ['rules:read']))
    renderApp('/admin/rules')
    const table = await screen.findByRole('table', { name: /^Matching rules/ })
    expect(within(table).getByTestId('rule-last-run')).toHaveTextContent('Because the run ended with an error.')
  })

  it('puts the last run under each rule of the phone feed, labelled', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    installApi(routes({ 'GET /api/v1/rules': page(RULES.slice(0, 2)) }, ['rules:read']))
    renderApp('/admin/rules')
    const feed = await screen.findByTestId('rules-feed')
    const cells = within(feed).getAllByTestId('rule-last-run')
    expect(cells[0]).toHaveTextContent('Last run: never. No matching run has evaluated this rule yet.')
    expect(cells[1]).toHaveTextContent(/^Last run:Complete· 2026-11-21 09:30 UTCMatched 3 of 120 pairs the rule was asked about\.$/)
  })

  it('shows the last run on the rule page, and "never" for a rule no run has evaluated', async () => {
    installApi(routes({ [URL1]: ok(rule({ version: 2, last_run: run({ outcome: 'incomplete', reasons: ['time_limit'], rule_version: 1 }) })) }))
    renderApp('/admin/rules/' + ID1)
    const line = await screen.findByTestId('rule-page-last-run')
    expect(line).toHaveTextContent('Last run:Incomplete· 2026-11-21 09:30 UTCMatched at least 3 of 120 pairs the rule was asked about. Because the run spent its 10 seconds on rules first.Before your last change: it ran version 1.')
  })

  it('says a rule has never run on its page', async () => {
    installApi(routes({ [URL1]: ok(rule()) }))
    renderApp('/admin/rules/' + ID1)
    expect(await screen.findByTestId('rule-page-last-run')).toHaveTextContent('Last run: never. No matching run has evaluated this rule yet.')
  })
})
