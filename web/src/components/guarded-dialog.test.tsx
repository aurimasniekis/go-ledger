import { QueryClient } from '@tanstack/react-query'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { commitment } from '@/features/commitments/fixtures'
import { alias, merchant } from '@/features/merchants/fixtures'
import { def } from '@/features/organisation/fixtures'
import { setCsrfToken } from '@/lib/api'
import { fail, installApi, ok, renderApp, signedIn, type Reply } from '@/test/fake-api'

// The forms in a Dialog follow the rules of the forms in a Sheet (ADR-0116): the question before closing and what is
// said about a save whose dialog is gone.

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

const TAX = def('label', 'L00', 'Tax')
const LIDL = merchant('L00', 'Lidl', { aliases: [alias('L01', 'Lidl')] })
const MAXIMA = merchant('M00', 'Maxima')
const RENT = commitment()
const page = (items: unknown[]) => ok({ items, next_cursor: null })

type User = ReturnType<typeof userEvent.setup>
const press = (user: User, name: string | RegExp, within_: HTMLElement = document.body) => user.click(within(within_).getByRole('button', { name }))
async function choose(user: User, name: string, item: string) {
  await user.click(await screen.findByRole('button', { name: 'Actions for ' + name }))
  await user.click(await screen.findByRole('menuitem', { name: item }))
}
const replace = async (user: User, el: HTMLElement, text: string) => {
  await user.clear(el)
  await user.type(el, text)
}
const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name })

interface Form {
  form: string
  path: string
  /** The request that saves, as installApi names it. */
  write: string
  /** Opens the dialog and changes something in it; gives the dialog and the name of its save button. */
  open: (user: User) => Promise<[HTMLElement, string | RegExp]>
  refused: string
  saved: [Reply, string]
}

const FORMS: Form[] = [
  {
    form: 'add a label',
    path: '/organisation?kind=label',
    write: 'POST /api/v1/labels',
    open: async (user) => {
      await press(user, (await screen.findByRole('button', { name: 'Add label' })).textContent!)
      const d = await dialog('Add a label')
      await user.type(within(d).getByLabelText('Name'), 'Fees')
      return [d, 'Add label']
    },
    refused: 'The label was not saved',
    saved: [ok(def('label', 'N00', 'Fees'), 201), 'The label was saved'],
  },
  {
    form: 'rename a label',
    path: '/organisation?kind=label',
    write: 'PATCH /api/v1/labels/' + TAX.id,
    open: async (user) => {
      await choose(user, 'Tax', 'Rename')
      const d = await dialog('Rename Tax')
      await replace(user, within(d).getByLabelText('Name'), 'Taxes')
      return [d, 'Save changes']
    },
    refused: 'The label was not saved',
    saved: [ok({ ...TAX, name: 'Taxes', version: 2 }), 'The label was saved'],
  },
  {
    form: 'delete a label',
    path: '/organisation?kind=label',
    write: 'DELETE /api/v1/labels/' + TAX.id,
    open: async (user) => {
      await choose(user, 'Tax', 'Delete')
      return [await dialog('Delete Tax'), 'Delete Tax']
    },
    refused: 'Deleting the label was not saved',
    saved: [ok({ reassigned: 0 }), 'Tax was deleted'],
  },
  {
    form: 'add a merchant',
    path: '/merchants',
    write: 'POST /api/v1/merchants',
    open: async (user) => {
      await user.click((await screen.findAllByRole('button', { name: 'Add merchant' }))[0]!)
      const d = await dialog('Add a merchant')
      await user.type(within(d).getByLabelText('Display name'), 'Iki')
      return [d, 'Add merchant']
    },
    refused: 'The merchant was not saved',
    saved: [ok(merchant('I00', 'Iki'), 201), 'Iki was added'],
  },
  {
    form: 'rename a merchant',
    path: '/merchants/' + LIDL.id,
    write: 'PATCH /api/v1/merchants/' + LIDL.id,
    open: async (user) => {
      await press(user, (await screen.findByRole('button', { name: /^Rename/ })).textContent!)
      const d = await dialog('Rename Lidl')
      await replace(user, within(d).getByLabelText('Display name'), 'Lidl LT')
      return [d, 'Save name']
    },
    refused: 'The new name was not saved',
    saved: [ok({ ...LIDL, display_name: 'Lidl LT', version: 2 }), 'The new name was saved'],
  },
  {
    form: 'merge merchants',
    path: '/merchants/' + LIDL.id,
    write: 'POST /api/v1/merchants/' + LIDL.id + '/merge',
    open: async (user) => {
      await press(user, (await screen.findByRole('button', { name: /^Merge/ })).textContent!)
      const d = await dialog('Merge another merchant into Lidl')
      await within(d).findByRole('option', { name: 'Maxima' })
      await user.selectOptions(within(d).getByLabelText('Merchant to merge into this one'), MAXIMA.id)
      await user.click(within(d).getByRole('checkbox'))
      return [d, 'Merge']
    },
    refused: 'The merge was not saved',
    saved: [ok({ merchant: { ...LIDL, version: 2 }, moved: { aliases: 1, decisions: 0, enrichments: 0, categories: 0, labels: 0 }, kept: 0 }), 'The merge into Lidl was saved'],
  },
  {
    form: 'end a commitment',
    path: '/commitments/c-rent',
    write: 'PATCH /api/v1/commitments/c-rent',
    open: async (user) => {
      await waitFor(() => expect(screen.getByLabelText('Name')).toBeEnabled())
      await press(user, 'End commitment')
      const d = await dialog('End Rent')
      await replace(user, within(d).getByLabelText('End date'), '2099-01-31')
      return [d, 'End commitment']
    },
    refused: 'The end date was not saved',
    saved: [ok({ ...RENT, end_date: '2099-01-31', version: RENT.version + 1 }), 'The end date was saved'],
  },
]

