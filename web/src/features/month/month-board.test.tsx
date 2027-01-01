import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeQueryClient } from '@/lib/query'
import { fail, installApi, ok } from '@/test/fake-api'
import { ApiError } from '@/lib/api'
import { MonthBoard, OccurrenceFacts, OFFLINE_NOTE_ID, STALE_AFTER_MS, type MonthBoardProps } from './month-board'
import { ReplacedRecords } from './replaced-records'
import { item, payment, summary } from './fixtures'
import type { MonthSummary, MonthTotals } from './types'
import type { PaymentMatch } from '@/features/matches/types'

// jsdom has no pointer capture; Radix Toast and DropdownMenu call it on pointer events (as in home-page.test).
beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
})


// The board links to other pages; these tests have no router, so a link renders as a plain anchor with its search.
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- params is taken out so it is not spread onto the anchor
  Link: ({ to, search, params, children, ...rest }: { to: string; search?: Record<string, string>; params?: unknown; children?: React.ReactNode }) => (
    <a href={to + (search ? '?' + new URLSearchParams(search).toString() : '')} {...rest}>
      {children}
    </a>
  ),
}))

const T0 = Date.parse('2026-11-21T12:00:00Z')
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const NNBSP = String.fromCharCode(0x202f)
/**
 * The text a sighted person reads at a width: without the screen-reader-only words, and without the facts kept to the
 * other width (jsdom applies no media queries). Spaces are normalised (U+202F reads as a space).
 */
function seen(el: Element, at: 'wide' | 'phone' = 'wide'): string {
  const c = el.cloneNode(true) as Element
  c.querySelectorAll(at === 'wide' ? '.sr-only, [class~="sm:hidden"]' : '.sr-only, [class~="max-sm:hidden"], [class~="max-sm:sr-only"]').forEach((n) => n.remove())
  return (c.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function board(over: Partial<MonthBoardProps> = {}, client: QueryClient = makeQueryClient()) {
  const props: MonthBoardProps = {
    month: '2026-11', status: 'success', data: summary([]), error: null, isFetching: false, dataUpdatedAt: T0, now: T0,
    onRetry: vi.fn(), onAction: vi.fn(), filter: 'all', onFilter: vi.fn(), ...over,
  }
  const view = render(<QueryClientProvider client={client}><MonthBoard {...props} /></QueryClientProvider>)
  return { props, view }
}

/** A board whose filter pills work, as on the page. */
function liveBoard(data: MonthSummary, over: Partial<MonthBoardProps> = {}) {
  let filter: MonthBoardProps['filter'] = 'all'
  const client = makeQueryClient()
  const props = (): MonthBoardProps => ({
    month: '2026-11', status: 'success', data, error: null, isFetching: false, dataUpdatedAt: T0, now: T0,
    onRetry: vi.fn(), onAction: vi.fn(), filter, onFilter: (f) => { filter = f; view.rerender(<QueryClientProvider client={client}><MonthBoard {...props()} /></QueryClientProvider>) }, ...over,
  })
  const view = render(<QueryClientProvider client={client}><MonthBoard {...props()} /></QueryClientProvider>)
  return view
}

const totals = (over: Partial<MonthTotals> = {}): MonthTotals => ({
  currency: 'EUR', due: eur('1082.28'), paid: eur('969.99'), outstanding: eur('112.29'), overdue: eur('20.00'), overpaid: eur('0.00'),
  occurrence_count: 6, overdue_count: 1, unconverted_evidence_count: 0, planned: eur('157.29'), deferred_out: eur('0.00'), carried_in: eur('45.00'), adjustments: eur('0.00'), ...over,
})
const rows = () => screen.queryAllByTestId('occurrence-row')
const row = (name: string) => rows().find((r) => within(r).queryByRole('link', { name }))!

describe('MonthBoard offline', () => {
  it('disables every record action while offline, each with its visible reason', () => {
    board({ data: summary([item('a'), item('b')]), offline: true })
    const buttons = screen.getAllByRole('button', { name: /^Record payment for / })
    expect(buttons).toHaveLength(2)
    for (const b of buttons) {
      expect(b).toBeDisabled()
      expect(b).toHaveAttribute('aria-describedby', OFFLINE_NOTE_ID)
    }
    // The shell says "offline" already; the page strip says only what is off here, in one line (design review 8).
    const strip = screen.getByRole('region', { name: 'Data freshness' })
    expect(within(strip).queryByText('Offline')).toBeNull()
    expect(within(strip).getByTestId('month-offline-note')).toHaveAttribute('id', OFFLINE_NOTE_ID)
    expect(document.getElementById(OFFLINE_NOTE_ID)).toHaveTextContent("Refresh, Record, Plan and Mark paid are off until you're back online.")
  })

  it('keeps the actions enabled online and shows no freshness strip when nothing is wrong', () => {
    board({ data: summary([item('a')]) })
    expect(screen.getByRole('button', { name: /^Record payment for / })).toBeEnabled()
    expect(screen.queryByRole('region', { name: 'Data freshness' })).toBeNull()
  })

  it('offers Plan a later date for overdue and upcoming occurrences, never for a "not recorded" one', async () => {
    board({
      data: summary([
        item('o', { commitment_name: 'Gym', payment: payment({ status: 'overdue', derived_status: 'overdue', timing: 'overdue' }) }),
        item('u', { commitment_name: 'Water' }),
        item('n', { commitment_name: 'Rent', payment: payment({ status: 'not_recorded', derived_status: 'not_recorded', timing: 'not_recorded' }) }),
      ]),
    })
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Gym/ }))
    expect(await screen.findByRole('menuitem', { name: 'Plan a later date' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Water/ }))
    expect(await screen.findByRole('menuitem', { name: 'Plan a later date' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Rent/ }))
    expect(await screen.findByRole('menuitem', { name: 'Record payment' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Plan a later date' })).toBeNull()
  })

  it('offers Choose the payment while something is due, and not for a paid one or without the grants', async () => {
    const onAction = vi.fn()
    const data = summary([item('u', { commitment_name: 'Water' }), item('p', { commitment_name: 'Gym', payment: payment({ status: 'paid', derived_status: 'paid', evidence_count: 1 }) })])
    const { view } = board({ data, canChoosePayment: true, onAction })
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Gym/ }))
    expect(await screen.findByRole('menuitem', { name: 'Details' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Choose the payment…' })).toBeNull()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Water/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Choose the payment…' }))
    expect(onAction.mock.calls[0]!.slice(0, 2)).toEqual(['choose', expect.objectContaining({ id: 'u' })])
    view.unmount()
    board({ data, canChoosePayment: false })
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Water/ }))
    expect(await screen.findByRole('menuitem', { name: 'Details' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Choose the payment…' })).toBeNull()
  })

  it('disables the menu actions that save while offline', async () => {
    board({ data: summary([item('a', { payment: payment({ status: 'partially_paid', evidence_count: 1, manual_evidence_count: 1 }) })]), offline: true })
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Rent a/ }))
    expect(await screen.findByRole('menuitem', { name: 'Record payment' })).toHaveAttribute('data-disabled')
    expect(screen.getByRole('menuitem', { name: 'Mark paid…' })).toHaveAttribute('data-disabled')
    expect(screen.getByRole('menuitem', { name: 'Plan a later date' })).toHaveAttribute('data-disabled')
    expect(screen.getByRole('menuitem', { name: 'Details' })).not.toHaveAttribute('data-disabled')
  })
})

