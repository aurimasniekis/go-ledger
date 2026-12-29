import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { clickWhenClickable } from '@/test/click-when-clickable'
import { ALL_GRANTS, fail, installApi, none, ok, renderApp, signedIn, type Handler, type Req } from '@/test/fake-api'
import { def } from '@/features/organisation/fixtures'
import { ACC1, account, mine, shown, tx } from './fixtures'
import type { BankTransaction, Presentation } from './types'

// Changing a transaction where it stands (ADR-0121): from its row by mouse and keyboard, in the panel, with Undo, and
// what the panel says about where a value came from. The server below keeps what it is sent, as Ledger does.

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
  Element.prototype.scrollIntoView ??= () => {}
})
afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const LIVING = def('category', 'C00', 'Living', { color: 'blue' })
const FOOD = def('category', 'C01', 'Groceries', { color: 'green', parent_id: LIVING.id })
const FUEL = def('category', 'C02', 'Fuel', { color: 'orange' })
const TRIP = def('label', 'L01', 'coast trip', { color: 'teal' })
const WORK = def('label', 'L02', 'work', { color: 'blue' })
const model = { origin: 'model' as const, source: '', inherited: false }
const shownCategory = (c: typeof FOOD, over = {}) => ({ ...model, id: c.id, name: c.name, parent_name: null, color: c.color, icon: null, ...over })
const page = (items: unknown[]) => ok({ items, next_cursor: null })

let calls: Req[]
let store: BankTransaction[]
const change = (id: string, over: Partial<Presentation>) => {
  store = store.map((t) => (t.id === id ? { ...t, presentation: { ...t.presentation, ...over } } : t))
}
const at = (id: string) => store.find((t) => t.id === id)!
/** Answers as the server does and keeps the change. */
// An automatic value that a person's choice replaced is kept and comes back, as on the server.
let replacedCategory: Presentation['category']
let removedLabels: Presentation['labels']
const organisation = ok({ object_type: 'transaction', object_id: 't1', category: null, labels: [], removed_labels: [], buckets: [] })
function start(path: string, items: BankTransaction[], extra: Record<string, Handler> = {}, grants?: string[]) {
  store = items
  replacedCategory = null
  removedLabels = []
  const byId = Object.fromEntries(items.map((t) => ['GET /api/v1/transactions/' + t.id, () => ok(at(t.id))]))
  calls = installApi({
    ...signedIn(undefined, grants),
    'GET /api/v1/bank-accounts': page([account(ACC1)]),
    'GET /api/v1/transactions': () => page(store),
    'GET /api/v1/categories': page([LIVING, FOOD, FUEL]),
    'GET /api/v1/labels': page([TRIP, WORK]),
    ...byId,
    'PUT /api/v1/organisation/transaction/t1/category': (r) => {
      const id = (r.body as { category_id: string | null }).category_id
      const c = [LIVING, FOOD, FUEL].find((x) => x.id === id)
      const was = at('t1').presentation.category
      if (was && was.origin !== 'user') replacedCategory = was
      change('t1', { category: c ? shownCategory(c, mine) : null })
      return organisation
    },
    'DELETE /api/v1/organisation/transaction/t1/category': () => {
      const was = at('t1').presentation.category
      change('t1', { category: !was || was.origin === 'user' ? replacedCategory : null })
      return organisation
    },
    ['PUT /api/v1/organisation/transaction/t1/labels/' + TRIP.id]: (r) => {
      const back = r.query.get('restore') === 'true' && removedLabels.find((l) => l.id === TRIP.id)
      change('t1', { labels: [back || { ...mine, id: TRIP.id, name: TRIP.name, color: 'teal', icon: null }] })
      return organisation
    },
    ['DELETE /api/v1/organisation/transaction/t1/labels/' + TRIP.id]: () => {
      removedLabels = at('t1').presentation.labels.filter((l) => l.origin !== 'user')
      change('t1', { labels: [] })
      return organisation
    },
    'PUT /api/v1/transactions/t1/details/title': (r) => {
      change('t1', { title: { ...mine, value: (r.body as { value: string }).value } })
      return ok({ transaction_id: 't1', presentation: at('t1').presentation })
    },
    'DELETE /api/v1/transactions/t1/details/title': () => {
      change('t1', { title: { origin: 'fallback', source: '', inherited: false, value: 'Landlord' } })
      return ok({ transaction_id: 't1', presentation: at('t1').presentation })
    },
    ...extra,
  })
  return renderApp(path, makeQueryClient())
}
const table = () => screen.findByRole('table', { name: /Bank transactions/ })
const writes = () => calls.filter((c) => c.method !== 'GET')
const row = (id: string) => document.querySelector<HTMLElement>('tr[data-transaction-id="' + id + '"]')!
const undo = async (title: string) => {
  const notice = (await screen.findByText(title)).closest<HTMLElement>('[data-toast]')!
  await clickWhenClickable('Undo', async () => within(notice).getByRole('button', { name: 'Undo' }))
}
/** A choice in the editor (the filters above the list have options of the same names). */
const choice = async (by: { name: string | RegExp }) => within(await screen.findByRole('dialog')).findByRole('option', by)
const chosen = (name: string) => within(screen.getByRole('dialog')).getByRole('option', { name })
const T1 = (over: Partial<Presentation> = {}) => tx('t1', { presentation: shown({ title: { ...model, value: 'Fuel at Voltra' }, ...over }) })

