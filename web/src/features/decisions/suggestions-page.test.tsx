import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { setGhost } from '@/lib/ghost'
import { makeQueryClient } from '@/lib/query'
import { findRail, ALL_GRANTS, fail, installApi, ok, renderApp, signedIn, type Handler, type Req } from '@/test/fake-api'
import { match } from '@/features/matches/fixtures'
import { alert, def, suggestion } from './fixtures'
import type { Alert, Suggestion } from './types'

let calls: Req[]
let sugs: Suggestion[]
let alerts: Alert[]
let extra: Record<string, Handler>
let grants: string[]

const routes = (): Record<string, Handler> => ({
  ...signedIn(undefined, grants),
  'GET /api/v1/suggestions': (r) => {
    const st = r.query.getAll('state')
    return ok({ items: sugs.filter((s) => st.includes(s.state)), next_cursor: null })
  },
  'GET /api/v1/alerts': (r) => {
    const st = r.query.getAll('state')
    return ok({ items: alerts.filter((a) => st.includes(a.state)), next_cursor: null })
  },
  'GET /api/v1/categories': ok({ items: [def('cat-groc', 'Groceries', 'category'), def('cat-home', 'Home', 'category')], next_cursor: null }),
  'GET /api/v1/labels': ok({ items: [def('lab-a', 'Essential', 'label'), def('lab-b', 'Shared', 'label')], next_cursor: null }),
  'GET /api/v1/commitments/c-a': ok({ id: 'c-a', name: 'Rent' }),
  ...extra,
})
const start = (path = '/suggestions') => {
  calls = installApi(routes())
  return renderApp(path, makeQueryClient())
}
const posts = () => calls.filter((c) => c.method === 'POST')

beforeEach(() => {
  sugs = [suggestion('a')]
  alerts = []
  extra = {}
  grants = [...ALL_GRANTS, 'decisions:read', 'decisions:write']
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setCsrfToken(null)
})

// A 404 that is not Ledger's: a proxy with no route to it, or somebody else's error body.
const foreign = [
  ['without an error body', () => ({ status: 404, json: {} })],
  ['with another code', () => fail(404, 'route_not_found', 'no route')],
] as const

