import { QueryClient } from '@tanstack/react-query'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ApiError, NetworkError, setCsrfToken } from '@/lib/api'
import { waitClickable } from '@/test/clickable'
import { ALL_GRANTS, fail, installApi, none, ok, renderApp, signedIn, type Reply } from '@/test/fake-api'
import { def } from './fixtures'
import { problemText } from './organisation-page'

beforeAll(() => {
  // Radix DropdownMenu (the ⋯ menus) needs these in jsdom.
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
})

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const FOOD = def('category', 'F00', 'Food')
const GROC = def('category', 'F01', 'Groceries', { parent_id: FOOD.id })
const HOME = def('category', 'H00', 'Home')
const TAX = def('label', 'L00', 'Tax')
const HOUSEHOLD = def('bucket', 'B00', 'Household')
const page = (items: unknown[]) => ok({ items, next_cursor: null })

type User = ReturnType<typeof userEvent.setup>
/** Opens a row's ⋯ menu and chooses an item. */
async function choose(user: User, name: string, item: string) {
  await user.click(await screen.findByRole('button', { name: 'Actions for ' + name }))
  await user.click(await screen.findByRole('menuitem', { name: item }))
}
/** Opens the form of a category or label with the pen on its row. */
async function change(user: User, name: string) {
  await user.click(await screen.findByRole('button', { name: 'Edit ' + name }))
  return screen.findByRole('dialog', { name })
}
const categories = () => screen.findByTestId('org-category-list')
/** The names in a list's rows, in order. */
const rowNames = (list: HTMLElement) => [...list.querySelectorAll('[data-definition] .text-sm')].map((e) => e.textContent)

function routes(extra: Record<string, Parameters<typeof installApi>[0][string]> = {}, grants = ALL_GRANTS) {
  return {
    ...signedIn(undefined, grants),
    'GET /api/v1/categories': page([FOOD, GROC, HOME]),
    'GET /api/v1/labels': page([TAX]),
    'GET /api/v1/buckets': page([HOUSEHOLD]),
    ...extra,
  }
}