describe('MonthBoard states', () => {
  it('loading: announces what is loading and shows no figures', () => {
    board({ status: 'pending', data: undefined })
    expect(screen.getByRole('status')).toHaveTextContent(/November 2026/)
    expect(document.querySelector('[data-amount]')).toBeNull()
  })

  it('empty: says nothing falls due, offers New commitment only to a role that can write commitments', () => {
    const { view } = board({ data: summary([]), canWriteCommitments: true })
    expect(screen.getByRole('heading', { name: 'No commitments fall due in November 2026' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'New commitment' })).toHaveAttribute('href', '/commitments/new')
    view.unmount()
    board({ data: summary([]) })
    expect(screen.queryByRole('link', { name: 'New commitment' })).toBeNull()
  })

  it('stale: data older than the threshold is labelled with text, an icon and its age', () => {
    board({ data: summary([item('a')]), dataUpdatedAt: T0 - STALE_AFTER_MS - 60_000 })
    expect(screen.getByText(/^Stale, updated/)).toBeInTheDocument()
  })

  it('failed with nothing to show: an alert with the server message and a retry', async () => {
    const onRetry = vi.fn()
    board({ status: 'error', data: undefined, error: new ApiError(500, { code: 'internal', message: 'boom', request_id: 'req-1' }), onRetry })
    expect(screen.getByRole('alert')).toHaveTextContent('boom')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalled()
  })

  it('failed refresh keeps the last data and says it may be out of date', () => {
    board({ status: 'error', data: summary([item('a')]), error: new Error('server unavailable') })
    expect(screen.getByText('Refresh failed')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('server unavailable')
    expect(screen.getByRole('alert')).toHaveTextContent(/last data received, updated /)
    expect(screen.getByText('Rent a')).toBeInTheDocument()
  })

  it('refreshing shows a status', () => {
    board({ data: summary([item('a')]), isFetching: true })
    expect(screen.getByText('Refreshing…')).toBeInTheDocument()
  })
})

describe('MonthBoard tiles and currency lines (server figures only)', () => {
  const month = (t = totals()) =>
    summary(
      [
        item('a', { payment: payment({ status: 'paid', bank_evidence_count: 1, evidence_count: 1 }) }),
        item('b', { payment: payment({ status: 'paid', manual_evidence_count: 1, evidence_count: 1 }) }),
        item('c', { payment: payment({ status: 'overdue', timing: 'overdue' }) }),
      ],
      { totals: [t], carried_in: [item('d', { month: '2026-10', due_date: '2026-10-15', payment: payment({ status: 'overdue', timing: 'overdue' }) })] },
    )

  it('shows Scheduled, Paid, Still due and Carried in as the server sent them', () => {
    board({ data: month() })
    expect(screen.getByTestId('tile-due')).toHaveTextContent(/^1\s082\.28\sEUR/)
    expect(screen.getByTestId('tile-paid')).toHaveTextContent('969.99')
    expect(screen.getByTestId('tile-outstanding')).toHaveTextContent('112.29')
    expect(screen.getByTestId('tile-carried-in')).toHaveTextContent('45.00')
    expect(screen.getByRole('region', { name: 'Scheduled this month' })).toHaveTextContent('6 commitments in EUR')
    expect(screen.getByRole('region', { name: 'Paid' })).toHaveTextContent('2 of 6')
    expect(screen.getByRole('region', { name: 'Carried in' })).toHaveTextContent('1 from October, overdue')
  })

  it('Still due says how much of it is overdue whenever overdue is above zero, and says none otherwise', () => {
    const { view } = board({ data: month() })
    expect(seen(screen.getByTestId('still-due-overdue'))).toBe('includes 20.00 overdue')
    // The figure is the shared Money (grouped, spoken with its currency), never a string built here.
    expect(screen.getByTestId('still-due-overdue').querySelector('[data-amount="visual"]')).toHaveTextContent('20.00')
    expect(screen.getByTestId('still-due-overdue')).toHaveTextContent('20.00 Euro')
    view.unmount()
    board({ data: month(totals({ overdue: eur('0.00'), overdue_count: 0 })) })
    // Carried-in rows are not in the month's overdue: the words name the month, so an Overdue group of carried-in rows never contradicts them.
    expect(screen.getByTestId('still-due-overdue')).toHaveTextContent(/^nothing overdue from November$/)
  })

  it('shows what is planned and its parts, with the formula behind the info button', async () => {
    board({ data: month(totals({ deferred_out: eur('5.00'), adjustments: eur('2.50') })) })
    expect(screen.getByTestId('planned-EUR')).toHaveTextContent('157.29 EUR')
    const figures = screen.getByTestId('plan-figures-EUR')
    expect(figures).toHaveTextContent('deferred out 5.00')
    expect(figures).toHaveTextContent('carried in 45.00')
    expect(figures).toHaveTextContent('fees 2.50')
    await userEvent.click(screen.getByRole('button', { name: 'How Planned this month is worked out, EUR' }))
    expect(await screen.findByText(/Planned this month = still due − deferred to a later month/)).toBeInTheDocument()
  })

  it('gives another currency its own line and never adds it to the tiles', () => {
    const gbp = totals({ currency: 'GBP', due: { amount: '34.00', currency: 'GBP' }, paid: { amount: '0.00', currency: 'GBP' }, outstanding: { amount: '34.00', currency: 'GBP' }, overdue: { amount: '0.00', currency: 'GBP' }, overpaid: { amount: '0.00', currency: 'GBP' }, planned: undefined, deferred_out: undefined, carried_in: undefined, adjustments: undefined, occurrence_count: 1 })
    board({ data: { ...month(), totals: [totals(), gbp] } })
    expect(screen.getByTestId('tile-due')).toHaveTextContent('EUR')
    expect(seen(screen.getByTestId('currency-GBP'))).toBe('GBP34.00 scheduled · 0.00 paid · 34.00 still due')
  })

  it('names the split bar with the same server figures it draws', () => {
    board({ data: month() })
    expect(screen.getByRole('img', { name: 'EUR: paid 969.99, still due 112.29, of which 20.00 overdue' })).toBeInTheDocument()
  })

  it('shows the tiles in the reporting currency when the month has it', () => {
    const gbp = totals({ currency: 'GBP', due: { amount: '34.00', currency: 'GBP' } })
    board({ data: { ...month(), totals: [totals(), gbp] }, reporting: 'GBP' })
    expect(screen.getByTestId('tile-due')).toHaveTextContent(/^34\.00\sGBP/)
  })
})

describe('MonthBoard filters and groups', () => {
  const data = summary(
    [
      item('a', { commitment_name: 'Server hosting', due_date: '2026-11-12', payment: payment({ status: 'overdue', timing: 'overdue' }) }),
      item('b', { commitment_name: 'Electricity', due_date: '2026-11-22' }),
      item('c', { commitment_name: 'Gym', due_date: '2026-11-24', payment: payment({ status: 'partially_paid', timing: 'overdue', paid_amount: eur('5.00'), outstanding_amount: eur('5.00') }) }),
      item('d', { commitment_name: 'Rent', due_date: '2026-11-01', payment: payment({ status: 'paid', bank_evidence_count: 1, evidence_count: 1 }) }),
      item('e', { commitment_name: 'Insurance', due_date: '2026-11-02', payment: payment({ status: 'not_recorded', timing: 'not_recorded' }) }),
      item('f', { commitment_name: 'Old plan', due_date: '2026-11-03', payment: payment({ status: 'cancelled', timing: null }) }),
    ],
    { carried_in: [item('g', { commitment_name: 'Home insurance', month: '2026-10', due_date: '2026-10-15', payment: payment({ status: 'overdue', timing: 'overdue' }) })] },
  )

  it('each pill count equals the rows the list shows with that pill on', async () => {
    liveBoard(data)
    const group = screen.getByRole('group', { name: 'Show occurrences' })
    for (const [label, n] of [['All', 7], ['Overdue', 3], ['Upcoming', 1], ['Paid', 1], ['Not recorded', 1]] as const) {
      const pill = within(group).getByRole('button', { name: new RegExp('^' + label + ' \\d') })
      expect(pill).toHaveTextContent(label + ' ' + n)
      await userEvent.click(pill)
      expect(pill).toHaveAttribute('aria-pressed', 'true')
      expect(rows()).toHaveLength(n)
    }
  })

  it('lists a partly paid row with an overdue remainder under Overdue, as the server counts it, and a carried-in row with its own month', () => {
    board({ data })
    const overdue = screen.getByRole('list', { name: /^Overdue\W+3$/ })
    expect(within(overdue).getByRole('link', { name: 'Gym' })).toBeInTheDocument()
    expect(within(overdue).getByRole('link', { name: 'Home insurance' })).toBeInTheDocument()
    const carried = row('Home insurance')
    expect(carried).toHaveAttribute('data-carried')
    expect(carried).toHaveTextContent('Carried in from October')
    expect(carried).toHaveTextContent('Oct')
    expect(row('Gym')).toHaveTextContent('remainder overdue')
    expect(seen(within(row('Gym')).getByTestId('row-amount'))).toBe('5.00 EUR of 10.00')
  })

  it('a partly paid row whose remainder is overdue says so in its pill', () => {
    board({ data })
    expect(row('Gym').querySelector('[data-status="partially_paid"]')).toHaveTextContent('Partly paid, overdue')
  })

  it('a cancelled row is listed under Cancelled, never overdue, and offers no payment', () => {
    board({ data })
    const r = row('Old plan')
    expect(r).toHaveAttribute('data-group', 'cancelled')
    expect(within(r).queryByRole('button', { name: /^Record payment/ })).toBeNull()
  })

  it('a not-recorded row says why it is not counted and can still be paid', () => {
    board({ data })
    const r = row('Insurance')
    expect(r).toHaveTextContent('Due before this commitment was created · not counted in totals')
    expect(within(r).getByRole('button', { name: /^Record payment for Insurance/ })).toBeInTheDocument()
  })

  it('gives an overdue row the outlined Record payment and an upcoming one the quieter Record', () => {
    board({ data })
    expect(within(row('Server hosting')).getByRole('button', { name: /^Record payment for/ })).toHaveTextContent('Record payment')
    expect(within(row('Electricity')).getByRole('button', { name: /^Record payment for/ })).toHaveTextContent(/^Record$/)
  })

  it('hands the row and the button it was pressed on to the page', async () => {
    const { props } = board({ data })
    const b = within(row('Electricity')).getByRole('button', { name: /^Record payment for Electricity/ })
    await userEvent.click(b)
    expect(props.onAction).toHaveBeenCalledWith('record', expect.objectContaining({ id: 'b' }), b)
  })
})

describe('MonthBoard provenance and pointers', () => {
  it('shows a bank match as a neutral chip and what you did as the dashed chip with the dashed left border', () => {
    board({
      data: summary([
        item('a', { commitment_name: 'Rent', payment: payment({ status: 'paid', bank_evidence_count: 1, evidence_count: 1 }) }),
        item('b', { commitment_name: 'Mobile', payment: payment({ status: 'paid', manual_evidence_count: 1, evidence_count: 1 }) }),
        item('c', { commitment_name: 'Gym', payment: payment({ status: 'paid', manual_evidence_count: 1, evidence_count: 1, override: { status: 'paid', reason: 'cash', set_at: '2026-11-20T10:00:00Z', applied: true } }) }),
        item('d', { commitment_name: 'Water' }),
      ]),
    })
    const bank = row('Rent').querySelector('[data-provenance="bank"]')!
    expect(bank).toHaveTextContent('Bank match')
    expect(bank.className).not.toContain('border-dashed')
    expect(row('Rent').className).not.toContain('border-dashed')
    const manual = row('Mobile').querySelector('[data-provenance="manual"]')!
    expect(manual).toHaveTextContent('Recorded by you')
    expect(manual.className).toContain('border-dashed')
    expect(row('Mobile').className).toContain('border-dashed')
    expect(row('Gym').querySelector('[data-provenance="override"]')).toHaveTextContent('Set by you')
    expect(row('Gym')).toHaveTextContent('marked paid: cash')
    expect(row('Water').querySelector('[data-provenance]')).toBeNull()
  })

  it('says "pending at the bank" beside Paid, all of it for a screen reader, and only for a payment that is pending', () => {
    board({ data: summary([item('a', { commitment_name: 'Gym', payment: payment({ status: 'paid', derived_status: 'paid', timing: null, pending_evidence_count: 1 }) }), item('b', { commitment_name: 'Rent', payment: payment({ status: 'paid', derived_status: 'paid', timing: null }) })]) })
    expect(within(row('Gym')).getByTestId('pending-at-bank')).toHaveTextContent('pending at the bank')
    expect(within(row('Gym')).getByText('Paid')).toBeInTheDocument()
    expect(within(row('Rent')).queryByTestId('pending-at-bank')).not.toBeInTheDocument()
  })

  it('points an overdue row a change of schedule left over to the commitment, or says from when it can go', () => {
    const late = payment({ status: 'overdue', derived_status: 'overdue', timing: 'overdue' })
    const a = item('a', { commitment_name: 'Gym', payment: late })
    const b = item('b', { commitment_name: 'Rent', payment: late })
    board({
      data: summary([a, b, item('c', { commitment_name: 'Water', payment: late })]),
      leftOver: new Map([['a', { ...a, left_over: true, left_over_from: null }], ['b', { ...b, left_over: false, left_over_from: '2026-12-01' }]]),
    })
    expect(within(row('Gym')).getByTestId('left-over-pointer')).toHaveTextContent('Not owed any more? Remove it on its page.')
    expect(within(row('Rent')).getByTestId('left-over-pointer')).toHaveTextContent('Not in the new schedule, which applies from 2026-12-01. It can be removed from then.')
    expect(within(row('Water')).queryByTestId('left-over-pointer')).not.toBeInTheDocument()
  })

  it('points an unpaid row with a waiting suggestion to that occurrence on /matches, naming the bank transaction, and never a paid row', () => {
    const s = { id: 'm1', occurrence_id: 'a', transaction: { description: 'HOSTING INVOICE 11/2026', amount: { amount: '-20.00', currency: 'EUR' } } } as unknown as PaymentMatch
    board({
      data: summary([item('a', { commitment_name: 'Server hosting' }), item('b', { commitment_name: 'Rent', payment: payment({ status: 'paid' }) })]),
      waiting: new Map([['a', [s]], ['b', [{ ...s, id: 'm2', occurrence_id: 'b' }]]]),
    })
    const pointers = screen.getAllByTestId('suggestion-waiting')
    expect(pointers).toHaveLength(1)
    expect(pointers[0]).toHaveTextContent('A bank transaction may pay this: HOSTING INVOICE 11/2026, −20.00')
    expect(pointers[0]).toHaveTextContent('Review it before recording by hand.')
    expect(pointers[0]).toHaveAttribute('href', '/matches?occurrence=a')
    expect(row('Server hosting')).toContainElement(pointers[0]!)
  })

  it('says how many suggestions compete when there are several', () => {
    const s = (id: string) => ({ id, occurrence_id: 'a', transaction: null }) as unknown as PaymentMatch
    board({ data: summary([item('a')]), waiting: new Map([['a', [s('m1'), s('m2')]]]) })
    expect(screen.getByTestId('suggestion-waiting')).toHaveTextContent('2 bank transactions may pay this. Review them before recording by hand.')
  })

  it('offers Mark paid… only with payment evidence, and Undo override only with an override', async () => {
    board({
      data: summary([
        item('a', { commitment_name: 'Water' }),
        item('b', { commitment_name: 'Gym', payment: payment({ status: 'partially_paid', manual_evidence_count: 1, evidence_count: 1 }) }),
        item('c', { commitment_name: 'Rent', payment: payment({ status: 'paid', manual_evidence_count: 1, evidence_count: 1, override: { status: 'paid', reason: 'cash', set_at: '2026-11-20T10:00:00Z', applied: true } }) }),
      ]),
    })
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Water/ }))
    expect(await screen.findByRole('menuitem', { name: 'Plan a later date' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Mark paid…' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Undo override' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'View matches' })).toHaveAttribute('href', '/matches?occurrence=a')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Gym/ }))
    expect(await screen.findByRole('menuitem', { name: 'Mark paid…' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Rent/ }))
    expect(await screen.findByRole('menuitem', { name: 'Undo override' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Record payment' })).toBeNull()
  })
})