/** The app with a save that the test answers when it likes. */
async function start(f: Form) {
  let answer!: (r: Reply) => void
  const reply = new Promise<Reply>((r) => (answer = r))
  const calls = installApi({
    ...signedIn(),
    'GET /api/v1/categories': page([]),
    'GET /api/v1/labels': page([TAX]),
    'GET /api/v1/buckets': page([]),
    'GET /api/v1/merchants': page([LIDL, MAXIMA]),
    ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL),
    'GET /api/v1/transactions': page([]),
    'GET /api/v1/commitments': page([]),
    'GET /api/v1/commitments/c-rent': ok(RENT),
    [f.write]: () => reply,
  })
  renderApp(f.path, new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  const user = userEvent.setup()
  const [form, save] = await f.open(user)
  const sent = () => calls.filter((c) => `${c.method} ${c.path}` === f.write)
  return { user, form, save, sent, answer: (r: Reply) => act(async () => answer(r)) }
}
const question = () => screen.findByRole('alertdialog')

describe.each(FORMS)('the dialog to $form', (f) => {
  it.each(['Escape', 'Cancel'])('asks on %s while its save is out, and says a refusal after it was closed', async (how) => {
    const s = await start(f)
    await press(s.user, s.save, s.form)
    await waitFor(() => expect(s.sent()).toHaveLength(1))
    if (how === 'Escape') await s.user.keyboard('{Escape}')
    else await press(s.user, 'Cancel', s.form)
    const asked = await question()
    expect(asked).toHaveTextContent('Close this form?Your change was sent and may be saved.')
    await press(s.user, 'Close anyway', asked)
    await waitFor(() => expect(s.form).not.toBeInTheDocument())
    await s.answer(fail(409, 'conflict', 'The server said no'))
    expect((await screen.findAllByText(f.refused))[0]).toBeInTheDocument()
    expect(screen.getAllByText('The server said no')[0]).toBeInTheDocument()
  })

  it('says after it was closed that the save went through', async () => {
    const s = await start(f)
    await press(s.user, s.save, s.form)
    await s.user.keyboard('{Escape}')
    await press(s.user, 'Close anyway', await question())
    await s.answer(f.saved[0])
    expect((await screen.findAllByText(f.saved[1]))[0]).toBeInTheDocument()
  })

  it('says that the change may be saved after a lost answer', async () => {
    const s = await start(f)
    await press(s.user, s.save, s.form)
    await s.answer(fail(500, 'internal', 'boom'))
    // The merchant forms have their own words for it (features/merchants/problems).
    expect(await within(s.form).findByText(/It may be saved|The result is unknown/)).toBeInTheDocument()
    await s.user.keyboard('{Escape}')
    expect(await question()).toHaveTextContent('Ledger did not confirm your change, so it may be saved.')
  })
})

describe.each(FORMS.filter((f) => f.form !== 'delete a label'))('the dialog to $form, with something typed', (f) => {
  it('asks on Escape and keeps it; Cancel closes unasked', async () => {
    const s = await start(f)
    await s.user.keyboard('{Escape}')
    const asked = await question()
    expect(asked).toHaveTextContent('Close without saving?')
    await press(s.user, 'Keep editing', asked)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(s.form).toBeInTheDocument()
    await waitFor(() => expect(s.form).toContainElement(document.activeElement as HTMLElement))
    await press(s.user, 'Cancel', s.form)
    await waitFor(() => expect(s.form).not.toBeInTheDocument())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(s.sent()).toHaveLength(0)
  })
})
