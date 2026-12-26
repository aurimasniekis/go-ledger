import { screen, waitFor, within } from '@testing-library/react'
import { asksAndKeeps, closesAtOnce, discards } from '@/test/close-question'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { admin, findRail, ALL_GRANTS, fail, installApi, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'
import { assignments, def } from '@/features/organisation/fixtures'
import { item, payment, summary } from '@/features/month/fixtures'
import { commitment, nextDue } from './fixtures'

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const page = (items: unknown[], next_cursor: string | null = null) => ok({ items, next_cursor })
// The fake session's reporting today is 2026-11-30. "Next due" is each commitment's server-computed next_due (C-UI-S8-1):
// a yearly commitment gets its real date however far ahead it is.
const rent = commitment({ next_due: nextDue('2026-12-02', 'o-rent-12') })
const gym = commitment({ id: 'c-gym', name: 'Old gym', kind: 'subscription', amount: { amount: '34.00', currency: 'GBP' }, start_date: '2025-01-01', end_date: '2026-10-31' })
const insurance = commitment({ id: 'c-ins', name: 'Insurance', kind: 'debt_repayment', schedule: { version: 1, frequency: 'annual', month: 3, day: 5 }, start_date: '2026-03-05', next_due: nextDue('2027-03-05') })
const domain = commitment({ id: 'c-dom', name: 'Domain', kind: 'domain', start_date: '2027-02-01', next_due: nextDue('2027-02-02') })
const LIST = [rent, gym, insurance, domain]

function routes(over: Record<string, Handler> = {}, grants = ALL_GRANTS): Record<string, Handler> {
  return {
    ...signedIn(undefined, grants),
    'GET /api/v1/commitments': page(LIST),
    'GET /api/v1/occurrences/summary': ok(summary([item('o-rent-11', { commitment_id: 'c-rent', due_date: '2026-11-02', payment: payment({ status: 'paid' }) })], { month: '2026-11' })),
    // Next due comes with the list: an occurrence range read would be a regression to the window-bound workaround.
    'GET /api/v1/occurrences': fail(400, 'invalid', 'the list reads next_due, not an occurrence range'),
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
    // A yearly commitment months ahead: the server's next_due date, never a date made up here.
    const ins = row(t, 'Insurance')
    expect(ins).toHaveTextContent('Yearly on March 5')
    expect(ins).toHaveTextContent('2027-03-05')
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

it('shows an ended commitment that still owes this month with that pill, and "Ended" under it (C-UI-S8-2)', async () => {
    const lapsed = commitment({ id: 'c-lap', name: 'Lapsed loan', kind: 'debt_repayment', start_date: '2025-01-01', end_date: '2026-11-20' })
    const settled = commitment({ id: 'c-set', name: 'Settled plan', kind: 'service', start_date: '2025-01-01', end_date: '2026-11-25' })
    installApi(
      routes({
        'GET /api/v1/commitments': page([...LIST, lapsed, settled]),
        'GET /api/v1/occurrences/summary': ok(
          summary(
            [
              item('o-lap', { commitment_id: 'c-lap', due_date: '2026-11-10', payment: payment({ status: 'overdue' }) }),
              item('o-set', { commitment_id: 'c-set', due_date: '2026-11-05', payment: payment({ status: 'paid' }) }),
            ],
            { month: '2026-11' },
          ),
        ),
      }),
    )
    renderApp('/commitments?show=ended')
    const t = await table()
    const lap = row(t, 'Lapsed loan')
    // The unpaid occurrence is never hidden behind "Ended".
    await waitFor(() => expect(within(lap).getByText('Overdue')).toBeInTheDocument())
    expect(within(lap).getByTestId('ended-secondary')).toHaveTextContent('Ended 2026-11-20')
    // Paid this month: nothing is owed, so "Ended" alone.
    const set = row(t, 'Settled plan')
    expect(within(set).queryByText('Paid')).toBeNull()
    expect(set).toHaveTextContent('Ended 2026-11-25')
    expect(within(set).queryByTestId('ended-secondary')).toBeNull()
    // Nothing this month at all: "Ended" alone too.
    expect(row(t, 'Old gym')).toHaveTextContent('Ended 2026-10-31')
  })

  it('says "Partly paid, overdue" on a partly paid pill whose remainder is overdue, and "Partly paid" otherwise (paymentView)', async () => {
    installApi(
      routes({
        'GET /api/v1/occurrences/summary': ok(
          summary(
            [
              item('o-rent-11', { commitment_id: 'c-rent', due_date: '2026-11-02', payment: payment({ status: 'partially_paid', derived_status: 'partially_paid', timing: 'overdue' }) }),
              item('o-ins-11', { commitment_id: 'c-ins', due_date: '2026-11-05', payment: payment({ status: 'partially_paid', derived_status: 'partially_paid', timing: 'due' }) }),
            ],
            { month: '2026-11' },
          ),
        ),
      }),
    )
    renderApp('/commitments')
    const t = await table()
    await waitFor(() => expect(within(row(t, 'Rent')).getByText('Partly paid, overdue')).toBeInTheDocument())
    expect(within(row(t, 'Insurance')).getByText('Partly paid')).toBeInTheDocument()
    expect(within(row(t, 'Insurance')).queryByText(/overdue/)).toBeNull()
  })

  it('waits for the reporting today before counting or splitting: a loading state, never "Ended 0" (C-UI-S8-2)', async () => {
    let release: () => void = () => {}
    const meLoaded = new Promise<void>((r) => (release = r))
    installApi(
      routes({
        'GET /api/v1/me': async () => {
          await meLoaded
          return ok(admin(ALL_GRANTS))
        },
      }),
    )
    renderApp('/commitments?show=ended')
    expect(await screen.findByText(/Loading the commitments' status/)).toBeInTheDocument()
    expect(screen.queryByText('No ended commitments')).toBeNull()
    expect(pill(/^Ended/)).toHaveTextContent(/^Ended$/)
    expect(screen.getByRole('group', { name: 'Show commitments' })).toHaveAttribute('aria-busy', 'true')
    release()
    await waitFor(() => expect(pill(/^Ended/)).toHaveTextContent('Ended 1'))
    expect(within(await table()).getByRole('link', { name: 'Old gym' })).toBeInTheDocument()
  })

  it('lists every commitment, uncounted, when GET /me has no reporting today', async () => {
    const me = admin(ALL_GRANTS) as unknown as Record<string, unknown>
    installApi(routes({ 'GET /api/v1/me': ok({ ...me, reporting: undefined }) }))
    renderApp('/commitments?show=ended')
    expect(await screen.findByTestId('commitments-no-today')).toBeInTheDocument()
    const t = await table()
    expect(within(t).getAllByRole('row')).toHaveLength(5)
    expect(pill(/^Ended/)).toHaveTextContent(/^Ended$/)
    // Every commitment is listed, so All is the pressed pill, not the Ended one in the address.
    expect(pill(/^Ended/)).toHaveAttribute('aria-pressed', 'false')
    expect(pill(/^All/)).toHaveAttribute('aria-pressed', 'true')
  })

  it("orders by next due by default (the server's next_due, however far ahead), and sorts by name from its header", async () => {
    const user = userEvent.setup()
    const soon = commitment({ id: 'c-soon', name: 'Água', start_date: '2026-01-01', next_due: nextDue('2026-11-30', 'o-soon', 'due') })
    installApi(routes({ 'GET /api/v1/commitments': page([...LIST, soon]) }))
    renderApp('/commitments')
    const t = await table()
    const names = () => within(screen.getByRole('table', { name: /^Commitments/ })).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('link')[0]!.textContent)
    await waitFor(() => expect(names()).toEqual(['Água', 'Rent', 'Domain', 'Insurance']))
    expect(t).toHaveAccessibleName(/by next due date, soonest first/)
    expect(within(t).getByRole('columnheader', { name: /Next due/ })).toHaveAttribute('aria-sort', 'ascending')
    await user.click(within(t).getByRole('button', { name: /^Name/ }))
    expect(names()).toEqual(['Água', 'Domain', 'Insurance', 'Rent'])
    expect(within(t).getByRole('columnheader', { name: /^Name/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(within(t).getByRole('columnheader', { name: /Next due/ })).not.toHaveAttribute('aria-sort')
    await user.click(within(t).getByRole('button', { name: /^Name/ }))
    expect(names()).toEqual(['Rent', 'Insurance', 'Domain', 'Água'])
    expect(within(t).getByRole('columnheader', { name: /^Name/ })).toHaveAttribute('aria-sort', 'descending')
  })

  it('lists an ended commitment that still owes in Active too, overdue rows first with their own due date, and says how it is counted (C-UI-S8-3)', async () => {
    const phone = commitment({ id: 'c-phone', name: 'Phone bill', start_date: '2025-01-01', next_due: nextDue('2026-12-01', 'o-phone-12') })
    const lapsed = commitment({ id: 'c-lap', name: 'Lapsed loan', kind: 'debt_repayment', start_date: '2025-01-01', end_date: '2026-11-20' })
    installApi(
      routes({
        'GET /api/v1/commitments': page([...LIST, phone, lapsed]),
        'GET /api/v1/occurrences/summary': ok(
          summary(
            [
              item('o-rent-11', { commitment_id: 'c-rent', due_date: '2026-11-02', payment: payment({ status: 'paid' }) }),
              item('o-phone-11', { commitment_id: 'c-phone', due_date: '2026-11-03', payment: payment({ status: 'overdue' }) }),
              item('o-lap', { commitment_id: 'c-lap', due_date: '2026-11-10', payment: payment({ status: 'overdue' }) }),
            ],
            { month: '2026-11' },
          ),
        ),
      }),
    )
    renderApp('/commitments')
    const t = await table()
    const names = () => within(screen.getByRole('table', { name: /^Commitments/ })).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('link')[0]!.textContent)
    // Overdue first, the oldest due date first; then by next due.
    await waitFor(() => expect(names()).toEqual(['Phone bill', 'Lapsed loan', 'Rent', 'Domain', 'Insurance']))
    // The date column shows the overdue occurrence, not the next one (2026-12-01).
    const ph = row(t, 'Phone bill')
    expect(ph).toHaveTextContent('2026-11-03')
    expect(ph).not.toHaveTextContent('2026-12-01')
    expect(within(ph).getByText(/Overdue, due/)).toBeInTheDocument()
    const lap = row(t, 'Lapsed loan')
    expect(lap).toHaveTextContent('2026-11-10')
    expect(within(lap).getByText('Overdue')).toBeInTheDocument()
    expect(within(lap).getByTestId('ended-secondary')).toHaveTextContent('Ended 2026-11-20')
    // Counted once in Active and once in Ended, and the labels say so.
    expect(pill(/^Active/)).toHaveTextContent('Active 5')
    expect(pill(/^Ended/)).toHaveTextContent('Ended 2')
    expect(pill(/^All/)).toHaveTextContent('All 6')
    expect(screen.getByTestId('commitments-count-note')).toHaveTextContent('Active includes 1 ended commitment that still owes this month; Ended counts it too.')
    expect(pill(/^Active/)).toHaveAccessibleDescription(/Active includes 1 ended commitment/)
  })

  it('shows "Due" with the overdue date on the phone feed (C-UI-S8-3)', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }))
    installApi(
      routes({
        'GET /api/v1/occurrences/summary': ok(summary([item('o-rent-11', { commitment_id: 'c-rent', due_date: '2026-11-02', payment: payment({ status: 'overdue' }) })], { month: '2026-11' })),
      }),
    )
    renderApp('/commitments')
    const list = await screen.findByRole('list', { name: 'Commitments' })
    const r = within(list).getByRole('link', { name: 'Rent' }).closest('li')!
    await waitFor(() => expect(r).toHaveTextContent(/Due Overdue, due 2026-11-02/))
    expect(r).not.toHaveTextContent('2026-12-02')
  })

  it('stops the count placeholder when GET /commitments fails, and offers Try again', async () => {
    installApi(routes({ 'GET /api/v1/commitments': fail(500, 'internal', 'boom') }))
    renderApp('/commitments')
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
    const group = screen.getByRole('group', { name: 'Show commitments' })
    expect(group).not.toHaveAttribute('aria-busy')
    expect(group.querySelector('[data-count-pending]')).toBeNull()
  })

  it('stops the count placeholder when a later page fails, and offers Try again', async () => {
    installApi(
      routes({
        'GET /api/v1/commitments': (r) => (r.query.get('cursor') ? fail(500, 'internal', 'boom') : page([rent, gym], 'p2')),
      }),
    )
    renderApp('/commitments')
    expect(await screen.findByText(/Could not load every commitment/)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThan(0)
    const group = screen.getByRole('group', { name: 'Show commitments' })
    expect(group).not.toHaveAttribute('aria-busy')
    expect(group.querySelector('[data-count-pending]')).toBeNull()
  })

  it('opens the address on the Ended pill', async () => {
    installApi(routes())
    renderApp('/commitments?show=ended')
    const t = await table()
    expect(within(t).getByRole('link', { name: 'Old gym' })).toBeInTheDocument()
    expect(within(t).queryByRole('link', { name: 'Rent' })).toBeNull()
  })

  it("keeps the list and its next due dates when this month's statuses fail, and says which column is missing", async () => {
    installApi(routes({ 'GET /api/v1/occurrences/summary': fail(500, 'internal', 'boom') }))
    renderApp('/commitments')
    const t = await table()
    await waitFor(() => expect(screen.getByTestId('commitments-facts-failed')).toHaveTextContent("Could not load this month's statuses, so that column shows"))
    const r = row(t, 'Rent')
    expect(within(r).getAllByText('Not loaded')).toHaveLength(1)
    expect(r).toHaveTextContent('2026-12-02')
  })

  it('says "Nothing more due" for a live commitment whose next_due is null', async () => {
    const paidUp = commitment({ id: 'c-up', name: 'Paid up', start_date: '2026-01-01', end_date: '2026-12-01', next_due: null })
    installApi(routes({ 'GET /api/v1/commitments': page([rent, paidUp]) }))
    renderApp('/commitments')
    const t = await table()
    await waitFor(() => expect(row(t, 'Paid up')).toHaveTextContent('Nothing more due'))
    expect(row(t, 'Rent')).toHaveTextContent('2026-12-02')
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
    // Next due is its own line, apart from the schedule sentence.
    expect(within(r).getByText(/^Next/).tagName).toBe('P')
    expect(within(list).getByRole('link', { name: 'Insurance' }).closest('li')).toHaveTextContent('Next 2027-03-05')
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

describe('the Organise Sheet of a commitment (C-S10-UI-8)', () => {
  it('asks while a choice is not applied, and not without one or after it is saved', async () => {
    const user = userEvent.setup()
    const food = def('category', 'F00', 'Food')
    const label = def('label', 'L00', 'Home')
    const bucket = def('bucket', 'B00', 'Bills')
    installApi(routes({
      'GET /api/v1/organisation/commitment/c-rent': ok(assignments({ object_id: 'c-rent' })),
      'GET /api/v1/labels': page([label]),
      'GET /api/v1/buckets': page([bucket]),
      'PUT /api/v1/organisation/commitment/c-rent/category': ok(assignments({ object_id: 'c-rent' })),
    }))
    renderApp('/commitments')
    const t = await table()
    const organise = async () => {
      await user.click(within(t).getByRole('button', { name: 'Actions for Rent' }))
      await user.click(await screen.findByRole('menuitem', { name: 'Organise' }))
      const sheet = await screen.findByRole('dialog', { name: 'Organise Rent' })
      await within(sheet).findByRole('option', { name: 'Food' })
      return sheet
    }
    await closesAtOnce(user, await organise())

    for (const [field, option] of [[/^Category for/, food.id], [/^Label to add/, label.id], [/^Bucket to put/, bucket.id]] as const) {
      const sheet = await organise()
      const select = await within(sheet).findByLabelText(field)
      await within(select).findByRole('option', { name: option === food.id ? 'Food' : option === label.id ? 'Home' : 'Bills' })
      await user.selectOptions(select, option)
      await asksAndKeeps(user, sheet, select)
      await discards(user, sheet)
    }

    const sheet = await organise()
    await user.selectOptions(within(sheet).getByLabelText(/^Category for/), food.id)
    await user.click(within(sheet).getByRole('button', { name: 'Set category' }))
    await within(sheet).findByText(/^Saved: Food is your choice/)
    await closesAtOnce(user, sheet)
  })
})