describe('OccurrenceFacts (the Details sheet)', () => {
  const facts = (p: Parameters<typeof payment>[0]) => render(<OccurrenceFacts item={item('a', { payment: payment(p) })} />)
  it('annotates an overdue occurrence within documented grace, keeping it overdue', () => {
    facts({ status: 'overdue', timing: 'overdue', grace_until: '2026-11-28', within_grace: true })
    expect(screen.getByText(/within documented grace until/)).toBeInTheDocument()
    expect(screen.getByText('Overdue')).toBeInTheDocument()
  })
  it('says an unknown grace period is unknown, not none', () => {
    facts({ status: 'overdue', timing: 'overdue', leeway: 'unknown' })
    expect(screen.getByTestId('leeway-unknown')).toHaveTextContent('it is not assumed to be none')
  })
  it('says when no grace period applies, and when a recorded deadline does not cover it', () => {
    const { unmount } = facts({ status: 'overdue', timing: 'overdue', leeway: 'none' })
    expect(screen.getByTestId('leeway-none')).toBeInTheDocument()
    unmount()
    facts({ status: 'overdue', timing: 'overdue', leeway: 'deadline' })
    expect(screen.getByTestId('leeway-deadline-uncovered')).toBeInTheDocument()
  })
  it('adds no grace text when nothing was recorded', () => {
    facts({ status: 'overdue', timing: 'overdue', leeway: 'not_recorded' })
    expect(screen.queryByTestId(/^leeway-/)).toBeNull()
  })
  it('draws a partly paid occurrence whose remainder is overdue with the overdue words (C-UI-ST-1)', () => {
    facts({ status: 'partially_paid', derived_status: 'partially_paid', timing: 'overdue', paid_amount: eur('1200.00'), outstanding_amount: eur('1118.45') })
    expect(screen.getByText('Partly paid, overdue')).toBeInTheDocument()
  })
  it('gives the "By the payments alone" pill the same overdue look when an override sets another status (C-UI-ST-1a)', () => {
    facts({
      status: 'overdue', derived_status: 'partially_paid', timing: 'overdue', paid_amount: eur('1200.00'), outstanding_amount: eur('1118.45'),
      evidence_count: 1, manual_evidence_count: 1, override: { status: 'unpaid', reason: 'Bank reversed the part payment', set_at: '2026-11-20T10:00:00Z', applied: true },
    })
    expect(screen.getByTestId('details-payments')).toHaveTextContent('By the payments alone: Partly paid, overdue')
  })
  it('says a paid occurrence within tolerance is short, and an overpaid one how much more was paid', () => {
    facts({ status: 'paid', shortfall_amount: eur('2.00'), overpaid_amount: eur('3.00') })
    expect(screen.getByText(/short\./)).toHaveTextContent('2.00')
    expect(screen.getByText(/more than the amount due/)).toHaveTextContent('3.00')
  })
})

