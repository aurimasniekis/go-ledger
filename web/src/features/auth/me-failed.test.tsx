import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { admin, ALL_GRANTS, fail, installApi, ok, renderApp, signedIn, type Handler, type Req } from '@/test/fake-api'
import { account, ACC1, tx } from '@/features/bank-data/fixtures'
import { commitment } from '@/features/commitments/fixtures'
import { alert, suggestion } from '@/features/decisions/fixtures'
import { ME_UNREAD } from '@/components/me-unread'

// What each page shows when GET /me fails, so that no grant is known: why, with a "Try again" that works. Never a page
// that loads for good, a guess that the person may not see it, or a request for /me made again and again.

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
  Element.prototype.scrollIntoView ??= () => {}
})
afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const GRANTS = [...ALL_GRANTS, 'rules:read', 'rules:write', 'decisions:read', 'decisions:write']
const RULE = '01JD3Y4C8V9M2Q7W5R6T0XZR01'
const page = (items: unknown[]) => ok({ items, next_cursor: null })
const rule = { id: RULE, name: 'Streaming', expression: 'true', purpose: 'matching', confirming: false, priority: 100, enabled: true, archived: false, archived_at: null, version: 1, created_at: '2026-11-21T10:00:00Z', updated_at: '2026-11-21T10:00:00Z', last_run: null }
const reporting = { version: 1, updated_at: null, sources: { timezone: 'captured', currency: 'default' }, pinned: [], apply_state: { state: 'applied' }, timezone: 'Europe/Vilnius', currency: 'EUR' }

const ROUTES: Record<string, Handler> = {
  'GET /api/v1/rules': page([rule]),
  ['GET /api/v1/rules/' + RULE]: ok(rule),
  'GET /api/v1/bank-connections': page([]),
  'GET /api/v1/bank-applications': ok({ items: [] }),
  'GET /api/v1/bank-accounts': page([account(ACC1)]),
  'GET /api/v1/bank-account-purposes': ok({ items: [] }),
  'GET /api/v1/transactions': page([tx('t1')]),
  'GET /api/v1/transactions/t1': ok(tx('t1')),
  'GET /api/v1/organisation/transaction/t1': ok({ object_type: 'transaction', object_id: 't1', category: null, labels: [], removed_labels: [], buckets: [] }),
  'GET /api/v1/commitments': page([commitment({ id: 'c1', name: 'Hosting' })]),
  'GET /api/v1/commitments/c1': ok(commitment({ id: 'c1', name: 'Hosting' })),
  'GET /api/v1/auth/tokens': page([]),
  'GET /api/v1/settings/reporting': ok(reporting),
  'GET /api/v1/suggestions': page([suggestion('a')]),
  'GET /api/v1/alerts': page([alert('a')]),
}

const FAILURES = ['403', '500', 'a lost connection'] as const

/** Opens a page while /me fails; up() lets /me answer from then on. */
function open(path: string, kind: (typeof FAILURES)[number]) {
  let down = true
  const me: Handler = () => {
    if (!down) return ok(admin(GRANTS))
    if (kind === 'a lost connection') throw new TypeError('Failed to fetch')
    return kind === '403' ? fail(403, 'forbidden', 'You may not do that.') : fail(500, 'internal', 'boom')
  }
  const calls = installApi({ ...signedIn(undefined, GRANTS), ...ROUTES, 'GET /api/v1/me': me })
  // Retries are off so that the count is exact.
  const client = makeQueryClient()
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
  renderApp(path, client)
  return { calls, up: () => void (down = false) }
}

const asked = (calls: Req[]) => calls.filter((c) => c.path === '/api/v1/me').length
/** /me was asked a few times and then left alone. */
async function settled(calls: Req[]) {
  await new Promise((r) => setTimeout(r, 300))
  const seen = asked(calls)
  expect(seen).toBeGreaterThan(0)
  expect(seen).toBeLessThanOrEqual(3)
  await new Promise((r) => setTimeout(r, 300))
  expect(asked(calls)).toBe(seen)
}
const failure = async (words: RegExp) => {
  const el = await screen.findByText(words)
  return within(el.closest<HTMLElement>('[role=alert]')!)
}
const retry = async (words: RegExp) => userEvent.click((await failure(words)).getByRole('button', { name: 'Try again' }))