describe('from the row', () => {
  it('changes the category with the keyboard alone, shows it at once and gives the focus back; Undo takes it off again', async () => {
    const user = userEvent.setup()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    start('/transactions', [T1(), tx('t2')], {
      'PUT /api/v1/organisation/transaction/t1/category': async () => {
        await held
        change('t1', { category: shownCategory(FOOD, mine) })
        return organisation
      },
    })
    await table()
    row('t1').focus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Change the title and merchant of Fuel at Voltra' })).toHaveFocus()
    await user.tab()
    const opener = screen.getByRole('button', { name: 'Choose a category of Fuel at Voltra' })
    expect(opener).toHaveFocus()
    await user.keyboard('{Enter}')
    const box = await screen.findByRole('combobox', { name: 'Find or create a category' })
    expect(box).toHaveFocus()
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(2))
    await user.keyboard('groc{Enter}')
    // Shown before the server has answered.
    expect(within(row('t1')).getByRole('button', { name: /^Change category: Groceries/ })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(within(row('t1')).getByRole('button', { name: /^Change category: Groceries/ })).toHaveFocus()
    release()
    await undo('Fuel at Voltra is now Groceries')
    await waitFor(() => expect(within(row('t1')).getByRole('button', { name: /^Choose a category/ })).toBeInTheDocument())
    expect(writes().map((c) => c.method)).toEqual(['PUT', 'DELETE'])
    // The row was not chosen by any of it.
    expect(row('t1')).toHaveAttribute('aria-selected', 'false')
  })

  it('puts a category that was the person\'s own back with Undo', async () => {
    const user = userEvent.setup()
    start('/transactions', [T1({ category: shownCategory(FUEL, mine) })])
    await table()
    await user.click(within(row('t1')).getByRole('button', { name: /^Change category: Fuel/ }))
    await user.click(await choice({ name: /Groceries/ }))
    await undo('Fuel at Voltra is now Groceries')
    await waitFor(() => expect(writes()).toHaveLength(2))
    expect(writes()[1]).toMatchObject({ method: 'PUT', body: { category_id: FUEL.id } })
  })

  it('puts the old value back and says so when the server refuses', async () => {
    const user = userEvent.setup()
    start('/transactions', [T1({ category: shownCategory(FUEL) })], { 'PUT /api/v1/organisation/transaction/t1/category': fail(409, 'definition_archived', 'Groceries is archived') })
    await table()
    await user.click(within(row('t1')).getByRole('button', { name: /^Change category: Fuel/ }))
    await user.click(await choice({ name: /Groceries/ }))
    expect(await screen.findByText(/^Category not saved: /)).toBeInTheDocument()
    await waitFor(() => expect(within(row('t1')).getByRole('button', { name: /^Change category: Fuel/ })).toBeInTheDocument())
  })

  it('adds and takes off labels with the list open, and creates one that is not there', async () => {
    const user = userEvent.setup()
    const NEW = def('label', 'L09', 'camping')
    start('/transactions', [T1()], {
      'POST /api/v1/labels': ok(NEW, 201),
      ['PUT /api/v1/organisation/transaction/t1/labels/' + NEW.id]: () => (change('t1', { labels: [{ ...mine, id: NEW.id, name: NEW.name, color: 'slate', icon: null }] }), organisation),
    })
    await table()
    await user.click(within(row('t1')).getByRole('button', { name: /^Add a label/ }))
    await user.click(await choice({ name: 'coast trip' }))
    expect(within(row('t1')).getByText('coast trip')).toBeInTheDocument()
    await waitFor(() => expect(chosen('coast trip')).toHaveAttribute('aria-selected', 'true'))
    await user.click(chosen('coast trip'))
    await waitFor(() => expect(writes().map((c) => c.method)).toEqual(['PUT', 'DELETE']))
    await user.type(screen.getByRole('combobox', { name: 'Find or create a label' }), 'camping{Enter}')
    await waitFor(() => expect(writes().map((c) => c.method)).toEqual(['PUT', 'DELETE', 'POST', 'PUT']))
    expect(writes()[2]!.body).toMatchObject({ name: 'camping' })
    await waitFor(() => expect(within(row('t1')).getByText('camping')).toBeInTheDocument())
  })

  it('changes the title and sends only what changed', async () => {
    const user = userEvent.setup()
    start('/transactions', [T1({ branch: { ...model, value: 'Riverside' } })])
    await table()
    await user.click(within(row('t1')).getByRole('button', { name: /^Change the title and merchant/ }))
    const title = await screen.findByRole('textbox', { name: 'Title' })
    expect(title).toHaveFocus()
    await user.clear(title)
    await user.type(title, '  Petrol   for the trip {Enter}')
    expect(await within(row('t1')).findByRole('link', { name: 'Petrol for the trip' })).toBeInTheDocument()
    expect(writes().map((c) => [c.path, c.body])).toEqual([['/api/v1/transactions/t1/details/title', { value: 'Petrol for the trip' }]])
  })

  it('refuses an Undo of a value that was changed again since', async () => {
    const user = userEvent.setup()
    start('/transactions', [T1()])
    await table()
    await user.click(within(row('t1')).getByRole('button', { name: /^Choose a category/ }))
    await user.click(await choice({ name: /Groceries/ }))
    const said = await screen.findByText('Fuel at Voltra is now Groceries')
    change('t1', { category: shownCategory(FUEL, mine) })
    await undo('Fuel at Voltra is now Groceries')
    await waitFor(() => expect(said.closest('[data-toast]')).toHaveTextContent('It was changed again since, so nothing was undone.'))
    expect(writes()).toHaveLength(1)
  })

  it('offers no change to a role that can only read', async () => {
    start('/transactions', [T1({ category: shownCategory(FUEL) })], {}, ALL_GRANTS.filter((g) => !g.endsWith(':write')))
    await table()
    expect(within(row('t1')).getByText('Fuel')).toBeInTheDocument()
    expect(within(row('t1')).queryAllByRole('button')).toHaveLength(0)
  })
})