describe('a manual record replaced by a bank match (D45)', () => {
  const records = (client = makeQueryClient()) => render(<QueryClientProvider client={client}><ReplacedRecords occurrenceId="a" unmatchLink /></QueryClientProvider>)
  const replaced = (match = 'm1', amount = '10.00') => ({ id: 'mp-' + match, occurrence_id: 'a', amount: eur(amount), paid_on: '2026-11-20', note: null, version: 1, replaced_by_match_id: match })

  it('shows it apart from the payments that count, with ISO date, a narrow no-break space in the amount and the reason it is not counted', async () => {
    installApi({
      'GET /api/v1/payment-matches/m1': ok({ id: 'm1', state: 'confirmed', counts_as_evidence: true }),
      'GET /api/v1/occurrences/a/manual-payments': ok({ items: [replaced('m1', '1234.50'), { ...replaced('x'), id: 'mp2', paid_on: '2026-11-19', replaced_by_match_id: null }], next_cursor: null }),
    })
    records()
    const box = await screen.findByTestId('replaced-records')
    expect(within(box).getAllByRole('listitem')).toHaveLength(1)
    expect(box).toHaveTextContent('Manual record replaced')
    expect(box.textContent).toContain('1' + NNBSP + '234.50')
    await waitFor(() => expect(box).toHaveTextContent('kept in history and not counted'))
    expect(box).not.toHaveTextContent('2026-11-19')
    expect(within(box).getByRole('link', { name: 'Unmatch it on Payment matches' })).toHaveAttribute('href', '/matches')
  })

  it('after a Reverse: still listed, with the reversed reason and no Unmatch link', async () => {
    installApi({
      'GET /api/v1/payment-matches/m1': ok({ id: 'm1', state: 'reversed' }),
      'GET /api/v1/occurrences/a/manual-payments': ok({ items: [replaced()], next_cursor: null }),
    })
    records()
    const box = await screen.findByTestId('replaced-records')
    await waitFor(() => expect(box).toHaveTextContent('The bank payment that replaced it was reversed; this record stays in history and does not count.'))
    expect(within(box).queryByRole('link')).toBeNull()
  })

  it('held (confirmed, not counting): the record counts again, no dashed marker, no Unmatch link', async () => {
    installApi({
      'GET /api/v1/payment-matches/m1': ok({ id: 'm1', state: 'confirmed', counts_as_evidence: false }),
      'GET /api/v1/occurrences/a/manual-payments': ok({ items: [replaced()], next_cursor: null }),
    })
    records()
    const box = await screen.findByTestId('replaced-records')
    await waitFor(() => expect(box).toHaveTextContent('This record counts again'))
    expect(box.querySelector('[data-provenance="replaced"]')).toBeNull()
    expect(box.querySelector('[data-provenance="held"]')).not.toBeNull()
  })

  it('when the match is not found (404): the records show, with no reason and no link', async () => {
    installApi({
      'GET /api/v1/payment-matches/m1': () => fail(404, 'not_found', 'no such match'),
      'GET /api/v1/occurrences/a/manual-payments': ok({ items: [replaced()], next_cursor: null }),
    })
    const client = makeQueryClient()
    records(client)
    const box = await screen.findByTestId('replaced-records')
    await waitFor(() => expect(client.getQueryState(['payment-matches', 'state', 'm1'])?.status).toBe('error'))
    expect(box).toHaveTextContent('Manual record replaced')
    expect(box).not.toHaveTextContent('kept in history')
    expect(within(box).queryByRole('link')).toBeNull()
  })

  it('shows nothing when the records cannot be read', async () => {
    installApi({})
    records()
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('replaced-records')).toBeNull()
  })
})