const PERMISSIONS = /Could not load your permissions/
const CASES: [string, string, RegExp, () => Promise<unknown>][] = [
  ['the matching rules', '/admin/rules', PERMISSIONS, () => screen.findAllByText('Streaming')],
  ['a new matching rule', '/admin/rules/new', PERMISSIONS, () => screen.findByRole('button', { name: 'Check that it compiles' })],
  ['a matching rule', '/admin/rules/' + RULE, PERMISSIONS, () => screen.findByDisplayValue('Streaming')],
  ['Decision settings', '/settings/decisions', PERMISSIONS, () => screen.findByRole('button', { name: 'Consents' })],
  ['Rates', '/rates', PERMISSIONS, () => screen.findByText(/Published reference rates/)],
  ['Bank connections', '/connections', /Could not load bank connections/, () => screen.findByText('No bank connected yet')],
  ['Settings, Purposes', '/admin/settings/purposes', /Could not load the purposes/, () => waitFor(() => expect(screen.queryByText(/Could not load the purposes/)).not.toBeInTheDocument())],
  ['a new commitment', '/commitments/new', PERMISSIONS, () => waitFor(() => expect(screen.getByLabelText('Name')).not.toHaveAttribute('readonly'))],
  ['a commitment', '/commitments/c1', PERMISSIONS, () => waitFor(() => expect(screen.getByLabelText('Name')).not.toHaveAttribute('readonly'))],
  ['a settings group', '/admin/settings/reporting', PERMISSIONS, () => waitFor(() => expect(screen.getByLabelText(/Reporting currency/)).toBeEnabled())],
]

describe.each(CASES)('%s when /me fails', (_, path, words, recovered) => {
  it.each(FAILURES)('says so after %s, stops asking and recovers with Try again', async (kind) => {
    const { calls, up } = open(path, kind)
    await failure(words)
    await settled(calls)
    expect(screen.queryByText(/You are not permitted/)).not.toBeInTheDocument()
    up()
    await retry(words)
    await recovered()
    expect(screen.queryByText(words)).not.toBeInTheDocument()
  })
})

// A panel over content that did load says what is off, not that nothing is shown; and no grant is named as the reason.
const HELD: [string, string, RegExp, RegExp, () => Promise<unknown>][] = [
  ['a new commitment', '/commitments/new', /The form cannot be changed until they load\./, /$^/, () => screen.findByLabelText('Name')],
  ['a commitment', '/commitments/c1', /The form cannot be changed until they load\./, /$^/, () => screen.findByLabelText('Name')],
  ['a settings group', '/admin/settings/reporting', /The settings cannot be changed until they load\./, /$^/, () => screen.findByLabelText(/Reporting currency/)],
  ['an open suggestion', '/suggestions', /Suggestions cannot be decided until they load\./, /grants do not allow|read grant|archived or unknown/, () => screen.findByRole('article')],
  ['an open alert', '/suggestions?tab=alerts', /Alerts cannot be dismissed until they load\./, /decisions write grant/, () => screen.findByText(/Rent is 4 days overdue/)],
]

describe.each(HELD)('%s when /me fails', (_, path, held, reason, content) => {
  it.each(FAILURES)('says after %s what is off, over what did load', async (kind) => {
    open(path, kind)
    await content()
    expect((await screen.findByText(held)).closest('[role=alert]')).toHaveTextContent('your permissions')
    expect(screen.queryByText(/Nothing is shown/)).not.toBeInTheDocument()
    if (reason.source !== '$^') expect(document.body).not.toHaveTextContent(reason)
  })
})

describe('Deciding when /me fails', () => {
  it.each([
    ['Suggestions', '/suggestions', 'Accept'],
    ['Alerts', '/suggestions?tab=alerts', 'Dismiss'],
  ])('%s offers its action again after Try again', async (_, path, action) => {
    const { up } = open(path, '500')
    await failure(PERMISSIONS)
    expect(screen.queryByRole('button', { name: action })).not.toBeInTheDocument()
    up()
    await retry(PERMISSIONS)
    expect(await screen.findByRole('button', { name: action })).toBeInTheDocument()
    expect(screen.queryByText(PERMISSIONS)).not.toBeInTheDocument()
  })
})

describe('A form while /me is on its way', () => {
  it.each(['/commitments/new', '/commitments/c1', '/admin/settings/reporting'])('%s puts no panel over it that would go again', async (path) => {
    let answer = () => {}
    const held = new Promise<void>((r) => void (answer = r))
    installApi({ ...signedIn(undefined, GRANTS), ...ROUTES, 'GET /api/v1/me': () => held.then(() => ok(admin(GRANTS))) })
    renderApp(path, makeQueryClient())
    await screen.findByLabelText(path === '/admin/settings/reporting' ? /Reporting currency/ : 'Name')
    expect(screen.queryByText(/your permissions/)).not.toBeInTheDocument()
    answer()
  })
})

