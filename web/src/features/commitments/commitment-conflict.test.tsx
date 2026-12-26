import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { fail, installApi, none, ok, renderApp, signedIn, type Req } from '@/test/fake-api'
import { sentOf, toDraft } from './conflict'
import { commitment } from './fixtures'
import { toValues } from './form-model'
import type { Commitment } from './types'

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

/** A server that refuses every write naming another version than the one it holds, with somebody else able to change it. */
async function open(start: Partial<Commitment> = {}) {
  let held: Commitment = commitment(start)
  const stale = () => fail(409, 'version_conflict', 'changed', { reconciliation: { current_version: held.version } })
  /** An older version that reads answer with for a while. */
  let lag: number | undefined
  /** The next write's answer is lost: 'stored' after it was saved, 'dropped' before it arrived. */
  let losing: 'stored' | 'dropped' | undefined
  /** Holds the answer to the next PATCH back until released. */
  let gate: Promise<void> | undefined
  const calls = installApi({
    ...signedIn(),
    'GET /api/v1/commitments/c-rent': () => ok(lag === undefined ? held : { ...held, version: lag, notes: null }),
    'GET /api/v1/commitments': ok({ items: [], next_cursor: null }),
    'PATCH /api/v1/commitments/c-rent': async (req: Req) => {
      await gate
      const { version, ...body } = req.body as Record<string, unknown>
      const how = losing
      losing = undefined
      // A refusal's answer can be lost too.
      if (version !== held.version) {
        if (how) throw new TypeError('Failed to fetch')
        return stale()
      }
      if (how === 'dropped') throw new TypeError('Failed to fetch')
      held = { ...held, ...(body as Partial<Commitment>), version: held.version + 1 }
      if (how) throw new TypeError('Failed to fetch')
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
    lose: (how: 'stored' | 'dropped') => (losing = how),
    answerWith: (version: number | undefined) => (lag = version),
    hold: () => {
      let release!: () => void
      gate = new Promise((r) => (release = r))
      return () => act(async () => release())
    },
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
    expect(await list()).toHaveTextContent('Amount. Now 900.00 USD, no match tolerance (was 800.00 EUR, no match tolerance). You had: 800.00 EUR, match tolerance 0.50 EUR.')
    expect(field('Match tolerance (optional)')).toHaveValue('')
    await press(s.user, 'Use mine for Amount', await list())
    expect(field('Currency')).toHaveValue('EUR')
    expect(field('Match tolerance (optional)')).toHaveValue('0.50')
  })

  // The match tolerance is in the commitment's currency: it is never saved under another one as a bare number.
  it('saves the tolerance of the person’s own currency with their amount, not the other one’s number', async () => {
    const s = await open({ match_tolerance: { amount: '1.00', currency: 'EUR' } })
    await type(s.user, field('Amount per due date'), '810.00')
    s.change({ amount: { amount: '9000.00', currency: 'SEK' }, match_tolerance: { amount: '10.00', currency: 'SEK' } })
    await press(s.user, 'Save changes')
    expect(await list()).toHaveTextContent('Amount. Now 9000.00 SEK, match tolerance 10.00 SEK (was 800.00 EUR, match tolerance 1.00 EUR). You had: 810.00 EUR, match tolerance 1.00 EUR.')
    await press(s.user, 'Use mine for Amount', await list())
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()[1]).toEqual({ amount: { amount: '810.00', currency: 'EUR' }, match_tolerance: { amount: '1.00', currency: 'EUR' }, version: 4 }))
  })

  it('takes a typed tolerance away again with the newer amount in another currency', async () => {
    const s = await open()
    await type(s.user, field('Match tolerance (optional)'), '0.50')
    s.change({ amount: { amount: '9000.00', currency: 'SEK' } })
    await press(s.user, 'Save changes')
    await press(s.user, 'Use mine for Amount', await list())
    await press(s.user, 'Use the newer value for Amount', await list())
    expect(field('Currency')).toHaveValue('SEK')
    expect(field('Match tolerance (optional)')).toHaveValue('')
    await type(s.user, field('Name'), 'Flat')
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()[1]).toEqual({ name: 'Flat', version: 4 }))
  })

  it('does not put a tolerance set elsewhere under the person’s currency', async () => {
    const s = await open({ match_tolerance: { amount: '0.50', currency: 'EUR' } })
    await type(s.user, field('Amount per due date'), '900.00')
    await type(s.user, field('Currency'), 'SEK')
    s.change({ match_tolerance: { amount: '5.00', currency: 'EUR' } })
    await press(s.user, 'Save changes')
    expect(await list()).toHaveTextContent('Amount. Now 800.00 EUR, match tolerance 5.00 EUR (was 800.00 EUR, match tolerance 0.50 EUR). You had: 900.00 SEK, no match tolerance.')
    await press(s.user, 'Save changes')
    expect(s.writes()).toHaveLength(1)
    await press(s.user, 'Use mine for Amount', await list())
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()[1]).toEqual({ amount: { amount: '900.00', currency: 'SEK' }, match_tolerance: null, version: 4 }))
  })

  // An earlier conflict's values stay beside the form through the next one.
  it('keeps a value that still waits through a second conflict', async () => {
    const s = await open()
    await type(s.user, field('Amount per due date'), '810.500')
    s.change({ amount: { amount: '900.00', currency: 'EUR' } })
    await press(s.user, 'Save changes')
    await list()
    await type(s.user, field('Name'), 'Flat')
    s.change({ notes: 'theirs' })
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('Notes. Now theirs'))
    expect(await list()).toHaveTextContent('You had: 810.500 EUR')
    await press(s.user, 'Use mine for Amount', await list())
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()[2]).toEqual({ name: 'Flat', amount: { amount: '810.500', currency: 'EUR' }, version: 5 }))
  })

  it('keeps the currency of a waiting tolerance through a currency change', async () => {
    const s = await open()
    await type(s.user, field('Match tolerance (optional)'), '0.50')
    s.change({ match_tolerance: { amount: '5.00', currency: 'EUR' } })
    await press(s.user, 'Save changes')
    expect(await list()).toHaveTextContent('Match tolerance. Now 5.00 EUR (was none). You had: 0.50 EUR.')
    s.change({ amount: { amount: '9000.00', currency: 'SEK' }, match_tolerance: { amount: '50.00', currency: 'SEK' } })
    await type(s.user, field('Name'), 'Flat')
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('You had: 800.00 EUR, match tolerance 0.50 EUR.'))
    await press(s.user, 'Use mine for Amount', await list())
    expect(field('Currency')).toHaveValue('EUR')
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()[2]).toEqual({ name: 'Flat', amount: { amount: '800.00', currency: 'EUR' }, match_tolerance: { amount: '0.50', currency: 'EUR' }, version: 5 }))
  })

  it('gives a waiting amount its tolerance back when the currency changes later', async () => {
    const s = await open({ match_tolerance: { amount: '1.00', currency: 'EUR' } })
    await type(s.user, field('Amount per due date'), '810.00')
    s.change({ amount: { amount: '900.00', currency: 'EUR' } })
    await press(s.user, 'Save changes')
    await list()
    s.change({ amount: { amount: '9000.00', currency: 'SEK' }, match_tolerance: { amount: '10.00', currency: 'SEK' } })
    await type(s.user, field('Name'), 'Flat')
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('You had: 810.00 EUR, match tolerance 1.00 EUR.'))
    await press(s.user, 'Use mine for Amount', await list())
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()[2]).toEqual({ name: 'Flat', amount: { amount: '810.00', currency: 'EUR' }, match_tolerance: { amount: '1.00', currency: 'EUR' }, version: 5 }))
  })

  it('says a tolerance with its currency, and takes it back with that currency', async () => {
    const s = await open()
    await type(s.user, field('Match tolerance (optional)'), '0.50')
    s.change({ match_tolerance: { amount: '5.00', currency: 'EUR' } })
    await press(s.user, 'Save changes')
    await list()
    await type(s.user, field('Currency'), 'SEK')
    await press(s.user, 'Use mine for Match tolerance', await list())
    expect(field('Currency')).toHaveValue('EUR')
    expect(field('Match tolerance (optional)')).toHaveValue('0.50')
  })

  it('does not follow the server while a value is still offered', async () => {
    const s = await open()
    await type(s.user, field('Name'), 'Flat')
    s.change({ name: 'Theirs' })
    await press(s.user, 'Save changes')
    expect(await list()).toHaveTextContent('You had: Flat.')
    s.change({ notes: 'later' })
    await s.reload()
    expect(field('Notes (optional)')).toHaveValue('')
    expect(await list()).toHaveTextContent('You had: Flat.')
  })

  it('takes over only a reload that is as new as the version the refusal names', async () => {
    const s = await open()
    await type(s.user, field('Name'), 'Flat')
    s.change({ notes: 'first' })
    s.change({ notes: 'second' })
    s.answerWith(4)
    await press(s.user, 'Save changes')
    expect(await screen.findByText(/have not loaded yet/)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Changed elsewhere' })).toBeNull()
    s.answerWith(undefined)
    await s.reload()
    expect(await list()).toHaveTextContent('Notes. Now second')
  })

  it('keeps what was typed while a save ran, also when a reload arrives during it', async () => {
    const s = await open()
    await type(s.user, field('Name'), 'Flat')
    const answer = s.hold()
    await press(s.user, 'Save changes')
    await type(s.user, field('Name'), 'Flat two')
    await answer()
    expect((await screen.findAllByText('Changes saved.')).length).toBeGreaterThan(0)
    expect(field('Name')).toHaveValue('Flat two')
  })

  it('does not follow the server while a save runs', async () => {
    const s = await open()
    await type(s.user, field('Name'), 'Flat')
    s.hold() // never answered: the save is still out when the test ends
    await press(s.user, 'Save changes')
    // Back to what was loaded: nothing is dirty, but the save is still out.
    await type(s.user, field('Name'), 'Rent')
    s.change({ notes: 'theirs', kind: 'server' })
    await s.reload()
    // The reload has arrived once the page's summary shows it.
    await waitFor(() => expect(screen.getByTestId('commitment-summary')).toHaveTextContent('Server'))
    expect(field('Notes (optional)')).toHaveValue('')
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

const removedNote = () => screen.queryByTestId('tolerance-removed')
const oneEuro = { match_tolerance: { amount: '1.00', currency: 'EUR' } }

describe('the edit form, currency changed by hand', () => {
  it('empties a tolerance entered for the old currency, says so, and sends none', async () => {
    const s = await open(oneEuro)
    await type(s.user, field('Currency'), 'SEK')
    expect(field('Match tolerance (optional)')).toHaveValue('')
    const said = 'Match tolerance 1.00 EUR was removed because the currency changed. Enter one in SEK if you need it.'
    expect(removedNote()).toHaveTextContent(said)
    expect(field('Match tolerance (optional)')).toHaveAccessibleDescription(expect.stringContaining(said))
    // Announced, too, for someone whose focus is on the currency.
    await waitFor(() => expect(screen.getAllByText(said).length).toBeGreaterThan(1))
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()).toEqual([{ amount: { amount: '800.00', currency: 'SEK' }, match_tolerance: null, version: 3 }]))
    await waitFor(() => expect(removedNote()).toBeNull())
  })

  it('leaves it alone while the code is half typed, and gives it back with the old currency', async () => {
    const s = await open(oneEuro)
    await type(s.user, field('Currency'), 'SE')
    expect(field('Match tolerance (optional)')).toHaveValue('1.00')
    expect(removedNote()).toBeNull()
    await s.user.type(field('Currency'), 'K')
    expect(field('Match tolerance (optional)')).toHaveValue('')
    await type(s.user, field('Currency'), 'USD')
    expect(removedNote()).toHaveTextContent('1.00 EUR was removed because the currency changed. Enter one in USD')
    await type(s.user, field('Currency'), 'EUR')
    expect(field('Match tolerance (optional)')).toHaveValue('1.00')
    expect(removedNote()).toBeNull()
  })

  it('keeps a tolerance typed after the change, also when it is the old number', async () => {
    const s = await open(oneEuro)
    await type(s.user, field('Currency'), 'SEK')
    await type(s.user, field('Match tolerance (optional)'), '1.00')
    expect(removedNote()).toBeNull()
    await s.user.type(field('Currency'), '{backspace}K')
    expect(field('Match tolerance (optional)')).toHaveValue('1.00')
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()).toEqual([{ amount: { amount: '800.00', currency: 'SEK' }, match_tolerance: { amount: '1.00', currency: 'SEK' }, version: 3 }]))
  })

  it('empties a tolerance typed before the change', async () => {
    const s = await open()
    await type(s.user, field('Match tolerance (optional)'), '0.50')
    await type(s.user, field('Currency'), 'SEK')
    expect(field('Match tolerance (optional)')).toHaveValue('')
    expect(removedNote()).toHaveTextContent('Match tolerance 0.50 EUR was removed')
  })

  it('does not save the newer number under a currency retyped after a conflict', async () => {
    const s = await open(oneEuro)
    await type(s.user, field('Amount per due date'), '810.00')
    s.change({ amount: { amount: '9000.00', currency: 'SEK' }, match_tolerance: { amount: '10.00', currency: 'SEK' } })
    await press(s.user, 'Save changes')
    await list()
    await type(s.user, field('Amount per due date'), '810.00')
    await type(s.user, field('Currency'), 'EUR')
    expect(removedNote()).toHaveTextContent('Match tolerance 10.00 SEK was removed because the currency changed. Enter one in EUR')
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()[1]).toEqual({ amount: { amount: '810.00', currency: 'EUR' }, match_tolerance: null, version: 4 }))
  })

  it('keeps saying it through a conflict that leaves the person’s currency, and drops it when the newer one takes the field', async () => {
    const s = await open(oneEuro)
    await type(s.user, field('Amount per due date'), '9000.00')
    await type(s.user, field('Currency'), 'SEK')
    s.change({ notes: 'theirs' })
    await press(s.user, 'Save changes')
    await list()
    expect(removedNote()).toHaveTextContent('Match tolerance 1.00 EUR was removed')
    s.change({ match_tolerance: { amount: '5.00', currency: 'EUR' } })
    await press(s.user, 'Save changes')
    await waitFor(() => expect(field('Currency')).toHaveValue('EUR'))
    expect(field('Match tolerance (optional)')).toHaveValue('5.00')
    expect(removedNote()).toBeNull()
    // The newer number is in the newer currency: a change by hand removes it too.
    await type(s.user, field('Currency'), 'SEK')
    expect(removedNote()).toHaveTextContent('Match tolerance 5.00 EUR was removed')
    await press(s.user, 'Use mine for Amount', await list())
    expect(removedNote()).toBeNull()
  })

  it('says the whole value when a waiting tolerance becomes part of the amount', async () => {
    const s = await open()
    await type(s.user, field('Match tolerance (optional)'), '0.50')
    s.change({ match_tolerance: { amount: '5.00', currency: 'EUR' } })
    await press(s.user, 'Save changes')
    await list()
    await type(s.user, field('Amount per due date'), '9000.00')
    await type(s.user, field('Currency'), 'SEK')
    await type(s.user, field('Match tolerance (optional)'), '6.00')
    s.change({ notes: 'theirs' })
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('Notes. Now theirs'))
    expect(await list()).toHaveTextContent('Amount. Now 800.00 EUR, match tolerance 5.00 EUR. You had: 800.00 EUR, match tolerance 0.50 EUR.')
  })
  const eur1 = { amount: '1.00', currency: 'EUR' }
  const sek = { amount: { amount: '9000.00', currency: 'SEK' }, match_tolerance: { amount: '10.00', currency: 'SEK' } }
  /** Saves and, before the answer arrives, leaves the currency field at `code`. */
  async function saveAndType(s: Awaited<ReturnType<typeof open>>, code: string, more?: () => Promise<void>) {
    const release = s.hold()
    await press(s.user, 'Save changes')
    await s.user.clear(field('Currency'))
    if (code) await s.user.type(field('Currency'), code)
    await more?.()
    await release()
    await list()
  }

  it('does not take a half-typed code for the newer currency’s tolerance', async () => {
    const s = await open()
    await type(s.user, field('Match tolerance (optional)'), '2.00')
    s.change(sek)
    await saveAndType(s, 'SE')
    expect(await list()).toHaveTextContent('You had: 800.00 EUR, match tolerance 2.00 EUR.')
    await press(s.user, 'Use mine for Amount', await list())
    expect(field('Currency')).toHaveValue('EUR')
    await type(s.user, field('Currency'), 'SEK')
    expect(field('Match tolerance (optional)')).toHaveValue('')
    expect(screen.getByTestId('tolerance-removed')).toHaveTextContent('Match tolerance 2.00 EUR was removed')
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()[1]).toEqual({ amount: { amount: '800.00', currency: 'SEK' }, match_tolerance: null, version: 4 }))
  })

  it('keeps an untouched tolerance when only something else changed behind a half-typed code', async () => {
    const s = await open({ match_tolerance: eur1 })
    await type(s.user, field('Name'), 'Flat')
    s.change({ notes: 'theirs' })
    await saveAndType(s, 'SE')
    expect(field('Currency')).toHaveValue('EUR')
    expect(field('Match tolerance (optional)')).toHaveValue('1.00')
  })

  it('counts a tolerance typed into a cleared currency field for the last whole code', async () => {
    const s = await open()
    await type(s.user, field('Currency'), 'SEK')
    s.change({ notes: 'theirs' })
    await saveAndType(s, '', () => type(s.user, field('Match tolerance (optional)'), '3.00'))
    expect(field('Currency')).toHaveValue('SEK')
    expect(field('Match tolerance (optional)')).toHaveValue('3.00')
  })

  /** A new amount and currency, then a tolerance for it that is the same number as the old one. */
  async function sameNumber(over: Partial<Commitment>) {
    const s = await open({ match_tolerance: eur1 })
    await type(s.user, field('Amount per due date'), '9100.00')
    await type(s.user, field('Currency'), 'SEK')
    await type(s.user, field('Match tolerance (optional)'), '1.00')
    s.change(over)
    await press(s.user, 'Save changes')
    await list()
    return s
  }
  const sameNumberSaved = { amount: { amount: '9100.00', currency: 'SEK' }, match_tolerance: { amount: '1.00', currency: 'SEK' }, version: 4 }

  it('offers back the typed tolerance, not the newer number, when it equals the old one', async () => {
    const s = await sameNumber(sek)
    expect(await list()).toHaveTextContent('You had: 9100.00 SEK, match tolerance 1.00 SEK.')
    await press(s.user, 'Use mine for Amount', await list())
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()[1]).toEqual(sameNumberSaved))
  })

  it('keeps the typed tolerance equal to the old one when the amount was not changed elsewhere', async () => {
    const s = await sameNumber({ notes: 'theirs' })
    expect(field('Match tolerance (optional)')).toHaveValue('1.00')
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()[1]).toEqual(sameNumberSaved))
  })

  it('says that the currency went back to the last whole code, also when the list does not name it', async () => {
    const s = await open()
    await type(s.user, field('Amount per due date'), '9100.00')
    s.change({ notes: 'theirs' })
    await saveAndType(s, 'SE', () => type(s.user, field('Match tolerance (optional)'), '10.00'))
    expect(field('Currency')).toHaveValue('EUR')
    expect(await list()).not.toHaveTextContent('Amount')
    expect(screen.getByText(/review them and save again\. The currency went back to EUR: “SE” was not a currency code of three capital letters\./)).toBeInTheDocument()
    // The next save settles it.
    await press(s.user, 'Save changes')
    await waitFor(() => expect(screen.queryByText(/was not a currency code of three capital letters/)).toBeNull())
  })

  it('says so for an emptied field, and names the newer currency when that one takes it', async () => {
    const s = await open()
    await type(s.user, field('Name'), 'Flat')
    s.change({ notes: 'theirs' })
    await saveAndType(s, '')
    expect(screen.getByText(/The currency went back to EUR: the field was left empty\./)).toBeInTheDocument()
    s.change(sek)
    await saveAndType(s, 'US')
    expect(field('Currency')).toHaveValue('SEK')
    expect(screen.getByText(/The currency became SEK: “US” was not a currency code of three capital letters\./)).toBeInTheDocument()
    expect(screen.queryByText(/went back to/)).toBeNull()
  })

  it('asks for three capital letters when the code was typed in small ones', async () => {
    const s = await open()
    await type(s.user, field('Name'), 'Flat')
    s.change({ notes: 'theirs' })
    await saveAndType(s, 'sek')
    expect(screen.getByText(/The currency went back to EUR: “sek” was not a currency code of three capital letters\./)).toBeInTheDocument()
  })

  it('does not say it again after a later refusal that put no currency back', async () => {
    const s = await open()
    await type(s.user, field('Name'), 'Flat')
    s.change({ notes: 'theirs' })
    await saveAndType(s, 'SE')
    s.change({ notes: 'theirs again' })
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('Now theirs again'))
    expect(screen.queryByText(/The currency went back to/)).toBeNull()
  })

  it('says nothing about the currency when the field held a whole code', async () => {
    const s = await open()
    await type(s.user, field('Currency'), 'SEK')
    s.change({ notes: 'theirs' })
    await press(s.user, 'Save changes')
    await list()
    expect(screen.queryByText(/The currency (went back|became)/)).toBeNull()
  })

  it('keeps a tolerance typed beside a half-typed code when a new whole code follows', async () => {
    const s = await open(oneEuro)
    await type(s.user, field('Currency'), 'SE')
    await type(s.user, field('Match tolerance (optional)'), '5.00')
    await s.user.type(field('Currency'), 'K')
    expect(field('Match tolerance (optional)')).toHaveValue('5.00')
    expect(removedNote()).toBeNull()
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()).toEqual([{ amount: { amount: '800.00', currency: 'SEK' }, match_tolerance: { amount: '5.00', currency: 'SEK' }, version: 3 }]))
  })

  /** A typed tolerance of 0.50 EUR waiting beside the newer 5.00 EUR. */
  async function waitingTolerance() {
    const s = await open()
    await type(s.user, field('Match tolerance (optional)'), '0.50')
    s.change({ match_tolerance: { amount: '5.00', currency: 'EUR' } })
    await press(s.user, 'Save changes')
    await list()
    return s
  }

  it('keeps a waiting tolerance with a new amount when the currency then changes elsewhere', async () => {
    const s = await waitingTolerance()
    await type(s.user, field('Amount per due date'), '810.00')
    s.change({ amount: { amount: '9000.00', currency: 'SEK' }, match_tolerance: { amount: '50.00', currency: 'SEK' } })
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('You had: 810.00 EUR, match tolerance 0.50 EUR.'))
    // It stays through one more refusal, with another amount typed meanwhile.
    await type(s.user, field('Amount per due date'), '820.00')
    await type(s.user, field('Currency'), 'EUR')
    s.change({ amount: { amount: '9500.00', currency: 'SEK' } })
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('Now 9500.00 SEK'))
    expect(await list()).toHaveTextContent('You had: 820.00 EUR, match tolerance 0.50 EUR.')
    await press(s.user, 'Use mine for Amount', await list())
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes().at(-1)).toEqual({ amount: { amount: '820.00', currency: 'EUR' }, match_tolerance: { amount: '0.50', currency: 'EUR' }, version: 6 }))
  })

  it('takes a tolerance typed after the waiting one instead of it', async () => {
    const s = await waitingTolerance()
    await type(s.user, field('Amount per due date'), '810.00')
    await type(s.user, field('Match tolerance (optional)'), '0.70')
    s.change({ amount: { amount: '9000.00', currency: 'SEK' }, match_tolerance: null })
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('You had: 810.00 EUR, match tolerance 0.70 EUR.'))
    expect(await list()).not.toHaveTextContent('0.50')
    // And that one stays in turn.
    await type(s.user, field('Amount per due date'), '820.00')
    await type(s.user, field('Currency'), 'EUR')
    s.change({ amount: { amount: '9500.00', currency: 'SEK' } })
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('You had: 820.00 EUR, match tolerance 0.70 EUR.'))
  })

  const keepButton = (name: string) => screen.queryByRole('button', { name: 'Keep the newer value for ' + name })

  it('keeps the newer value: the waiting one is dropped, the field focused, and the form follows the server again', async () => {
    const s = await waitingTolerance()
    await press(s.user, 'Keep the newer value for Match tolerance', await list())
    expect(field('Match tolerance (optional)')).toHaveFocus()
    expect(field('Match tolerance (optional)')).toHaveValue('5.00')
    expect(await list()).toHaveTextContent('Match tolerance. Now 5.00 EUR (was none).')
    expect(await list()).not.toHaveTextContent('You had')
    expect(screen.queryByRole('button', { name: /for Match tolerance/ })).toBeNull()
    s.change({ name: 'Theirs' })
    await s.reload()
    await waitFor(() => expect(field('Name')).toHaveValue('Theirs'))
    expect(screen.queryByRole('region', { name: 'Changed elsewhere' })).toBeNull()
  })

  it('does not bring a given-up value back with a later refusal', async () => {
    const s = await waitingTolerance()
    await press(s.user, 'Keep the newer value for Match tolerance', await list())
    await type(s.user, field('Amount per due date'), '810.00')
    s.change({ amount: { amount: '9000.00', currency: 'SEK' }, match_tolerance: null })
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('You had: 810.00 EUR'))
    expect(await list()).not.toHaveTextContent('0.50')
  })

  it('gives up an amount with its currency and tolerance together', async () => {
    const s = await open(oneEuro)
    await type(s.user, field('Amount per due date'), '810.00')
    s.change(sek)
    await press(s.user, 'Save changes')
    await press(s.user, 'Use mine for Amount', await list())
    // Using theirs: there is nothing newer to keep until the form holds the newer value again.
    expect(keepButton('Amount')).toBeNull()
    await press(s.user, 'Use the newer value for Amount', await list())
    await press(s.user, 'Keep the newer value for Amount', await list())
    expect(field('Amount per due date')).toHaveFocus()
    expect(field('Amount per due date')).toHaveValue('9000.00')
    expect(field('Currency')).toHaveValue('SEK')
    expect(field('Match tolerance (optional)')).toHaveValue('10.00')
    expect(await list()).not.toHaveTextContent('You had')
  })

  /** An amount of 810.00 and a tolerance of 0.50 EUR, both waiting beside the newer 805.00 and 5.00 EUR. */
  async function bothWaiting() {
    const s = await open()
    await type(s.user, field('Amount per due date'), '810.00')
    await type(s.user, field('Match tolerance (optional)'), '0.50')
    s.change({ amount: { amount: '805.00', currency: 'EUR' }, match_tolerance: { amount: '5.00', currency: 'EUR' } })
    await press(s.user, 'Save changes')
    await list()
    return s
  }

  it('keeps a given-up amount out of the tolerance that still waits', async () => {
    const s = await bothWaiting()
    await press(s.user, 'Keep the newer value for Amount', await list())
    await type(s.user, field('Name'), 'Flat')
    s.change(sek)
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('You had: 805.00 EUR, match tolerance 0.50 EUR.'))
    expect(await list()).not.toHaveTextContent('810.00')
    await press(s.user, 'Use mine for Amount', await list())
    await press(s.user, 'Save changes')
    await waitFor(() =>
      expect(s.writes().at(-1)).toMatchObject({ amount: { amount: '805.00', currency: 'EUR' }, match_tolerance: { amount: '0.50', currency: 'EUR' } }),
    )
  })

  it('keeps a given-up tolerance out of the amount that still waits', async () => {
    const s = await waitingTolerance()
    await type(s.user, field('Amount per due date'), '810.00')
    s.change({ amount: { amount: '805.00', currency: 'EUR' } })
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('Now 805.00'))
    await press(s.user, 'Keep the newer value for Match tolerance', await list())
    await type(s.user, field('Amount per due date'), '820.00')
    s.change(sek)
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('You had: 820.00 EUR, match tolerance 5.00 EUR.'))
    expect(await list()).not.toHaveTextContent('0.50')
    await press(s.user, 'Use mine for Amount', await list())
    await press(s.user, 'Save changes')
    await waitFor(() =>
      expect(s.writes().at(-1)).toMatchObject({ amount: { amount: '820.00', currency: 'EUR' }, match_tolerance: { amount: '5.00', currency: 'EUR' } }),
    )
  })

  it('does not put a given-up amount back with "Use mine" for the tolerance', async () => {
    const s = await bothWaiting()
    await press(s.user, 'Keep the newer value for Amount', await list())
    await type(s.user, field('Currency'), 'SEK')
    await press(s.user, 'Use mine for Match tolerance', await list())
    expect(field('Amount per due date')).toHaveValue('805.00')
    expect(field('Currency')).toHaveValue('EUR')
    expect(field('Match tolerance (optional)')).toHaveValue('0.50')
  })

  it('does not offer a tolerance cleared on purpose in the same currency again', async () => {
    const s = await waitingTolerance()
    await s.user.clear(field('Match tolerance (optional)'))
    await type(s.user, field('Amount per due date'), '810.00')
    s.change(sek)
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('You had: 810.00 EUR, no match tolerance.'))
    expect(await list()).not.toHaveTextContent('0.50')
  })

  it('remembers a typed tolerance that became one value with the amount', async () => {
    const s = await waitingTolerance()
    await type(s.user, field('Name'), 'Flat')
    s.change(sek)
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('You had: 800.00 EUR, match tolerance 0.50 EUR.'))
    await type(s.user, field('Currency'), 'EUR')
    await type(s.user, field('Amount per due date'), '810.00')
    s.change({ amount: { amount: '9500.00', currency: 'SEK' } })
    await press(s.user, 'Save changes')
    await waitFor(async () => expect(await list()).toHaveTextContent('Now 9500.00 SEK'))
    expect(await list()).toHaveTextContent('You had: 810.00 EUR, match tolerance 0.50 EUR.')
  })

  it('does not bring back a given-up tolerance by typing its currency again', async () => {
    const s = await open()
    await type(s.user, field('Match tolerance (optional)'), '0.50')
    s.change({ amount: { amount: '9000.00', currency: 'SEK' }, match_tolerance: null })
    await press(s.user, 'Save changes')
    await press(s.user, 'Use mine for Amount', await list())
    await type(s.user, field('Currency'), 'SEK')
    expect(removedNote()).toHaveTextContent('0.50 EUR')
    await type(s.user, field('Amount per due date'), '9000.00')
    await press(s.user, 'Keep the newer value for Amount', await list())
    expect(removedNote()).toBeNull()
    await type(s.user, field('Currency'), 'EUR')
    expect(field('Match tolerance (optional)')).toHaveValue('')
  })

  it('leaves the page on the field when a value is given up', async () => {
    const scroll = vi.fn()
    const had = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scroll
    try {
      const s = await waitingTolerance()
      expect(scroll).toHaveBeenCalledTimes(1)
      await press(s.user, 'Keep the newer value for Match tolerance', await list())
      expect(scroll).toHaveBeenCalledTimes(1)
    } finally {
      Element.prototype.scrollIntoView = had
    }
  })

  it('offers no "Keep the newer value" for an amount while its tolerance holds a third value', async () => {
    const s = await open(oneEuro)
    await type(s.user, field('Amount per due date'), '810.00')
    s.change(sek)
    await press(s.user, 'Save changes')
    await list()
    expect(keepButton('Amount')).not.toBeNull()
    await type(s.user, field('Match tolerance (optional)'), '9.00')
    expect(keepButton('Amount')).toBeNull()
    await type(s.user, field('Match tolerance (optional)'), '10.00')
    expect(keepButton('Amount')).not.toBeNull()
  })

  it('offers no "Keep the newer value" while the field holds a third value', async () => {
    const s = await waitingTolerance()
    await type(s.user, field('Match tolerance (optional)'), '9.00')
    expect(keepButton('Match tolerance')).toBeNull()
    expect(await list()).toHaveTextContent('You had: 0.50 EUR.')
    await type(s.user, field('Match tolerance (optional)'), '5.00')
    expect(keepButton('Match tolerance')).not.toBeNull()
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

describe('End, changed elsewhere twice', () => {
  it('keeps the typed date beside the form', async () => {
    const s = await open()
    const dialog = await openEnd(s.user)
    await type(s.user, within(dialog).getByLabelText('End date'), '2099-01-31')
    s.change({ end_date: '2099-06-30' })
    await press(s.user, 'End commitment', dialog)
    await list()
    s.change({ notes: 'theirs' })
    await press(s.user, 'End commitment', dialog)
    await waitFor(async () => expect(await list()).toHaveTextContent('Notes. Now theirs'))
    expect(await list()).toHaveTextContent('You had: 2099-01-31.')
    await press(s.user, 'Use mine for End date', dialog)
    await press(s.user, 'End commitment', dialog)
    await waitFor(() => expect(s.writes()[2]).toEqual({ end_date: '2099-01-31', version: 5 }))
  })

  it('offers today’s date back when it was submitted as prefilled', async () => {
    const s = await open()
    const dialog = await openEnd(s.user)
    const today = (within(dialog).getByLabelText('End date') as HTMLInputElement).value
    s.change({ end_date: '2099-06-30' })
    await press(s.user, 'End commitment', dialog)
    expect(await list()).toHaveTextContent('You had: ' + today + '.')
  })

  it('asks for the confirmation again after a conflict', async () => {
    const s = await open()
    const dialog = await openEnd(s.user)
    await type(s.user, within(dialog).getByLabelText('End date'), '2026-01-31')
    const tick = () => within(dialog).getByRole('checkbox', { name: /I understand/ })
    await s.user.click(tick())
    s.change({ notes: 'theirs' })
    await press(s.user, 'End commitment', dialog)
    await list()
    await press(s.user, 'End commitment', dialog)
    expect(within(dialog).getByText('Confirm this before ending the commitment.')).toBeInTheDocument()
    expect(tick()).not.toBeChecked()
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

  it('still offers the choice after a second change', async () => {
    const s = await ended()
    s.change({ end_date: '2099-06-30' })
    await press(s.user, /Undo/, stopCard())
    await list()
    s.change({ notes: 'theirs' })
    await press(s.user, 'Use mine for End date', stopCard())
    await press(s.user, 'Use the newer value for End date', stopCard())
    await s.reload()
    await press(s.user, 'Use mine for End date', stopCard())
    await press(s.user, /Undo/, stopCard())
    await waitFor(async () => expect(await list()).toHaveTextContent('Notes. Now theirs'))
    expect(await list()).toHaveTextContent('Saving replaces that with yours: empty.')
    // The end date did not move again, so the choice stands.
    expect(within(stopCard()).getByRole('button', { name: /Undo/ })).toBeEnabled()
    await press(s.user, /Undo/, stopCard())
    expect(await screen.findByText(/End date restored/)).toBeInTheDocument()
  })

  it('asks again when the end date moved again after the choice', async () => {
    const s = await ended()
    s.change({ end_date: '2099-06-30' })
    await press(s.user, /Undo/, stopCard())
    await press(s.user, 'Use mine for End date', await screen.findByRole('region', { name: 'Stop this commitment' }))
    s.change({ end_date: '2099-09-30' })
    await press(s.user, /Undo/, stopCard())
    await waitFor(async () => expect(await list()).toHaveTextContent('Now 2099-09-30'))
    expect(within(stopCard()).getByRole('button', { name: /Undo/ })).toBeDisabled()
    expect(await list()).toHaveTextContent('You had: empty.')
  })

  it('says why after a change that was changed back', async () => {
    const s = await ended()
    s.change({ notes: 'theirs' })
    s.change({ notes: null })
    await press(s.user, /Undo/, stopCard())
    expect(await within(stopCard()).findByText(/reads as you last saw it/)).toBeInTheDocument()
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
    expect(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete commitment' })).toHaveClass('text-status-error')
    await press(s.user, 'Delete commitment', dialog)
    await waitFor(() => expect(s.deletes()).toEqual(['"3"', '"4"']))
  })
})

describe('a write after one whose answer was lost', () => {
  const noted = () => waitFor(() => expect(document.querySelector('[data-stored-note]')).not.toBeNull()).then(() => document.querySelector('[data-stored-note]')!)
  const lostEdit = async (how: 'stored' | 'dropped') => {
    const s = await open()
    await type(s.user, field('Amount per due date'), '810.5')
    s.lose(how)
    await press(s.user, 'Save changes')
    expect(await screen.findByText(/It may be saved: check before you try again/)).toBeInTheDocument()
    return s
  }

  it('says that the edit was stored, amounts by value', async () => {
    const s = await lostEdit('stored')
    s.change({ amount: { amount: '810.50', currency: 'EUR' } })
    await press(s.user, 'Save changes')
    expect(await noted()).toHaveTextContent('Your earlier save was stored. There is nothing left to save.')
    expect(field('Amount per due date')).toHaveValue('810.50')
    expect(screen.getByRole('main')).not.toHaveTextContent(/changed elsewhere|Not saved|Not confirmed/i)
    expect(s.writes()).toHaveLength(2)
  })

  it('keeps what was typed since and lists only what somebody else changed', async () => {
    const s = await lostEdit('stored')
    await type(s.user, field('Name'), 'Flat')
    s.change({ notes: 'theirs' })
    await press(s.user, 'Save changes')
    expect(await noted()).toHaveTextContent('Your earlier save was stored. Something else was changed elsewhere: see below. What you changed after it is not saved yet: save again.')
    expect(within(await list()).getAllByRole('listitem')).toHaveLength(1)
    expect(await list()).toHaveTextContent('Notes. Now theirs (was empty).')
    expect(field('Name')).toHaveValue('Flat')
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()[2]).toEqual({ name: 'Flat', version: 5 }))
  })

  it.each([
    ['stored', 5],
    ['dropped', 3],
  ] as const)('sends a name put back to what it was after a lost answer (the save was %s)', async (how, version) => {
    const s = await open()
    const was = (field('Name') as HTMLInputElement).value
    await type(s.user, field('Name'), 'Flat')
    s.lose(how)
    await press(s.user, 'Save changes')
    await screen.findByText(/It may be saved/)
    await type(s.user, field('Name'), was)
    await press(s.user, 'Save changes')
    await waitFor(() => expect(s.writes()).toHaveLength(2))
    expect(screen.queryByText(/nothing to save/)).toBeNull()
    if (how === 'stored') {
      expect(await noted()).toHaveTextContent('What you changed after it is not saved yet: save again.')
      await press(s.user, 'Save changes')
    }
    expect((await screen.findAllByText('Changes saved.')).length).toBeGreaterThan(0)
    expect(s.writes().at(-1)).toEqual({ name: was, version: version - (how === 'stored' ? 1 : 0) })
  })

  it.each([
    ['two', ['Flat']],
    ['three', ['Flat', 'House']],
  ])('can still save after %s lost answers in a row, the name put back to what it was', async (_how, names) => {
    const s = await open()
    const was = (field('Name') as HTMLInputElement).value
    for (const [i, name] of [...names, was].entries()) {
      await type(s.user, field('Name'), name)
      s.lose('stored')
      await press(s.user, 'Save changes')
      await waitFor(() => expect(s.writes()).toHaveLength(i + 1))
      await screen.findByText(/It may be saved/)
    }
    await press(s.user, 'Save changes')
    expect(await noted()).toHaveTextContent('Your earlier save was stored.')
    expect(screen.queryByText(/nothing to save/)).toBeNull()
  })

  it('records as sent a member put back to what it was', () => {
    const held = commitment()
    const opened = toDraft(toValues(held))
    expect(sentOf(held, toValues(held), [{ ...opened, name: 'Flat' }])).toHaveProperty('name', held.name)
    expect(sentOf(held, toValues(held))).not.toHaveProperty('name')
  })

  it('does not take a lost tolerance for stored when the commitment holds another', async () => {
    const s = await open(oneEuro)
    await type(s.user, field('Match tolerance (optional)'), '2.00')
    s.lose('dropped')
    await press(s.user, 'Save changes')
    await screen.findByText(/It may be saved/)
    s.change({ notes: 'theirs' })
    await press(s.user, 'Save changes')
    expect(await list()).toHaveTextContent('Notes. Now theirs (was empty).')
    expect(document.querySelector('[data-stored-note]')).toBeNull()
  })

  it('compares the tolerance sent along with a new currency, though its number is the same', async () => {
    const s = await open(oneEuro)
    await type(s.user, field('Currency'), 'SEK')
    await type(s.user, field('Match tolerance (optional)'), '1.00')
    s.lose('dropped')
    await press(s.user, 'Save changes')
    await screen.findByText(/It may be saved/)
    s.change({ amount: { amount: '800.00', currency: 'SEK' }, match_tolerance: { amount: '5.00', currency: 'SEK' } })
    await press(s.user, 'Save changes')
    expect(await list()).toBeInTheDocument()
    expect(document.querySelector('[data-stored-note]')).toBeNull()
  })

  it('refuses and lists another amount or currency', async () => {
    const s = await lostEdit('dropped')
    s.change({ amount: { amount: '810.50', currency: 'USD' } })
    await press(s.user, 'Save changes')
    expect(await list()).toHaveTextContent('Amount. Now 810.50 USD (was 800.00 EUR). You had: 810.5 EUR.')
    expect(document.querySelector('[data-stored-note]')).toBeNull()
  })

  it('drops the date the terms applied from with the save it went along with', async () => {
    const s = await open()
    await type(s.user, field('Amount per due date'), '810.50')
    await type(s.user, field(/Apply changed terms from/), '2099-01-01')
    s.lose('stored')
    await press(s.user, 'Save changes')
    await screen.findByText(/It may be saved/)
    await press(s.user, 'Save changes')
    expect(await noted()).toHaveTextContent('There is nothing left to save.')
    expect(field(/Apply changed terms from/)).toHaveValue('')
  })

  const end = async (s: Awaited<ReturnType<typeof open>>, on: string) => {
    const dialog = await screen.findByRole('dialog', { name: /^End / })
    await type(s.user, within(dialog).getByLabelText('End date'), on)
    await press(s.user, 'End commitment', dialog)
    return dialog
  }
  const lostEnd = async () => {
    const s = await open()
    await press(s.user, 'End commitment')
    s.lose('stored')
    const dialog = await end(s, '2099-01-31')
    await within(dialog).findByText(/It may be saved/)
    return { ...s, dialog }
  }

  it('finishes an End that was stored', async () => {
    const s = await lostEnd()
    await press(s.user, 'End commitment', s.dialog)
    expect(await screen.findByText(/now ends on/)).toBeInTheDocument()
    expect(screen.queryByText(/changed elsewhere/)).toBeNull()
    // Its Undo too.
    s.lose('stored')
    await press(s.user, /^Undo/)
    await screen.findByText('Undo not confirmed')
    await press(s.user, /^Undo/)
    expect(await screen.findByText('End date restored.')).toBeInTheDocument()
    expect(screen.queryByText(/changed elsewhere/)).toBeNull()
  })

  it('says that an End was stored when another date is sent after it, and lists what else changed', async () => {
    const s = await lostEnd()
    s.change({ notes: 'theirs' })
    await end(s, '2099-02-28')
    expect(await noted()).toHaveTextContent('Your earlier save was stored. Something else was changed elsewhere: see below. What you changed after it is not saved yet: save again.')
    expect(within(await list()).getAllByRole('listitem')).toHaveLength(1)
    expect(within(s.dialog).getByLabelText('End date')).toHaveValue('2099-02-28')
    await press(s.user, 'End commitment', s.dialog)
    await waitFor(() => expect(s.writes().at(-1)).toEqual({ end_date: '2099-02-28', version: 5 }))
  })
})
