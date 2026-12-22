import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { fail, installApi, none, ok, renderApp, signedIn, type Req } from '@/test/fake-api'
import { commitment } from './fixtures'
import type { Commitment } from './types'

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

/** A server that refuses every write naming another version than the one it holds, with somebody else able to change it. */
async function open(start: Partial<Commitment> = {}) {
  let held: Commitment = commitment(start)
  const stale = () => fail(409, 'version_conflict', 'changed', { reconciliation: { current_version: held.version } })
  const calls = installApi({
    ...signedIn(),
    'GET /api/v1/commitments/c-rent': () => ok(held),
    'GET /api/v1/commitments': ok({ items: [], next_cursor: null }),
    'PATCH /api/v1/commitments/c-rent': (req: Req) => {
      const { version, ...body } = req.body as Record<string, unknown>
      if (version !== held.version) return stale()
      held = { ...held, ...(body as Partial<Commitment>), version: held.version + 1 }
      return ok(held)
    },
    'DELETE /api/v1/commitments/c-rent': (req: Req) => (req.headers['If-Match'] === `"${held.version}"` ? none() : stale()),
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  renderApp('/commitments/c-rent', client)
  const name = await screen.findByLabelText('Name')
  await waitFor(() => expect(name).toBeEnabled())
  const user = userEvent.setup()
  return {
    user,
    /** Somebody else's change, which the open page has not loaded. */
    change: (over: Partial<Commitment>) => (held = { ...held, ...over, version: held.version + 1 }),
    /** The background reload. */
    reload: () => act(() => client.invalidateQueries({ queryKey: ['commitments'] })),
    writes: () => calls.filter((c) => c.method === 'PATCH').map((c) => c.body),
    deletes: () => calls.filter((c) => c.method === 'DELETE').map((c) => c.headers['If-Match']),
  }
}
const field = (label: string | RegExp) => screen.getByLabelText(label)
const type = async (user: ReturnType<typeof userEvent.setup>, el: HTMLElement, text: string) => {
  await user.clear(el)
  await user.type(el, text)
}
const list = () => screen.findByRole('region', { name: 'Changed elsewhere' })
const press = (user: ReturnType<typeof userEvent.setup>, name: string | RegExp, within_: HTMLElement = document.body) => user.click(within(within_).getByRole('button', { name }))

describe('the edit form, changed elsewhere', () => {
  it('keeps what was typed through a background reload, and refuses to save over the change unseen', async () => {
    const s = await open()
    await type(s.user, field('Name'), 'Flat')
    s.change({ notes: 'theirs' })
    await s.reload()
    expect(field('Name')).toHaveValue('Flat')
    await press(s.user, 'Save changes')
    expect(await list()).toHaveTextContent('Notes. Now theirs (was empty).')
    expect(screen.getByText(/latest values have been loaded; review them and save again/)).toBeInTheDocument()
    expect(field('Name')).toHaveValue('Flat')
    expect(field('Notes (optional)')).toHaveValue('theirs')
    await press(s.user, 'Save changes')
    expect((await screen.findAllByText('Changes saved.')).length).toBeGreaterThan(0)
    expect(s.writes()).toEqual([{ name: 'Flat', version: 3 }, { name: 'Flat', version: 4 }])
    expect(screen.queryByRole('region', { name: 'Changed elsewhere' })).toBeNull()
  })

  it('follows the server while nothing is typed', async () => {
    const s = await open()
    s.change({ name: 'Theirs' })
    await s.reload()
    await waitFor(() => expect(field('Name')).toHaveValue('Theirs'))
    await type(s.user, field('Notes (optional)'), 'mine')
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()).toEqual([{ notes: 'mine', version: 4 }]))
  })

  it('takes the amount and its currency as one value, exactly as written', async () => {
    const s = await open()
    await type(s.user, field('Amount per due date'), '810.500')
    s.change({ amount: { amount: '800.00', currency: 'USD' } })
    await press(s.user, 'Save changes')
    expect(await list()).toHaveTextContent('Amount. Now 800.00 USD (was 800.00 EUR). You had: 810.500 EUR.')
    expect(field('Amount per due date')).toHaveValue('800.00')
    expect(field('Currency')).toHaveValue('USD')
    await press(s.user, 'Use mine for Amount', await list())
    expect(field('Amount per due date')).toHaveValue('810.500')
    expect(field('Currency')).toHaveValue('EUR')
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()[1]).toEqual({ amount: { amount: '810.500', currency: 'EUR' }, version: 4 }))
  })

  it('never carries a typed tolerance over into another currency', async () => {
    const s = await open()
    await type(s.user, field('Match tolerance (optional)'), '0.50')
    s.change({ amount: { amount: '900.00', currency: 'USD' } })
    await press(s.user, 'Save changes')
    expect(await list()).toHaveTextContent('Amount. Now 900.00 USD (was 800.00 EUR). You had: 800.00 EUR, match tolerance 0.50 EUR.')
    expect(field('Match tolerance (optional)')).toHaveValue('')
    await press(s.user, 'Use mine for Amount', await list())
    expect(field('Currency')).toHaveValue('EUR')
    expect(field('Match tolerance (optional)')).toHaveValue('0.50')
  })

  it('keeps a change of the schedule whole', async () => {
    const s = await open()
    await type(s.user, field('Day of the month'), '5')
    s.change({ schedule: { version: 1, frequency: 'annual', month: 3, day: 9 } })
    await press(s.user, 'Save changes')
    expect(await list()).toHaveTextContent('Schedule. Now Yearly on March 9 (was Monthly on the 2nd). You had: Monthly on the 5th.')
    expect(field('Day of the month')).toHaveValue('9')
  })
})