describe.each([
  ['a new commitment', '/commitments/new', () => screen.findByLabelText('Name')],
  ['a commitment', '/commitments/c1', () => screen.findByLabelText('Name')],
  ['a settings group', '/admin/settings/reporting', () => screen.findByLabelText(/Reporting currency/)],
  ['an open suggestion', '/suggestions', () => screen.findByRole('article')],
  ['an open alert', '/suggestions?tab=alerts', () => screen.findByText(/Rent is 4 days overdue/)],
] as [string, string, () => Promise<unknown>][])('%s while /me is slow', (_, path, content) => {
  const sign = () => screen.queryByText('Loading your permissions…', { ignore: '[data-announcer]' })
  const spoken = () => document.querySelector('[data-announcer="polite"]')?.textContent ?? ''
  const pause = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)))

  /** Opens the page with /me held back until answer() is called. */
  async function openHeld() {
    let answer: (fails?: boolean) => void = () => {}
    const held = new Promise<boolean | undefined>((r) => void (answer = r))
    installApi({ ...signedIn(undefined, GRANTS), ...ROUTES, 'GET /api/v1/me': () => held.then((fails) => (fails ? fail(500, 'internal', 'boom') : ok(admin(GRANTS)))) })
    const client = makeQueryClient()
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
    renderApp(path, client)
    await content()
    return answer
  }

  it('shows and speaks a loading sign after a second, and takes it away with the answer', async () => {
    const answer = await openHeld()
    expect(sign()).not.toBeInTheDocument()
    await waitFor(() => expect(sign()).toBeInTheDocument(), { timeout: 3000 })
    expect(sign()!.closest('[role=status]')).toHaveAttribute('aria-busy', 'true')
    await waitFor(() => expect(spoken()).toContain('Loading your permissions…'))
    expect(document.body).not.toHaveTextContent('name was not read')
    answer()
    await waitFor(() => expect(sign()).not.toBeInTheDocument())
  })

  it('never shows the sign when the answer is quick', async () => {
    const answer = await openHeld()
    await pause(300)
    answer()
    await pause(1200)
    expect(sign()).not.toBeInTheDocument()
    expect(spoken()).not.toContain('your permissions')
  })

  it('turns the sign into the failed panel when a slow answer fails', async () => {
    const answer = await openHeld()
    await waitFor(() => expect(sign()).toBeInTheDocument(), { timeout: 3000 })
    answer(true)
    expect((await screen.findByText(PERMISSIONS)).closest('[role=alert]')).toBeInTheDocument()
    expect(sign()).not.toBeInTheDocument()
  })
})

describe('Transactions when /me fails', () => {
  const listed = (calls: Req[]) => calls.filter((c) => c.path === '/api/v1/transactions')

  it.each(FAILURES)('shows no list after %s, and with Try again the list of the address', async (kind) => {
    const { calls, up } = open('/transactions?match=unmatched&direction=out', kind)
    await failure(/Could not load transactions/)
    await settled(calls)
    // Without grants the match filter would be dropped, and every transaction shown as if it were the answer.
    expect(listed(calls)).toHaveLength(0)
    up()
    await retry(/Could not load transactions/)
    expect(await screen.findByRole('table', { name: /Bank transactions/ })).toBeInTheDocument()
    expect(listed(calls).map((c) => [c.query.get('match_state'), c.query.get('direction')])).toEqual([['unmatched', 'out']])
  })

  it('does not call the category of a transaction hidden for a role that is not known', async () => {
    open('/transactions/t1', '403')
    const panel = await screen.findByRole('complementary', { name: 'Transaction details' })
    expect(await within(panel).findByText('Not loaded')).toBeInTheDocument()
    expect(within(panel).queryByText('Hidden for your role')).not.toBeInTheDocument()
  })
})

describe('A transaction on a phone when /me fails', () => {
  it.each(FAILURES)('says so after %s and recovers with Try again', async (kind) => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }))
    const { up } = open('/transactions/t1', kind)
    const held = /cannot be changed until they load/
    await failure(PERMISSIONS)
    expect(screen.getByText(held)).toBeInTheDocument()
    up()
    await retry(PERMISSIONS)
    await waitFor(() => expect(screen.queryByText(held)).not.toBeInTheDocument())
    expect(screen.queryByText('Not loaded')).not.toBeInTheDocument()
  })
})

