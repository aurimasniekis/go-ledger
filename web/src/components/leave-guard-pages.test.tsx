import { act, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryHistory } from '@tanstack/react-router'
import { App } from '@/App'
import { onlineManager } from '@tanstack/react-query'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { commitment } from '@/features/commitments/fixtures'
import { match, occurrence } from '@/features/matches/fixtures'
import { merchant, txMerchant } from '@/features/merchants/fixtures'
import { ALL_GRANTS, fail, installApi, none, ok, session, signedIn, type Handler, type Reply } from '@/test/fake-api'
import { typeAndAtOnce } from '@/test/close-question'

// The question before a form that is part of a page drops what was typed (ADR-0118).

beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
})
afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
  onlineManager.setOnline(true)
})

const EDIT = '/commitments/c-rent'
const page = ok({ items: [], next_cursor: null })
const lost = () => {
  throw new TypeError('Failed to fetch')
}
/** A request that waits for `answer`. */
function held() {
  let answer!: (r: Reply) => void
  const reply = new Promise<Reply>((res) => (answer = res))
  return { handler: () => reply, answer: (r: Reply) => act(async () => answer(r)) }
}

function start(path: string, routes: Record<string, Handler> = {}, grants = ALL_GRANTS) {
  let signed = true
  const calls = installApi({
    ...signedIn(undefined, grants),
    'GET /api/v1/auth/session': () => (signed ? ok(session()) : fail(401, 'unauthenticated', 'sign in required')),
    'GET /api/v1/commitments': page,
    'GET /api/v1/commitments/c-rent': ok(commitment()),
    'GET /api/v1/commitments/c-rent/occurrences': ok({ items: [], next_cursor: null, last_paid: null }),
    'POST /api/v1/auth/sign-out': () => {
      signed = false
      return none()
    },
    ...routes,
  })
  const view = render(<App history={createMemoryHistory({ initialEntries: [path] })} client={makeQueryClient()} />)
  return { calls, user: userEvent.setup(), ...view }
}
const field = async (label: string) => {
  const el = await screen.findByLabelText(label)
  await waitFor(() => expect(el).toBeEnabled())
  return el
}
const question = () => screen.queryByRole('alertdialog')
const asked = (name = 'Leave without saving?') => screen.findByRole('alertdialog', { name })
const answer = async (user: ReturnType<typeof userEvent.setup>, button: string, name?: string) => {
  await user.click(within(await asked(name)).getByRole('button', { name: button }))
  await waitFor(() => expect(question()).toBeNull())
}
const toList = (user: ReturnType<typeof userEvent.setup>) => user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Commitments' }))
const onList = () => screen.findByRole('heading', { level: 1, name: 'Commitments' })
const signOut = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: 'Account menu' }))
  await user.click(await screen.findByRole('button', { name: 'Sign out' }))
}
const signedOut = () => screen.findByRole('heading', { level: 1, name: 'Sign in' })

