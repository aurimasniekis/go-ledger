import { onlineManager, QueryClient } from '@tanstack/react-query'
import { act, screen, within, waitFor } from '@testing-library/react'
import { plainText } from '@/test/plain-text'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { waitClickable } from '@/test/clickable'
import { ALL_GRANTS, fail, installApi, none, ok, renderApp, signedIn } from '@/test/fake-api'
import { tx } from '@/features/bank-data/fixtures'
import { alias, merchant } from './fixtures'
import { usageText } from './merchant-detail'
import { GROUP_SEPARATOR as G } from '@/lib/format'

beforeAll(() => {
  // Radix DropdownMenu (the record's ⋯ menu) needs these in jsdom.
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
})

/** Opens the record's ⋯ menu and chooses an item. */
async function choose(user: ReturnType<typeof userEvent.setup>, item: string, name = 'Lidl') {
  await user.click(await screen.findByRole('button', { name: 'Actions for ' + name }))
  await user.click(await screen.findByRole('menuitem', { name: item }))
}

afterEach(() => {
  act(() => onlineManager.setOnline(true))
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const LIDL = merchant('L00', 'Lidl', { aliases: [alias('L01', 'Lidl'), alias('L02', 'Lidl Vilnius', { origin: 'decision' })] })
const MAXIMA = merchant('M00', 'Maxima')
const OLD = merchant('O00', 'Old shop', { archived: true, archived_at: '2026-11-20T10:00:00Z' })
const page = (items: unknown[]) => ok({ items, next_cursor: null })
const etag = (m: { version: number }) => ({ 'If-Match': `"${m.version}"` })

function routes(extra: Parameters<typeof installApi>[0] = {}, grants = ALL_GRANTS) {
  return { ...signedIn(undefined, grants), 'GET /api/v1/merchants': page([LIDL, MAXIMA]), ['GET /api/v1/merchants/' + MAXIMA.id]: ok(MAXIMA), 'GET /api/v1/transactions': page([]), ...extra }
}

// A 404 that is not Ledger's: a proxy with no route to it, or somebody else's error body.
const foreign = [
  ['without an error body', () => ({ status: 404, json: {} })],
  ['with another code', () => fail(404, 'route_not_found', 'no route')],
] as const

describe('merchants list', () => {
  it('lists active merchants with their other aliases, linking to the record, and asks for archived ones only on request', async () => {
    const user = userEvent.setup()
    const calls = installApi(routes())
    renderApp('/merchants')
    const list = await screen.findByRole('table', { name: /^Merchants/ })
    expect(within(list).getByRole('link', { name: 'Lidl' })).toHaveAttribute('href', '/merchants/' + LIDL.id)
    expect(within(list).getByRole('row', { name: /^Lidl/ })).toHaveTextContent(/Lidl\s*No category\s*No labels\s*0\s*2\s*Lidl Vilnius/)
    expect(calls.find((c) => c.path === '/api/v1/merchants')!.query.get('archived')).toBeNull()
    await user.click(screen.getByLabelText('Show archived and merged merchants'))
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/merchants' && c.query.get('archived') === 'true')).toBe(true))
  })

  it('filters by an alias', async () => {
    const user = userEvent.setup()
    installApi(routes())
    renderApp('/merchants')
    await screen.findByRole('table', { name: /^Merchants/ })
    await user.type(screen.getByLabelText('Find a merchant by name or alias'), 'vilnius')
    const list = screen.getByRole('table', { name: /^Merchants/ })
    expect(within(list).getAllByRole('row')).toHaveLength(2)
    expect(within(list).queryByText('Maxima')).toBeNull()
  })

  it('lists the records as a feed on a phone', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    installApi(routes())
    renderApp('/merchants')
    const feed = await screen.findByRole('list', { name: 'merchants' })
    expect(within(feed).getByRole('link', { name: 'Lidl' })).toHaveAttribute('href', '/merchants/' + LIDL.id)
    expect(within(feed).getByText('Also matched as: Lidl Vilnius')).toBeInTheDocument()
  })

  it('finds a name typed with different case, spacing or composition of accents, by name or alias', async () => {
    const user = userEvent.setup()
    const SKODA = merchant('S00', 'Škoda  Auto', { aliases: [alias('S01', 'Škoda Auto')] })
    installApi(routes({ 'GET /api/v1/merchants': page([LIDL, SKODA]) }))
    renderApp('/merchants')
    await screen.findByRole('table', { name: /^Merchants/ })
    const find = screen.getByLabelText('Find a merchant by name or alias')
    for (const q of ['ŠKODA', 'S\u{30C}koda  auto', 'škoda']) {
      await user.clear(find)
      await user.type(find, q)
      const list = screen.getByRole('table', { name: /^Merchants/ })
      expect(within(list).getAllByRole('row')).toHaveLength(2)
      expect(within(list).getByRole('link', { name: /Škoda/ })).toBeInTheDocument()
    }
  })

  it('offers no change without merchants:write, and no list without merchants:read', async () => {
    installApi(routes({}, ['merchants:read']))
    const { unmount } = renderApp('/merchants')
    await screen.findByRole('table', { name: /^Merchants/ })
    expect(screen.queryByRole('button', { name: 'Add merchant' })).toBeNull()
    expect(screen.getByText(/does not hold merchants:write/)).toBeInTheDocument()
    unmount()
    installApi(routes({}, ['commitments:read']))
    renderApp('/merchants')
    expect(await screen.findByText(/does not hold merchants:read/)).toBeInTheDocument()
  })

  it('adds a merchant while the list cannot be read, and the failed panel claims nothing about it', async () => {
    const user = userEvent.setup()
    installApi(routes({ 'GET /api/v1/merchants': fail(400, 'list_failed', 'the list could not be read'), 'POST /api/v1/merchants': ok(merchant('N00', 'Iki'), 201) }))
    renderApp('/merchants')
    expect(await screen.findByText('Could not load merchants')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add merchant' }))
    const dlg = await screen.findByRole('dialog', { name: 'Add a merchant' })
    await user.type(within(dlg).getByLabelText('Display name'), 'Iki{Enter}')
    expect(await screen.findByText('Iki was added.')).toBeInTheDocument()
    expect(await screen.findByText('Could not load merchants')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('Nothing was changed')
  })

  it('says so when Ledger cannot be reached', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/merchants': () => {
        throw new TypeError('offline')
      },
    })
    renderApp('/merchants', new QueryClient({ defaultOptions: { queries: { retry: false } } }))
    expect(await screen.findByText(/no connection to the server/)).toBeInTheDocument()
  })

  it('shows a name another merchant already has against the field, and keeps the dialog open', async () => {
    const user = userEvent.setup()
    installApi(routes({ 'POST /api/v1/merchants': fail(409, 'merchant_alias_taken', 'the alias belongs to another merchant') }))
    renderApp('/merchants')
    await user.click(await screen.findByRole('button', { name: 'Add merchant' }))
    const dlg = await screen.findByRole('dialog', { name: 'Add a merchant' })
    await user.type(within(dlg).getByLabelText('Display name'), 'Lidl{Enter}')
    expect(await within(dlg).findByText(/Another merchant already has this name/)).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Add a merchant' })).toBeInTheDocument()
  })
})