describe('The shared line when /me fails', () => {
  const line = () => screen.queryByText(ME_UNREAD, { ignore: '[data-announcer]' })
  const spoken = () => document.querySelector('[data-announcer="polite"]')?.textContent ?? ''
  const PAGES = ['/month', '/accounts', '/accounts/' + ACC1, '/merchants/01JD3Y4C8V9M2Q7W5R6T0XZM01', '/admin/users', '/admin/tokens', '/admin/settings', '/merchants', '/admin/bank-applications', '/outlook', '/matches']

  it.each(PAGES)('%s says that actions are missing, speaks it, and drops it after Try again', async (path) => {
    const { calls, up } = open(path, '500')
    await waitFor(() => expect(line()).toBeInTheDocument())
    await waitFor(() => expect(spoken()).toContain(ME_UNREAD), { timeout: 3000 })
    expect(screen.getAllByText(ME_UNREAD, { ignore: '[data-announcer]' })).toHaveLength(1)
    await settled(calls)
    expect(document.title).not.toContain('Page not found')
    up()
    await userEvent.click(within(line()!.closest<HTMLElement>('[data-me-unread]')!).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(line()).not.toBeInTheDocument())
  })

  it('is spoken once, not again on the next page', async () => {
    open('/merchants', '403')
    await waitFor(() => expect(spoken()).toContain(ME_UNREAD), { timeout: 3000 })
    const said: string[] = []
    const region = document.querySelector('[data-announcer="polite"]')!
    const seen = new MutationObserver(() => said.push(region.textContent ?? ''))
    seen.observe(region, { childList: true, subtree: true, characterData: true })
    await userEvent.click(screen.getAllByRole('link', { name: 'Month' })[0]!)
    await screen.findByRole('heading', { level: 1, name: /2026|Month/ })
    await act(() => new Promise<void>((r) => setTimeout(r, 900)))
    seen.disconnect()
    expect(line()).toBeInTheDocument()
    expect(said.filter((t) => t.includes(ME_UNREAD))).toEqual([])
  })

  it.each([
    ['Home', '/', /Home not loaded/],
    ['Organisation', '/organisation', /Organisation not loaded/],
    ['Transactions', '/transactions', /Could not load transactions/],
    ['Bank connections', '/connections', /Could not load bank connections/],
    ['Account security', '/account/security', /Could not load your account/],
    ['Commitments', '/commitments', /Could not load the server's reporting date/],
    ['the matching rules', '/admin/rules', PERMISSIONS],
    ['a commitment', '/commitments/c1', PERMISSIONS],
  ])('%s says it itself, so the line is not added', async (_, path, own) => {
    open(path, '500')
    await screen.findByText(own)
    await act(() => new Promise<void>((r) => setTimeout(r, 900)))
    expect(line()).not.toBeInTheDocument()
    expect(spoken()).not.toContain(ME_UNREAD)
  })

  it('is spoken once also on a way back through Home', async () => {
    open('/merchants', '403')
    await waitFor(() => expect(spoken()).toContain(ME_UNREAD), { timeout: 3000 })
    const said: string[] = []
    const region = document.querySelector('[data-announcer="polite"]')!
    const seen = new MutationObserver(() => said.push(region.textContent ?? ''))
    seen.observe(region, { childList: true, subtree: true, characterData: true })
    await userEvent.click(screen.getAllByRole('link', { name: 'Home' })[0]!)
    await screen.findByText(/Home not loaded/)
    expect(line()).not.toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('link', { name: 'Month' })[0]!)
    await waitFor(() => expect(line()).toBeInTheDocument())
    await act(() => new Promise<void>((r) => setTimeout(r, 900)))
    seen.disconnect()
    expect(said.filter((t) => t.includes(ME_UNREAD))).toEqual([])
  })

  it('says Trying again while a press is answered, keeps the focus, and speaks again when it fails too', async () => {
    let held: Promise<void> = Promise.resolve()
    installApi({ ...signedIn(undefined, GRANTS), ...ROUTES, 'GET /api/v1/me': () => held.then(() => fail(500, 'internal', 'boom')) })
    const client = makeQueryClient()
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
    renderApp('/merchants', client)
    await waitFor(() => expect(spoken()).toContain(ME_UNREAD), { timeout: 3000 })
    const said: string[] = []
    const region = document.querySelector('[data-announcer="polite"]')!
    const seen = new MutationObserver(() => said.push(region.textContent ?? ''))
    seen.observe(region, { childList: true, subtree: true, characterData: true })
    // A read of /me that nobody pressed for says nothing.
    await act(() => client.refetchQueries({ queryKey: ['me'] }))
    await act(() => new Promise<void>((r) => setTimeout(r, 900)))
    expect(said.filter((t) => t.includes(ME_UNREAD))).toEqual([])
    let answer = () => {}
    held = new Promise<void>((r) => void (answer = r))
    const button = within(line()!.closest<HTMLElement>('[data-me-unread]')!).getByRole('button', { name: 'Try again' })
    await userEvent.click(button)
    await waitFor(() => expect(button).toHaveAccessibleName('Trying again…'))
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveFocus()
    answer()
    await waitFor(() => expect(button).toHaveAccessibleName('Try again'))
    expect(button).toHaveFocus()
    await waitFor(() => expect(said.filter((t) => t.includes(ME_UNREAD))).toHaveLength(1))
    seen.disconnect()
  })

  it('is not there while /me is slow', async () => {
    installApi({ ...signedIn(undefined, GRANTS), ...ROUTES, 'GET /api/v1/me': () => new Promise<never>(() => {}) })
    renderApp('/merchants', makeQueryClient())
    await screen.findByRole('heading', { level: 1, name: 'Merchants' })
    await act(() => new Promise<void>((r) => setTimeout(r, 1200)))
    expect(line()).not.toBeInTheDocument()
  })

  it('is not there when a later read of /me fails', async () => {
    let down = false
    installApi({ ...signedIn(undefined, GRANTS), ...ROUTES, 'GET /api/v1/me': () => (down ? fail(500, 'internal', 'boom') : ok(admin(GRANTS))) })
    const client = makeQueryClient()
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
    renderApp('/merchants', client)
    await screen.findByRole('button', { name: /Add merchant/ })
    down = true
    await act(() => client.refetchQueries({ queryKey: ['me'] }))
    await waitFor(() => expect(client.getQueryState(['me'])?.status).toBe('error'))
    await act(() => new Promise<void>((r) => setTimeout(r, 700)))
    expect(line()).not.toBeInTheDocument()
  })
})