describe('organisation page', () => {
  it('points merchants to their own page and no longer says they cannot be organised', async () => {
    installApi(routes())
    renderApp('/organisation')
    expect(await screen.findByText(/organised on their own page \(\/merchants\/<id>\).*merchants:read and merchants:write/)).toBeInTheDocument()
    expect(screen.queryByText(/cannot be organised yet/)).toBeNull()
  })

  it('shows the error state with Try again, not a spinner, when /me fails, and loads the page on retry', async () => {
    const user = userEvent.setup()
    const meReply = signedIn(undefined, ALL_GRANTS)['GET /api/v1/me'] as Reply
    let meFails = true
    installApi(routes({ 'GET /api/v1/me': () => (meFails ? fail(500, 'internal', 'the server failed') : meReply) }))
    renderApp('/organisation', new QueryClient({ defaultOptions: { queries: { retry: false } } }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Organisation not loaded')
    expect(screen.queryByText(/Loading/)).toBeNull()
    expect(screen.queryByTestId('org-category-list')).toBeNull()
    meFails = false
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await categories()).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('never says nothing was changed after no answer or a 5xx', () => {
    for (const e of [new NetworkError(), new ApiError(500, { message: 'boom' })]) {
      expect(problemText(e)).toMatch(/^Not confirmed: .*It may be saved/)
      expect(problemText(e)).not.toMatch(/Nothing was changed|Not saved/)
    }
  })

  it('words a refused merchant assignment (409 merchant_archived)', () => {
    expect(problemText(new ApiError(409, { code: 'merchant_archived', message: 'x' }))).toMatch(/archived or merged.*Nothing was changed/)
  })

  it('lists categories as a two-level tree, labels and buckets, asking the server not to list archived ones', async () => {
    const user = userEvent.setup()
    const calls = installApi(routes())
    renderApp('/organisation')
    const cats = await categories()
    expect(rowNames(cats)).toEqual(['Food', 'Groceries', 'Home'])
    // A group is a card with its categories under its name; the ones without a group share the last card.
    expect(within(cats).getByRole('heading', { level: 3, name: 'Food' })).toBeInTheDocument()
    expect(within(within(cats).getByRole('list', { name: 'In Food' })).getByText('Groceries')).toBeInTheDocument()
    expect(within(within(cats).getByRole('list', { name: 'Without a group' })).getByText('Home')).toBeInTheDocument()
    expect(calls.find((c) => c.path === '/api/v1/categories')!.query.get('archived')).toBe('false')
    expect(screen.getAllByText(/holds no money and allocates none/)[0]).toBeInTheDocument()
    // The segmented control counts the active ones of each kind and switches the card; the address keeps the choice.
    const show = screen.getByRole('group', { name: 'Show' })
    expect(await within(show).findByRole('button', { name: 'Categories 3' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(show).getByRole('button', { name: 'Labels 1' }))
    expect(within(await screen.findByTestId('org-label-list')).getByText('Tax')).toBeInTheDocument()
    // The control lives in the card's header, so it is a new one for the new card.
    const show2 = () => screen.getByRole('group', { name: 'Show' })
    expect(within(show2()).getByRole('button', { name: 'Labels 1' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Add label' })).toBeInTheDocument()
    await user.click(within(show2()).getByRole('button', { name: 'Buckets 1' }))
    expect(within(await screen.findByTestId('org-bucket-list')).getByText('Household')).toBeInTheDocument()
  })

  it('opens the kind named in the address, and lists it as a feed on a phone', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    installApi(routes())
    renderApp('/organisation?kind=bucket')
    const feed = await screen.findByRole('list', { name: 'buckets' })
    expect(within(feed).getByText('Household')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Actions for Household' })).toBeInTheDocument()
  })

  it('offers no change to a role that can only read', async () => {
    installApi(routes({}, ['organisation:read']))
    renderApp('/organisation')
    await categories()
    expect(screen.queryByRole('button', { name: /^(Add|Edit) / })).toBeNull()
    // Categories have no read-only action, so no ⋯ at all.
    expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull()
    expect(screen.getByText(/does not hold organisation:write/)).toBeInTheDocument()
  })

  it('keeps the other kinds waiting while an archive is with the server, so its notice and Undo are not lost (N1)', async () => {
    const user = userEvent.setup()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    installApi(
      routes({
        ['POST /api/v1/labels/' + TAX.id + '/archive']: async () => {
          await held
          return ok({ ...TAX, archived: true, version: 2 })
        },
      }),
    )
    renderApp('/organisation?kind=label')
    await choose(user, 'Tax', 'Archive')
    const show = () => screen.getByRole('group', { name: 'Show' })
    await waitFor(() => expect(within(show()).getByRole('button', { name: /^Categories/ })).toBeDisabled())
    expect(within(show()).getByRole('button', { name: /^Buckets/ })).toBeDisabled()
    expect(within(show()).getByRole('button', { name: /^Labels/ })).toBeEnabled()
    release()
    expect(await screen.findByText(/Tax is archived/)).toBeInTheDocument()
    expect(within(show()).getByRole('button', { name: /^Categories/ })).toBeEnabled()
  })

  it('puts the kind control in the card, and shows only the state that is not the default', async () => {
    installApi(routes({ 'GET /api/v1/labels': page([TAX, { ...def('label', 'L01', 'Old'), archived: true }]) }))
    renderApp('/organisation?kind=label')
    const card = await screen.findByRole('region', { name: 'Labels' })
    expect(within(card).getByRole('group', { name: 'Show' })).toBeInTheDocument()
    const list = await within(card).findByTestId('org-label-list')
    // Only the archived one says its state.
    expect(within(list).queryByText('Active')).toBeNull()
    expect(within(list).getAllByText('Archived')).toHaveLength(1)
  })

  it('reads nothing and says why without organisation:read (N3)', async () => {
    const calls = installApi(routes({}, ['commitments:read']))
    renderApp('/organisation')
    expect(await screen.findByText(/does not hold organisation:read/)).toBeInTheDocument()
    expect(calls.some((c) => /^\/api\/v1\/(categories|labels|buckets)/.test(c.path))).toBe(false)
  })

  it('says so, and shows nothing, when Ledger cannot be reached', async () => {
    installApi({
      ...signedIn(),
      'GET /api/v1/categories': () => {
        throw new TypeError('offline')
      },
      'GET /api/v1/labels': page([]),
      'GET /api/v1/buckets': page([]),
    })
    renderApp('/organisation', new QueryClient({ defaultOptions: { queries: { retry: false } } }))
    expect(await screen.findByText(/no connection to the server/)).toBeInTheDocument()
  })

  it('adds a category under a parent and shows a duplicate name against the field', async () => {
    const user = userEvent.setup()
    let n = 0
    const calls = installApi(
      routes({
        'POST /api/v1/categories': () => (++n === 1 ? fail(409, 'duplicate_name', 'another category has this name'): ok(def('category', 'N00', 'Dining', { parent_id: FOOD.id }), 201)),
      }),
    )
    renderApp('/organisation')
    await user.click(await screen.findByRole('button', { name: 'Add category' }))
    const dlg = await screen.findByRole('dialog', { name: 'Add a category' })
    await user.type(within(dlg).getByLabelText('Name'), 'Food{Enter}')
    expect(await within(dlg).findByText('another category has this name')).toBeInTheDocument()
    expect(within(dlg).getByLabelText('Name')).toBeInvalid()
    await user.clear(within(dlg).getByLabelText('Name'))
    await user.type(within(dlg).getByLabelText('Name'), 'Dining')
    await user.selectOptions(within(dlg).getByLabelText('Parent category'), FOOD.id)
    await user.click(within(dlg).getByRole('button', { name: 'Add category' }))
    expect(await screen.findByText('Dining was added.')).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'POST').at(-1)!.body).toMatchObject({ name: 'Dining', parent_id: FOOD.id })
  })

  it('gives a new category a colour of its own, and sends only the look that a person changed', async () => {
    const user = userEvent.setup()
    const looked = { ...HOME, color: 'blue', icon: 'lucide:house' }
    const calls = installApi(
      routes({
        'GET /api/v1/categories': page([FOOD, GROC, looked]),
        'POST /api/v1/categories': ok(def('category', 'N00', 'Dining'), 201),
        ['PATCH /api/v1/categories/' + HOME.id]: ok({ ...looked, color: 'red', version: 2 }),
      }),
    )
    renderApp('/organisation')
    await user.click(await screen.findByRole('button', { name: 'Add category' }))
    const add = await screen.findByRole('dialog', { name: 'Add a category' })
    expect(within(add).getAllByRole('radio', { name: /^(Red|Orange|Amber|Lime|Green|Teal|Cyan|Blue|Indigo|Violet|Pink|Slate)$/ })).toHaveLength(12)
    await user.type(within(add).getByLabelText('Name'), 'Dining{Enter}')
    await screen.findByText('Dining was added.')
    expect((calls.find((c) => c.method === 'POST')!.body as { color: string }).color).toMatch(/^[a-z]+$/)
    const dlg = await change(user, 'Home')
    expect(within(dlg).getByRole('radio', { name: 'Blue' })).toBeChecked()
    await user.click(within(dlg).getByRole('radio', { name: 'Red' }))
    await user.click(within(dlg).getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Home was saved.')
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ color: 'red' })
  })

  it('adds a category while the list cannot be read, and the failed panel claims nothing about it', async () => {
    const user = userEvent.setup()
    installApi(
      routes({
        'GET /api/v1/categories': fail(400, 'list_failed', 'the list could not be read'),
        'POST /api/v1/categories': ok(def('category', 'N00', 'Dining'), 201),
      }),
    )
    renderApp('/organisation')
    expect(await screen.findByText('Could not load categories')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add category' }))
    const dlg = await screen.findByRole('dialog', { name: 'Add a category' })
    await user.type(within(dlg).getByLabelText('Name'), 'Dining')
    await user.click(within(dlg).getByRole('button', { name: 'Add category' }))
    expect(await screen.findByText('Dining was added.')).toBeInTheDocument()
    expect(await screen.findByText('Could not load categories')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('Nothing was changed')
  })

  it('renames with If-Match and a merge patch of only what changed; a stale version reloads and says nothing was changed', async () => {
    const user = userEvent.setup()
    let stale = true
    const calls = installApi(
      routes({
        ['PATCH /api/v1/labels/' + TAX.id]: () => (stale ? fail(409, 'version_conflict', 'stale') : ok({ ...TAX, name: 'Taxes', version: 3 })),
      }),
    )
    renderApp('/organisation?kind=label')
    const dlg = await change(user, 'Tax')
    await user.clear(within(dlg).getByLabelText('Name'))
    await user.type(within(dlg).getByLabelText('Name'), 'Taxes{Enter}')
    expect(await within(dlg).findByText(/changed elsewhere.*Nothing was changed/)).toBeInTheDocument()
    stale = false
    await user.click(within(dlg).getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Taxes was saved.')).toBeInTheDocument()
    const patch = calls.filter((c) => c.method === 'PATCH').at(-1)!
    expect(patch.headers['If-Match']).toBe('"1"')
    expect(patch.headers['Content-Type']).toBe('application/merge-patch+json')
    expect(patch.body).toEqual({ name: 'Taxes' })
  })

  it('knows a rename again whose answer was lost, and refuses one that is not there', async () => {
    const user = userEvent.setup()
    let current = TAX
    let store = true
    const calls = installApi(
      routes({
        ['GET /api/v1/labels/' + TAX.id]: () => ok(current),
        ['PATCH /api/v1/labels/' + TAX.id]: (r) => {
          if (r.headers['If-Match'] !== `"${current.version}"`) return fail(409, 'version_conflict', 'stale')
          if (store) current = { ...TAX, name: (r.body as { name: string }).name, version: current.version + 1 }
          throw new TypeError('Failed to fetch')
        },
      }),
    )
    renderApp('/organisation?kind=label')
    const rename = async (to: string) => {
      const dlg = await change(user, 'Tax')
      const press = () => user.click(within(dlg).getByRole('button', { name: 'Save changes' }))
      const type = async (name: string) => {
        await user.clear(within(dlg).getByLabelText('Name'))
        await user.type(within(dlg).getByLabelText('Name'), name)
      }
      await type(to)
      await press()
      await within(dlg).findByText(/^Not confirmed: there is no connection to the server\. It may be saved/)
      return { dlg, press, type }
    }
    const first = await rename('Taxes')
    // Another name than the stored one is not saved by itself, and goes out on the stored version.
    await first.type('Levies')
    await first.press()
    expect(await within(first.dlg).findByText('Your earlier save was stored. What you changed after it is not saved yet: save again.')).toBeInTheDocument()
    await first.press()
    await within(first.dlg).findByText(/^Not confirmed: there is no connection to the server\. It may be saved/)
    expect(calls.filter((c) => c.method === 'PATCH').at(-1)).toMatchObject({ body: { name: 'Levies' }, headers: { 'If-Match': '"2"' } })
    await first.press()
    expect(await screen.findByText('Levies was saved.')).toBeInTheDocument()

    current = TAX
    store = false
    const second = await rename('Taxes')
    current = { ...TAX, name: 'Theirs', version: 2 }
    await second.press()
    expect(await within(second.dlg).findByText(/changed elsewhere.*Nothing was changed/)).toBeInTheDocument()
  })

  it.each([
    ['label', TAX, 'Tax'],
    ['category', GROC, 'Groceries'],
  ] as const)('sends the old %s name typed back after a rename whose answer was lost, and never says the other one was saved', async (kind, old, name) => {
    const user = userEvent.setup()
    let current: typeof old = old
    const path = (kind === 'label' ? '/api/v1/labels/' : '/api/v1/categories/') + old.id
    const calls = installApi(
      routes({
        ['GET ' + path]: () => ok(current),
        ['PATCH ' + path]: (r) => {
          if (r.headers['If-Match'] !== `"${current.version}"`) return fail(409, 'version_conflict', 'stale')
          current = { ...current, ...(r.body as object), version: current.version + 1 }
          if (current.version === 2) throw new TypeError('Failed to fetch')
          return ok(current)
        },
      }),
    )
    renderApp('/organisation?kind=' + kind)
    const dlg = within(await change(user, name))
    const type = async (to: string) => {
      await user.clear(dlg.getByLabelText('Name'))
      await user.type(dlg.getByLabelText('Name'), to)
    }
    const press = () => user.click(dlg.getByRole('button', { name: 'Save changes' }))
    // A category changes its parent too, and only the name is typed back.
    if (kind === 'category') await user.selectOptions(dlg.getByLabelText('Parent category'), HOME.id)
    await type('Other')
    await press()
    await dlg.findByText(/^Not confirmed: there is no connection to the server\. It may be saved/)
    await type(name)
    await press()
    expect(await dlg.findByText('Your earlier save was stored. What you changed after it is not saved yet: save again.')).toBeInTheDocument()
    expect(screen.queryByText(/was saved\./)).toBeNull()
    await press()
    expect(await screen.findByText(name + ' was saved.')).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'PATCH').at(-1)).toMatchObject({ headers: { 'If-Match': '"2"' }, body: { name } })
  })

  it('says that an Undo refused because the label changed since its notice so, and loads the list again', async () => {
    const user = userEvent.setup()
    let archived = false
    installApi(
      routes({
        'GET /api/v1/labels': () => page([{ ...TAX, archived, version: archived ? 2 : 1 }]),
        ['POST /api/v1/labels/' + TAX.id + '/archive']: () => {
          archived = true
          return ok({ ...TAX, archived: true, version: 2 })
        },
        ['POST /api/v1/labels/' + TAX.id + '/unarchive']: () => fail(409, 'version_conflict', 'changed'),
      }),
    )
    renderApp('/organisation?kind=label')
    await choose(user, 'Tax', 'Archive')
    expect(await screen.findByText(/Tax is archived\. Everything assigned to it is kept/)).toBeInTheDocument()
    const undoButton = screen.getByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await user.click(undoButton)
    expect(await screen.findByText('Tax has changed since that notice. The list is reloaded: check it and try again. Nothing was changed.')).toBeInTheDocument()
  })

  it('archives without a confirmation, offers Undo, and shows nothing as done when the server refuses', async () => {
    const user = userEvent.setup()
    let archived = false
    let refuse = false
    const calls = installApi(
      routes({
        'GET /api/v1/labels': () => page([{ ...TAX, archived, version: archived ? 2 : 1 }]),
        ['POST /api/v1/labels/' + TAX.id + '/archive']: () => {
          if (refuse) return fail(409, 'conflict', 'cannot archive right now')
          archived = true
          return ok({ ...TAX, archived: true, version: 2 })
        },
        ['POST /api/v1/labels/' + TAX.id + '/unarchive']: () => {
          archived = false
          return ok({ ...TAX, version: 3 })
        },
      }),
    )
    renderApp('/organisation?kind=label')
    await choose(user, 'Tax', 'Archive')
    expect(await screen.findByText(/Tax is archived\. Everything assigned to it is kept/)).toBeInTheDocument()
    expect(calls.find((c) => c.path.endsWith('/archive'))!.headers['If-Match']).toBe('"1"')
    const undoButton = screen.getByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await user.click(undoButton)
    expect(await screen.findByText('Tax is active again.')).toBeInTheDocument()
    expect(calls.find((c) => c.path.endsWith('/unarchive'))!.headers['If-Match']).toBe('"2"')
    refuse = true
    await choose(user, 'Tax', 'Archive')
    expect(await screen.findByRole('alert')).toHaveTextContent('cannot archive right now')
    expect(screen.queryByText(/is archived\./)).toBeNull()
  })

  it('moves keyboard focus to the notice after Archive, so Undo is announced and reachable, and after a failed Undo', async () => {
    const user = userEvent.setup()
    let archived = false
    let refuseUndo = false
    installApi(
      routes({
        'GET /api/v1/labels': (r) => page(archived && r.query.get('archived') === 'false' ? [] : [{ ...TAX, archived, version: archived ? 2 : 1 }]),
        ['POST /api/v1/labels/' + TAX.id + '/archive']: () => {
          archived = true
          return ok({ ...TAX, archived: true, version: 2 })
        },
        ['POST /api/v1/labels/' + TAX.id + '/unarchive']: () => (refuseUndo ? fail(409, 'conflict', 'cannot undo right now') : ok({ ...TAX, version: 3 })),
      }),
    )
    renderApp('/organisation?kind=label')
    await choose(user, 'Tax', 'Archive')
    const notice = (await screen.findByText(/Tax is archived/)).closest('[role="status"]') as HTMLElement
    // The row (and its ⋯ button) is gone; focus is on the notice, not on the page body.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Actions for Tax' })).toBeNull())
    await waitFor(() => expect(notice).toHaveFocus())
    expect(within(notice).getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    refuseUndo = true
    const undoButton = within(notice).getByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await user.click(undoButton)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('cannot undo right now')
    await waitFor(() => expect(alert).toHaveFocus())
    expect(document.body).not.toHaveFocus()
  })

  it('moves keyboard focus to the notice after Delete, whose row and button are gone', async () => {
    const user = userEvent.setup()
    let gone = false
    installApi(
      routes({
        'GET /api/v1/categories': () => page(gone ? [FOOD, GROC] : [FOOD, GROC, HOME]),
        ['DELETE /api/v1/categories/' + HOME.id]: () => {
          gone = true
          return ok({ reassigned: 0 })
        },
      }),
    )
    renderApp('/organisation')
    await choose(user, 'Home', 'Delete')
    const dlg = await screen.findByRole('dialog', { name: 'Delete Home' })
    await user.click(within(dlg).getByRole('button', { name: 'Delete Home' }))
    const notice = (await screen.findByText(/Home was deleted/)).closest('[role="status"]') as HTMLElement
    await waitFor(() => expect(notice).toHaveFocus())
  })

  it('returns focus to the row\'s ⋯ button on Cancel and on Escape', async () => {
    const user = userEvent.setup()
    installApi(routes({}))
    renderApp('/organisation')
    for (const close of ['cancel', 'escape']) {
      await choose(user, 'Home', 'Delete')
      const dlg = await screen.findByRole('dialog', { name: 'Delete Home' })
      if (close === 'cancel') await user.click(within(dlg).getByRole('button', { name: 'Cancel' }))
      else await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for Home' })).toHaveFocus())
    }
  })

  it('moves focus to the notice after Delete even when the list refetch is slow', async () => {
    const user = userEvent.setup()
    let gone = false
    installApi(
      routes({
        'GET /api/v1/categories': async () => {
          if (gone) await new Promise((r) => setTimeout(r, 300))
          return page(gone ? [FOOD, GROC] : [FOOD, GROC, HOME])
        },
        ['DELETE /api/v1/categories/' + HOME.id]: () => {
          gone = true
          return ok({ reassigned: 0 })
        },
      }),
    )
    renderApp('/organisation')
    await choose(user, 'Home', 'Delete')
    const dlg = await screen.findByRole('dialog', { name: 'Delete Home' })
    await user.click(within(dlg).getByRole('button', { name: 'Delete Home' }))
    const notice = (await screen.findByText(/Home was deleted/)).closest('[role="status"]') as HTMLElement
    await waitFor(() => expect(notice).toHaveFocus())
    expect(document.body).not.toHaveFocus()
  })

  it('still says a category has children when the list is filtered by name or hides archived children', async () => {
    const user = userEvent.setup()
    const kid = def('category', 'F02', 'Dining', { parent_id: FOOD.id, archived: true })
    installApi(
      routes({
        'GET /api/v1/categories': (r) => {
          const all = [FOOD, GROC, kid, HOME]
          const prefix = (r.query.get('name[prefix]') ?? '').toLowerCase()
          return page(all.filter((c) => (r.query.get('archived') !== 'false' || !c.archived) && c.name.toLowerCase().startsWith(prefix)))
        },
      }),
    )
    renderApp('/organisation')
    await user.type(await screen.findByLabelText('Find a category by name'), 'Food')
    const list = await categories()
    await waitFor(() => expect(within(list).queryByText('Home')).toBeNull())
    const dlg = await change(user, 'Food')
    expect(within(dlg).getByLabelText('Parent category')).toBeDisabled()
  })

  it('refuses to delete a definition in use until a replacement is chosen, then moves the assignments', async () => {
    const user = userEvent.setup()
    const calls = installApi(
      routes({
        ['DELETE /api/v1/categories/' + HOME.id]: (r) =>
          r.query.get('reassign_to') ? ok({ reassigned: 3 }) : fail(409, 'definition_in_use', 'Home is still assigned to 3 objects.'),
      }),
    )
    renderApp('/organisation')
    await choose(user, 'Home', 'Delete')
    const dlg = await screen.findByRole('dialog', { name: 'Delete Home' })
    await user.click(within(dlg).getByRole('button', { name: 'Delete Home' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('still assigned to 3 objects')
    const move = within(dlg).getByRole('button', { name: 'Move assignments and delete' })
    expect(move).toBeDisabled()
    const select = within(dlg).getByLabelText('Move the assignments to')
    expect(within(select).queryByRole('option', { name: 'Home' })).toBeNull() // not itself
    await user.selectOptions(select, FOOD.id)
    await user.click(move)
    expect(await screen.findByText(/Home was deleted; 3 assignments moved to the replacement/)).toBeInTheDocument()
    const del = calls.filter((c) => c.method === 'DELETE')
    expect(del[0]!.headers['If-Match']).toBe('"1"')
    expect(del[1]!.query.get('reassign_to')).toBe(FOOD.id)
  })

  it('says how many sorting rules use a category before it moves them, and names one that is in the way', async () => {
    const user = userEvent.setup()
    let clash = true
    installApi(
      routes({
        ['DELETE /api/v1/categories/' + HOME.id]: (r) => {
          if (!r.query.get('reassign_to')) return fail(409, 'definition_in_use', 'the definition is used by 2 sorting rules.', { sorting_rules: [{ id: 'r1' }, { id: 'r2' }] })
          if (clash) return fail(409, 'sorting_rule_conflict', 'another rule', { sorting_rules: [{ id: 'r3', merchant_name: 'Voltra', match: {}, set: {} }] })
          return ok({ reassigned: 0, sorting_rules: 2 })
        },
      }),
    )
    renderApp('/organisation')
    await choose(user, 'Home', 'Delete')
    const dlg = await screen.findByRole('dialog', { name: 'Delete Home' })
    await user.click(within(dlg).getByRole('button', { name: 'Delete Home' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent(/used by 2 sorting rules.*Its sorting rules move along/)
    await user.selectOptions(within(dlg).getByLabelText('Move the assignments to'), FOOD.id)
    await user.click(within(dlg).getByRole('button', { name: 'Move assignments and delete' }))
    expect(await within(dlg).findByText(/sort the same payments differently \(Voltra\)/)).toBeInTheDocument()
    clash = false
    await user.click(within(dlg).getByRole('button', { name: 'Delete Home' }))
    expect(await screen.findByText(/Home was deleted; 2 sorting rules moved to the replacement/)).toBeInTheDocument()
  })

  it('shows the members of a bucket and removes one', async () => {
    const user = userEvent.setup()
    let members = [{ object_type: 'commitment', object_id: 'c-a', added_by: {}, added_at: '2026-11-21T10:00:00Z' }]
    const calls = installApi(
      routes({
        ['GET /api/v1/buckets/' + HOUSEHOLD.id + '/members']: () => page(members),
        'GET /api/v1/commitments/c-a': ok({ id: 'c-a', name: 'Rent' }),
        ['DELETE /api/v1/buckets/' + HOUSEHOLD.id + '/members/commitment/c-a']: () => {
          members = []
          return none()
        },
      }),
    )
    renderApp('/organisation?kind=bucket')
    await choose(user, 'Household', 'Members')
    const dlg = await screen.findByRole('dialog', { name: 'Members of Household' })
    expect(await within(dlg).findByText(/Commitment Rent/)).toBeInTheDocument()
    await user.click(within(dlg).getByRole('button', { name: /^Remove commitment c-a from Household/ }))
    expect(await within(dlg).findByText('Nothing is in this bucket.')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true)
  })
})

describe('used by (ADR-0105)', () => {
  it('shows each definition\'s used_by count on its row, 0 included', async () => {
    installApi(routes({ 'GET /api/v1/categories': page([{ ...FOOD, used_by: 12 }, { ...GROC, used_by: 1 }, HOME]) }))
    renderApp('/organisation')
    const cells = within(await categories()).getAllByTestId('used-by').map((c) => c.textContent)
    expect(cells).toEqual(['Used by 12', 'Used by 1', 'Not used'])
  })

  it('says "Used by N" or "Not used" on each row of the phone feed, labels and buckets too', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    installApi(routes({ 'GET /api/v1/labels': page([{ ...TAX, used_by: 3 }]), 'GET /api/v1/buckets': page([HOUSEHOLD]) }))
    renderApp('/organisation?kind=label')
    const feed = await screen.findByTestId('org-label-list')
    expect(within(feed).getByTestId('used-by')).toHaveTextContent('Used by 3')
  })

  it('says "Not used" for a bucket with no members on a phone', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    installApi(routes())
    renderApp('/organisation?kind=bucket')
    const feed = await screen.findByTestId('org-bucket-list')
    expect(within(feed).getByTestId('used-by')).toHaveTextContent('Not used')
  })

  it('reads nothing and shows no count without organisation:read', async () => {
    const calls = installApi(routes({}, ALL_GRANTS.filter((g) => !g.startsWith('organisation:'))))
    renderApp('/organisation')
    expect(await screen.findByText(/does not hold organisation:read/)).toBeInTheDocument()
    expect(screen.queryByTestId('used-by')).toBeNull()
    expect(calls.some((c) => c.path === '/api/v1/categories')).toBe(false)
  })
})
