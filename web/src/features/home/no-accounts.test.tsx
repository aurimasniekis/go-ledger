import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { installApi, ok, renderApp, signedIn } from '@/test/fake-api'
import { makeQueryClient } from '@/lib/query'
import { outlookKey } from '@/features/outlook/api'
import type { Outlook, OutlookAccount } from '@/features/outlook/types'
import { account, purposeSettings } from '@/features/bank-data/fixtures'
import { homeOutlook } from './fixtures'
import { emptyTotal, leftOutNote, NOT_IN_OWED } from './home-model'

// ADR-0112 point 5 (C-UI-BANK-5): a total also names the accounts it misses because their connected bank reported none of
// its accounts.

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
})
afterEach(() => vi.unstubAllGlobals())

type State = OutlookAccount['freshness']['state']

/** These accounts are no longer reported: out of every total, their balances kept, as the server answers. */
function gone(o: Outlook, ids: string[], state?: State): Outlook {
  o.accounts = o.accounts.map((a) =>
    ids.includes(a.id) ? { ...a, counted: false, not_counted_reason: 'no_longer_reported' as const, freshness: state ? { ...a.freshness, state } : a.freshness } : a,
  )
  return o
}
/** (a): North Bank (only "Pounds") reports nothing, so there is no GBP balance left. */
const oneEmpty = (state?: State) => {
  const o = gone(homeOutlook(), ['a3'], state)
  o.currencies = o.currencies.filter((c) => c.currency !== 'GBP')
  return o
}
/** (b): the only bank reports nothing. */
const onlyEmpty = () => {
  const o = homeOutlook()
  o.accounts = o.accounts.filter((a) => a.connection_id === 'conn-1')
  o.currencies = []
  return gone(o, o.accounts.map((a) => a.id))
}

const SENTENCE = 'Not in Balance, bank reported no accounts: Pounds (North Bank).'
const EXAMPLE = 'Everyday account and Bills account (Example Bank).'
const day = (p: string) => p === 'day_to_day'

/** Only the connected bank's savings, emergency fund and card accounts, with no balance in any currency. */
const savingsAndCards = () => {
  const o = homeOutlook()
  o.accounts = o.accounts.filter((a) => a.connection_id === 'conn-1' && a.purpose !== 'day_to_day')
  o.currencies = []
  return o
}
/** That bank reports none of its accounts. */
const emptySavingsAndCards = () => {
  const o = savingsAndCards()
  return gone(o, o.accounts.map((a) => a.id))
}
/** The bank was empty, then disconnected: the server keeps "no longer reported" and says disconnected only in the freshness. */
const emptyThenDisconnected = () => {
  const o = homeOutlook()
  o.accounts = o.accounts
    .filter((a) => a.connection_id === 'conn-1')
    .map((a) => ({ ...a, counted: false, not_counted_reason: 'no_longer_reported' as const, freshness: { ...a.freshness, state: 'disconnected' as const, stale: true } }))
  o.currencies = []
  return o
}
const NONE_COUNTED = 'None of your accounts with a balance counts here.'

const routes = (outlook: () => Outlook) => ({
  ...signedIn(),
  'GET /api/v1/outlook': () => ok(outlook()),
  'GET /api/v1/bank-account-purposes': ok({ items: purposeSettings() }),
  'GET /api/v1/bank-connections': ok({ items: [], next_cursor: null }),
})