describe.each([
  ['A transaction on a phone', '/transactions/t1', false],
  ['Transactions', '/transactions', true],
  ['Accounts', '/accounts', true],
])('%s while /me is slow', (_, path, desktop) => {
  it('shows and speaks the loading sign after a second, and takes it away with the answer', async () => {
    if (!desktop) vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }))
    let answer = () => {}
    const held = new Promise<void>((r) => void (answer = r))
    installApi({ ...signedIn(undefined, GRANTS), ...ROUTES, 'GET /api/v1/me': () => held.then(() => ok(admin(GRANTS))) })
    renderApp(path, makeQueryClient())
    const sign = () => screen.queryByText('Loading your permissions…', { ignore: '[data-announcer]' })
    await screen.findByRole('heading', { level: 1 })
    expect(sign()).not.toBeInTheDocument()
    await waitFor(() => expect(sign()).toBeInTheDocument(), { timeout: 3000 })
    await waitFor(() => expect(document.querySelector('[data-announcer="polite"]')).toHaveTextContent('Loading your permissions…'))
    answer()
    await waitFor(() => expect(sign()).not.toBeInTheDocument())
  })
})

describe('Commitments when /me fails', () => {
  it.each(FAILURES)('lists every commitment after %s and offers Try again', async (kind) => {
    const { calls, up } = open('/commitments', kind)
    const note = await screen.findByTestId('commitments-no-today')
    expect(await screen.findByRole('table')).toHaveTextContent('Hosting')
    expect(screen.queryByText(/Loading the commitments/)).not.toBeInTheDocument()
    await settled(calls)
    up()
    await userEvent.click(within(note).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByTestId('commitments-no-today')).not.toBeInTheDocument())
  })
})

describe('Create a token when /me fails', () => {
  it.each(FAILURES)('says after %s that the role could not be read, and recovers with Try again', async (kind) => {
    const { calls, up } = open('/account/tokens', kind)
    await userEvent.click(await screen.findByRole('button', { name: 'Create token' }))
    const sheet = await screen.findByRole('dialog')
    const words = /Could not load what your role allows/
    await within(sheet).findByText(words)
    await settled(calls)
    up()
    await userEvent.click(within(sheet).getByRole('button', { name: 'Try again' }))
    expect(await within(sheet).findByRole('group', { name: 'May do' })).toBeInTheDocument()
    expect(within(sheet).queryByText(words)).not.toBeInTheDocument()
  })
})
