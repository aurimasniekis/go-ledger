import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { findRail, ALL_GRANTS, fail, installApi, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { assignments, def } from '@/features/organisation/fixtures'
import { item, payment, summary } from '@/features/month/fixtures'
import { commitment } from './fixtures'

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const page = (items: unknown[], next_cursor: string | null = null) => ok({ items, next_cursor })
// The fake session's reporting today is 2026-11-30, so "Next due" reads 2026-11-30 to 2026-12-31 (Home's window).
const rent = commitment()
const gym = commitment({ id: 'c-gym', name: 'Old gym', kind: 'subscription', amount: { amount: '34.00', currency: 'GBP' }, start_date: '2025-01-01', end_date: '2026-10-31' })
const insurance = commitment({ id: 'c-ins', name: 'Insurance', kind: 'debt_repayment', schedule: { version: 1, frequency: 'annual', month: 3, day: 5 }, start_date: '2026-03-05' })
const domain = commitment({ id: 'c-dom', name: 'Domain', kind: 'domain', start_date: '2027-02-01' })
const LIST = [rent, gym, insurance, domain]

function routes(over: Record<string, Handler> = {}, grants = ALL_GRANTS): Record<string, Handler> {
  return {
    ...signedIn(undefined, grants),
    'GET /api/v1/commitments': page(LIST),
    'GET /api/v1/occurrences/summary': ok(summary([item('o-rent-11', { commitment_id: 'c-rent', due_date: '2026-11-02', payment: payment({ status: 'paid' }) })], { month: '2026-11' })),
    'GET /api/v1/occurrences': (r) =>
      r.query.get('due_date[gte]') === '2026-11-30' && r.query.get('due_date[lte]') === '2026-12-31'
        ? page([item('o-rent-12', { commitment_id: 'c-rent', due_date: '2026-12-02', payment: payment({ status: 'upcoming' }) })])
        : fail(400, 'invalid', 'unexpected range'),
    'GET /api/v1/categories': page([def('category', 'F00', 'Food')]),
    'GET /api/v1/labels': page([]),
    'GET /api/v1/buckets': page([]),
    ...over,
  }
}

const table = () => screen.findByRole('table', { name: /^Commitments/ })
const row = (t: HTMLElement, name: string) => within(t).getByRole('link', { name }).closest('tr') as HTMLElement
const pill = (name: RegExp) => screen.getByRole('button', { name })

describe('commitments list (spec v2 6.7)', () => {
  it('shows each active commitment with its kind, schedule, next due, this month and amount', async () => {
    installApi(routes())
    renderApp('/commitments')
    const t = await table()
    const r = row(t, 'Rent')
    expect(r).toHaveTextContent('Service')
    expect(r).toHaveTextContent('Monthly on the 2nd')
    expect(r).toHaveTextContent(/800\.00/)
    await waitFor(() => expect(r).toHaveTextContent('2026-12-02'))
    expect(within(r).getByText('Paid')).toBeInTheDocument()
    // Nothing due in the window and nothing this month: said in words, never a date made up here.
    const ins = row(t, 'Insurance')
    expect(ins).toHaveTextContent('Yearly on March 5')
    expect(ins).toHaveTextContent('Not before 2026-12-31')
    expect(within(ins).getByText('None this month')).toBeInTheDocument()
    // Not started yet: active, with its start date from the definition.
    expect(within(row(t, 'Domain')).getByText(/Starts/)).toHaveTextContent('Starts 2027-02-01')
    // The ended one is not in Active.
    expect(within(t).queryByRole('link', { name: 'Old gym' })).toBeNull()
    expect(within(t).getAllByRole('row')).toHaveLength(4)
  })

  it('counts Active, Ended and All from exactly what GET /commitments returned', async () => {
    const user = userEvent.setup()
    installApi(routes())
    renderApp('/commitments')
    await table()
    await waitFor(() => expect(pill(/^Active/)).toHaveTextContent('Active 3'))
    expect(pill(/^Ended/)).toHaveTextContent('Ended 1')
    expect(pill(/^All/)).toHaveTextContent('All 4')
    expect(pill(/^Active/)).toHaveAttribute('aria-pressed', 'true')
    await user.click(pill(/^Ended/))
    const t = await table()
    await waitFor(() => expect(within(t).getAllByRole('row')).toHaveLength(2))
    const g = row(t, 'Old gym')
    expect(g).toHaveTextContent('Ended 2026-10-31')
    expect(within(g).getByText('None, it has ended')).toBeInTheDocument()
    expect(pill(/^Ended/)).toHaveAttribute('aria-pressed', 'true')
    await user.click(pill(/^All/))
    await waitFor(() => expect(within(screen.getByRole('table', { name: /^Commitments/ })).getAllByRole('row')).toHaveLength(5))
  })

  it('shows no counts until every page is in', async () => {
    let release: () => void = () => {}
    const second = new Promise<void>((r) => (release = r))
    installApi(
      routes({
        'GET /api/v1/commitments': async (r) => {
          if (!r.query.get('cursor')) return page([rent, gym], 'p2')
          await second
          return page([insurance, domain])
        },
      }),
    )
    renderApp('/commitments')
    await table()
    expect(pill(/^Active/)).toHaveTextContent(/^Active$/)
    release()
    await waitFor(() => expect(pill(/^All/)).toHaveTextContent('All 4'))
  })

  it('opens the address on the Ended pill', async () => {
    installApi(routes())
    renderApp('/commitments?show=ended')
    const t = await table()
    expect(within(t).getByRole('link', { name: 'Old gym' })).toBeInTheDocument()
    expect(within(t).queryByRole('link', { name: 'Rent' })).toBeNull()
  })

  it('keeps the list when the occurrence reads fail, and says which columns are missing', async () => {
    installApi(routes({ 'GET /api/v1/occurrences/summary': fail(500, 'internal', 'boom'), 'GET /api/v1/occurrences': fail(500, 'internal', 'boom') }))
    renderApp('/commitments')
    const t = await table()
    await waitFor(() => expect(screen.getByTestId('commitments-facts-failed')).toHaveTextContent("this month's statuses or the next due dates"), { timeout: 8000 })
    expect(within(row(t, 'Rent')).getAllByText('Not loaded')).toHaveLength(2)
  })

  it('offers Edit and Organise in the ⋯ menu; Organise opens a sheet', async () => {
    const user = userEvent.setup()
    const calls = installApi(routes({ 'GET /api/v1/organisation/commitment/c-rent': ok(assignments()) }))
    renderApp('/commitments')
    const t = await table()
    // Nothing about organisation is read until Organise is opened.
    expect(calls.some((c) => c.path.startsWith('/api/v1/organisation/'))).toBe(false)
    await user.click(within(t).getByRole('button', { name: 'Actions for Rent' }))
    expect(await screen.findByRole('menuitem', { name: 'Edit' })).toHaveAttribute('href', '/commitments/c-rent')
    await user.click(screen.getByRole('menuitem', { name: 'Organise' }))
    const sheet = await screen.findByRole('dialog', { name: 'Organise Rent' })
    const panel = await within(sheet).findByRole('group', { name: 'Organisation of Rent' })
    expect(await within(panel).findByText(/No category yet/)).toBeInTheDocument()
  })

  it('says View and offers no New commitment to a reader', async () => {
    const user = userEvent.setup()
    installApi(routes({}, ['commitments:read']))
    renderApp('/commitments')
    const t = await table()
    expect(screen.queryByRole('link', { name: 'New commitment' })).toBeNull()
    await user.click(within(t).getByRole('button', { name: 'Actions for Rent' }))
    expect(await screen.findByRole('menuitem', { name: 'View' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Organise' })).toBeNull()
  })

  it('is a feed on a phone', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }))
    installApi(routes())
    renderApp('/commitments')
    const list = await screen.findByRole('list', { name: 'Commitments' })
    expect(screen.queryByRole('table')).toBeNull()
    const r = within(list).getByRole('link', { name: 'Rent' }).closest('li')!
    await waitFor(() => expect(r).toHaveTextContent('Next 2026-12-02'))
    expect(r).toHaveTextContent('Monthly on the 2nd')
    expect(within(r).getByText('Paid')).toBeInTheDocument()
  })

  it('does not link the page from the rail without commitments:read', async () => {
    installApi({ ...signedIn(undefined, ['organisation:read']), 'GET /api/v1/occurrences/summary': { json: { month: '2026-11', as_of: '2026-11-21', items: [], totals: [], freshness: { computed_at: '2026-11-21T12:00:00Z', occurrences_changed_at: null, bank: { available: false, note: '' } } } } })
    renderApp('/account/security')
    const rail = within(await findRail())
    expect(await rail.findByRole('link', { name: 'Organise' })).toBeInTheDocument()
    expect(rail.queryByRole('link', { name: 'Commitments' })).toBeNull()
  })

  it('is linked from the rail for a role that can read commitments', async () => {
    installApi({ ...signedIn(undefined, ALL_GRANTS), 'GET /api/v1/commitments': page([]) })
    renderApp('/commitments')
    expect(await screen.findByText('No commitments yet')).toBeInTheDocument()
    expect(within(await findRail()).getByRole('link', { name: 'Commitments' })).toHaveAttribute('href', '/commitments')
  })
})