describe('the note for a bank that reported no accounts', () => {
  it('names the accounts with a balance and a purpose of the total', () => {
    expect(leftOutNote(oneEmpty(), 'Not in Balance', day)).toBe(SENTENCE)
    // No balance ever, or no account of the total's purposes: no line.
    const bare = oneEmpty()
    bare.accounts = bare.accounts.map((a) => (a.id === 'a3' ? { ...a, balances: [] } : a))
    expect(leftOutNote(bare, 'Not in Balance', day)).toBeNull()
    expect(leftOutNote(oneEmpty(), NOT_IN_OWED, (p) => p === 'credit_card')).toBeNull()
  })

  it('is only said about the whole outlook', () => {
    const o = oneEmpty()
    o.slice = { bucket: { id: 'b1', name: 'Home', archived: false }, commitment_count: 0, account_count: 1, note: '' }
    expect(leftOutNote(o, 'Not in Balance', day)).toBeNull()
  })

  it('is not said about a disconnected bank, empty first and then disconnected', () => {
    expect(leftOutNote(oneEmpty('disconnected'), 'Not in Balance', day)).toBeNull()
  })

  it('stays when the next refresh fails or the access ends', () => {
    for (const state of ['failed', 'reconnect_required'] as const) expect(leftOutNote(oneEmpty(state), 'Not in Balance', day)).toBe(SENTENCE)
  })

  it('is not said while the bank still reports an account', () => {
    expect(leftOutNote(gone(homeOutlook(), ['a2']), 'Not in Balance', day)).toBeNull()
  })

  it('has its own sentence for savings and owed accounts, the bank named once', () => {
    const o = onlyEmpty()
    expect(leftOutNote(o, 'Not in Balance', day)).toBe(`Not in Balance, bank reported no accounts: ${EXAMPLE}`)
    expect(leftOutNote(o, 'Not in the savings totals', (p) => p === 'savings')).toBe('Not in the savings totals, bank reported no accounts: Rainy-day savings and Holiday savings (Example Bank).')
    expect(leftOutNote(o, NOT_IN_OWED, (p) => p === 'credit_card')).toBe('You may owe more than shown. Not in the owed total, bank reported no accounts: Example card (Example Bank).')
  })

  it('follows the disconnected sentence, the warning about owed amounts said once', () => {
    const o = gone(homeOutlook(), ['a3'])
    o.accounts.push({ ...o.accounts.find((a) => a.id === 'a7')!, id: 'a8', connection_id: 'conn-3', institution: 'Old Bank', name: 'Old card', not_counted_reason: 'disconnected', freshness: { ...o.accounts[0]!.freshness, state: 'disconnected' } })
    o.accounts.push({ ...o.accounts.find((a) => a.id === 'a3')!, id: 'a9', connection_id: 'conn-4', institution: 'South Bank', name: 'South card', purpose: 'credit_card' })
    expect(leftOutNote(o, NOT_IN_OWED, (p) => p === 'credit_card')).toBe(
      'You may owe more than shown. Not in the owed total, bank disconnected: Old card (Old Bank). Not in the owed total, bank reported no accounts: South card (South Bank).',
    )
  })
})