describe('merchant record', () => {
  const rec = (over = {}) => ({ ...LIDL, ...over })

  it('on a phone puts Rename and ⋯ first and Merge after them, in that order in the page too', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    installApi(routes({ ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL) }))
    renderApp('/merchants/' + LIDL.id)
    const rename = await screen.findByRole('button', { name: 'Rename' })
    const menu = screen.getByRole('button', { name: 'Actions for Lidl' })
    const merge = screen.getByRole('button', { name: 'Merge another merchant into this one' })
    expect(rename.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(menu.compareDocumentPosition(merge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('on a wide screen keeps Rename, Merge, then ⋯, and puts the updated stamp in the description line', async () => {
    installApi(routes({ ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL) }))
    renderApp('/merchants/' + LIDL.id)
    const h1 = await screen.findByRole('heading', { name: 'Lidl', level: 1 })
    const merge = screen.getByRole('button', { name: 'Merge another merchant into this one' })
    expect(merge.compareDocumentPosition(screen.getByRole('button', { name: 'Actions for Lidl' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Not between the breadcrumb and the name: inside the header, after the identifier and version.
    const header = h1.closest('header')!
    expect(header).toHaveTextContent(/version 1 · updated \d{4}-\d{2}-\d{2}/)
    expect(screen.queryByText(/^Updated /)).toBeNull()
  })

  it('renames with If-Match and shows the result only after the server accepted it', async () => {
    const user = userEvent.setup()
    let current = LIDL
    const calls = installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: () => ok(current),
        ['PATCH /api/v1/merchants/' + LIDL.id]: (req) => {
          expect(req.headers['If-Match']).toBe('"1"')
          current = rec({ display_name: 'Lidl Lietuva', version: 2 })
          return ok(current)
        },
      }),
    )
    renderApp('/merchants/' + LIDL.id)
    await screen.findByRole('heading', { name: 'Lidl', level: 1 })
    await user.click(screen.getByRole('button', { name: 'Rename' }))
    const dlg = await screen.findByRole('dialog', { name: 'Rename Lidl' })
    const input = within(dlg).getByLabelText('Display name')
    await user.clear(input)
    await user.type(input, 'Lidl Lietuva{Enter}')
    expect(await screen.findByText('Renamed to Lidl Lietuva.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /Lidl Lietuva/, level: 1 })).toBeInTheDocument()
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ display_name: 'Lidl Lietuva' })
  })

  it('shows moments as ISO date and UTC time, never raw RFC 3339, and states the alias rule as it is (no accent folding)', async () => {
    installApi(routes({ ['GET /api/v1/merchants/' + LIDL.id]: ok(rec({ created_at: '2026-11-22T15:10:28.078284856Z', updated_at: '2026-11-22T15:11:03.5Z', aliases: [alias('L01', 'Lidl', { created_at: '2026-11-22T15:10:28.078284856Z' })] })) }))
    renderApp('/merchants/' + LIDL.id)
    await screen.findByRole('heading', { name: 'Lidl', level: 1 })
    const page = (document.body.textContent ?? '').replace(/\xa0/g, ' ') // the no-break space before "UTC" reads as a space
    expect(page).toContain('created 2026-11-22 15:10 UTC · changed 2026-11-22 15:11 UTC')
    expect(page).toContain('added by you, 2026-11-22 15:10 UTC')
    expect(page).not.toMatch(/\.\d{3,}Z/)
    expect(page).toContain('ignoring capital letters and extra spaces; accents and other characters must match exactly')
    expect(page).not.toMatch(/ignoring case, spacing and accents/)
  })

  it('reloads and says nothing changed on a version conflict', async () => {
    const user = userEvent.setup()
    let reads = 0
    installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: () => (++reads, ok(reads > 1 ? rec({ version: 5, display_name: 'Lidl (renamed elsewhere)' }) : LIDL)),
        ['PATCH /api/v1/merchants/' + LIDL.id]: fail(409, 'version_conflict', 'stale', { reconciliation: { current_version: 5 } }),
      }),
    )
    renderApp('/merchants/' + LIDL.id)
    await user.click(await screen.findByRole('button', { name: 'Rename' }))
    const dlg = await screen.findByRole('dialog')
    await user.type(within(dlg).getByLabelText('Display name'), ' x{Enter}')
    expect(await within(dlg).findByText(/changed elsewhere.*Nothing was changed/)).toBeInTheDocument()
    // The page behind the open dialog is reloaded (it is inert, hence hidden: true).
    expect(await screen.findByRole('heading', { name: /renamed elsewhere/, level: 1, hidden: true })).toBeInTheDocument()
  })

  it('finishes a rename that was stored when its answer was lost', async () => {
    const user = userEvent.setup()
    let current = LIDL
    installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: () => ok(current),
        ['PATCH /api/v1/merchants/' + LIDL.id]: (r) => {
          if (r.headers['If-Match'] !== `"${current.version}"`) return fail(409, 'version_conflict', 'stale')
          current = rec({ version: current.version + 1, display_name: (r.body as { display_name: string }).display_name })
          throw new TypeError('Failed to fetch')
        },
      }),
    )
    renderApp('/merchants/' + LIDL.id)
    await user.click(await screen.findByRole('button', { name: 'Rename' }))
    const dlg = within(await screen.findByRole('dialog'))
    await user.type(dlg.getByLabelText('Display name'), ' x{Enter}')
    await dlg.findByText(/^Not confirmed/)
    await user.type(dlg.getByLabelText('Display name'), 'y{Enter}')
    expect(await dlg.findByText('Your earlier save was stored. What you changed after it is not saved yet: save again.')).toBeInTheDocument()
    await user.type(dlg.getByLabelText('Display name'), '{Enter}')
    await dlg.findByText(/^Not confirmed/)
    await user.click(dlg.getByRole('button', { name: 'Save name' }))
    expect(await screen.findByText('Renamed to Lidl xy.')).toBeInTheDocument()
  })

  it('adds an alias, and shows merchant_alias_taken without adding it', async () => {
    const user = userEvent.setup()
    let n = 0
    let current = LIDL
    installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: () => ok(current),
        ['POST /api/v1/merchants/' + LIDL.id + '/aliases']: (req) => {
          if (++n === 1) return fail(409, 'merchant_alias_taken', 'taken')
          current = rec({ aliases: [...LIDL.aliases, alias('L03', (req.body as { name: string }).name)] })
          return ok(current)
        },
      }),
    )
    renderApp('/merchants/' + LIDL.id)
    const input = await screen.findByLabelText('Add an alias')
    await user.type(input, 'Maxima{Enter}')
    expect(await screen.findByText(/Another merchant already has this name or alias/)).toBeInTheDocument()
    await user.clear(input)
    await user.type(input, 'Lidl Kaunas{Enter}')
    expect(await screen.findByText('The alias Lidl Kaunas was added.')).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'aliases' })).getByText('Lidl Kaunas')).toBeInTheDocument()
  })

  it('removes an alias and offers to undo it', async () => {
    const user = userEvent.setup()
    const calls = installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL),
        ['DELETE /api/v1/merchants/' + LIDL.id + '/aliases/' + LIDL.aliases[1]!.id]: ok(rec({ aliases: [LIDL.aliases[0]] })),
        ['POST /api/v1/merchants/' + LIDL.id + '/aliases']: ok(LIDL),
      }),
    )
    renderApp('/merchants/' + LIDL.id)
    await user.click(await screen.findByRole('button', { name: 'Remove the alias Lidl Vilnius' }))
    expect(await screen.findByText(/The alias Lidl Vilnius was removed.*Undo adds it back as an alias you added/)).toBeInTheDocument()
    const undoButton = screen.getByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await user.click(undoButton)
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/aliases'))?.body).toEqual({ name: 'Lidl Vilnius' }))
  })

  it('moves focus to the notice after a rename, not back to the button that opened the dialog', async () => {
    const user = userEvent.setup()
    installApi(routes({ ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL), ['PATCH /api/v1/merchants/' + LIDL.id]: ok(rec({ display_name: 'Lidl Lietuva', version: 2 })) }))
    renderApp('/merchants/' + LIDL.id)
    await user.click(await screen.findByRole('button', { name: 'Rename' }))
    const dlg = await screen.findByRole('dialog', { name: 'Rename Lidl' })
    await user.clear(within(dlg).getByLabelText('Display name'))
    await user.type(within(dlg).getByLabelText('Display name'), 'Lidl Lietuva{Enter}')
    const notice = (await screen.findByText('Renamed to Lidl Lietuva.')).closest('[role="status"]')!
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(notice))
  })

  it('drops a merchant’s notice and its Undo when the browser goes back over several entries to another merchant', async () => {
    const user = userEvent.setup()
    installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL),
        ['POST /api/v1/merchants/' + LIDL.id + '/archive']: ok(rec({ archived: true, archived_at: '2026-11-22T10:00:00Z', version: 2 })),
      }),
    )
    const { history } = renderApp('/merchants/' + MAXIMA.id)
    await screen.findByRole('heading', { name: 'Maxima' })
    act(() => history.push('/merchants'))
    await screen.findByRole('heading', { name: 'Merchants' })
    act(() => history.push('/merchants/' + LIDL.id))
    await choose(user, 'Archive')
    await screen.findByText(/Lidl is archived\. Everything that refers to it is kept/)
    act(() => history.go(-2))
    await screen.findByRole('heading', { name: 'Maxima' })
    expect(screen.queryByText(/Lidl is archived/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull()
  })

  it('returns focus to the opening button when a dialog is cancelled', async () => {
    const user = userEvent.setup()
    installApi(routes({ ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL) }))
    renderApp('/merchants/' + LIDL.id)
    const open = await screen.findByRole('button', { name: 'Rename' })
    await user.click(open)
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(document.activeElement).toBe(open))
  })

  it('returns focus to the opener when a dialog is cancelled while an older notice is showing', async () => {
    const user = userEvent.setup()
    installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL),
        ['POST /api/v1/merchants/' + LIDL.id + '/archive']: ok(rec({ archived: true, archived_at: '2026-11-22T10:00:00Z', version: 2 })),
        ['POST /api/v1/merchants/' + LIDL.id + '/unarchive']: ok(LIDL),
      }),
    )
    renderApp('/merchants/' + LIDL.id)
    await choose(user, 'Archive')
    await screen.findByText(/Lidl is archived\. Everything that refers to it is kept/)
    const open = screen.getByRole('button', { name: 'Rename' })
    await user.click(open)
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(open))
  })

  it('after a rename notice, Escape on the next dialog still returns focus to its opener', async () => {
    const user = userEvent.setup()
    let current = LIDL
    installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: () => ok(current),
        ['PATCH /api/v1/merchants/' + LIDL.id]: () => {
          current = rec({ display_name: 'Lidl Lietuva', version: 2 })
          return ok(current)
        },
      }),
    )
    renderApp('/merchants/' + LIDL.id)
    await user.click(await screen.findByRole('button', { name: 'Rename' }))
    const dlg = await screen.findByRole('dialog', { name: 'Rename Lidl' })
    await user.clear(within(dlg).getByLabelText('Display name'))
    await user.type(within(dlg).getByLabelText('Display name'), 'Lidl Lietuva{Enter}')
    await screen.findByText('Renamed to Lidl Lietuva.')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const open = screen.getByRole('button', { name: 'Rename' })
    await user.click(open)
    const second = await screen.findByRole('dialog')
    expect(within(second).getByLabelText('Display name')).toHaveValue('Lidl Lietuva')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(open))
  })

  it('keeps focus on the Saving status while an Undo is pending, then on the new notice', async () => {
    const user = userEvent.setup()
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL),
        ['POST /api/v1/merchants/' + LIDL.id + '/archive']: ok(rec({ archived: true, archived_at: '2026-11-22T10:00:00Z', version: 2 })),
        ['POST /api/v1/merchants/' + LIDL.id + '/unarchive']: async () => {
          await gate
          return ok(LIDL)
        },
      }),
    )
    renderApp('/merchants/' + LIDL.id)
    await choose(user, 'Archive')
    const undoButton = await screen.findByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await user.click(undoButton)
    const saving = await screen.findByText(/Saving… this change is not confirmed until the server answers/)
    await waitFor(() => expect(document.activeElement).toBe(saving))
    release()
    const notice = (await screen.findByText('Lidl is active again.')).closest('[role="status"]')!
    await waitFor(() => expect(document.activeElement).toBe(notice))
  })

  it('says that an Undo refused because the merchant changed since its notice so', async () => {
    const user = userEvent.setup()
    installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL),
        ['POST /api/v1/merchants/' + LIDL.id + '/archive']: ok(rec({ archived: true, archived_at: '2026-11-22T10:00:00Z', version: 2 })),
        ['POST /api/v1/merchants/' + LIDL.id + '/unarchive']: fail(409, 'version_conflict', 'changed'),
      }),
    )
    renderApp('/merchants/' + LIDL.id)
    await choose(user, 'Archive')
    const undoButton = await screen.findByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await user.click(undoButton)
    expect(await screen.findByText(/has changed since that notice\. It is reloaded: check it and try again\. Nothing was changed\./)).toBeInTheDocument()
  })

  it('moves focus to the problem when an Undo is refused', async () => {
    const user = userEvent.setup()
    installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL),
        ['POST /api/v1/merchants/' + LIDL.id + '/archive']: ok(rec({ archived: true, archived_at: '2026-11-22T10:00:00Z', version: 2 })),
        ['POST /api/v1/merchants/' + LIDL.id + '/unarchive']: fail(409, 'merchant_archived', 'archived'),
      }),
    )
    renderApp('/merchants/' + LIDL.id)
    await choose(user, 'Archive')
    const undoButton = await screen.findByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await user.click(undoButton)
    const problem = await screen.findByText(/Nothing was changed/)
    await waitFor(() => expect(document.activeElement).toBe(problem.closest('[role="alert"]')))
  })

  it('archives with Undo, and only says so after the server answered', async () => {
    const user = userEvent.setup()
    let current = LIDL
    installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: () => ok(current),
        ['POST /api/v1/merchants/' + LIDL.id + '/archive']: (req) => {
          expect(req.headers['If-Match']).toBe('"1"')
          current = rec({ archived: true, archived_at: '2026-11-22T10:00:00Z', version: 2 })
          return ok(current)
        },
        ['POST /api/v1/merchants/' + LIDL.id + '/unarchive']: ok(LIDL),
      }),
    )
    renderApp('/merchants/' + LIDL.id)
    await choose(user, 'Archive')
    expect(await screen.findByText(/Lidl is archived\. Everything that refers to it is kept/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Merge another merchant into this one' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Actions for Lidl' }))
    expect(await screen.findByRole('menuitem', { name: 'Unarchive' })).toBeInTheDocument()
  })

  it('keeps the merchant and says why when it is in use', async () => {
    const user = userEvent.setup()
    installApi(routes({ ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL), ['DELETE /api/v1/merchants/' + LIDL.id]: fail(409, 'merchant_in_use', 'in use') }))
    renderApp('/merchants/' + LIDL.id)
    await choose(user, 'Delete')
    const dlg = await screen.findByRole('alertdialog')
    await user.click(within(dlg).getByRole('button', { name: 'Delete Lidl' }))
    expect(await within(dlg).findByText(/still refer to this merchant, so it cannot be deleted/)).toBeInTheDocument()
  })

  it('returns focus to the ⋯ button when Delete is cancelled', async () => {
    const user = userEvent.setup()
    installApi(routes({ ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL) }))
    renderApp('/merchants/' + LIDL.id)
    await choose(user, 'Delete')
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for Lidl' })).toHaveFocus())
  })

  it('deletes an unused merchant and returns to the list', async () => {
    const user = userEvent.setup()
    const calls = installApi(routes({ ['GET /api/v1/merchants/' + MAXIMA.id]: ok(MAXIMA), ['DELETE /api/v1/merchants/' + MAXIMA.id]: none() }))
    renderApp('/merchants/' + MAXIMA.id)
    await choose(user, 'Delete', 'Maxima')
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete Maxima' }))
    const heading = await screen.findByRole('heading', { name: 'Merchants', level: 1 })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(calls.find((c) => c.method === 'DELETE')!.headers).toMatchObject(etag(MAXIMA))
  })

  it('says the result is unknown after a 500 on delete, never that nothing changed', async () => {
    const user = userEvent.setup()
    installApi(routes({ ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL), ['DELETE /api/v1/merchants/' + LIDL.id]: fail(500, 'internal', 'boom') }))
    renderApp('/merchants/' + LIDL.id)
    await choose(user, 'Delete')
    const dlg = await screen.findByRole('alertdialog')
    await user.click(within(dlg).getByRole('button', { name: 'Delete Lidl' }))
    expect(await within(dlg).findByText('Not confirmed: boom. It is not known whether the merchant was deleted: check the list of merchants before you try again.')).toBeInTheDocument()
    expect(within(dlg).queryByText(/Nothing was changed/)).toBeNull()
  })

  it('focuses the list heading only when arriving with the delete flag, not on a plain visit', async () => {
    installApi(routes({ ['GET /api/v1/merchants']: ok({ items: [LIDL], next_cursor: null }) }))
    renderApp('/merchants')
    const heading = await screen.findByRole('heading', { name: 'Merchants', level: 1 })
    expect(document.activeElement).not.toBe(heading)
  })

  it('previews what a merge moves, needs an acknowledgement that it cannot be undone, then merges with If-Match of the remaining merchant', async () => {
    const user = userEvent.setup()
    const calls = installApi(
      routes({
        ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL),
        ['POST /api/v1/merchants/' + LIDL.id + '/merge']: ok({
          merchant: rec({ aliases: [...LIDL.aliases, ...MAXIMA.aliases], version: 2 }),
          moved: { aliases: 1, decisions: 2, enrichments: 3, categories: 1, labels: 2 },
          kept: 1,
        }),
      }),
    )
    renderApp('/merchants/' + LIDL.id)
    await user.click(await screen.findByRole('button', { name: 'Merge another merchant into this one' }))
    const dlg = await screen.findByRole('dialog', { name: /Merge another merchant into Lidl/ })
    const merge = within(dlg).getByRole('button', { name: 'Merge' })
    expect(merge).toBeDisabled()
    // The merchant being merged is not offered as its own source.
    const select = within(dlg).getByLabelText('Merchant to merge into this one')
    expect(within(select).queryByRole('option', { name: 'Lidl' })).toBeNull()
    await user.selectOptions(select, MAXIMA.id)
    const preview = within(dlg).getByLabelText('What the merge does')
    expect(preview).toHaveTextContent('Maxima will be merged into Lidl, which remains.')
    expect(preview).toHaveTextContent('Its 1 alias moves to Lidl: Maxima.')
    expect(preview).toHaveTextContent('A merge cannot be undone in place.')
    expect(merge).toBeDisabled()
    await user.click(within(dlg).getByLabelText('I understand this merge cannot be undone in place.'))
    await user.click(merge)
    expect(await screen.findByText(/Maxima was merged into Lidl and archived\. Moved: 1 alias, 2 decisions, 3 source answers, 1 category and 2 label assignments\..*: 1\. This cannot be undone in place/)).toBeInTheDocument()
    const req = calls.find((c) => c.method === 'POST' && c.path.endsWith('/merge'))!
    expect(req.headers['If-Match']).toBe('"1"')
    expect(req.body).toEqual({ merchant_id: MAXIMA.id, merchant_version: MAXIMA.version })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText(/Maxima was merged into Lidl/).closest('[role="status"]')))
  })

  it('shows a merge refusal and moves nothing', async () => {
    const user = userEvent.setup()
    installApi(routes({ ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL), ['POST /api/v1/merchants/' + LIDL.id + '/merge']: fail(409, 'merchant_archived', 'archived') }))
    renderApp('/merchants/' + LIDL.id)
    await user.click(await screen.findByRole('button', { name: 'Merge another merchant into this one' }))
    const dlg = await screen.findByRole('dialog')
    await user.selectOptions(within(dlg).getByLabelText('Merchant to merge into this one'), MAXIMA.id)
    await user.click(within(dlg).getByLabelText('I understand this merge cannot be undone in place.'))
    await user.click(within(dlg).getByRole('button', { name: 'Merge' }))
    expect(await within(dlg).findByText(/archived or merged.*Nothing was changed/)).toBeInTheDocument()
  })

  it('shows a merged merchant read-only, pointing at the remaining one', async () => {
    const merged = rec({ archived: true, merged_into: MAXIMA.id })
    installApi(routes({ ['GET /api/v1/merchants/' + LIDL.id]: ok(merged) }))
    renderApp('/merchants/' + LIDL.id)
    expect(await screen.findByText(/was merged into/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'another merchant' })).toHaveAttribute('href', '/merchants/' + MAXIMA.id)
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Remove the alias/ })).toBeNull()
  })

  it.each(foreign)('does not call a merchant not found on a 404 %s', async (_, reply) => {
    installApi(routes({ ['GET /api/v1/merchants/' + OLD.id]: reply }))
    renderApp('/merchants/' + OLD.id)
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Merchant not found' })).not.toBeInTheDocument()
  })

  it('says when there is no such merchant', async () => {
    installApi(routes({ ['GET /api/v1/merchants/' + OLD.id]: fail(404, 'not_found', 'no merchant') }))
    renderApp('/merchants/' + OLD.id)
    expect(await screen.findByRole('heading', { name: 'Merchant not found' })).toBeInTheDocument()
  })
})

