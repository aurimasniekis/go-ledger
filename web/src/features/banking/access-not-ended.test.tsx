import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installApi, ok, renderApp, signedIn, ALL_GRANTS } from '@/test/fake-api'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { connectionsKey } from './api'
import { application, connection } from './fixtures'
import type { BankConnection } from './types'

// A bank whose application is off, removed or not working: what Disconnect says before and after (C-BANK-NOAPP-1).

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const ID = '01JD3Y4C8V9M2Q7W5R6T0XZC01'
const DISCONNECT = `POST /api/v1/bank-connections/${ID}/disconnect`
/** Stored as active, shown as disconnected because only its application is off. */
const appOff = (over: Partial<BankConnection> = {}) =>
  connection({ provider: 'enablebanking', status: 'disconnected', freshness: 'disconnected', schedule: { state: 'no_provider', next_attempt_at: null, consecutive_failures: 0 }, ...over })
const gone = (over: Partial<BankConnection> = {}) => appOff({ schedule: null, version: 4, ...over })

/** The bank list reads `before` until the disconnect is answered with `answer`. */
function setup(before: BankConnection, answer: BankConnection, { apps = [] as ReturnType<typeof application>[], grants = ALL_GRANTS } = {}) {
  let done = false
  const calls = installApi({
    ...signedIn(undefined, grants),
    'GET /api/v1/bank-applications': ok({ items: apps }),
    'GET /api/v1/bank-connections': () => ok({ items: [done ? { ...answer, session_not_ended: undefined } : before], next_cursor: null }),
    [DISCONNECT]: () => {
      done = true
      return ok(answer)
    },
  })
  renderApp('/connections')
  return { user: userEvent.setup(), calls }
}
const menu = async (user: ReturnType<typeof userEvent.setup>) => user.click(await screen.findByRole('button', { name: 'Actions for Fake Bank' }))
const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  await menu(user)
  await user.click(await screen.findByRole('menuitem', { name: 'Disconnect' }))
  return screen.findByRole('alertdialog', { name: 'Disconnect Fake Bank?' })
}
const confirm = (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) => user.click(within(dialog).getByRole('button', { name: 'Disconnect bank' }))
const NOTICE = 'Ledger did not end the access at your bank. If it is still open, it ends on 2027-03-30 unless you end it there.'
const WHERE = 'To end it, look in your online bank for the list of services that may read your accounts. If your bank has no such list, use Enable Banking’s page: enablebanking.com/data-sharing-consents'
const said = () => document.querySelector('[data-announcer="polite"]')!.textContent!.trim()
const text = (e: HTMLElement) => e.textContent!.replace(/\s+/g, ' ')