describe('Home with a bank that reported no accounts', () => {
  it('names them under Balance, which stays fresh', async () => {
    installApi(routes(() => oneEmpty()))
    renderApp('/', makeQueryClient())
    const note = await screen.findByTestId('balance-disconnected')
    expect(note.textContent).toBe(SENTENCE)
    expect(screen.getByTestId('balance-meta')).toHaveTextContent('Fresh')
  })

  it('says why nothing is counted when the only bank is empty', async () => {
    installApi(routes(onlyEmpty))
    renderApp('/', makeQueryClient())
    const empty = (await within(await screen.findByRole('region', { name: 'Balance' })).findByText('No balance counted')).closest('section')!
    expect(empty).toHaveTextContent(`Not in Balance, bank reported no accounts: ${EXAMPLE}`)
    expect(document.body).not.toHaveTextContent('has no balance it can use for any account yet')
    expect(screen.getByTestId('savings-disconnected')).toHaveTextContent('Not in the savings totals, bank reported no accounts: Rainy-day savings, Holiday savings and Emergency fund (Example Bank).')
    expect(screen.queryByTestId('savings-empty')).toBeNull()
    expect(screen.getByTestId('owed-disconnected')).toHaveTextContent('You may owe more than shown. Not in the owed total, bank reported no accounts: Example card (Example Bank).')
  })

  it('says no balance is counted when only its savings or card accounts report one and it is empty', async () => {
    installApi(routes(emptySavingsAndCards))
    renderApp('/', makeQueryClient())
    const empty = (await within(await screen.findByRole('region', { name: 'Balance' })).findByText('No balance counted')).closest('section')!
    expect(empty).toHaveTextContent(NONE_COUNTED)
    expect(document.body).not.toHaveTextContent('has no balance it can use for any account yet')
    expect(screen.getByTestId('savings-disconnected')).toHaveTextContent('Not in the savings totals, bank reported no accounts:')
  })

  it('says no balance is counted when a healthy bank has only savings and card accounts', async () => {
    installApi(routes(savingsAndCards))
    renderApp('/', makeQueryClient())
    const empty = (await within(await screen.findByRole('region', { name: 'Balance' })).findByText('No balance counted')).closest('section')!
    expect(empty).toHaveTextContent(NONE_COUNTED)
    expect(document.body).not.toHaveTextContent('has no balance it can use for any account yet')
    expect(document.body).not.toHaveTextContent('reported no accounts')
  })

  it('says no balance is counted when the bank was empty first and then disconnected', async () => {
    installApi(routes(emptyThenDisconnected))
    renderApp('/', makeQueryClient())
    const empty = (await within(await screen.findByRole('region', { name: 'Balance' })).findByText('No balance counted')).closest('section')!
    expect(empty).toHaveTextContent(NONE_COUNTED)
    expect(document.body).not.toHaveTextContent('reported no accounts')
    expect(document.body).not.toHaveTextContent('bank disconnected')
    expect(document.body).not.toHaveTextContent('has no balance it can use for any account yet')
  })

  it('drops the line when the outlook counts the accounts again', async () => {
    let outlook = oneEmpty()
    installApi(routes(() => outlook))
    const client = makeQueryClient()
    renderApp('/', client)
    await screen.findByTestId('balance-disconnected')
    outlook = homeOutlook()
    await client.invalidateQueries({ queryKey: outlookKey(undefined, undefined) })
    await waitFor(() => expect(screen.queryByTestId('balance-disconnected')).toBeNull())
    expect(screen.getByTestId('balance-GBP')).toBeInTheDocument()
  })

  it('names them on the Outlook page and on the Accounts tiles', async () => {
    installApi({ ...routes(() => oneEmpty()), 'GET /api/v1/bank-accounts': ok({ items: [account('a1')], next_cursor: null }) })
    const view = renderApp('/outlook', makeQueryClient())
    expect(await screen.findByTestId('outlook-disconnected')).toHaveTextContent(SENTENCE)
    view.unmount()
    renderApp('/accounts', makeQueryClient())
    expect(await screen.findByTestId('accounts-disconnected')).toHaveTextContent(SENTENCE)
  })
})

// Every "No account …" sentence is true: said only while no account of the tile's purposes exists.
const SAVINGS_NONE = 'No account has the Savings or Emergency fund purpose.'
const OWED_NONE = 'No card or loan account.'
const SAVINGS_NOT_COUNTED = 'None of your savings or emergency fund accounts with a balance counts here.'
const OWED_NOT_COUNTED = 'None of your card or loan accounts with a balance counts here.'
const saver = (p: string | null | undefined) => p === 'savings' || p === 'emergency_fund'

/** The bank dropped its savings and card accounts and still reports the rest. */
const dropped = () => {
  const o = gone(homeOutlook(), ['a4', 'a5', 'a6', 'a7'])
  o.currencies = o.currencies.map((c) => ({ ...c, by_purpose: c.by_purpose?.filter((g) => g.purpose === 'day_to_day') }))
  return o
}
/** A savings and a card account whose bank has not reported a balance yet. */
const noBalanceYet = () => {
  const o = dropped()
  o.accounts = o.accounts.map((a) => (a.not_counted_reason === 'no_longer_reported' ? { ...a, not_counted_reason: 'no_balance' as const, balances: [] } : a))
  return o
}
/** No savings, emergency fund or card account at all. */
const dayToDayOnly = () => {
  const o = dropped()
  o.accounts = o.accounts.filter((a) => a.purpose === 'day_to_day')
  return o
}

const accountsRoutes = (outlook: () => Outlook) => ({ ...routes(outlook), 'GET /api/v1/bank-accounts': ok({ items: [account('a1')], next_cursor: null }) })
const tile = (name: string) => screen.findByRole('region', { name })