describe('merchant usage, category and labels (ADR-0105)', () => {
  const FOOD = { id: '01JD3Y4C8V9M2Q7W5R6T0XZF00', name: 'Food' }
  const WEEKLY = { id: '01JD3Y4C8V9M2Q7W5R6T0XZL00', name: 'Weekly shop' }
  const USED = merchant('U00', 'Iki', { usage: { transactions: 1234, decisions: 2, assignments: 3, merged_merchants: 1 }, category: FOOD, labels: [WEEKLY, { id: '01JD3Y4C8V9M2Q7W5R6T0XZL01', name: 'Cash' }] })

  it('lists the category, labels and counted transactions of each merchant', async () => {
    installApi(routes({ 'GET /api/v1/merchants': page([USED, MAXIMA]) }))
    renderApp('/merchants')
    const table = await screen.findByRole('table', { name: /^Merchants/ })
    for (const h of ['Category', 'Labels', 'Transactions']) expect(within(table).getByRole('columnheader', { name: h })).toBeInTheDocument()
    const iki = within(table).getByRole('row', { name: /^Iki/ })
    expect(within(iki).getByTestId('merchant-category')).toHaveTextContent('Food')
    expect(within(iki).getByTestId('merchant-labels')).toHaveTextContent('Weekly shop, Cash')
    expect(within(iki).getByTestId('merchant-transactions')).toHaveTextContent(`1 234`)
    const maxima = within(table).getByRole('row', { name: /^Maxima/ })
    expect(maxima).toHaveTextContent(/No category\s*No labels\s*0/)
  })

  it('without organisation:read leaves the category and label columns out and says why', async () => {
    const redacted = { ...USED, category: null, labels: [], organisation_redacted: true }
    installApi(routes({ 'GET /api/v1/merchants': page([redacted]) }, ALL_GRANTS.filter((g) => !g.startsWith('organisation:'))))
    renderApp('/merchants')
    const table = await screen.findByRole('table', { name: /^Merchants/ })
    expect(screen.getByTestId('merchants-organisation-redacted')).toHaveTextContent('Categories and labels are not shown: your token or role does not hold organisation:read.')
    expect(within(table).queryByRole('columnheader', { name: 'Category' })).toBeNull()
    expect(within(table).queryByRole('columnheader', { name: 'Labels' })).toBeNull()
    expect(within(table).queryByText('No category')).toBeNull()
    expect(within(table).getByTestId('merchant-transactions')).toHaveTextContent(`1 234`)
  })

  it('leaves the category and labels out when the server says organisation_redacted, though the grants hold organisation:read', async () => {
    const redacted = { ...USED, category: null, labels: [], organisation_redacted: true }
    installApi(routes({ 'GET /api/v1/merchants': page([redacted, MAXIMA]) }))
    renderApp('/merchants')
    const table = await screen.findByRole('table', { name: /^Merchants/ })
    const card = screen.getByRole('region', { name: 'Merchant records' })
    expect(within(card).getByTestId('merchants-organisation-redacted')).toHaveTextContent('Categories and labels are not shown')
    expect(within(table).queryByRole('columnheader', { name: 'Category' })).toBeNull()
    expect(within(table).queryByRole('columnheader', { name: 'Labels' })).toBeNull()
    expect(within(within(table).getByRole('row', { name: /^Iki/ })).getByTestId('merchant-transactions')).toHaveTextContent('1 234')
  })

  it('on a phone puts the category, labels and transactions under the name, and only the transactions when redacted', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    installApi(routes({ 'GET /api/v1/merchants': page([USED, { ...MAXIMA, organisation_redacted: false, usage: { ...MAXIMA.usage, transactions: 1 } }]) }))
    renderApp('/merchants')
    const feed = await screen.findByTestId('merchants-feed')
    const metas = within(feed).getAllByTestId('merchant-meta').map((p) => p.textContent)
    expect(metas).toEqual([`Food·Weekly shop, Cash·1${G}234 transactions`, 'No category·No labels·1 transaction'])
  })

  it('on a phone without organisation:read shows only the transactions', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    installApi(routes({ 'GET /api/v1/merchants': page([{ ...MAXIMA, organisation_redacted: true }]) }, ALL_GRANTS.filter((g) => !g.startsWith('organisation:'))))
    renderApp('/merchants')
    const feed = await screen.findByTestId('merchants-feed')
    expect(within(feed).getByTestId('merchant-meta').textContent).toBe('No transactions')
  })

  it('words the usage: what blocks a delete, and the transactions that block nothing', () => {
    expect(plainText(usageText(USED.usage))).toBe(`Referred to by 2 decisions of yours, 3 category and label assignments and 1 merged merchant; 1${G}234 booked transactions resolve to it.`)
    expect(plainText(usageText({ transactions: 1, decisions: 1, assignments: 0, merged_merchants: 0 }))).toBe('Referred to by 1 decision of yours; 1 booked transaction resolves to it.')
    expect(plainText(usageText({ transactions: 0, decisions: 0, assignments: 0, merged_merchants: 0 }))).toBe('Nothing refers to it; no booked transaction resolves to it.')
  })

  it('shows the usage on the record and in the Delete dialog', async () => {
    const user = userEvent.setup()
    installApi(routes({ ['GET /api/v1/merchants/' + USED.id]: ok(USED) }))
    renderApp('/merchants/' + USED.id)
    const usage = await screen.findByTestId('merchant-usage')
    expect(usage).toHaveTextContent(`Referred to by 2 decisions of yours, 3 category and label assignments and 1 merged merchant; 1 234 booked transactions resolve to it.`)
    // The count is its own element, so its group separator keeps a visible gap (components/count.tsx).
    expect(Array.from(usage.querySelectorAll('.tabular-nums'), (e) => e.textContent)).toContain('1' + G + '234')
    await choose(user, 'Delete', 'Iki')
    const dialog = await screen.findByRole('alertdialog')
    // Something blocks the delete: the refusal leads, with what to do instead.
    expect(dialog.textContent).toMatch(/^.*Deleting Iki will be refused: it is referred to by 2 decisions of yours, 3 category and label assignments and 1 merged merchant\. Archive it or merge it instead\./)
    expect(dialog.textContent).not.toContain('It is refused while')
    // The transactions part of the usage follows the refusal (ADR-0104 item 3).
    expect(dialog).toHaveTextContent('Deleting cannot be undone. 1 234 booked transactions resolve to it.')
  })

  it('says no booked transaction resolves when the refusal is the only usage', async () => {
    const user = userEvent.setup()
    installApi(routes({ ['GET /api/v1/merchants/' + USED.id]: ok({ ...USED, usage: { ...USED.usage, transactions: 0 } }) }))
    renderApp('/merchants/' + USED.id)
    await screen.findByTestId('merchant-usage')
    await choose(user, 'Delete', 'Iki')
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Deleting Iki will be refused: it is referred to by 2 decisions of yours, 3 category and label assignments and 1 merged merchant. Archive it or merge it instead. Deleting cannot be undone. No booked transaction resolves to it.')
  })

  it('says nothing blocks the delete, and lists what refers to the merchant, when nothing does', async () => {
    const user = userEvent.setup()
    installApi(routes({ ['GET /api/v1/merchants/' + MAXIMA.id]: ok(MAXIMA) }))
    renderApp('/merchants/' + MAXIMA.id)
    await choose(user, 'Delete', 'Maxima')
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Deleting cannot be undone. It is refused while a decision, an assignment or a merged merchant still refers to this merchant')
    expect(dialog).toHaveTextContent('Nothing refers to it; no booked transaction resolves to it.')
    expect(within(dialog).queryByText(/will be refused/)).toBeNull()
  })

  it('links Open in Transactions to the Transactions screen filtered by this merchant', async () => {
    installApi(routes({ ['GET /api/v1/merchants/' + USED.id]: ok(USED), 'GET /api/v1/transactions': page([]) }))
    renderApp('/merchants/' + USED.id)
    const link = await screen.findByRole('link', { name: 'Open in Transactions' })
    expect(link).toHaveAttribute('href', `/transactions?merchant_id=${USED.id}`)
  })

  it('has no Open in Transactions link without connections:read', async () => {
    installApi(routes({ ['GET /api/v1/merchants/' + USED.id]: ok(USED) }, ALL_GRANTS.filter((g) => !g.startsWith('connections:'))))
    renderApp('/merchants/' + USED.id)
    await screen.findByText(/does not hold connections:read/)
    expect(screen.queryByRole('link', { name: 'Open in Transactions' })).toBeNull()
  })

  it('lists the newest countable transactions of the merchant, five at most, with the total', async () => {
    const calls = installApi(
      routes({
        ['GET /api/v1/merchants/' + USED.id]: ok(USED),
        'GET /api/v1/transactions': page([tx('t1', { counterparty: 'IKI VILNIUS', date: '2026-11-20', amount: { amount: '-12.40', currency: 'EUR' } }), tx('t2', { counterparty: 'IKI KAUNAS', date: '2026-11-18' })]),
      }),
    )
    renderApp('/merchants/' + USED.id)
    const list = await screen.findByRole('list', { name: 'Recent transactions of Iki' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    expect(within(list).getByRole('link', { name: 'IKI VILNIUS' })).toHaveAttribute('href', '/transactions/t1')
    expect(list).toHaveTextContent('2026-11-20')
    // Two rows under a total of 1 234: fewer than five come back, so the total is not claimed.
    expect(screen.getByTestId('merchant-transactions-total')).not.toHaveTextContent('newest of')
    const q = calls.find((c) => c.path === '/api/v1/transactions')!.query
    expect(q.getAll('merchant_id')).toEqual([USED.id])
    expect(q.get('countable')).toBe('true')
    expect(q.get('limit')).toBe('5')
  })

  it.each([
    ['older than the rows listed', 0, null],
    ['one, while two rows are listed', 1, null],
    ['more than the rows listed, with fewer than five of them', 3, null],
    ['as many as the rows listed', 2, 'All 2 booked transactions.'],
  ])('never claims a total below the rows it lists (record says %s)', async (_, transactions, expected) => {
    const rows = page([tx('t1', { counterparty: 'IKI VILNIUS', date: '2026-11-20' }), tx('t2', { counterparty: 'IKI KAUNAS', date: '2026-11-18' })])
    installApi(routes({ ['GET /api/v1/merchants/' + USED.id]: ok({ ...USED, usage: { ...USED.usage, transactions } }), 'GET /api/v1/transactions': rows }))
    renderApp('/merchants/' + USED.id)
    await screen.findByRole('list', { name: 'Recent transactions of Iki' })
    const total = screen.getByTestId('merchant-transactions-total')
    if (expected) expect(total).toHaveTextContent(expected)
    else expect(total.textContent).not.toMatch(/All |Its one|newest of/)
    expect(total).toHaveTextContent('Each payment is counted once')
  })

  it('states the total once five rows come back under a higher total', async () => {
    const rows = page([1, 2, 3, 4, 5].map((i) => tx('t' + i, { counterparty: 'IKI ' + i, date: '2026-11-1' + i })))
    installApi(routes({ ['GET /api/v1/merchants/' + USED.id]: ok(USED), 'GET /api/v1/transactions': rows }))
    renderApp('/merchants/' + USED.id)
    await screen.findByRole('list', { name: 'Recent transactions of Iki' })
    expect(screen.getByTestId('merchant-transactions-total')).toHaveTextContent('The 5 newest of 1 234 booked transactions.')
  })

  it('says so when no booked transaction resolves to the merchant', async () => {
    installApi(routes({ ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL) }))
    renderApp('/merchants/' + LIDL.id)
    expect(await screen.findByText('No booked transaction resolves to this merchant yet.')).toBeInTheDocument()
  })

  it('does not list transactions without connections:read, and says why', async () => {
    const calls = installApi(routes({ ['GET /api/v1/merchants/' + USED.id]: ok(USED) }, ALL_GRANTS.filter((g) => !g.startsWith('connections:'))))
    renderApp('/merchants/' + USED.id)
    expect(await screen.findByText('Your token or role does not hold connections:read, so the transactions are not listed.')).toBeInTheDocument()
    expect(calls.some((c) => c.path === '/api/v1/transactions')).toBe(false)
  })

  it('does not read transactions for a merged merchant', async () => {
    const merged = { ...USED, archived: true, archived_at: '2026-11-20T10:00:00Z', merged_into: LIDL.id }
    const calls = installApi(routes({ ['GET /api/v1/merchants/' + USED.id]: ok(merged) }))
    renderApp('/merchants/' + USED.id)
    expect(await screen.findByText(/Its transactions now resolve to the merchant that remains/)).toBeInTheDocument()
    expect(calls.some((c) => c.path === '/api/v1/transactions')).toBe(false)
  })

  it('keeps the usage after a write that answers without it, and reloads the record', async () => {
    const user = userEvent.setup()
    let reads = 0
    // The reload after the write is held until the test releases it: the usage must stay on screen meanwhile, so the
    // write merges into the cached record rather than replacing it with one that has no usage.
    let release!: () => void
    const reloadHeld = new Promise<void>((r) => (release = r))
    installApi(
      routes({
        ['GET /api/v1/merchants/' + USED.id]: async () => {
          reads++
          if (reads > 1) await reloadHeld
          return ok(USED)
        },
        ['POST /api/v1/merchants/' + USED.id + '/archive']: ok({ ...USED, usage: undefined, category: undefined, labels: undefined, organisation_redacted: undefined, archived: true, archived_at: '2026-11-22T10:00:00Z', version: 2 }),
      }),
    )
    renderApp('/merchants/' + USED.id)
    await screen.findByTestId('merchant-usage')
    await choose(user, 'Archive', 'Iki')
    // The write is merged into the cached record before the reload starts, and the notice with Undo waits for that reload.
    await waitFor(() => expect(reads).toBeGreaterThan(1))
    expect(screen.getByTestId('merchant-usage')).toHaveTextContent(`1 234 booked transactions`)
    release()
    await screen.findByRole('button', { name: 'Undo' })
  })
})