describe('suggestions review', () => {
  it('shows a pending suggestion with its provenance, the named choice and the state in words', async () => {
    start()
    const card = await screen.findByRole('article', { name: /Category suggestion for/ })
    await waitFor(() => expect(card).toHaveTextContent('Groceries'))
    expect(within(card).getByTestId('provenance')).toHaveTextContent('suggested by testprov/test-model')
    expect(card).toHaveTextContent('Needs review')
    expect(card).toHaveTextContent('a proposal')
    expect(card).toHaveTextContent('high')
  })

  it('names a transaction by payee, date, amount and account, with a link to it, and hides the amount in Ghost mode', async () => {
    const transaction = match('a').transaction!
    sugs = [
      suggestion('a', { object_type: 'transaction', object_id: 'tx-a', transaction }),
      suggestion('b', { task: 'label_suggestion', object_type: 'transaction', object_id: 'tx-a', transaction, decision: { choice: null, choices: ['lab-a'], confidence: null } }),
    ]
    extra['GET /api/v1/bank-accounts'] = ok({ items: [{ id: 'acc', name: 'Everyday', display_name: 'Everyday', currency: 'EUR' }], next_cursor: null })
    start()
    const cards = await screen.findAllByRole('article', { name: /suggestion for a transaction/ })
    expect(cards).toHaveLength(2)
    for (const card of cards) {
      const facts = within(card).getByTestId('suggestion-transaction')
      expect(within(facts).getByRole('link', { name: 'Landlord Ltd' })).toHaveAttribute('href', '/transactions/tx-a')
      expect(facts).toHaveTextContent('RENT NOVEMBER')
      expect(facts).toHaveTextContent('2026-11-24')
      await waitFor(() => expect(facts).toHaveTextContent('Everyday'))
      expect(facts).toHaveTextContent('10.00')
      expect(card).not.toHaveTextContent('tx-a')
    }
    // One read of the accounts for all cards, and none of single transactions.
    expect(calls.filter((c) => c.path.startsWith('/api/v1/transactions'))).toHaveLength(0)
    expect(calls.filter((c) => c.path === '/api/v1/bank-accounts')).toHaveLength(1)
    act(() => setGhost(true))
    expect(cards[0]).not.toHaveTextContent('10.00')
    act(() => setGhost(false))
  })

  it('says why a transaction is not described, and keeps its identifier', async () => {
    sugs = [suggestion('a', { object_type: 'transaction', object_id: 'tx-a', transaction: null })]
    grants = ['decisions:read', 'decisions:write']
    start()
    const card = await screen.findByRole('article', { name: /Category suggestion for transaction tx-a/ })
    await waitFor(() => expect(card).toHaveTextContent('reading transactions needs the connections:read grant'))
  })

  it('says a transaction could not be read, or that its bank text is hidden', async () => {
    const transaction = { ...match('a').transaction!, description: null, counterparty: null }
    sugs = [suggestion('a', { object_type: 'transaction', object_id: 'tx-a', transaction: null }), suggestion('b', { object_type: 'transaction', object_id: 'tx-a', transaction })]
    start()
    const [unread, hidden] = await screen.findAllByRole('article')
    await waitFor(() => expect(unread).toHaveTextContent('could not be read'))
    expect(hidden).toHaveTextContent('Bank description hidden')
    expect(within(hidden!).getByRole('link', { name: 'Open the transaction' })).toBeInTheDocument()
  })

  it('accepts: posts once, says what was assigned and that the provenance stays', async () => {
    const user = userEvent.setup()
    extra['POST /api/v1/suggestions/sg-a/accept'] = () => {
      sugs = [suggestion('a', { state: 'accepted', decided_at: '2026-11-21T10:00:00Z' })]
      return ok(sugs[0])
    }
    start()
    await user.click(await screen.findByRole('button', { name: 'Accept' }))
    const note = await screen.findByText(/Accepted: category Groceries/)
    expect(note).toHaveTextContent('suggested by testprov/test-model')
    expect(posts()).toHaveLength(1)
    // The card keeps its place, says what happened and has nothing left to press (ADR-0101, point 12).
    const card = screen.getByRole('article')
    expect(card).toContainElement(note)
    await waitFor(() => expect(card).toHaveTextContent('Accepted'))
    expect(within(card).queryByRole('button')).not.toBeInTheDocument()
    expect(note).toHaveFocus()
    expect(screen.getByText(/Nothing left to review/)).toBeInTheDocument()
  })

  it('rejects without assigning anything', async () => {
    const user = userEvent.setup()
    extra['POST /api/v1/suggestions/sg-a/reject'] = () => {
      sugs = []
      return ok(suggestion('a', { state: 'rejected' }))
    }
    start()
    await user.click(await screen.findByRole('button', { name: 'Reject' }))
    expect(await screen.findByText(/Rejected: nothing was assigned/)).toBeInTheDocument()
  })

  it('corrects with the person\'s own category, sending its id', async () => {
    const user = userEvent.setup()
    extra['POST /api/v1/suggestions/sg-a/correct'] = () => {
      sugs = []
      return ok(suggestion('a', { state: 'rejected' }))
    }
    start()
    await user.click(await screen.findByRole('button', { name: 'Give my own…' }))
    await user.selectOptions(await screen.findByLabelText('Your category'), 'cat-home')
    await user.click(screen.getByRole('button', { name: 'Save my answer' }))
    expect(await screen.findByText(/Corrected: your own answer/)).toBeInTheDocument()
    expect(posts()[0]!.body).toEqual({ category_id: 'cat-home' })
  })

  it('corrects a label suggestion with label ids and needs at least one', async () => {
    const user = userEvent.setup()
    sugs = [suggestion('l', { task: 'label_suggestion', decision: { choice: null, choices: ['lab-a'], confidence: null } })]
    extra['POST /api/v1/suggestions/sg-l/correct'] = () => ok(suggestion('l', { state: 'rejected' }))
    start()
    await user.click(await screen.findByRole('button', { name: 'Give my own…' }))
    expect(screen.getByRole('button', { name: 'Save my answer' })).toBeDisabled()
    await user.click(screen.getByLabelText('Shared'))
    await user.click(screen.getByRole('button', { name: 'Save my answer' }))
    await screen.findByText(/Corrected/)
    expect(posts()[0]!.body).toEqual({ label_ids: ['lab-b'] })
  })

  it('explains a refusal, keeps the card and reloads (suggestion_not_pending)', async () => {
    const user = userEvent.setup()
    extra['POST /api/v1/suggestions/sg-a/accept'] = () => fail(409, 'suggestion_not_pending', 'x')
    start()
    await user.click(await screen.findByRole('button', { name: 'Accept' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('already decided')
    expect(screen.queryByText(/Accepted:/)).not.toBeInTheDocument()
  })

  it('keeps the card, the explanation and its focus when the list drops the suggestion (decided elsewhere)', async () => {
    const user = userEvent.setup()
    extra['POST /api/v1/suggestions/sg-a/accept'] = () => {
      sugs = [suggestion('a', { state: 'accepted', decided_at: '2026-11-21T10:00:00Z' })]
      return fail(409, 'suggestion_not_pending', 'x')
    }
    start()
    await user.click(await screen.findByRole('button', { name: 'Accept' }))
    const note = await screen.findByRole('alert')
    expect(note).toHaveTextContent('already decided')
    await waitFor(() => expect(screen.getByRole('article')).toHaveTextContent('No longer waiting'))
    expect(screen.getByRole('alert')).toHaveTextContent('already decided')
    expect(within(screen.getByRole('article')).queryByRole('button')).not.toBeInTheDocument()
    expect(note).toHaveFocus()
  })

  it('keeps a card open after a failure that changed nothing, so the person can press again', async () => {
    const user = userEvent.setup()
    extra['POST /api/v1/suggestions/sg-a/accept'] = () => fail(500, 'internal', 'It failed.')
    start()
    await user.click(await screen.findByRole('button', { name: 'Accept' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('It failed.')
    expect(screen.getByRole('button', { name: 'Accept' })).toBeEnabled()
  })

  it.each(foreign)('does not call an answer refused after a 404 %s', async (_, reply) => {
    const user = userEvent.setup()
    extra['POST /api/v1/suggestions/sg-a/accept'] = reply
    start()
    await user.click(await screen.findByRole('button', { name: 'Accept' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Not confirmed: .*check before you try again/)
  })

  it('says Ledger’s own 404 for an answer as it is', async () => {
    const user = userEvent.setup()
    extra['POST /api/v1/suggestions/sg-a/accept'] = fail(404, 'not_found', 'no such suggestion')
    start()
    await user.click(await screen.findByRole('button', { name: 'Accept' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/^no such suggestion$/)
  })

  it('moves focus into the Give my own form and back to its button on Cancel', async () => {
    const user = userEvent.setup()
    start()
    await user.click(await screen.findByRole('button', { name: 'Give my own…' }))
    expect(await screen.findByLabelText('Your category')).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Give my own…' })).toHaveFocus())
  })

  it('says before the click that a decision cannot be undone from here', async () => {
    start()
    const card = await screen.findByRole('article', { name: /Category suggestion for/ })
    expect(card).toHaveTextContent('cannot be undone from here')
    expect(within(card).getByRole('heading', { level: 2 })).toBeInTheDocument()
  })

  it('says a pending suggestion is below the auto-apply floor, with the floor', async () => {
    sugs = [suggestion('a', { auto_apply_floor: '0.90', auto_apply_blocked: true, decision: { choice: 'cat-groc', choices: [], confidence: '0.85' } })]
    start()
    const card = await screen.findByRole('article', { name: /Category suggestion for/ })
    expect(within(card).getByTestId('floor-note')).toHaveTextContent('below the auto-apply floor 0.90')
    expect(card).toHaveTextContent('Needs review')
  })

  it('shows no floor note for an ordinary suggestion', async () => {
    start()
    const card = await screen.findByRole('article', { name: /Category suggestion for/ })
    expect(within(card).queryByTestId('floor-note')).toBeNull()
  })

  it('offers only reject without the organisation write grant', async () => {
    grants = ['decisions:read', 'decisions:write']
    start()
    await screen.findByRole('button', { name: 'Reject' })
    expect(screen.queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Give my own…' })).not.toBeInTheDocument()
    expect(screen.getByText(/also needs the organisation write grant/)).toBeInTheDocument()
  })

  it('shows decided suggestions, offers Revert for an auto-applied one, and marks reverted ones', async () => {
    const user = userEvent.setup()
    sugs = [suggestion('b', { state: 'accepted', auto_apply: true, decided_at: '2026-11-21T10:00:00Z' }), suggestion('c', { state: 'reverted', auto_apply: true, reversal: { by: { kind: 'user', user_id: 'u' }, at: '2026-11-22T10:00:00Z' } }), suggestion('d', { state: 'superseded' })]
    extra['POST /api/v1/suggestions/sg-b/revert'] = () => ok(suggestion('b', { state: 'reverted', auto_apply: true }))
    start()
    await user.click(await screen.findByRole('button', { name: 'Decided' }))
    const items = await screen.findAllByRole('article')
    expect(items).toHaveLength(3)
    expect(screen.getAllByText('Reverted').length).toBeGreaterThan(0)
    expect(screen.getByText('Superseded by a newer suggestion')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Revert automatic assignment/ })).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: /Revert automatic assignment/ }))
    expect(await screen.findByText(/Reverted: the automatic assignment/)).toBeInTheDocument()
  })

  it('shows a failed load with a retry, never an empty list', async () => {
    extra['GET /api/v1/suggestions'] = fail(500, 'internal', 'boom')
    start()
    expect(await screen.findByText(/Could not load suggestions/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})

describe('alerts', () => {
  it('lists an open alert with Ledger\'s message, exact facts and labelled model wording, and dismisses it', async () => {
    const user = userEvent.setup()
    alerts = [alert('a', { model_text: { text: 'Worth checking the landlord.', provider: 'testprov', model: 'test-model', label: 'Test', provenance: 'worded by testprov/test-model' } })]
    extra['POST /api/v1/alerts/al-a/dismiss'] = () => {
      alerts = [alert('a', { state: 'dismissed', closed_at: '2026-11-22T10:00:00Z' })]
      return ok(alerts[0])
    }
    // Alerts are the third Review segment: /alerts (spec v2 6.5, 6.8).
    start('/alerts')
    const card = await screen.findByRole('article', { name: /Overdue with no matched payment/ })
    expect(card).toHaveTextContent('Rent is 4 days overdue')
    expect(card).toHaveTextContent('120.00 EUR')
    // The facts read as words, not as a key/value table (design review R1).
    expect(within(card).getByTestId('alert-facts')).toHaveTextContent('amount: 120.00 EUR · 4 days overdue')
    // The h1 names the Review segment.
    expect(screen.getByRole('heading', { level: 1, name: 'Alerts' })).toBeInTheDocument()
    expect(within(card).getByTestId('model-text')).toHaveTextContent('worded by testprov/test-model')
    await user.click(within(card).getByRole('button', { name: 'Dismiss' }))
    expect(await screen.findByText(/Dismissed: "Overdue with no matched payment"/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Closed' }))
    expect(await screen.findByText('Dismissed', { selector: 'span' })).toBeInTheDocument()
  })

  it('hides the figures of an alert\'s details in Ghost mode, but not an identifier or a day count', async () => {
    setGhost(true)
    alerts = [alert('a', { facts: { old_amount: '120', occurrence_id: '01JD3Y4C8V9M2Q7W5R6T0XZA02', days_overdue: '4' } })]
    start('/alerts')
    const facts = within(await screen.findByRole('article', { name: /Overdue with no matched payment/ })).getByTestId('alert-facts')
    expect(facts).toHaveTextContent('occurrence id: 01JD3Y4C8V9M2Q7W5R6T0XZA02 · 4 days overdue')
    expect(facts).not.toHaveTextContent('120')
    act(() => setGhost(false))
  })

  it('names a budget by what it is for, and leaves out the facts its message already says', async () => {
    alerts = [alert('a', { kind: 'budget_over', object_type: 'budget', object_id: 'bu-1', message: '139.50 EUR of the 25.00 EUR budget is used.', facts: { used_amount: '139.50', limit_amount: '25.00' } })]
    extra['GET /api/v1/budgets/bu-1'] = ok({ id: 'bu-1', category: { id: 'cat-groc', name: 'Eating out' }, label: null })
    start('/alerts')
    const card = await screen.findByRole('article', { name: /Budget over/ })
    expect(await within(card).findByRole('link', { name: 'Eating out budget' })).toHaveAttribute('href', '/spending/budgets?edit=bu-1')
    expect(within(card).queryByTestId('alert-facts')).not.toBeInTheDocument()
  })

  it('keeps a dismissed alert in its place, with its result, so a second press cannot dismiss the next one', async () => {
    const user = userEvent.setup()
    alerts = [alert('a'), alert('b', { message: 'The other alert.' })]
    extra['POST /api/v1/alerts/al-a/dismiss'] = () => {
      const closed = alert('a', { state: 'dismissed', closed_at: '2026-11-22T10:00:00Z', version: 2 })
      alerts = [alerts[1]!]
      return ok(closed)
    }
    start('/alerts')
    await user.dblClick((await screen.findAllByRole('button', { name: 'Dismiss' }))[0]!)
    const [first, second] = await screen.findAllByRole('article')
    expect(await within(first!).findByRole('status')).toHaveTextContent('Dismissed: "Overdue with no matched payment". It stays in the closed list.')
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/v1/alerts' && c.method === 'GET').length).toBeGreaterThan(1))
    expect(screen.getAllByRole('article')).toEqual([first, second])
    expect(within(first!).queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
    expect(second).toHaveTextContent('The other alert.')
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
  })

  it('explains a refused dismissal on its card, which keeps its place', async () => {
    const user = userEvent.setup()
    alerts = [alert('a')]
    extra['POST /api/v1/alerts/al-a/dismiss'] = () => {
      alerts = [alert('a', { state: 'dismissed', closed_at: '2026-11-22T10:00:00Z' })]
      return fail(409, 'alert_not_open', 'x')
    }
    // Alerts are the third Review segment: /alerts (spec v2 6.5, 6.8).
    start('/alerts')
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('already closed')
    await waitFor(() => expect(screen.getByRole('article')).toHaveTextContent('No longer open'))
    expect(within(screen.getByRole('article')).getByRole('alert')).toHaveTextContent('already closed')
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
  })

  it.each([
    ...foreign.map(([what, reply]) => [what, reply, /^Not confirmed: .*may be dismissed/] as const),
    ['that is Ledger’s own', () => fail(404, 'not_found', 'no such alert'), /^no such alert/] as const,
  ])('says what is known of a dismissal after a 404 %s', async (_, reply, words) => {
    const user = userEvent.setup()
    alerts = [alert('a')]
    extra['POST /api/v1/alerts/al-a/dismiss'] = reply
    start('/alerts')
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(words)
  })

  it('hides Dismiss without decisions:write', async () => {
    grants = ['decisions:read']
    alerts = [alert('a')]
    // Alerts are the third Review segment: /alerts (spec v2 6.5, 6.8).
    start('/alerts')
    await screen.findByRole('article')
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
  })
})

describe('navigation', () => {
  it('shows the Suggestions link (in the Review pages) only with decisions:read', async () => {
    grants = ['commitments:read']
    start('/matches')
    await within(await findRail()).findByRole('link', { name: 'Review' })
    expect(screen.queryByRole('navigation', { name: 'Review pages' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Suggestions/ })).not.toBeInTheDocument()
  })
})

describe('a suggestion card while its decision is out', () => {
  it.each(['Accept', 'Reject'])('%s: says nothing about the result when the list is read again, and after a lost answer that it may be saved', async (button) => {
    const user = userEvent.setup()
    let lose!: () => void
    const gate = new Promise<void>((r) => (lose = r))
    extra['POST /api/v1/suggestions/sg-a/' + button.toLowerCase()] = async () => {
      sugs = []
      await gate
      throw new TypeError('Failed to fetch')
    }
    calls = installApi(routes())
    const client = makeQueryClient()
    renderApp('/suggestions', client)
    await user.click(await screen.findByRole('button', { name: button }))
    await act(() => client.refetchQueries({ queryKey: ['decisions'] }))
    // The page has drawn the new list.
    await screen.findByText(/Nothing left to review/)
    const card = screen.getByRole('article')
    expect(card).toHaveTextContent('Not confirmed yet')
    expect(card).not.toHaveTextContent('Nothing was done')
    expect(card).not.toHaveTextContent('No longer waiting')
    await act(async () => lose())
    await waitFor(() => expect(within(card).getByRole('alert')).toHaveTextContent('It may be saved: check before you try again.'))
    expect(card).not.toHaveTextContent('Nothing was done')
    expect(posts()).toHaveLength(1)
  })
})