describe('empty totals while the accounts exist', () => {
  it.each([
    ['empty, then disconnected', emptyThenDisconnected, SAVINGS_NOT_COUNTED, OWED_NOT_COUNTED],
    ['the savings and card accounts dropped', dropped, SAVINGS_NOT_COUNTED, OWED_NOT_COUNTED],
    ['no balance yet', noBalanceYet, 'Ledger has no balance it can use for any savings or emergency fund account yet.', 'Ledger has no balance it can use for any card or loan account yet.'],
    ['no such account', dayToDayOnly, SAVINGS_NONE, OWED_NONE],
  ])('%s: Home and Accounts say what is true', async (_, outlook, savings, owed) => {
    installApi(accountsRoutes(outlook))
    const home = renderApp('/', makeQueryClient())
    expect(await screen.findByTestId('savings-empty')).toHaveTextContent(savings)
    home.unmount()
    renderApp('/accounts', makeQueryClient())
    expect(await tile('Savings and emergency fund')).toHaveTextContent(savings)
    expect(await tile('Owed')).toHaveTextContent(owed)
    const exists = outlook().accounts.some((a) => saver(a.purpose))
    if (exists) expect(document.body).not.toHaveTextContent(/No account has the|No card or loan account\./)
  })

  it('keeps the note that names the accounts of an empty bank', async () => {
    installApi(accountsRoutes(onlyEmpty))
    renderApp('/accounts', makeQueryClient())
    expect(await tile('Savings and emergency fund')).toHaveTextContent('Not in this total, bank reported no accounts:')
    expect(await tile('Owed')).toHaveTextContent('bank reported no accounts: Example card (Example Bank).')
  })

  it('shows the totals and no such sentence for a healthy bank', async () => {
    installApi(accountsRoutes(() => homeOutlook()))
    renderApp('/accounts', makeQueryClient())
    expect(await screen.findByTestId('tile-savings')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/No account has the|No card or loan account|No balance counted/)
  })

  it('says it on the Balance tile of Accounts and under Accounts by purpose too', async () => {
    installApi(accountsRoutes(emptyThenDisconnected))
    const view = renderApp('/accounts', makeQueryClient())
    const balance = await tile('Balance')
    expect(balance).toHaveTextContent('No balance counted')
    expect(balance).toHaveTextContent(NONE_COUNTED)
    view.unmount()
    renderApp('/', makeQueryClient())
    const card = await tile('Accounts by purpose')
    await waitFor(() => expect(card).toHaveTextContent(NONE_COUNTED))
    expect(document.body).not.toHaveTextContent('No account has reported a balance yet.')
  })

  it('reads an account with no purpose as day-to-day, never as savings or owed', () => {
    const o = homeOutlook()
    o.accounts = [{ ...o.accounts[0]!, purpose: null as unknown as undefined, counted: false, not_counted_reason: 'disconnected' }]
    expect(emptyTotal(o, day)?.title).toBe('No balance counted')
    expect(emptyTotal(o, saver)).toBeNull()
    expect(emptyTotal(o, (p) => p === 'credit_card' || p === 'loan')).toBeNull()
    expect(leftOutNote(o, 'Not in Balance', day)).not.toBeNull()
    expect(leftOutNote(o, 'Not in this total', saver)).toBeNull()
  })

  it('claims nothing about what the bank reported while Ledger has no balance to use', () => {
    const o = noBalanceYet()
    expect(emptyTotal(o, saver, 'savings or emergency fund ')).toEqual({ title: 'No usable balance yet', text: 'Ledger has no balance it can use for any savings or emergency fund account yet.' })
  })

  it('counts a balance of a type Ledger does not read as reported', () => {
    const o = noBalanceYet()
    o.accounts = o.accounts.map((a) => (a.id === 'a4' ? { ...a, not_counted_reason: 'unsupported_balance_type' as const } : a))
    expect(emptyTotal(o, saver)?.title).toBe('No balance counted')
  })
})