describe('a bank whose application is off', () => {
  it('offers Disconnect beside a Delete that stays off, and says before and after that access is not ended', async () => {
    // The fixture's access ends in 2027: "today" is set before that.
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    vi.setSystemTime(Date.parse('2026-11-30T12:00:00Z'))
    const { user, calls } = setup(appOff(), gone({ session_not_ended: true }))
    await menu(user)
    expect(await screen.findByRole('menuitem', { name: /Delete bank and data.*Only a disconnected bank can be deleted\. Disconnect it first\./ })).toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Escape}')
    const dialog = await openDialog(user)
    const words = text(dialog)
    const order = [
      'Ledger will not end the access at your bank. That needs the bank application fake-app, which is turned off, removed or not working. The access can stay open until 2027-03-30.',
      'If you can still turn the application on, do that first. Ledger can then end the access when you disconnect. If you disconnect now, it will not try again later.',
      'What ends',
      'What stays',
      'To end it yourself, look in your online bank for the list of services that may read your accounts. If your bank has no such list, use Enable Banking’s page: enablebanking.com/data-sharing-consents',
      'You can reconnect only when the bank application works again. That needs a new approval at your bank.',
    ].map((w) => words.indexOf(w))
    expect(order).not.toContain(-1)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(within(within(dialog).getByRole('list', { name: 'What ends' })).getAllByRole('listitem').map(text)).toEqual(['Counting its accounts in Balance, the outlook and the savings and owed totals, until you reconnect'])
    expect(within(dialog).getByRole('link', { name: 'enablebanking.com/data-sharing-consents' })).toHaveAttribute('href', 'https://enablebanking.com/data-sharing-consents')
    expect(within(dialog).getByRole('link', { name: 'enablebanking.com/data-sharing-consents' })).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.queryByText('Fake Bank is disconnected in Ledger.')).toBeNull()
    await confirm(user, dialog)
    const notice = (await screen.findByText('Fake Bank is disconnected in Ledger.')).closest<HTMLElement>('[role="note"]')!
    expect(text(notice)).toContain(NOTICE)
    expect(text(notice)).toContain(WHERE)
    const link = within(notice).getByRole('link', { name: 'enablebanking.com/data-sharing-consents' })
    expect(link).toHaveAttribute('href', 'https://enablebanking.com/data-sharing-consents')
    expect(link).toHaveAttribute('target', '_blank')
    await vi.waitFor(() => expect(said()).toBe('Fake Bank is disconnected in Ledger. ' + NOTICE))
    expect(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/disconnect'))).toHaveLength(1)
  })

  it('leaves out the date it does not have, and the page of another provider', async () => {
    const none = { consent_valid_until: null, provider: 'fake' }
    const { user } = setup(appOff(none), gone({ ...none, session_not_ended: true }))
    const dialog = await openDialog(user)
    expect(text(dialog)).toContain('The access can stay open.')
    expect(text(dialog)).toContain('list of services that may read your accounts.')
    expect(text(dialog)).not.toContain('Enable Banking')
    expect(within(dialog).queryByRole('link')).toBeNull()
    await confirm(user, dialog)
    const notice = (await screen.findByText('Fake Bank is disconnected in Ledger.')).closest<HTMLElement>('[role="note"]')!
    expect(text(notice)).toContain('If it is still open, end it there.')
    expect(text(notice)).not.toContain('Enable Banking')
    expect(within(notice).queryByRole('link')).toBeNull()
    await vi.waitFor(() => expect(said()).toBe('Fake Bank is disconnected in Ledger. Ledger did not end the access at your bank. If it is still open, end it there.'))
  })

  const ran = { consent_valid_until: '2026-01-05T08:00:00Z' }
  const ended = { status: 'reconnect_required' as const, needs_reconnect: true, freshness: 'reconnect_required' as const, schedule: null }
  it.each([
    ['has ended', connection({ provider: 'enablebanking', ...ended }), 'The access at your bank has already ended, as far as Ledger knows. Ledger cannot check this, because the bank application fake-app is turned off, removed or not working.'],
    ['has ended and its date has passed', connection({ provider: 'enablebanking', ...ended, ...ran }), 'The access at your bank has already ended, as far as Ledger knows.'],
    ['ran out', appOff(ran), 'The access at your bank ran out on 2026-01-05. Ledger cannot check this, because the bank application fake-app is turned off, removed or not working.'],
    // The moment counts, not the day.
    ['ran out a second ago', appOff({ consent_valid_until: new Date(Date.now() - 1000).toISOString() }), 'The access at your bank ran out on '],
  ])('does not call access open that %s', async (_, before, words) => {
    const { user } = setup(before, gone())
    const dialog = await openDialog(user)
    const all = text(dialog)
    expect(all).toContain(words)
    expect(all).toContain('To be sure, look in your online bank')
    expect(all).not.toContain('will not end the access')
    expect(all).not.toContain('can stay open')
    expect(all).not.toContain('turn the application on')
    expect(within(dialog).getByRole('link', { name: 'enablebanking.com/data-sharing-consents' })).toBeInTheDocument()
  })

  it('keeps the notice only while the bank is not connected again', async () => {
    let now = appOff()
    // A second bank stays disconnected, so the Not connected list is still there after the first bank is connected again.
    const other = gone({ id: '01JD3Y4C8V9M2Q7W5R6T0XZC02', institution: { id: 'Other Bank', name: 'Other Bank', country: 'FI' } })
    installApi({
      ...signedIn(),
      'GET /api/v1/bank-applications': ok({ items: [] }),
      'GET /api/v1/bank-connections': () => ok({ items: [now, other] }),
      [DISCONNECT]: () => {
        now = gone()
        return ok(gone({ session_not_ended: true }))
      },
    })
    const client = makeQueryClient()
    renderApp('/connections', client)
    const user = userEvent.setup()
    await confirm(user, await openDialog(user))
    expect(await screen.findByText('Fake Bank is disconnected in Ledger.')).toBeInTheDocument()
    now = connection({ provider: 'enablebanking', version: 5 })
    await client.invalidateQueries({ queryKey: connectionsKey })
    await vi.waitFor(() => expect(screen.queryByText('Fake Bank is disconnected in Ledger.')).toBeNull())
  })

  it('keeps the date in Connection details after the notice is gone', async () => {
    const { user } = setup(gone(), gone())
    await menu(user)
    await user.click(await screen.findByRole('menuitem', { name: 'Connection details' }))
    const sheet = await screen.findByRole('dialog')
    expect(text(sheet)).toContain('Not used since it was disconnected. Approved until 2027-03-30 08:00 UTC.')
  })

  it('says nothing afterwards when the server ended the session after all', async () => {
    const { user } = setup(appOff(), gone())
    await confirm(user, await openDialog(user))
    expect(await screen.findByText('Fake Bank disconnected. It is under Not connected.')).toBeInTheDocument()
    expect(screen.queryByText('Fake Bank is disconnected in Ledger.')).toBeNull()
  })

  it('has no Disconnect without connections:write', async () => {
    const { user } = setup(appOff(), gone(), { grants: ALL_GRANTS.filter((g) => g !== 'connections:write') })
    await menu(user)
    expect(await screen.findByRole('menuitem', { name: 'Connection details' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Disconnect' })).toBeNull()
  })

  it('has no Disconnect for a bank that is already disconnected', async () => {
    const { user } = setup(gone(), gone())
    await menu(user)
    expect(await screen.findByRole('menuitem', { name: /Delete bank and data/ })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Disconnect' })).toBeNull()
  })

  it('still says it when the page did not know that the application is off', async () => {
    const live = connection({ provider: 'enablebanking' })
    const { user } = setup(live, gone({ session_not_ended: true }), { apps: [application({ name: 'fake-app' })] })
    const dialog = await openDialog(user)
    expect(text(dialog)).not.toContain('will not end the access')
    await confirm(user, dialog)
    const notice = (await screen.findByText('Fake Bank is disconnected in Ledger.')).closest<HTMLElement>('[role="note"]')!
    expect(text(notice)).toContain(NOTICE)
  })
})