describe('the commitment pages', () => {
  it.each([
    ['edit', EDIT],
    ['new', '/commitments/new'],
  ])('asks before a link drops what was typed on the %s page: Stay keeps it, Leave goes', async (_, path) => {
    const { user } = start(path)
    const name = await field('Name')
    await user.type(name, ' typed')
    const typed = (name as HTMLInputElement).value
    await toList(user)
    expect(await asked()).toHaveTextContent('Your unsaved changes on this page will be lost.')
    await answer(user, 'Stay')
    expect(screen.getByLabelText('Name')).toHaveValue(typed)
    await toList(user)
    await answer(user, 'Leave without saving')
    expect(await onList()).toBeInTheDocument()
  })

  it.each([
    ['edit', EDIT],
    ['new', '/commitments/new'],
  ])('asks nothing on an untouched %s page', async (_, path) => {
    const { user } = start(path)
    await field('Name')
    await toList(user)
    expect(await onList()).toBeInTheDocument()
    expect(question()).toBeNull()
  })

  it('asks nothing after a save', async () => {
    const rent = commitment()
    const { user } = start(EDIT, { 'PATCH /api/v1/commitments/c-rent': ok({ ...rent, name: 'Rent two', version: rent.version + 1 }) })
    await user.type(await field('Name'), ' two')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findAllByText('Changes saved.')
    await toList(user)
    expect(await onList()).toBeInTheDocument()
    expect(question()).toBeNull()
  })

  it('takes Cancel as the choice it is, without a question', async () => {
    const { user } = start(EDIT)
    await user.type(await field('Name'), ' two')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await onList()).toBeInTheDocument()
    expect(question()).toBeNull()
  })

  it('asks before signing out: Stay keeps the text and sends nothing, Leave signs out', async () => {
    const { user, calls } = start(EDIT)
    const name = await field('Name')
    await user.type(name, ' two')
    const sent = () => calls.filter((c) => c.path === '/api/v1/auth/sign-out').length
    await signOut(user)
    await answer(user, 'Stay')
    expect(sent()).toBe(0)
    expect(name).toHaveValue('Rent two')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Account menu' })).toHaveFocus())
    await signOut(user)
    await answer(user, 'Leave without saving')
    expect(await signedOut()).toBeInTheDocument()
    expect(sent()).toBe(1)
  })

  it('shows a sign-out that failed after the question, and keeps the text', async () => {
    const { user } = start(EDIT, { 'POST /api/v1/auth/sign-out': fail(500, 'internal_error', 'try later') })
    const name = await field('Name')
    await user.type(name, ' two')
    await signOut(user)
    await answer(user, 'Leave without saving')
    expect(await screen.findByRole('alert', { name: '' })).toHaveTextContent('Not confirmed: try later. It is not known whether you were signed out: reload the page to check.')
    expect(name).toHaveValue('Rent two')
  })

  it('signs out at once from an untouched form', async () => {
    const { user } = start(EDIT)
    await field('Name')
    await signOut(user)
    expect(await signedOut()).toBeInTheDocument()
  })

  it('does not say "lost" after a save that got no answer, also once the value is put back', async () => {
    const { user } = start(EDIT, { 'PATCH /api/v1/commitments/c-rent': lost })
    const name = await field('Name')
    await user.type(name, ' two')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Not confirmed')
    await toList(user)
    expect(await asked('Leave this page?')).toHaveTextContent('may be saved: check it')
    // The words can change under the open question (a refusal arrives): they are announced.
    expect(within(await asked('Leave this page?')).getByText(/may be saved: check it/)).toHaveAttribute('aria-live', 'polite')
    await answer(user, 'Stay', 'Leave this page?')
    // The value it had: the form is as loaded, but what is stored may not be.
    await user.clear(name)
    await user.type(name, 'Rent')
    await toList(user)
    await answer(user, 'Leave anyway', 'Leave this page?')
    expect(await onList()).toBeInTheDocument()
  })

  it('does not bring the person back when a create is answered after they left', async () => {
    const save = held()
    const created = commitment({ id: 'c-new', name: 'Hosting' })
    const { user } = start('/commitments/new', { 'POST /api/v1/commitments': save.handler })
    await user.type(await field('Name'), 'Hosting')
    await user.type(screen.getByLabelText('Amount per due date'), '12')
    await user.type(screen.getByLabelText('Currency'), 'EUR')
    await user.type(screen.getByLabelText('Day of the month'), '15')
    await user.type(screen.getByLabelText('Start date'), '2026-11-01')
    await user.click(screen.getByRole('button', { name: 'Create commitment' }))
    await toList(user)
    await answer(user, 'Leave anyway', 'Leave this page?')
    await save.answer(ok(created, 201))
    expect(await onList()).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Hosting' })).toBeNull()
  })

  // onDirtyChange runs in an effect: whether End or Delete can still be pressed right after a keystroke.
  it.each(['End commitment', 'Delete commitment'])('has %s off in the same task as the first keystroke', async (label) => {
    start(EDIT)
    const name = await field('Name')
    const button = screen.getByRole('button', { name: label })
    expect(button).toBeEnabled()
    let disabled: boolean | undefined
    typeAndAtOnce(name, 'Rent!', () => {
      button.click()
      disabled = (button as HTMLButtonElement).disabled
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(disabled).toBe(true)
  })
})

const RULES = [...ALL_GRANTS, 'rules:read', 'rules:write']
const rule = {
  id: '01JD3Y4C8V9M2Q7W5R6T0XZR01', name: 'Streaming', expression: 'true', purpose: 'matching', confirming: false, priority: 100, enabled: true,
  archived: false, archived_at: null, version: 1, created_at: '2026-11-21T10:00:00Z', updated_at: '2026-11-21T10:00:00Z', last_run: null,
}
const toRules = (user: ReturnType<typeof userEvent.setup>) => user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Matching rules' }))

describe('the rule pages', () => {
  const routes = { 'GET /api/v1/rules': page, ['GET /api/v1/rules/' + rule.id]: ok(rule) }

  it.each([
    ['edit', '/admin/rules/' + rule.id],
    ['new', '/admin/rules/new'],
  ])('asks on the %s page once something was typed, and not before', async (_, path) => {
    const { user } = start(path, routes, RULES)
    const name = await field('Name')
    await user.type(name, ' x')
    await toRules(user)
    await answer(user, 'Stay')
    await user.click(screen.getByRole('button', { name: 'Account menu' }))
    await user.click(await screen.findByRole('button', { name: 'Sign out' }))
    await answer(user, 'Stay')
    await toRules(user)
    await answer(user, 'Leave without saving')
    await screen.findByRole('heading', { level: 1, name: 'Matching rules' })
  })

  it('never sends a save that waited for the network once the page was left', async () => {
    const { user, calls } = start('/admin/rules/' + rule.id, routes, RULES)
    await user.type(await field('Name'), ' x')
    act(() => onlineManager.setOnline(false))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await toRules(user)
    await answer(user, 'Leave without saving')
    await screen.findByRole('heading', { level: 1, name: 'Matching rules' })
    await act(async () => onlineManager.setOnline(true))
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(0)
  })
})

describe('the other forms that are part of a page', () => {
  it('asks before an alias typed on a merchant page is dropped', async () => {
    const m = merchant('L00', 'Lidl')
    const { user } = start('/merchants/' + m.id, { ['GET /api/v1/merchants/' + m.id]: ok(m), 'GET /api/v1/merchants': page })
    await user.type(await screen.findByLabelText('Add an alias'), 'Lidl sagt danke')
    await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Merchants' }))
    await answer(user, 'Leave without saving')
    await screen.findByRole('heading', { level: 1, name: 'Merchants' })
  })

  const matches = {
    'GET /api/v1/payment-matches': (r: { query: URLSearchParams }) => ok({ items: r.query.getAll('state').includes('suggested') ? [match('a')] : [], next_cursor: null }),
    'GET /api/v1/occurrences/occ-a': ok(occurrence('a')),
    'GET /api/v1/commitments/c-a': ok({ id: 'c-a', name: 'Rent' }),
  }

  it('asks before a reason typed on the matches page is dropped, also by a link to the same page', async () => {
    const { user } = start('/matches?occurrence=occ-a', matches)
    const card = await screen.findByRole('article', { name: 'Rent' })
    await user.click(within(card).getByRole('button', { name: 'Correct amount' }))
    await user.type(within(card).getByLabelText(/Reason/), 'split bill')
    // The link back to every match keeps the path and takes the page's forms away all the same.
    await user.click(screen.getByRole('link', { name: 'Show every suggestion' }))
    await answer(user, 'Stay')
    expect(within(card).getByLabelText(/Reason/)).toHaveValue('split bill')
    await signOut(user)
    await answer(user, 'Stay')
  })

  const toHome = (user: ReturnType<typeof userEvent.setup>) => user.click(within(document.querySelector<HTMLElement>('[data-shell="rail"]')!).getByRole('link', { name: 'Home' }))

  it.each(['Confirmed', 'Closed'])('asks before the %s pill drops a typed reason', async (pill) => {
    const { user } = start('/matches', matches)
    const card = await screen.findByRole('article', { name: 'Rent' })
    await user.click(within(card).getByRole('button', { name: 'Correct amount' }))
    await user.type(within(card).getByLabelText(/Reason/), 'split bill')
    const to = () => screen.getByRole('button', { name: new RegExp('^' + pill) })
    // The view already shown takes nothing away.
    await user.click(screen.getByRole('button', { name: /^To review/ }))
    expect(question()).toBeNull()
    await user.click(to())
    await answer(user, 'Stay')
    expect(within(card).getByLabelText(/Reason/)).toHaveValue('split bill')
    expect(to()).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(to()).toHaveFocus())
    await user.click(to())
    await answer(user, 'Leave without saving')
    expect(to()).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(to()).toHaveFocus())
  })

  const oneMerchant = () => {
    const m = merchant('L00', 'Lidl')
    const path = '/api/v1/merchants/' + m.id
    return { m, path, routes: { ['GET ' + path]: ok(m), 'GET /api/v1/merchants': page } }
  }
  const toMerchants = (user: ReturnType<typeof userEvent.setup>) => user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Merchants' }))
  const onMerchants = () => screen.findByRole('heading', { level: 1, name: 'Merchants' })

  it('asks nothing after the merchant was deleted with an alias typed', async () => {
    const { m, path, routes } = oneMerchant()
    const { user } = start('/merchants/' + m.id, { ...routes, ['DELETE ' + path]: () => none() })
    await user.type(await screen.findByLabelText('Add an alias'), 'Lidl sagt danke')
    await user.click(screen.getByRole('button', { name: /^(More actions|Actions)/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    await user.click(await screen.findByRole('button', { name: 'Delete Lidl' }))
    expect(await onMerchants()).toBeInTheDocument()
    expect(question()).toBeNull()
  })

  it('still says an alias may be saved once the field is emptied after a lost answer', async () => {
    const { m, path, routes } = oneMerchant()
    const { user } = start('/merchants/' + m.id, { ...routes, ['POST ' + path + '/aliases']: lost })
    const alias = await screen.findByLabelText('Add an alias')
    await user.type(alias, 'Lidl sagt danke')
    await user.click(screen.getByRole('button', { name: 'Add alias' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add alias' })).toBeEnabled())
    await user.clear(alias)
    await toMerchants(user)
    await answer(user, 'Leave anyway', 'Leave this page?')
    expect(await onMerchants()).toBeInTheDocument()
  })

  it('still says a merchant correction may be saved once the field is emptied after a lost answer', async () => {
    const tx = match('a').transaction!.id
    const { user } = start('/matches', { ...matches, ['GET /api/v1/transactions/' + tx + '/merchant']: ok(txMerchant({ transaction_id: tx })), 'GET /api/v1/merchants': page, 'GET /api/v1/merchants/sources': ok({ sources: [] }), ['PUT /api/v1/transactions/' + tx + '/merchant/review']: lost })
    await user.click(await screen.findByRole('button', { name: /^More: / }))
    await user.click(await screen.findByRole('button', { name: /^Merchant of/ }))
    await user.click(await screen.findByRole('button', { name: 'Correct the merchant' }))
    const name = screen.getByLabelText('Merchant name')
    await user.type(name, 'Corner shop')
    await user.click(screen.getByRole('button', { name: 'Save correction' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save correction' })).toBeEnabled())
    await user.clear(name)
    await toHome(user)
    expect(await asked('Leave this page?')).toHaveTextContent('may be saved')
  })

  it('asks before the reason for rejecting several suggestions is dropped', async () => {
    const two = [match('a'), match('b', { occurrence_id: 'occ-a' })]
    const { user } = start('/matches', { ...matches, 'GET /api/v1/payment-matches': (r) => ok({ items: r.query.getAll('state').includes('suggested') ? two : [], next_cursor: null }) })
    await user.click(await screen.findByRole('button', { name: /^Reject both/ }))
    await user.type(await screen.findByLabelText(/Reason/), 'neither')
    await toHome(user)
    await answer(user, 'Stay')
    expect(screen.getByLabelText(/Reason/)).toHaveValue('neither')
  })

  it('asks before a merchant name typed to correct a transaction is dropped', async () => {
    const tx = match('a').transaction!.id
    const { user } = start('/matches', { ...matches, ['GET /api/v1/transactions/' + tx + '/merchant']: ok(txMerchant({ transaction_id: tx })), 'GET /api/v1/merchants': page, 'GET /api/v1/merchants/sources': ok({ sources: [] }) })
    await user.click(await screen.findByRole('button', { name: /^More: / }))
    await user.click(await screen.findByRole('button', { name: /^Merchant of/ }))
    await user.click(await screen.findByRole('button', { name: 'Correct the merchant' }))
    await user.type(screen.getByLabelText('Merchant name'), 'Corner shop')
    await toHome(user)
    await answer(user, 'Stay')
    expect(screen.getByLabelText('Merchant name')).toHaveValue('Corner shop')
  })
})