describe('MonthBoard review round 2 (PR 293)', () => {
  const override = { status: 'paid' as const, reason: 'Paid the rest in cash at the shop, a long reason that a phone cuts', set_at: '2026-11-20T10:00:00Z', applied: true }
  const water = item('w', {
    commitment_name: 'Water bill', amount: eur('30.00'), due_date: '2026-11-20',
    payment: payment({ status: 'partially_paid', derived_status: 'partially_paid', timing: 'overdue', paid_amount: eur('10.00'), outstanding_amount: eur('20.00'), evidence_count: 1, manual_evidence_count: 1 }),
  })
  const internet = item('i', {
    commitment_name: 'Internet', amount: eur('25.00'),
    payment: payment({ status: 'paid', derived_status: 'partially_paid', timing: null, paid_amount: eur('10.00'), outstanding_amount: eur('0.00'), evidence_count: 1, manual_evidence_count: 1, override }),
  })

  it('never clamps the money, the overdue remainder or the provenance chip of a row; only the free text truncates', () => {
    board({ data: summary([water, internet]) })
    const w = row('Water bill')
    const key = within(w).getByTestId('row-key-facts')
    expect(seen(key)).toBe('Due 2026-11-20 · outstanding 20.00 EUR · remainder overdue Recorded by you')
    expect(within(key).getByText('remainder overdue').className).toContain('text-status-overdue')
    // The outstanding figure is the shared Money, not a string built with formatAmount.
    expect(key.querySelector('[data-amount="visual"]')).toHaveTextContent('20.00')
    expect(key.querySelector('[data-provenance="manual"]')).toHaveTextContent('Recorded by you')
    expect(within(w).queryByTestId('row-free-text')).toBeNull()
    const i = row('Internet')
    expect(within(i).getByTestId('row-key-facts').querySelector('[data-provenance="override"]')).toHaveTextContent('Set by you')
    const free = within(i).getByTestId('row-free-text')
    expect(free).toHaveTextContent('marked paid: Paid the rest in cash')
    expect(free.className).toContain('truncate')
    // Nothing on a row's sub-line is clamped by lines any more.
    for (const r of [w, i]) expect(r.querySelector('[class*="line-clamp"]:not(a)')).toBeNull()
  })

  it('keeps the ⋯ button in its own column beside the wrapping middle, never inside it', () => {
    board({ data: summary([water]) })
    const trigger = within(row('Water bill')).getByRole('button', { name: /^Actions for Water bill/ })
    // Only a row narrower than 12rem (a phone at 200 % text) wraps here: the middle then takes its own line under the
    // date and the ⋯, since the three columns cannot share 190 px.
    expect(trigger.parentElement!.className.split(' ')).not.toContain('flex-wrap')
    expect(trigger.parentElement!.className.split(' ')).toContain('@max-[12rem]:flex-wrap')
    expect(trigger.parentElement!.contains(within(row('Water bill')).getByTestId('row-amount'))).toBe(true)
    expect(within(row('Water bill')).getByTestId('row-amount').closest('.flex-wrap')).not.toBe(trigger.parentElement)
  })

  it('shows one warning icon per overdue row: the status pill keeps the triangle, the icon box only takes the tint', () => {
    board({ data: summary([water]) })
    const icons = row('Water bill').querySelectorAll('svg.lucide-triangle-alert, svg.lucide-alert-triangle')
    expect(icons.length).toBeLessThanOrEqual(1)
  })

  it('an override row shows what the payments show: 10.00 of 25.00 on the row, the record above your change in Details', () => {
    board({ data: summary([internet]) })
    expect(seen(within(row('Internet')).getByTestId('row-amount'))).toBe('10.00 EUR of 25.00')
    render(<OccurrenceFacts item={internet} />)
    const payments = screen.getByTestId('details-payments')
    expect(payments).toHaveTextContent(/What the payments show10\.00\sEUR.* of 25\.00\sEUR.* paid\./)
    expect(payments.querySelector('[data-provenance="manual"]')).toHaveTextContent('Recorded by you')
    expect(payments).toHaveTextContent('By the payments alone')
    const yours = screen.getByTestId('details-override')
    expect(yours).toHaveTextContent('Your change')
    expect(yours.querySelector('[data-provenance="override"]')).toHaveTextContent('Set by you')
    expect(payments.compareDocumentPosition(yours) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a read-only session (no commitments:write) is offered no saving action, only View matches, Organise and Details', async () => {
    const data = summary([
      item('a', { commitment_name: 'Gym', payment: payment({ status: 'partially_paid', evidence_count: 1, manual_evidence_count: 1, override: { ...override, status: 'unpaid' } }) }),
    ])
    board({ data, canWriteCommitments: false, canOrganise: true })
    expect(screen.queryByRole('button', { name: /^Record payment for / })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Gym/ }))
    expect(await screen.findByRole('menuitem', { name: 'View matches' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Organise' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Details' })).toBeInTheDocument()
    for (const name of ['Record payment', 'Plan a later date', 'Manage plan', 'Mark paid…', 'Undo override']) expect(screen.queryByRole('menuitem', { name })).toBeNull()
    expect(screen.queryByRole('separator')).toBeNull()
  })

  it('the same row with commitments:write offers the saving actions, set apart from navigation', async () => {
    const data = summary([
      item('a', { commitment_name: 'Gym', payment: payment({ status: 'partially_paid', evidence_count: 1, manual_evidence_count: 1, override: { ...override, status: 'unpaid' } }) }),
    ])
    board({ data: summary([...data.items, item('b', { commitment_name: 'Pool', payment: payment({ status: 'partially_paid', evidence_count: 1, manual_evidence_count: 1 }) })]), canWriteCommitments: true })
    expect(screen.getAllByRole('button', { name: /^Record payment for / })).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Gym/ }))
    for (const name of ['Record payment', 'Plan a later date', 'Undo override']) expect(await screen.findByRole('menuitem', { name })).toBeInTheDocument()
    expect(screen.getByRole('separator')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Pool/ }))
    expect(await screen.findByRole('menuitem', { name: 'Mark paid…' })).toBeInTheDocument()
  })

  it('View matches opens the confirmed matches of a row paid by a bank match, and the suggestions while any wait', async () => {
    const s = { id: 'm1', occurrence_id: 'b', transaction: null } as unknown as PaymentMatch
    board({
      data: summary([
        item('a', { commitment_name: 'Rent', payment: payment({ status: 'paid', bank_evidence_count: 1, evidence_count: 1 }) }),
        item('b', { commitment_name: 'Hosting' }),
      ]),
      waiting: new Map([['b', [s]]]),
    })
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Rent/ }))
    expect(await screen.findByRole('menuitem', { name: 'View matches' })).toHaveAttribute('href', '/matches?occurrence=a&view=confirmed')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: /^Actions for Hosting/ }))
    expect(await screen.findByRole('menuitem', { name: 'View matches' })).toHaveAttribute('href', '/matches?occurrence=b')
  })
})

