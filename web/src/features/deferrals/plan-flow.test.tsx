import { screen, waitFor, within } from '@testing-library/react'
import { asksAndKeeps, closedUnasked, closesAtOnce, discards } from '@/test/close-question'
import userEvent from '@testing-library/user-event'
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { hasUnsaved } from '@/lib/session-end'
import { installApi, renderApp, signedIn, type Reply, type Req } from '@/test/fake-api'
import { item, payment, summary } from '@/features/month/fixtures'
import type { MonthItem, MonthSummary } from '@/features/month/types'
import { fee, plan } from './fixtures'

// jsdom has no pointer capture; Radix Toast and DropdownMenu call it on pointer events (as in home-page.test).
beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
})


const MONTH = '/api/v1/occurrences/summary'
const PLANS = '/api/v1/deferral-plans'
const eur = (amount: string) => ({ amount, currency: 'EUR' })
const json = (status: number, body: unknown): Reply => ({ status, json: body })

let calls: Req[]
let month: MonthSummary
let routes: Record<string, (r: Req) => Reply | Promise<Reply>>

beforeEach(() => {
  month = summary([item('a', { due_date: '2026-11-05', payment: payment({ status: 'overdue', timing: 'overdue', outstanding_amount: eur('10.00') }) })])
  routes = {}
  calls = installApi({
    ...signedIn(),
    ['GET ' + MONTH]: () => json(200, month),
    ['POST ' + PLANS]: (r) => routes['POST ' + PLANS]!(r),
    ['PATCH ' + PLANS + '/p1']: (r) => routes['PATCH']!(r),
    ['POST ' + PLANS + '/p1/undo']: (r) => routes['undo']!(r),
    ['POST ' + PLANS + '/p1/adjustments']: (r) => routes['addFee']!(r),
    ['POST ' + PLANS + '/p1/adjustments/f1/paid']: (r) => routes['paid']!(r),
    ['GET ' + PLANS + '/p1']: (r) => routes['plan']?.(r) ?? json(200, plan({ version: 3 })),
    'GET /api/v1/payment-matches': () => json(200, { items: [], next_cursor: null }),
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const open = () => renderApp('/month?month=2026-11')
/** Opens a row's ⋯ menu and chooses an item (the plan actions live there since S3). */
const choose = async (name: string, item: string) => {
  await userEvent.click(await screen.findByRole('button', { name: new RegExp('^Actions for ' + name) }))
  await userEvent.click(await screen.findByRole('menuitem', { name: item }))
}
/** The Details sheet of a row: the full plan summary, grace and records. */
const details = async (name = 'Rent a') => {
  await choose(name, 'Details')
  return screen.findByRole('dialog', { name })
}
/** The visible toast with this text (Radix also renders a copy for its live announcement). */
const toast = (text: string | RegExp) => screen.findAllByText(text).then((all) => all[0]!.closest('li')!)
const withPlan = (p = plan(), over: Partial<MonthItem> = {}) => {
  month = summary([item('a', { due_date: '2026-11-05', payment: payment({ status: 'overdue', timing: 'overdue', outstanding_amount: eur('10.00') }), deferral: p, ...over })])
}

describe('Planning a later payment date', () => {
  it('shows the plan as saved only after the server answers, with the effect on both months and an undo', async () => {
    let release: (r: Reply) => void = () => {}
    routes['POST ' + PLANS] = () => new Promise<Reply>((res) => (release = res))
    open()
    await choose('Rent a', 'Plan a later date')
    const form = await screen.findByRole('form', { name: 'Plan a later payment date' })
    expect(form.closest('[role=dialog]')).toHaveAccessibleName('Plan a later date')
    expect(form).toHaveTextContent('does not mark anything paid')
    await userEvent.type(within(form).getByLabelText(/Planned date/), '2026-12-05')
    expect(within(form).getByTestId('plan-effect')).toHaveTextContent('In November 2026 it stays owed and keeps its original due date and overdue status')
    expect(within(form).getByTestId('plan-effect')).toHaveTextContent('In December 2026 it is planned')
    await userEvent.type(within(form).getByLabelText(/Reason/), 'salary arrives late')
    await userEvent.click(within(form).getByRole('button', { name: 'Save plan' }))
    // Pending: not saved, inputs locked, nothing claims it is planned.
    expect(await within(form).findByText('Not confirmed yet')).toBeInTheDocument()
    expect(screen.queryByText('Plan saved')).toBeNull()
    expect(within(form).getByLabelText(/Planned date/)).toBeDisabled()
    const post = calls.find((c) => c.method === 'POST' && c.path === PLANS)!
    expect(post.body).toEqual({ occurrence_id: 'a', plan_type: 'personal', planned_date: '2026-12-05', reason: 'salary arrives late' })
    withPlan(plan({ planned_date: '2026-12-05', reason: 'salary arrives late' }))
    release(json(201, plan({ planned_date: '2026-12-05', reason: 'salary arrives late' })))
    const notice = await toast('Plan saved')
    expect(notice).toHaveTextContent('planned for 2026-12-05')
    expect(notice).toHaveTextContent('Nothing is marked paid')
    expect(within(notice).getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    // The row keeps its overdue status and shows the plan beside it.
    const row = screen.getByRole('link', { name: 'Rent a' }).closest('li')!
    await waitFor(() => expect(row).toHaveTextContent('planned for 2026-12-05'))
    expect(within(row).getByText('Overdue')).toBeInTheDocument()
    const sheet = await details()
    expect(within(sheet).getByTestId('plan-summary')).toHaveTextContent('Original due date2026-11-05; overdue since this date')
    expect(within(sheet).getByTestId('plan-summary')).toHaveTextContent('Planned catch-up date2026-12-05')
  })

  it('refuses an impossible date before sending, and keeps what was typed when the server refuses', async () => {
    routes['POST ' + PLANS] = () => json(409, { code: 'nothing_outstanding', message: 'nothing is outstanding', request_id: 'r' })
    open()
    await choose('Rent a', 'Plan a later date')
    const form = await screen.findByRole('form', { name: 'Plan a later payment date' })
    const date = within(form).getByLabelText(/Planned date/)
    await userEvent.type(date, '2026-11-05')
    await userEvent.click(within(form).getByRole('button', { name: 'Save plan' }))
    expect(await within(form).findByText('The planned date must be after the original due date, 2026-11-05.')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'POST' && c.path === PLANS)).toBe(false)
    await userEvent.clear(date)
    await userEvent.type(date, '2026-12-05')
    await userEvent.click(within(form).getByRole('button', { name: 'Save plan' }))
    const alert = await within(form).findByRole('alert')
    expect(alert).toHaveTextContent('Plan not saved')
    expect(alert).toHaveTextContent('Nothing is owed on this occurrence any more')
    expect(alert).toHaveTextContent('Nothing was changed')
    expect(date).toHaveValue('2026-12-05')
  })

  it('offers no plan button for a paid occurrence', async () => {
    month = summary([item('a', { payment: payment({ status: 'paid', timing: null, outstanding_amount: eur('0.00') }) })])
    open()
    await userEvent.click(await screen.findByRole('button', { name: /^Actions for Rent a/ }))
    expect(await screen.findByRole('menuitem', { name: 'Details' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Plan a later date' })).toBeNull()
  })
})

describe('A plan of an occurrence that is not recorded', () => {
  const notRecorded = () => withPlan(plan(), { payment: payment({ status: 'not_recorded', derived_status: 'not_recorded', timing: 'not_recorded', outstanding_amount: eur('10.00') }) })
  const sheetOf = async () => {
    open()
    await choose('Rent a', 'Manage plan')
    return screen.findByRole('dialog', { name: 'Manage the plan' })
  }

  it('offers no change of the plan and says nothing is owed or can be planned again, while fees and undo stay', async () => {
    notRecorded()
    const sheet = await sheetOf()
    expect(await within(sheet).findByRole('button', { name: 'Undo plan' })).toBeEnabled()
    expect(within(sheet).getByRole('button', { name: 'Record a fee or interest' })).toBeEnabled()
    expect(within(sheet).queryByRole('button', { name: 'Change plan' })).toBeNull()
    expect(within(sheet).getByTestId('plan-summary')).toHaveTextContent('Not recorded: it was due before this commitment was created, so it is not counted as outstanding and the plan cannot be changed.')
    expect(sheet).not.toHaveTextContent(/still owed/i)
    await userEvent.click(within(sheet).getByRole('button', { name: 'Undo plan' }))
    const undo = within(sheet).getByRole('group', { name: 'Undo this plan' })
    expect(undo).toHaveTextContent('A new plan cannot be made for it afterwards, as it is not recorded.')
    expect(undo).not.toHaveTextContent('plan a later date again')
    routes['undo'] = () => json(200, plan({ state: 'undone', version: 2 }))
    await userEvent.click(within(undo).getByRole('button', { name: 'Undo plan' }))
    expect(await toast('Plan undone')).toHaveTextContent('Nothing was marked paid')
  })

  it('offers no form for a new plan after an undo whose answer was lost', async () => {
    notRecorded()
    routes['undo'] = () => {
      month = summary([item('a', { due_date: '2026-11-05', payment: payment({ status: 'not_recorded', derived_status: 'not_recorded', timing: 'not_recorded' }) })])
      throw new TypeError('connection lost')
    }
    const panel = await sheetOf()
    await userEvent.click(await within(panel).findByRole('button', { name: 'Undo plan' }))
    await userEvent.click(within(within(panel).getByRole('group', { name: 'Undo this plan' })).getByRole('button', { name: 'Undo plan' }))
    const sheet = await screen.findByRole('dialog', { name: 'Plan a later date' })
    expect(within(sheet).getByRole('alert')).toHaveTextContent('The plan was undone, perhaps by your earlier try.')
    expect(within(sheet).queryByRole('form', { name: 'Plan a later payment date' })).toBeNull()
  })
})

describe('A plan on the month view', () => {
  it('keeps original due date, overdue, planned date and documented grace as separate labelled facts', async () => {
    withPlan(plan({ plan_type: 'documented_grace', planned_date: '2026-11-28', planned_month: '2026-11', grace_until: '2026-11-28', within_grace: true }))
    open()
    const summaryBox = within(await details()).getByTestId('plan-summary')
    expect(summaryBox).toHaveTextContent('Original due date2026-11-05; overdue since this date')
    expect(summaryBox).toHaveTextContent('Planned catch-up date2026-11-28 (November 2026); documented grace period')
    expect(summaryBox).toHaveTextContent('Documented graceWithin documented grace until 2026-11-28')
    expect(summaryBox).toHaveTextContent('A plan is not a payment')
    // An unknown grace period stays its own sentence, separate from the plan.
    expect(within(summaryBox.closest('[role=dialog]') as HTMLElement).queryByTestId('leeway-unknown')).toBeNull()
  })

  it('says why a plan is missed, for the amount and for a fee, in words', async () => {
    withPlan(plan({ missed: true, missed_reason: 'principal' }))
    const { unmount } = open()
    expect(await screen.findByText(/plan date passed/)).toBeInTheDocument() // on the row
    expect(within(await details()).getByText('Plan date passed, still owed')).toBeInTheDocument()
    unmount()
    withPlan(plan({ missed: true, missed_reason: 'fee', occurrence_status: 'paid' }), { payment: payment({ status: 'paid', timing: null, outstanding_amount: eur('0.00') }) })
    open()
    expect(within(await details()).getByText('Plan date passed, fee still planned')).toBeInTheDocument()
  })

  it('lists carried-in occurrences apart with their own month and due date, and the planned figures beside the obligation totals', async () => {
    month = summary([item('b', { commitment_name: 'Gym', due_date: '2026-11-15' })], {
      carried_in: [item('a', { month: '2026-10', due_date: '2026-10-05', deferral: plan({ planned_date: '2026-11-20', planned_month: '2026-11', original_due_date: '2026-10-05' }), payment: payment({ status: 'overdue', timing: 'overdue' }) })],
      totals: [{
        currency: 'EUR', due: eur('10.00'), paid: eur('0.00'), outstanding: eur('10.00'), overdue: eur('0.00'), overpaid: eur('0.00'), occurrence_count: 1, overdue_count: 0, unconverted_evidence_count: 0,
        planned: eur('25.00'), deferred_out: eur('0.00'), carried_in: eur('10.00'), adjustments: eur('5.00'),
      }],
    })
    open()
    // Listed with the month's rows, under its status, but its own row: carried in, with its own month, due date and plan.
    const carried = (await screen.findByRole('link', { name: 'Rent a' })).closest('li')!
    expect(carried).toHaveAttribute('data-carried')
    expect(carried).toHaveTextContent('Carried in from October · planned for 2026-11-20')
    expect(carried).toHaveTextContent('Oct')
    const own = screen.getByRole('link', { name: 'Gym' }).closest('li')!
    expect(own).not.toHaveAttribute('data-carried')
    expect(screen.getAllByTestId('occurrence-row')).toHaveLength(2)
    const sheet = await details()
    expect(sheet).toHaveTextContent('Original due date 2026-10-05, in October 2026; carried into November 2026')
    await userEvent.keyboard('{Escape}')
    const figures = screen.getByTestId('plan-figures-EUR')
    expect(figures).toHaveTextContent('carried in 10.00')
    expect(figures).toHaveTextContent('fees 5.00')
    expect(figures).toHaveTextContent('deferred out 0.00')
    expect(screen.getByTestId('tile-outstanding')).toHaveTextContent(/^10\.00\sEUR/)
    expect(screen.getByTestId('planned-EUR')).toHaveTextContent('25.00 EUR')
    expect(screen.getByTestId('tile-carried-in')).toHaveTextContent(/^10\.00\sEUR/)
  })
})

describe('Changing and undoing a plan', () => {
  const manage = async () => {
    open()
    await choose('Rent a', 'Manage plan')
    const sheet = await screen.findByRole('dialog', { name: 'Manage the plan' })
    return within(sheet).getByRole('heading', { name: 'Plan for Rent a' }).closest('section')!
  }

  it('says why undo is unavailable while a fee is planned, then lets a marked-paid fee through', async () => {
    withPlan(plan({ version: 3, adjustments: [fee()], adjustment_total: eur('5.00'), unpaid_adjustment_total: eur('5.00') }))
    routes['paid'] = (r) => {
      expect(r.headers['If-Match']).toBe('"3"')
      withPlan(plan({ version: 4, adjustments: [fee({ paid_at: '2026-11-12T09:00:00Z' })], adjustment_total: eur('5.00') }))
      return json(200, plan({ version: 4 }))
    }
    routes['undo'] = (r) => {
      expect(r.headers['If-Match']).toBe('"4"')
      expect(r.body).toEqual({})
      month = summary([item('a', { due_date: '2026-11-05' })])
      return json(200, plan({ state: 'undone', version: 5 }))
    }
    const panel = await manage()
    const undo = within(panel).getByRole('button', { name: 'Undo plan' })
    expect(undo).toBeDisabled()
    expect(undo).toHaveAccessibleDescription(/Undo is not available while a fee on this plan is still planned/)
    expect(within(panel).getByTestId('fee-planned')).toHaveTextContent('Planned, not paid')
    await userEvent.click(within(panel).getByRole('button', { name: 'Mark paid' }))
    expect(await within(panel).findByTestId('fee-paid')).toHaveTextContent('Marked paid 2026-11-12 09:00 UTC')
    expect(within(panel).getByText(/matched to no bank transaction/)).toBeInTheDocument()
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Undo plan' })).toBeEnabled())
    await userEvent.click(within(panel).getByRole('button', { name: 'Undo plan' }))
    await userEvent.click(within(panel).getByRole('group', { name: 'Undo this plan' }).querySelector('button')!)
    const notice = await toast('Plan undone')
    expect(notice).toHaveTextContent('Nothing was marked paid')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Manage the plan' })).toBeNull())
    expect(screen.getByRole('link', { name: 'Rent a' }).closest('li')).not.toHaveTextContent('planned for')
  })

  it('keeps the fee form open with what was typed, and focuses it, when the server refuses; closes it only on success', async () => {
    withPlan(plan({ version: 3 }))
    routes['addFee'] = () => json(409, { code: 'version_conflict', message: 'stale', request_id: 'r', reconciliation: { current_version: 4 } })
    const panel = await manage()
    await userEvent.click(within(panel).getByRole('button', { name: 'Record a fee or interest' }))
    const form = within(panel).getByRole('group', { name: 'Record a fee or interest' })
    expect(hasUnsaved()).toBe(false)
    // The note alone is text a session that ends must not take.
    await userEvent.type(within(form).getByLabelText(/Note/), 'late charge')
    expect(hasUnsaved()).toBe(true)
    await userEvent.type(within(form).getByLabelText(/Amount/), '5.00')
    await userEvent.click(within(form).getByRole('button', { name: 'Save fee' }))
    expect(await within(panel).findByText('Not saved')).toBeInTheDocument()
    const again = within(panel).getByRole('group', { name: 'Record a fee or interest' })
    expect(within(again).getByLabelText(/Amount/)).toHaveValue('5.00')
    expect(within(again).getByLabelText(/Note/)).toHaveValue('late charge')
    await waitFor(() => expect(within(again).getByLabelText(/Amount/)).toHaveFocus())
    routes['addFee'] = () => json(201, plan({ version: 4 }))
    await userEvent.click(within(again).getByRole('button', { name: 'Save fee' }))
    await waitFor(() => expect(within(panel).queryByRole('group', { name: 'Record a fee or interest' })).toBeNull())
    expect(hasUnsaved()).toBe(false)
  })

  it('refuses a zero amount written with extra zeros before sending', async () => {
    withPlan(plan({ version: 3 }))
    routes['addFee'] = () => json(201, plan({ version: 4 }))
    const panel = await manage()
    await userEvent.click(within(panel).getByRole('button', { name: 'Record a fee or interest' }))
    const form = within(panel).getByRole('group', { name: 'Record a fee or interest' })
    await userEvent.type(within(form).getByLabelText(/Amount/), '00.00')
    await userEvent.click(within(form).getByRole('button', { name: 'Save fee' }))
    expect(await within(form).findByText('Enter a positive amount such as 5.00.')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/adjustments'))).toBe(false)
  })

  it('shows the server refusal when undo is refused for a fee, and keeps the plan', async () => {
    withPlan(plan({ version: 3 }))
    routes['undo'] = () => json(409, { code: 'deferral_adjustments_unpaid', message: 'a fee is planned', request_id: 'r' })
    const panel = await manage()
    await userEvent.click(within(panel).getByRole('button', { name: 'Undo plan' }))
    expect(hasUnsaved()).toBe(false)
    await userEvent.type(within(panel).getByLabelText(/Reason/), 'agreed otherwise')
    expect(hasUnsaved()).toBe(true)
    await userEvent.click(within(panel).getByRole('group', { name: 'Undo this plan' }).querySelector('button')!)
    const alert = await within(panel).findByText(/A fee on this plan is still planned\. Mark it paid or remove it first/)
    expect(alert.closest('[role=alert]')).toHaveTextContent('Undo failed')
    expect(alert.closest('[role=alert]')).toHaveTextContent('The plan is still in place')
    expect(screen.getByTestId('plan-summary')).toBeInTheDocument()
  })

  // Planned in October for November: the undo takes the row, and its plan, out of the month it is made from.
  const carried = () =>
    summary([], {
      carried_in: [item('a', { month: '2026-10', due_date: '2026-10-05', deferral: plan({ version: 3, planned_date: '2026-11-20', planned_month: '2026-11', original_due_date: '2026-10-05' }), payment: payment({ status: 'overdue', timing: 'overdue', outstanding_amount: eur('10.00') }) })],
    })
  const undoPressed = async () => {
    const panel = await manage()
    await userEvent.click(within(panel).getByRole('button', { name: 'Undo plan' }))
    await userEvent.click(within(panel).getByRole('group', { name: 'Undo this plan' }).querySelector('button')!)
    return panel
  }

  it.each([
    ['its answer was lost', () => { throw new TypeError('connection lost') }, 'The plan was undone, perhaps by your earlier try.'],
    ['somebody else undid it first', () => json(409, { code: 'version_conflict', message: 'changed', request_id: 'r' }), 'The plan was already undone.'],
  ] as const)('says from the month a plan was carried into that it is undone, when %s', async (_, answer, words) => {
    month = carried()
    routes['undo'] = () => {
      month = summary([])
      routes['plan'] = () => json(200, plan({ version: 4, state: 'undone' }))
      return answer()
    }
    await undoPressed()
    const sheet = await screen.findByRole('dialog', { name: 'Plan a later date' })
    expect(within(sheet).getByRole('alert')).toHaveTextContent('Plan undone' + words + ' Rent a is planned in October 2026 again, on its original due date 2026-10-05.')
    expect(within(sheet).getByRole('form', { name: 'Plan a later payment date' })).toBeInTheDocument()
    expect(sheet).not.toHaveTextContent('still in place')
    expect(sheet).not.toHaveTextContent('A plan is not a payment')
  })

  it('does not say the plan is still in place after it changed elsewhere', async () => {
    withPlan(plan({ version: 3 }))
    routes['undo'] = () => json(409, { code: 'version_conflict', message: 'changed', request_id: 'r' })
    const panel = await undoPressed()
    const alert = (await within(panel).findByText(/This plan has changed since this page was read/)).closest('[role=alert]')!
    expect(alert).toHaveTextContent('Undo failed')
    expect(alert).not.toHaveTextContent('still in place')
  })

  it.each([
    ['was stored', true],
    ['was not stored', false],
  ])('after an undo that got no answer and %s, says what became of the plan', async (_, stored) => {
    withPlan(plan({ version: 3 }))
    routes['undo'] = () => {
      if (stored) month = summary([item('a', { due_date: '2026-11-05', payment: payment({ status: 'overdue', timing: 'overdue', outstanding_amount: eur('10.00') }) })])
      throw new TypeError('connection lost')
    }
    const panel = await manage()
    await userEvent.click(within(panel).getByRole('button', { name: 'Undo plan' }))
    await userEvent.click(within(panel).getByRole('group', { name: 'Undo this plan' }).querySelector('button')!)
    if (!stored) return expect(await within(panel).findByText('The plan may be undone: check before you try again.')).toBeInTheDocument()
    const sheet = await screen.findByRole('dialog', { name: 'Plan a later date' })
    expect(within(sheet).getByRole('alert')).toHaveTextContent('Plan undoneThe plan was undone, perhaps by your earlier try. Rent a is planned in November 2026 again, on its original due date 2026-11-05. Nothing was marked paid.')
    expect(within(sheet).getByRole('form', { name: 'Plan a later payment date' })).toBeInTheDocument()
    // It is about that undo: opened again, the Sheet is the plain form.
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(sheet).not.toBeInTheDocument())
    await choose('Rent a', 'Plan a later date')
    expect(within(await screen.findByRole('dialog', { name: 'Plan a later date' })).queryByRole('alert')).toBeNull()
  })

  it('uses the plan version on screen for a change and reports a version conflict in words', async () => {
    withPlan(plan({ version: 2 }))
    routes['PATCH'] = () => json(409, { code: 'version_conflict', message: 'stale', request_id: 'r', reconciliation: { current_version: 3 } })
    calls = installApi({
      ...signedIn(),
      ['GET ' + MONTH]: () => json(200, month),
      ['PATCH ' + PLANS + '/p1']: (r) => routes['PATCH']!(r),
      'GET /api/v1/payment-matches': () => json(200, { items: [], next_cursor: null }),
    })
    const panel = await manage()
    await userEvent.click(within(panel).getByRole('button', { name: 'Change plan' }))
    const form = screen.getByRole('form', { name: 'Change the plan' })
    const date = within(form).getByLabelText(/Planned date/)
    await userEvent.clear(date)
    await userEvent.type(date, '2026-12-20')
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }))
    const patch = await waitFor(() => calls.find((c) => c.method === 'PATCH')!)
    expect(patch.headers['If-Match']).toBe('"2"')
    expect(patch.body).toEqual({ plan_type: 'personal', planned_date: '2026-12-20', reason: null })
    expect(await within(form).findByRole('alert')).toHaveTextContent('This plan changed elsewhere')
  })
})

describe('The plan Sheets ask before they drop what was entered (C-S10-UI-8)', () => {
  const plain = async () => {
    await choose('Rent a', 'Plan a later date')
    return screen.findByRole('dialog', { name: 'Plan a later date' })
  }
  const manage = async () => {
    await choose('Rent a', 'Manage plan')
    return screen.findByRole('dialog', { name: 'Manage the plan' })
  }

  it('a new plan: asks with a typed date or another kind, not when untouched or after the save', async () => {
    const user = userEvent.setup()
    routes['POST ' + PLANS] = () => json(201, plan({ planned_date: '2026-12-05' }))
    open()
    await closesAtOnce(user, await plain())

    let dialog = await plain()
    const date = within(dialog).getByLabelText(/Planned date/)
    await user.type(date, '2026-12-05')
    await asksAndKeeps(user, dialog, date)
    await discards(user, dialog)

    dialog = await plain()
    await user.click(within(dialog).getAllByRole('radio').find((r) => !(r as HTMLInputElement).checked)!)
    await discards(user, dialog)

    dialog = await plain()
    await user.type(within(dialog).getByLabelText(/Planned date/), '2026-12-05')
    await user.click(within(dialog).getByRole('button', { name: 'Save plan' }))
    await closedUnasked(dialog)
  })

  it('changing a plan: the form as the plan has it closes at once, a changed reason asks', async () => {
    const user = userEvent.setup()
    withPlan(plan({ version: 3, reason: 'salary' }))
    open()
    let dialog = await manage()
    await user.click(within(dialog).getByRole('button', { name: 'Change plan' }))
    await closesAtOnce(user, dialog)

    dialog = await manage()
    await user.click(within(dialog).getByRole('button', { name: 'Change plan' }))
    const reason = within(dialog).getByLabelText(/Reason/)
    await user.type(reason, ' is late')
    await asksAndKeeps(user, dialog, reason)
    // Cancel is the person's own choice: back to the plan, and then nothing is left to lose.
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await closesAtOnce(user, dialog)
  })

  it('a fee: asks for Escape and for the Close button while typed, and not once the server saved it', async () => {
    const user = userEvent.setup()
    withPlan(plan({ version: 3 }))
    routes['addFee'] = () => json(201, plan({ version: 4 }))
    open()
    const fee = async (dialog: HTMLElement) => {
      await user.click(within(dialog).getByRole('button', { name: 'Record a fee or interest' }))
      return within(dialog).getByRole('group', { name: 'Record a fee or interest' })
    }
    let dialog = await manage()
    await fee(dialog)
    await closesAtOnce(user, dialog)

    dialog = await manage()
    await user.selectOptions(within(await fee(dialog)).getByLabelText('Kind'), 'interest')
    await discards(user, dialog)

    dialog = await manage()
    let amount = within(await fee(dialog)).getByLabelText(/Amount/)
    await user.type(amount, '5.00')
    await asksAndKeeps(user, dialog, amount)
    // The text button "Close" under the plan is not Cancel: it asks as ✕ does.
    await user.click(within(dialog).getAllByRole('button', { name: 'Close' })[1]!)
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Close without saving?' })).getByRole('button', { name: 'Close without saving' }))
    await closedUnasked(dialog)

    dialog = await manage()
    const form = await fee(dialog)
    amount = within(form).getByLabelText(/Amount/)
    await user.type(amount, '5.00')
    await user.click(within(form).getByRole('button', { name: 'Save fee' }))
    await waitFor(() => expect(within(dialog).queryByRole('group', { name: 'Record a fee or interest' })).toBeNull())
    await closesAtOnce(user, dialog)
  })

  // The fee form is a <form> for the notice about an ended session: Enter must not record money through it.
  it('a fee: Enter in a field sends nothing', async () => {
    const user = userEvent.setup()
    withPlan(plan({ version: 3 }))
    routes['addFee'] = () => json(201, plan({ version: 4 }))
    open()
    const dialog = await manage()
    await user.click(within(dialog).getByRole('button', { name: 'Record a fee or interest' }))
    await user.type(within(dialog).getByLabelText(/Amount/), '5.00{Enter}')
    await user.type(within(dialog).getByLabelText(/Note/), 'late{Enter}')
    expect(calls.filter((c) => c.method === 'POST')).toEqual([])
  })

  it('undoing a plan: a typed reason asks', async () => {
    const user = userEvent.setup()
    withPlan(plan({ version: 3 }))
    open()
    const dialog = await manage()
    await user.click(within(dialog).getByRole('button', { name: 'Undo plan' }))
    const reason = within(dialog).getByLabelText(/Reason/)
    await user.type(reason, 'paid after all')
    await asksAndKeeps(user, dialog, reason)
    await discards(user, dialog)
  })
})

describe('Closing Manage the plan while a save runs (C-S10-UI-10)', () => {
  const manage = async () => {
    await choose('Rent a', 'Manage plan')
    return screen.findByRole('dialog', { name: 'Manage the plan' })
  }
  const closesOver = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, button: string) => {
    await user.click(within(dialog).getByRole('button', { name: button }))
    const asked = await screen.findByRole('alertdialog', { name: 'Close this form?' })
    expect(asked).toHaveTextContent('was sent and may be saved')
    await user.click(within(asked).getByRole('button', { name: 'Close anyway' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }

  it.each([
    ['a new plan', 'Plan a later date', 'Plan a later date', /Planned date/, '2026-12-05', 'Save plan', 'POST ' + PLANS],
    ['a changed plan', 'Manage plan', 'Manage the plan', /Reason/, ' is late', 'Save changes', 'PATCH'],
  ])('%s that is out asks as sent, and a refusal is said after closing', async (what, menu, title, field, typed, save, route) => {
    const user = userEvent.setup()
    if (what === 'a changed plan') withPlan(plan({ version: 3, reason: 'salary' }))
    let answer: (r: Reply) => void = () => {}
    routes[route] = () => new Promise<Reply>((r) => (answer = r))
    open()
    await choose('Rent a', menu)
    const dialog = await screen.findByRole('dialog', { name: title })
    if (what === 'a changed plan') await user.click(within(dialog).getByRole('button', { name: 'Change plan' }))
    await user.type(within(dialog).getByLabelText(field), typed)
    await user.click(within(dialog).getByRole('button', { name: save }))
    await closesOver(user, dialog, 'Cancel')
    answer(json(409, { code: 'version_conflict', message: 'stale' }))
    expect(await toast(/plan.*was not saved$/i)).toBeInTheDocument()
  })

  it('a fee and an undo that are out: their Cancel asks, and the result is said', async () => {
    const user = userEvent.setup()
    withPlan(plan({ version: 3 }))
    let answer: (r: Reply) => void = () => {}
    const later = () => new Promise<Reply>((r) => (answer = r))
    routes['addFee'] = later
    routes['undo'] = later
    open()
    let dialog = await manage()
    await user.click(within(dialog).getByRole('button', { name: 'Record a fee or interest' }))
    await user.type(within(dialog).getByLabelText(/Amount/), '5.00')
    await user.click(within(dialog).getByRole('button', { name: 'Save fee' }))
    await closesOver(user, dialog, 'Cancel')
    answer(json(201, plan({ version: 4 })))
    expect(await toast(/fee.*: saved$/i)).toBeInTheDocument()

    dialog = await manage()
    await user.click(within(dialog).getByRole('button', { name: 'Undo plan' }))
    await user.click(within(dialog).getByRole('button', { name: 'Undo plan' }))
    await closesOver(user, dialog, 'Keep the plan')
    answer(json(409, { code: 'version_conflict', message: 'stale' }))
    expect(await toast('Undoing the plan was not saved')).toBeInTheDocument()
  })
})