describe('in the panel', () => {
  it('says who gave each value, and Undo takes an automatic one back', async () => {
    const user = userEvent.setup()
    start('/transactions/t1', [T1({ title: { ...mine, value: 'Fuel at Voltra' }, category: shownCategory(FUEL), kind: { origin: 'rule', source: 'rule:r-1', inherited: false, value: 'purchase' } })], {
      'GET /api/v1/sorting-rules': ok({ items: [{ id: 'r-1', match: { words: 'voltra' }, set: {}, enabled: true, merchant_name: null }], next_cursor: null }),
    })
    const how = await screen.findByTestId('how-sorted')
    expect(how).toHaveTextContent('Sorted by the assistant')
    // The rule is named by what it matches, never by its identifier.
    await waitFor(() => expect(how).toHaveTextContent('Set by your rule “voltra”'))
    expect(how).not.toHaveTextContent('rule:r-1')
    expect(how).toHaveTextContent('Yours: title. Nothing changes that by itself.')
    expect(within(how).queryByRole('button', { name: /^Undo ?the title$/ })).toBeNull()
    await user.click(within(how).getByRole('button', { name: /^Undo ?the category$/ }))
    await waitFor(() => expect(writes()).toMatchObject([{ method: 'DELETE', path: '/api/v1/organisation/transaction/t1/category' }]))
    expect(await screen.findByText('Fuel is taken off')).toBeInTheDocument()
  })

  it('names the payment of a fee, and the payment its fee', async () => {
    const pay = tx('t1', { presentation: shown({ title: { ...model, value: 'Domain renewal' }, fees: ['t2'] }) })
    const fee = tx('t2', { presentation: shown({ title: { ...model, value: 'Card fee' }, fee_of: { ...model, id: 't1' } }) })
    const user = userEvent.setup()
    start('/transactions/t1', [pay, fee])
    const its = await within(await screen.findByTestId('transaction-panel')).findByRole('link', { name: /Card fee/ })
    expect(screen.getByText('Its fee')).toBeInTheDocument()
    await user.click(its)
    await waitFor(() => expect(screen.getByTestId('transaction-panel')).toHaveAttribute('data-transaction-id', 't2'))
    const panel = screen.getByTestId('transaction-panel')
    expect(within(panel).getByText('Fee of')).toBeInTheDocument()
    expect(await within(panel).findByRole('link', { name: /Domain renewal/ })).toHaveAttribute('href', '/transactions/t1')
  })

  it('keeps the bank text apart and untouched under a title of its own', async () => {
    start('/transactions/t1', [T1()])
    const panel = await screen.findByTestId('transaction-panel')
    expect(within(panel).getByRole('heading', { level: 2, name: 'Fuel at Voltra' })).toBeInTheDocument()
    expect(within(panel).getByTestId('bank-text')).toHaveTextContent('Landlord LtdRENT NOVEMBER')
  })

  it('takes a label off with its button and Undo puts it back', async () => {
    const user = userEvent.setup()
    start('/transactions/t1', [T1({ labels: [{ ...mine, id: TRIP.id, name: TRIP.name, color: 'teal', icon: null }] })], { 'POST /unused': none() })
    const panel = await screen.findByTestId('transaction-panel')
    await user.click(await within(panel).findByRole('button', { name: /Remove.*coast trip/ }))
    await undo('Label coast trip removed')
    await waitFor(() => expect(writes().map((c) => c.method)).toEqual(['DELETE', 'PUT']))
    expect(await within(panel).findByText('coast trip')).toBeInTheDocument()
  })

  it('asks the server to restore a label that Undo puts back, so an automatic one stays automatic', async () => {
    const user = userEvent.setup()
    start('/transactions/t1', [T1({ labels: [{ ...model, id: TRIP.id, name: TRIP.name, color: 'teal', icon: null }] })])
    const panel = await screen.findByTestId('transaction-panel')
    await user.click(await within(panel).findByRole('button', { name: /Remove.*coast trip/ }))
    await undo('Label coast trip removed')
    await waitFor(() => expect(writes().map((c) => [c.method, c.query.get('restore')])).toEqual([['DELETE', null], ['PUT', 'true']]))
    await waitFor(() => expect(at('t1').presentation.labels).toMatchObject([{ origin: 'model' }]))
  })
})