describe('MonthBoard review round 3 (PR 293)', () => {
  const loan = item('l', {
    commitment_name: 'Car loan', amount: eur('2318.45'), due_date: '2026-11-05', commitment_kind: 'debt_repayment',
    payment: payment({ status: 'partially_paid', derived_status: 'partially_paid', timing: 'overdue', paid_amount: eur('1200.00'), outstanding_amount: eur('1118.45'), evidence_count: 1, manual_evidence_count: 1 }),
  })
  const rentPaid = item('r', {
    commitment_name: 'Rent', amount: eur('950.00'), due_date: '2026-11-01', commitment_kind: 'service',
    payment: payment({ status: 'paid', derived_status: 'paid', timing: null, paid_amount: eur('950.00'), outstanding_amount: eur('0.00'), evidence_count: 1, bank_evidence_count: 1 }),
    evidence: [{ kind: 'bank_transaction', id: 'm-r', amount: eur('950.00'), date: '2026-11-03', counted: true,
      bank: { source: 'bank', transaction_id: 't-r', booking_date: '2026-11-03', description: 'RENT NOVEMBER REF 2211', bank_text_redacted: false, purged_at: null } }],
    paid: { date: '2026-11-03', kind: 'bank_transaction', evidence_id: 'm-r', by_override: false },
  })
  const mobile = item('m', {
    commitment_name: 'Mobile plan', amount: eur('19.99'), due_date: '2026-11-08', commitment_kind: 'subscription',
    payment: payment({ status: 'paid', derived_status: 'paid', timing: null, paid_amount: eur('19.99'), outstanding_amount: eur('0.00'), evidence_count: 1, manual_evidence_count: 1 }),
    evidence: [{ kind: 'manual_payment', id: 'mp-m', amount: eur('19.99'), date: '2026-11-09', counted: true, bank: null }],
    paid: { date: '2026-11-09', kind: 'manual_payment', evidence_id: 'mp-m', by_override: false },
  })

  it('stacks a part payment at every width: the paid figure over a muted "of" the amount, both through Money', () => {
    board({ data: summary([loan]) })
    const amount = within(row('Car loan')).getByTestId('row-amount')
    expect(seen(amount)).toBe('1 200.00 EUR of 2 318.45')
    const of = within(amount).getByTestId('row-amount-of')
    expect(of.className).toContain('text-muted-foreground')
    expect(of.querySelector('[data-amount="visual"]')).toHaveTextContent(/^2\s318\.45$/)
    expect(of).toHaveTextContent(/of 2\s318\.45\s?2\s318\.45 Euro/)
  })

  it('says one overdue fact on a phone and both parts on wider screens, with the chip on the same line', () => {
    board({ data: summary([loan]) })
    const key = within(row('Car loan')).getByTestId('row-key-facts')
    expect(seen(key, 'phone')).toBe('1 118.45 EUR overdue Recorded by you')
    expect(seen(key, 'wide')).toBe('Due 2026-11-05 · outstanding 1 118.45 EUR · remainder overdue Recorded by you')
    // The title (the full text on hover) says it once, in the wide form.
    expect(key.parentElement!.getAttribute('title')).toBe('Due 2026-11-05 · outstanding 1' + NNBSP + '118.45 EUR · remainder overdue')
  })

  it('shows the commitment kind in the icon box, the recurring icon when it is unknown', () => {
    board({ data: summary([loan, rentPaid, mobile, item('x', { commitment_name: 'Other', commitment_kind: null })]) })
    expect(row('Car loan').querySelector('svg.lucide-hand-coins')).not.toBeNull()
    expect(row('Rent').querySelector('svg.lucide-wrench')).not.toBeNull()
    expect(row('Mobile plan').querySelector('svg.lucide-repeat')).not.toBeNull()
    expect(row('Other').querySelector('svg.lucide-repeat')).not.toBeNull()
  })

  it('dates a paid row by its evidence: the bank date and description apart from your own record', () => {
    board({ data: summary([rentPaid, mobile]) })
    const rent = row('Rent')
    expect(seen(within(rent).getByTestId('row-key-facts'))).toBe('Paid 2026-11-03 Bank match')
    const free = within(rent).getByTestId('row-free-text')
    expect(free).toHaveTextContent('RENT NOVEMBER REF 2211')
    expect(free.className).toContain('truncate')
    // The due date stays in the date block and is said to a screen reader.
    expect(within(rent).getByTestId('row-key-facts')).toHaveTextContent('Due 2026-11-01.')
    expect(seen(within(row('Mobile plan')).getByTestId('row-key-facts'))).toBe('Recorded 2026-11-09 Recorded by you')
    expect(within(row('Mobile plan')).queryByTestId('row-free-text')).toBeNull()
  })

  it('shows no bank description when the text is marked redacted, even if one is sent', () => {
    const bank = { ...rentPaid.evidence![0]!.bank!, description: 'RENT NOVEMBER REF 2211', bank_text_redacted: true }
    board({ data: summary([{ ...rentPaid, evidence: [{ ...rentPaid.evidence![0]!, bank }] }]) })
    expect(within(row('Rent')).queryByTestId('row-free-text')).toBeNull()
  })

  it('shows no bank description once the bank evidence was purged, even if one is sent', () => {
    const bank = { ...rentPaid.evidence![0]!.bank!, description: 'RENT NOVEMBER REF 2211', purged_at: '2026-11-20T10:00:00Z' }
    board({ data: summary([{ ...rentPaid, evidence: [{ ...rentPaid.evidence![0]!, bank }] }]) })
    expect(within(row('Rent')).queryByTestId('row-free-text')).toBeNull()
  })

  it('shows no bank description when the server withholds it', () => {
    const redacted = { ...rentPaid, evidence: [{ ...rentPaid.evidence![0]!, bank: { ...rentPaid.evidence![0]!.bank!, description: null, bank_text_redacted: true } }] }
    board({ data: summary([redacted]) })
    expect(within(row('Rent')).queryByTestId('row-free-text')).toBeNull()
    expect(seen(within(row('Rent')).getByTestId('row-key-facts'))).toBe('Paid 2026-11-03 Bank match')
  })

  it('draws upcoming from the server and words another currency with it', () => {
    const gbp = totals({ currency: 'GBP', due: { amount: '34.00', currency: 'GBP' }, paid: { amount: '0.00', currency: 'GBP' }, outstanding: { amount: '34.00', currency: 'GBP' }, overdue: { amount: '0.00', currency: 'GBP' }, overpaid: { amount: '0.00', currency: 'GBP' }, upcoming: { amount: '34.00', currency: 'GBP' }, upcoming_count: 1, planned: undefined, deferred_out: undefined, carried_in: undefined, adjustments: undefined, occurrence_count: 1 })
    const usd = totals({ currency: 'USD', due: { amount: '34.00', currency: 'USD' }, paid: { amount: '10.00', currency: 'USD' }, outstanding: { amount: '24.00', currency: 'USD' }, overdue: { amount: '5.00', currency: 'USD' }, overpaid: { amount: '0.00', currency: 'USD' }, upcoming: { amount: '19.00', currency: 'USD' }, upcoming_count: 1, planned: undefined, deferred_out: undefined, carried_in: undefined, adjustments: undefined, occurrence_count: 2 })
    board({ data: summary([loan], { totals: [totals({ upcoming: eur('92.29'), upcoming_count: 4 }), gbp, usd] }) })
    expect(seen(screen.getByTestId('currency-GBP'))).toBe('GBP34.00 GBP upcoming · nothing paid yet')
    expect(seen(screen.getByTestId('currency-USD'))).toBe('USD34.00 scheduled · 10.00 paid · 5.00 overdue · 19.00 upcoming')
    expect(within(screen.getByTestId('currency-EUR')).getByRole('img')).toHaveAccessibleName('EUR: paid 969.99, overdue 20.00, upcoming 92.29')
  })
})