// A merge cannot be undone in place, so the tick is for the two merchants as the form showed them.
describe('a merge when a merchant changes behind the open form', () => {
  const MERGE = 'POST /api/v1/merchants/' + LIDL.id + '/merge'
  const TICK = 'I understand this merge cannot be undone in place.'
  const done = () => ok({ merchant: { ...LIDL, version: 3 }, moved: { aliases: 1, decisions: 0, enrichments: 0, categories: 0, labels: 0 }, kept: 0 })
  const rimi = merchant('R00', 'Rimi')

  async function open(answer = done) {
    const now = { into: LIDL as typeof LIDL | null, from: MAXIMA as typeof MAXIMA | null }
    const calls = installApi(
      routes({
        'GET /api/v1/merchants': () => page([now.into, now.from, rimi].filter((m) => m && !m.archived)),
        ['GET /api/v1/merchants/' + LIDL.id]: () => (now.into ? ok(now.into) : fail(404, 'not_found', 'no such resource')),
        ['GET /api/v1/merchants/' + MAXIMA.id]: () => (now.from ? ok(now.from) : fail(404, 'not_found', 'no such resource')),
        ['GET /api/v1/merchants/' + rimi.id]: ok(rimi),
        [MERGE]: answer,
      }),
    )
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const user = userEvent.setup()
    renderApp('/merchants/' + LIDL.id, client)
    await user.click(await screen.findByRole('button', { name: 'Merge another merchant into this one' }))
    const d = await screen.findByRole('dialog')
    await within(d).findByRole('option', { name: 'Maxima' })
    await user.selectOptions(within(d).getByLabelText('Merchant to merge into this one'), MAXIMA.id)
    await user.click(within(d).getByLabelText(TICK))
    return {
      d,
      user,
      now,
      sent: () => calls.filter((c) => `${c.method} ${c.path}` === MERGE),
      /** As on focus. */
      reread: () => act(() => client.invalidateQueries()),
      press: () => user.click(within(d).getByRole('button', { name: 'Merge' })),
    }
  }
  const renamed = { ...MAXIMA, display_name: 'Maxima LT', aliases: [...MAXIMA.aliases, alias('N9', 'Maxima LT')], version: 2 }

  it('says what changed in the one to absorb, takes the tick away and sends nothing until it is ticked again', async () => {
    const s = await open()
    s.now.from = renamed
    await s.reread()
    expect(await within(s.d).findByRole('alert')).toHaveTextContent('Maxima was renamed to Maxima LT. Check what the merge does and tick the box again.')
    expect(within(s.d).getByLabelText(TICK)).not.toBeChecked()
    expect(within(s.d).getByRole('button', { name: 'Merge' })).toBeDisabled()
    expect(within(s.d).getByLabelText('What the merge does')).toHaveTextContent('Maxima LT will be merged into Lidl')
    expect(s.sent()).toHaveLength(0)
    await s.user.click(within(s.d).getByLabelText(TICK))
    expect(within(s.d).queryByRole('alert')).toBeNull()
    await s.press()
    await waitFor(() => expect(s.sent()).toHaveLength(1))
  })

  it('does the same for the one that remains, and then names the version that was shown', async () => {
    const s = await open()
    s.now.into = { ...LIDL, aliases: [...LIDL.aliases, alias('X9', 'Lidl LT')], version: 2 }
    await s.reread()
    expect(await within(s.d).findByRole('alert')).toHaveTextContent('The alias Lidl LT was added to Lidl. Check what the merge does and tick the box again.')
    expect(within(s.d).getByLabelText(TICK)).not.toBeChecked()
    expect(s.sent()).toHaveLength(0)
    await s.user.click(within(s.d).getByLabelText(TICK))
    await s.press()
    await waitFor(() => expect(s.sent()).toHaveLength(1))
    expect(s.sent()[0]!.headers['If-Match']).toBe('"2"')
  })

  it.each([
    ['archived', { ...MAXIMA, archived: true, version: 2 }, 'Maxima was archived.'],
    ['merged into a third', { ...MAXIMA, archived: true, merged_into: rimi.id, version: 2 }, 'Maxima was merged into Rimi.'],
    ['deleted', null, 'Maxima was deleted.'],
  ])('says that the one to absorb was %s, when its own reads find it', async (_, from, said) => {
    const s = await open()
    s.now.from = from
    await s.reread()
    expect(await within(s.d).findByRole('alert')).toHaveTextContent(said + ' Choose a merchant again.')
    expect(within(s.d).queryByLabelText(TICK)).toBeNull()
    expect(within(s.d).getByRole('button', { name: 'Merge' })).toBeDisabled()
    expect(s.sent()).toHaveLength(0)
  })

  it('says that the one that remains was archived, and offers no merge', async () => {
    const s = await open()
    s.now.into = { ...LIDL, archived: true, version: 2 }
    await s.reread()
    expect(await within(s.d).findByRole('alert')).toHaveTextContent('Lidl was archived. Only an active merchant can remain.')
    await s.user.click(within(s.d).getByLabelText(TICK))
    expect(within(s.d).getByRole('button', { name: 'Merge' })).toBeDisabled()
    expect(s.sent()).toHaveLength(0)
  })

  // The server checks only the version of the one that remains, and the lists on screen may be old.
  it.each([
    ['the one to absorb changed', (now: { from: unknown }) => (now.from = renamed), 'Maxima was renamed to Maxima LT. Nothing was sent.'],
    ['the one to absorb was deleted', (now: { from: unknown }) => (now.from = null), 'Maxima was deleted. Nothing was sent.'],
    ['the one that remains changed', (now: { into: unknown }) => (now.into = { ...LIDL, version: 2 }), 'Lidl was changed. Nothing was sent.'],
  ])('reads both before it sends: %s', async (_, change, said) => {
    const s = await open()
    change(s.now as never)
    await s.press()
    expect(await within(s.d).findByRole('alert')).toHaveTextContent(said)
    const tick = within(s.d).queryByLabelText(TICK)
    if (tick) expect(tick).not.toBeChecked()
    expect(s.sent()).toHaveLength(0)
  })

  const stale = (field?: string) => ({ status: 409, json: { code: 'version_conflict', message: 'the object was changed', field, request_id: 'req_1', reconciliation: { current_version: 2 } } })

  // Changed between the form's own read and the merge request: only the server can see it.
  it.each([
    ['renamed', renamed, 'Maxima was renamed to Maxima LT. Nothing was merged. Check what the merge does and tick the box again.'],
    ['given an alias', { ...MAXIMA, aliases: [...MAXIMA.aliases, alias('N9', 'Maxima XX')], version: 2 }, 'The alias Maxima XX was added to Maxima. Nothing was merged. Check what the merge does and tick the box again.'],
    ['archived', { ...MAXIMA, archived: true, version: 2 }, 'Maxima was archived. Nothing was merged. Choose a merchant again.'],
  ])('says what became of the one to absorb when the server refuses because it was %s, and sends nothing again by itself', async (_, changed, said) => {
    let refuse = true
    const s = await open(() => {
      if (!refuse) return done()
      refuse = false
      s.now.from = changed
      return stale('merchant_version')
    })
    await s.press()
    expect(await within(s.d).findByRole('alert')).toHaveTextContent(said)
    expect(within(s.d).getAllByRole('alert')).toHaveLength(1)
    expect(within(s.d).getByRole('button', { name: 'Merge' })).toBeDisabled()
    expect(s.sent()).toHaveLength(1)
    expect(s.sent()[0]!.body).toEqual({ merchant_id: MAXIMA.id, merchant_version: 1 })
    if (changed.archived) return
    expect(within(s.d).getByLabelText('What the merge does')).toHaveTextContent(changed.aliases.map((a) => a.name).join(', '))
    await s.user.click(within(s.d).getByLabelText(TICK))
    await s.press()
    await waitFor(() => expect(s.sent()).toHaveLength(2))
    expect(s.sent()[1]!.body).toEqual({ merchant_id: MAXIMA.id, merchant_version: 2 })
  })

  it('says what became of the one that remains when the server refuses because of it', async () => {
    const s = await open(() => {
      s.now.into = { ...LIDL, display_name: 'Lidl LT', version: 2 }
      return stale()
    })
    await s.press()
    expect(await within(s.d).findByRole('alert')).toHaveTextContent('Lidl was renamed to Lidl LT. Nothing was merged. Check what the merge does and tick the box again.')
    expect(within(s.d).getByLabelText(TICK)).not.toBeChecked()
    expect(s.sent()).toHaveLength(1)
  })

  const refusal = (status: number, code: string, field?: string) => ({ status, json: { code, message: 'refused', field, request_id: 'req_1' } })

  // Refusals other than a stale version that a change to one of the two explains.
  it.each([
    ['the absorbed one was merged into a third', refusal(409, 'merchant_archived'), 'from', { ...MAXIMA, archived: true, merged_into: rimi.id, version: 2 }, 'Maxima was merged into Rimi. Nothing was merged. Choose a merchant again.'],
    ['the absorbed one was deleted', refusal(400, 'validation_failed', 'merchant_id'), 'from', null, 'Maxima was deleted. Nothing was merged. Choose a merchant again.'],
    ['the one that remains was merged away', refusal(409, 'merchant_archived'), 'into', { ...LIDL, archived: true, merged_into: rimi.id, version: 2 }, 'Lidl was merged into Rimi. Nothing was merged. Only an active merchant can remain.'],
    ['the one that remains was deleted', refusal(404, 'not_found'), 'into', null, 'Lidl was deleted. Nothing was merged. There is nothing to merge into.'],
  ] as const)('says what happened when the server refuses because %s', async (_, answer, which, changed, said) => {
    const s = await open(() => {
      Object.assign(s.now, { [which]: changed })
      return answer
    })
    await s.press()
    expect(await within(s.d).findByText(said)).toBeInTheDocument()
    expect(within(s.d).getAllByRole('alert')).toHaveLength(1)
    const tick = within(s.d).queryByLabelText(TICK)
    if (tick) expect(tick).not.toBeChecked()
    // A deleted one that was to remain leaves only Close.
    if (which === 'into' && changed === null) expect(within(s.d).queryByRole('button', { name: 'Merge' })).toBeNull()
    else expect(within(s.d).getByRole('button', { name: 'Merge' })).toBeDisabled()
    expect(s.sent()).toHaveLength(1)
  })

  // The same pair merged in the meantime, in another tab or by the same request arriving twice.
  it.each([
    ['before the form sends', false],
    ['before the server answers', true],
  ])('says that the two are merged already when that happened %s', async (_, sends) => {
    const merged = () => {
      s.now.from = { ...MAXIMA, archived: true, merged_into: LIDL.id, version: 2 }
      s.now.into = { ...LIDL, aliases: [...LIDL.aliases, ...MAXIMA.aliases], version: 2 }
    }
    const s = await open(() => {
      merged()
      return stale()
    })
    if (!sends) merged()
    await s.press()
    expect(await within(s.d).findByText('Maxima is merged into Lidl already.')).toBeInTheDocument()
    expect(within(s.d).getAllByRole('alert')).toHaveLength(1)
    expect(within(s.d).queryByText(/Nothing was/)).toBeNull()
    expect(s.sent()).toHaveLength(sends ? 1 : 0)
  })

  it('does not say that nothing was merged when both now point to the same third merchant', async () => {
    const s = await open(() => {
      s.now.from = { ...MAXIMA, archived: true, merged_into: rimi.id, version: 3 }
      s.now.into = { ...LIDL, archived: true, merged_into: rimi.id, version: 3 }
      return stale('merchant_version')
    })
    await s.press()
    expect(await within(s.d).findByText('Lidl was merged into Rimi. Maxima was merged into Rimi. Only an active merchant can remain.')).toBeInTheDocument()
    expect(s.sent()).toHaveLength(1)
  })

  it('offers only Close once the one that remains is deleted', async () => {
    const s = await open(() => {
      s.now.into = null
      return refusal(404, 'not_found')
    })
    await s.press()
    expect(await within(s.d).findByText('Lidl was deleted. Nothing was merged. There is nothing to merge into.')).toBeInTheDocument()
    expect(within(s.d).queryByLabelText('Merchant to merge into this one')).toBeNull()
    expect(within(s.d).queryByLabelText(TICK)).toBeNull()
    expect(within(s.d).queryByLabelText('What the merge does')).toBeNull()
    expect(within(s.d).queryByRole('button', { name: /^(Merge|Cancel)$/ })).toBeNull()
    await s.user.click(within(s.d).getAllByRole('button', { name: 'Close' })[0]!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows one message when only the single reads fail after a refusal and the list loads', async () => {
    const down = { single: false }
    const s = await open(() => {
      down.single = true
      s.now.from = renamed
      return stale('merchant_version')
    })
    const real = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      if (down.single && (init?.method ?? 'GET') === 'GET' && url.includes('/merchants/' + MAXIMA.id)) throw new TypeError('Failed to fetch')
      return real(input, init)
    }))
    await s.press()
    expect(await within(s.d).findByText('Maxima was renamed to Maxima LT. Check what the merge does and tick the box again.')).toBeInTheDocument()
    await waitFor(() => expect(within(s.d).getAllByRole('alert')).toHaveLength(1))
    expect(s.sent()).toHaveLength(1)
  })

  it('names the changed merchant also when the two cannot be read after the refusal, and claims neither who changed it nor that nothing was merged', async () => {
    const s = await open(() => {
      vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
      return stale('merchant_version')
    })
    await s.press()
    expect(await within(s.d).findByRole('alert')).toHaveTextContent('The merge was refused: Maxima was changed, and the two merchants could not be read again (there is no connection to the server), so it is not known whether they are merged. Try again.')
  })

  it('checks a merge that waited for the network before it sends it', async () => {
    const s = await open()
    act(() => onlineManager.setOnline(false))
    await s.press()
    expect(await within(s.d).findByText(/waiting/i)).toBeInTheDocument()
    s.now.from = renamed
    act(() => onlineManager.setOnline(true))
    expect((await within(s.d).findAllByRole('alert'))[0]).toHaveTextContent('Maxima was renamed to Maxima LT.')
    expect(within(s.d).getByLabelText(TICK)).not.toBeChecked()
    expect(s.sent()).toHaveLength(0)
  })

  it('sends nothing when the two cannot be read first', async () => {
    const s = await open()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await s.press()
    expect(await within(s.d).findByRole('alert')).toHaveTextContent('Not merged: the two merchants could not be checked first (there is no connection to the server), so nothing was sent. Try again.')
  })

  it('says after a lost answer, when its own reads find the merchant merged, that it was perhaps the earlier try', async () => {
    const s = await open(() => {
      throw new TypeError('the connection was reset')
    })
    await s.press()
    await within(s.d).findByText(/Not confirmed/)
    s.now.from = { ...MAXIMA, archived: true, merged_into: LIDL.id, version: 2 }
    s.now.into = { ...LIDL, aliases: [...LIDL.aliases, ...MAXIMA.aliases], version: 2 }
    await s.reread()
    expect(await within(s.d).findByText(/Maxima was merged into Lidl, perhaps by your earlier try\./)).toBeInTheDocument()
    expect(within(s.d).queryByText(/Nothing was (sent|changed)|Not confirmed/)).toBeNull()
    expect(s.sent()).toHaveLength(1)
  })
})