const stopCard = () => screen.getByRole('region', { name: 'Stop this commitment' })
async function openEnd(user: ReturnType<typeof userEvent.setup>) {
  await press(user, 'End commitment')
  return screen.findByRole('dialog', { name: 'End Rent' })
}

describe('End, changed elsewhere', () => {
  it('does not overwrite an end date set elsewhere while the dialog was open', async () => {
    const s = await open()
    const dialog = await openEnd(s.user)
    await type(s.user, within(dialog).getByLabelText('End date'), '2099-01-31')
    s.change({ end_date: '2099-06-30' })
    await s.reload()
    await press(s.user, 'End commitment', dialog)
    expect(await list()).toHaveTextContent('End date. Now 2099-06-30 (was empty). You had: 2099-01-31.')
    expect(s.writes()).toEqual([{ end_date: '2099-01-31', version: 3 }])
    expect(within(dialog).getByLabelText('End date')).toHaveValue('2099-06-30')
    await press(s.user, 'Use mine for End date', dialog)
    await press(s.user, 'End commitment', dialog)
    expect(await screen.findByText(/now ends on/)).toBeInTheDocument()
    expect(s.writes()[1]).toEqual({ end_date: '2099-01-31', version: 4 })
  })

  it('lets an untouched date follow the change, and leaves a removed one to the person', async () => {
    const s = await open({ end_date: '2099-03-31' })
    const dialog = await openEnd(s.user)
    s.change({ end_date: null })
    await press(s.user, 'End commitment', dialog)
    expect(await list()).toHaveTextContent('End date. Now empty (was 2099-03-31).')
    expect(within(dialog).getByLabelText('End date')).toHaveValue('')
    await press(s.user, 'End commitment', dialog)
    expect(within(dialog).getByText('Enter the date as YYYY-MM-DD.')).toBeInTheDocument()
    expect(s.writes()).toHaveLength(1)
  })
})

describe('Undo of End, changed elsewhere', () => {
  async function ended() {
    const s = await open()
    const dialog = await openEnd(s.user)
    await type(s.user, within(dialog).getByLabelText('End date'), '2099-01-31')
    await press(s.user, 'End commitment', dialog)
    await screen.findByText(/now ends on/)
    return s
  }

  it('does not put the earlier end date back over one set elsewhere', async () => {
    const s = await ended()
    s.change({ end_date: '2099-06-30' })
    await s.reload()
    await press(s.user, /Undo/, stopCard())
    expect(await list()).toHaveTextContent('End date. Now 2099-06-30 (was 2099-01-31). You had: empty.')
    expect(s.writes()[1]).toEqual({ end_date: null, version: 4 })
    expect(within(stopCard()).getByRole('button', { name: /Undo/ })).toBeDisabled()
    await press(s.user, 'Use mine for End date', stopCard())
    await press(s.user, /Undo/, stopCard())
    expect(await screen.findByText(/End date restored/)).toBeInTheDocument()
    expect(s.writes()[2]).toEqual({ end_date: null, version: 5 })
  })

  it('lists another change and undoes when asked again', async () => {
    const s = await ended()
    s.change({ notes: 'theirs' })
    await press(s.user, /Undo/, stopCard())
    expect(await list()).toHaveTextContent('Notes. Now theirs (was empty).')
    await press(s.user, /Undo/, stopCard())
    expect(await screen.findByText(/End date restored/)).toBeInTheDocument()
    expect(s.writes()[2]).toEqual({ end_date: null, version: 5 })
  })
})

describe('Delete, changed elsewhere', () => {
  it('does not delete what the person has not seen', async () => {
    const s = await open()
    await press(s.user, 'Delete commitment')
    const dialog = await screen.findByRole('alertdialog')
    s.change({ amount: { amount: '950.00', currency: 'EUR' } })
    await s.reload()
    await press(s.user, 'Delete commitment', dialog)
    expect(await within(dialog).findByRole('region', { name: 'Changed elsewhere' })).toHaveTextContent('Amount. Now 950.00 EUR (was 800.00 EUR).')
    expect(s.deletes()).toEqual(['"3"'])
    await press(s.user, 'Delete commitment', dialog)
    await waitFor(() => expect(s.deletes()).toEqual(['"3"', '"4"']))
  })
})
