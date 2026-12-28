import { onlineManager, QueryClient } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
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
  onlineManager.setOnline(true)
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
      await user.click(await screen.findByRole('button', { name: 'Edit Tax' }))
      const d = await dialog('Tax')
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
    refused: 'Tax was not deleted',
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
    ['GET /api/v1/merchants/' + MAXIMA.id]: ok(MAXIMA),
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

it('says after it was closed that a delete whose answer was lost is not confirmed', async () => {
  const s = await start(FORMS.find((f) => f.form === 'delete a label')!)
  await press(s.user, s.save, s.form)
  await s.user.keyboard('{Escape}')
  await press(s.user, 'Close anyway', await question())
  await s.answer(fail(500, 'internal', 'boom'))
  expect((await screen.findAllByText('Tax is not confirmed as deleted'))[0]).toBeInTheDocument()
  expect(screen.getAllByText('It may be deleted: check before you try again.')[0]).toBeInTheDocument()
})

// What a second try, a slow reload or a lost network does to these dialogs.

const lost = () => {
  throw new TypeError('the connection was reset')
}
/** Answers in turn; the last one goes on. */
const inTurn = (...all: (() => Reply | Promise<Reply>)[]) => {
  let n = 0
  return () => all[Math.min(n++, all.length - 1)]!()
}
function gate() {
  let open!: (r: Reply) => void
  const reply = new Promise<Reply>((r) => (open = r))
  return { reply: () => reply, answer: (r: Reply) => act(async () => open(r)) }
}

function app(path: string, routes: Parameters<typeof installApi>[0]) {
  const calls = installApi({
    ...signedIn(),
    'GET /api/v1/categories': page([]),
    'GET /api/v1/labels': page([TAX]),
    'GET /api/v1/buckets': page([]),
    'GET /api/v1/merchants': page([LIDL, MAXIMA]),
    ['GET /api/v1/merchants/' + LIDL.id]: ok(LIDL),
    ['GET /api/v1/merchants/' + MAXIMA.id]: ok(MAXIMA),
    'GET /api/v1/transactions': page([]),
    'GET /api/v1/commitments': page([]),
    'GET /api/v1/commitments/c-rent': ok(RENT),
    ...routes,
  })
  renderApp(path, new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  return { calls, user: userEvent.setup(), sent: (write: string) => calls.filter((c) => `${c.method} ${c.path}` === write) }
}
const form = (name: string) => FORMS.find((f) => f.form === name)!
const submit = (user: User, d: HTMLElement, name: string | RegExp) => press(user, name, d)

const ABSORBED = { ...MAXIMA, archived: true, merged_into: LIDL.id, version: 2 }
const MERGE = 'POST /api/v1/merchants/' + LIDL.id + '/merge'
const conflict = () => fail(409, 'version_conflict', 'changed')

describe('a merge pressed again after its answer was lost', () => {
  // What became of Maxima shows only after the second send: the check before it still found nothing changed.
  async function twice(absorbed: () => Reply, second: () => Reply = conflict) {
    let posts = 0
    const counted = (r: () => Reply) => () => (posts++, r())
    const s = app('/merchants/' + LIDL.id, { [MERGE]: inTurn(counted(lost), counted(second)), ['GET /api/v1/merchants/' + MAXIMA.id]: () => (posts < 2 ? ok(MAXIMA) : absorbed()) })
    const [d] = await form('merge merchants').open(s.user)
    await submit(s.user, d, 'Merge')
    await within(d).findByText(/Not confirmed/)
    await submit(s.user, d, 'Merge')
    await waitFor(() => expect(s.sent(MERGE)).toHaveLength(2))
    return { ...s, d }
  }

  it.each([
    ['version_conflict', conflict],
    ['merchant_archived', () => fail(409, 'merchant_archived', 'archived')],
  ])('says that the earlier one merged, after a %s', async (_, refusal) => {
    const s = await twice(() => ok(ABSORBED), refusal)
    expect(await screen.findByText('Maxima was merged into Lidl and archived, perhaps by your earlier try. This cannot be undone in place.')).toBeInTheDocument()
    await waitFor(() => expect(s.d).not.toBeInTheDocument())
    expect(screen.queryByText(/Nothing was changed/)).toBeNull()
  })

  it('stays not confirmed when the merchant cannot be read', async () => {
    const s = await twice(() => fail(503, 'unavailable', 'later'))
    expect(await within(s.d).findByText(/Not confirmed: your earlier merge of Maxima may be saved/)).toBeInTheDocument()
    expect(within(s.d).queryByText(/Nothing was changed/)).toBeNull()
  })

  it('keeps the refusal when the merchant was not merged', async () => {
    const s = await twice(() => ok(MAXIMA))
    expect(await within(s.d).findByText(/changed elsewhere.*Nothing was changed/)).toBeInTheDocument()
  })

  it('says that the merchant is gone, and was never merged', async () => {
    const s = await twice(() => fail(404, 'not_found', 'no such resource'))
    expect(await within(s.d).findByText('Maxima was deleted. Choose a merchant again.')).toBeInTheDocument()
    expect(within(s.d).queryByText(/Not confirmed/)).toBeNull()
  })

  it('says that the earlier one merged when the check before sending finds it, and sends nothing again', async () => {
    let posts = 0
    const s = app('/merchants/' + LIDL.id, {
      [MERGE]: () => (posts++, lost()),
      ['GET /api/v1/merchants/' + MAXIMA.id]: () => ok(posts ? ABSORBED : MAXIMA),
    })
    const [d] = await form('merge merchants').open(s.user)
    await submit(s.user, d, 'Merge')
    await within(d).findByText(/Not confirmed/)
    await submit(s.user, d, 'Merge')
    expect(await screen.findByText('Maxima was merged into Lidl and archived, perhaps by your earlier try. This cannot be undone in place.')).toBeInTheDocument()
    expect(s.sent(MERGE)).toHaveLength(1)
  })

  it('says where the merchant that remained went when it was merged into a third', async () => {
    const third = { merged_into: 'third' }
    let merged = false
    const s = app('/merchants/' + LIDL.id, {
      [MERGE]: inTurn(lost, () => ((merged = true), fail(409, 'merchant_archived', 'archived'))),
      ['GET /api/v1/merchants/' + MAXIMA.id]: () => ok(merged ? { ...ABSORBED, ...third } : MAXIMA),
      ['GET /api/v1/merchants/' + LIDL.id]: () => ok(merged ? { ...LIDL, archived: true, ...third } : LIDL),
      'GET /api/v1/merchants/third': ok(merchant('N00', 'Rimi')),
    })
    const [d] = await form('merge merchants').open(s.user)
    await submit(s.user, d, 'Merge')
    await within(d).findByText(/Not confirmed/)
    await submit(s.user, d, 'Merge')
    await waitFor(() => expect(s.sent(MERGE)).toHaveLength(2))
    // The page reads the merchant again and may take the dialog's opener away; the words are what matter.
    expect((await screen.findAllByText('Not confirmed: your earlier merge of Maxima may be saved. Since then Lidl was itself merged into Rimi, so it cannot be checked here. Check Rimi before you try again.'))[0]).toBeInTheDocument()
    expect(screen.queryByText(/Nothing was changed/)).toBeNull()
  })

  it('stays not confirmed when the merchant that remained cannot be read after the absorbed one was merged elsewhere', async () => {
    let merged = false
    const s = app('/merchants/' + LIDL.id, {
      [MERGE]: inTurn(lost, () => ((merged = true), fail(409, 'merchant_archived', 'archived'))),
      ['GET /api/v1/merchants/' + MAXIMA.id]: () => ok(merged ? { ...ABSORBED, merged_into: 'third' } : MAXIMA),
      ['GET /api/v1/merchants/' + LIDL.id]: () => (merged ? fail(503, 'unavailable', 'later') : ok(LIDL)),
    })
    const [d] = await form('merge merchants').open(s.user)
    await submit(s.user, d, 'Merge')
    await within(d).findByText(/Not confirmed/)
    await submit(s.user, d, 'Merge')
    await waitFor(() => expect(s.sent(MERGE)).toHaveLength(2))
    expect((await screen.findAllByText(/Not confirmed: your earlier merge of Maxima may be saved/))[0]).toBeInTheDocument()
    expect(screen.queryByText(/Nothing was changed/)).toBeNull()
  })

  it('says of another merchant, after the first one turns out merged, that it was perhaps the earlier try', async () => {
    const rimi = merchant('N00', 'Rimi')
    let posts = 0
    const s = app('/merchants/' + LIDL.id, {
      'GET /api/v1/merchants': page([LIDL, MAXIMA, rimi]),
      [MERGE]: () => (posts++ ? conflict() : lost()),
      ['GET /api/v1/merchants/' + MAXIMA.id]: () => ok(posts < 2 ? MAXIMA : ABSORBED),
      ['GET /api/v1/merchants/' + rimi.id]: ok(rimi),
    })
    const [d] = await form('merge merchants').open(s.user)
    await submit(s.user, d, 'Merge')
    await within(d).findByText(/Not confirmed/)
    await s.user.selectOptions(within(d).getByLabelText('Merchant to merge into this one'), rimi.id)
    await s.user.click(within(d).getByRole('checkbox'))
    await submit(s.user, d, 'Merge')
    expect(await within(d).findByText('Maxima was merged into Lidl, perhaps by your earlier try. This one was not saved: check it and press Merge again.')).toBeInTheDocument()
  })
})

describe('a delete of what somebody else deleted', () => {
  const gone = () => fail(404, 'not_found', 'no such resource')

  it('says that the label was already deleted, and reads the list again', async () => {
    let rows = [TAX]
    const s = app('/organisation?kind=label', { 'GET /api/v1/labels': () => page(rows), ['DELETE /api/v1/labels/' + TAX.id]: () => ((rows = []), gone()) })
    const [d] = await form('delete a label').open(s.user)
    await submit(s.user, d, 'Delete Tax')
    expect(await screen.findByText('Tax was already deleted.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Actions for Tax' })).toBeNull())
    expect(screen.queryByText(/no such resource/)).toBeNull()
  })

  // A proxy with no route to Ledger answers 404 too, and knows nothing about what was to be deleted.
  const notLedgers = () => ({ status: 404, json: {} })

  it('does not call a label deleted for a 404 that is not Ledger’s', async () => {
    const s = app('/organisation?kind=label', { 'GET /api/v1/labels': () => page([TAX]), ['DELETE /api/v1/labels/' + TAX.id]: notLedgers })
    const [d] = await form('delete a label').open(s.user)
    await submit(s.user, d, 'Delete Tax')
    expect(await within(d).findByText(/Not confirmed: The request failed\./)).toBeInTheDocument()
    expect(screen.queryByText(/already deleted|was deleted/)).toBeNull()
  })

  it('does not call a merchant deleted for a 404 that is not Ledger’s', async () => {
    const s = app('/merchants/' + LIDL.id, { ['DELETE /api/v1/merchants/' + LIDL.id]: notLedgers })
    await choose(s.user, 'Lidl', 'Delete')
    const d = await screen.findByRole('alertdialog')
    await press(s.user, 'Delete Lidl', d)
    expect(await within(d).findByText(/The request failed/)).toBeInTheDocument()
    expect(d).not.toHaveTextContent('Nothing was changed')
    expect(screen.queryByText(/already deleted/)).toBeNull()
  })

  it.each([
    ['says that the merchant was already deleted', [gone], 'Lidl was already deleted'],
    ['says after a lost answer that the earlier try perhaps deleted the merchant', [lost, gone], 'Lidl was deleted, perhaps by your earlier try'],
  ])('%s, and goes to the list', async (_, answers, words) => {
    const s = app('/merchants/' + LIDL.id, { ['DELETE /api/v1/merchants/' + LIDL.id]: inTurn(...answers) })
    await choose(s.user, 'Lidl', 'Delete')
    const d = await screen.findByRole('alertdialog')
    await press(s.user, 'Delete Lidl', d)
    if (answers.length > 1) {
      await within(d).findByText(/Not confirmed/)
      await press(s.user, 'Delete Lidl', d)
    }
    expect((await screen.findAllByText(words))[0]).toBeInTheDocument()
    expect(await screen.findByRole('heading', { level: 1, name: 'Merchants' })).toBeInTheDocument()
    expect(screen.queryByText(/no such resource|Nothing was changed/)).toBeNull()
  })
})

describe('a delete pressed again after its answer was lost', () => {
  const DELETE = 'DELETE /api/v1/labels/' + TAX.id
  const gone = () => fail(404, 'not_found', 'no such resource')

  async function twice(second: () => Reply | Promise<Reply>) {
    const s = app('/organisation?kind=label', { [DELETE]: inTurn(lost, second) })
    const [d] = await form('delete a label').open(s.user)
    await submit(s.user, d, 'Delete Tax')
    await within(d).findByText(/Not confirmed/)
    await submit(s.user, d, 'Delete Tax')
    return { ...s, d }
  }

  it('says that it is deleted when it is not there any more', async () => {
    const s = await twice(gone)
    expect(await screen.findByText('Tax was deleted, perhaps by your earlier try.')).toBeInTheDocument()
    await waitFor(() => expect(s.d).not.toBeInTheDocument())
    expect(screen.queryByText(/no such resource|not confirmed/)).toBeNull()
  })

  it('says so also when the dialog was closed over the second try', async () => {
    const g = gate()
    const s = await twice(g.reply)
    await s.user.keyboard('{Escape}')
    await press(s.user, 'Close anyway', await question())
    await g.answer(gone())
    expect((await screen.findAllByText('Tax was deleted'))[0]).toBeInTheDocument()
    expect(screen.queryByText(/not confirmed as saved/)).toBeNull()
  })

  it('names the version read again after a change elsewhere', async () => {
    let now = TAX
    const s = app('/organisation?kind=label', {
      'GET /api/v1/labels': () => page([now]),
      ['GET /api/v1/labels/' + TAX.id]: () => ok(now),
      [DELETE]: inTurn(() => ((now = { ...TAX, name: 'Taxes', version: 2 }), conflict()), () => ok({ reassigned: 0 })),
    })
    const [d] = await form('delete a label').open(s.user)
    await submit(s.user, d, 'Delete Tax')
    await within(d).findByText(/changed elsewhere/)
    await s.user.click(await within(d).findByRole('button', { name: 'Delete Taxes' }))
    expect(await screen.findByText('Taxes was deleted.')).toBeInTheDocument()
    expect(JSON.stringify(s.sent(DELETE)[1]!.headers)).toContain('\\"2\\"')
  })
})

it('gives the card the focus when a delete closed over takes its row away later', async () => {
  const g = gate()
  let slow = false
  const s = app('/organisation?kind=label', { 'GET /api/v1/labels': () => (slow ? g.reply() : page([TAX])), ['DELETE /api/v1/labels/' + TAX.id]: lost })
  const [d] = await form('delete a label').open(s.user)
  await submit(s.user, d, 'Delete Tax')
  await within(d).findByText(/Not confirmed/)
  await s.user.keyboard('{Escape}')
  const asked = await question()
  slow = true
  await press(s.user, 'Close anyway', asked)
  // Focus is back on the row's button when the reload takes the row.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for Tax' })).toHaveFocus())
  await g.answer(page([]))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Actions for Tax' })).toBeNull())
  await waitFor(() => expect(document.activeElement).not.toBe(document.body))
})

describe('a form closed over while its list reloads', () => {
  const RENAMED = { ...TAX, name: 'Taxes', version: 2 }
  const cases = [
    { name: 'add a label', list: 'GET /api/v1/labels', listed: page([TAX]), again: ['Add label', 'Add a label', 'Name'] },
    { name: 'rename a label', list: 'GET /api/v1/labels', listed: page([TAX]), again: ['Add label', 'Add a label', 'Name'] },
    { name: 'delete a label', list: 'GET /api/v1/labels', listed: page([TAX]), again: ['Add label', 'Add a label', 'Name'] },
    { name: 'rename a merchant', list: 'GET /api/v1/merchants/' + LIDL.id, listed: ok(LIDL), again: [/^Rename/, /^Rename Lidl/, 'Display name'] },
    { name: 'merge merchants', list: 'GET /api/v1/merchants/' + LIDL.id, listed: ok(LIDL), again: [/^Rename/, 'Rename Lidl', 'Display name'] },
  ] as const

  it.each(cases)('leaves a form opened since, after $name', async ({ name, list, listed, again }) => {
    const f = form(name)
    const g = gate()
    let slow = false
    const s = app(f.path, { [list]: () => (slow ? g.reply() : listed), [f.write]: () => ((slow = true), name === 'rename a label' ? ok(RENAMED) : f.saved[0]) })
    const [d, save] = await f.open(s.user)
    await submit(s.user, d, save)
    await waitFor(() => expect(s.sent(f.write)).toHaveLength(1))
    await s.user.keyboard('{Escape}')
    await press(s.user, 'Close anyway', await question())
    await waitFor(() => expect(d).not.toBeInTheDocument())
    const [opener, title, field] = again
    await press(s.user, (await screen.findByRole('button', { name: opener })).textContent!)
    const next = await dialog(title)
    await replace(s.user, within(next).getByLabelText(field), 'Typed since')
    await g.answer(listed)
    expect((await screen.findAllByText(f.saved[1]))[0]).toBeInTheDocument()
    expect(next).toBeInTheDocument()
    expect(within(next).getByLabelText(field)).toHaveValue('Typed since')
    // Said once, by the toast; not by the page as well.
    expect(screen.queryByText(/was added\.|was saved\.|^Renamed to|was merged into|was deleted\./)).toBeNull()
  })
})

it.each(['add a label', 'rename a label', 'delete a label', 'add a merchant', 'rename a merchant', 'merge merchants'])('sends %s once for two presses with no pause', async (name) => {
  const f = form(name)
  const s = app(f.path, { [f.write]: () => new Promise<Reply>(() => {}) })
  const [d, save] = await f.open(s.user)
  const button = within(d).getByRole('button', { name: save })
  act(() => {
    fireEvent.submit(button.closest('form')!)
    fireEvent.submit(button.closest('form')!)
  })
  await waitFor(() => expect(s.sent(f.write).length).toBeGreaterThan(0))
  await new Promise((r) => setTimeout(r, 20))
  expect(s.sent(f.write)).toHaveLength(1)
})

it.each(['delete a label', 'merge merchants'])('says that %s waits for the network', async (name) => {
  const f = form(name)
  const s = app(f.path, {})
  const [d, save] = await f.open(s.user)
  act(() => onlineManager.setOnline(false))
  await submit(s.user, d, save)
  expect(await within(d).findByText('Waiting for the network: this try has not been sent yet.')).toBeInTheDocument()
  expect(s.sent(f.write)).toHaveLength(0)
})

it.each(['delete a label', 'merge merchants'])('says only of the new try of %s that it was not sent, after a lost answer', async (name) => {
  const f = form(name)
  const s = app(f.path, { [f.write]: lost })
  const [d, save] = await f.open(s.user)
  await submit(s.user, d, save)
  await within(d).findByText(/Not confirmed/)
  act(() => onlineManager.setOnline(false))
  await submit(s.user, d, save)
  expect(await within(d).findByText('Waiting for the network: this try has not been sent yet.')).toBeInTheDocument()
  expect(within(d).queryByText(/nothing has been sent/)).toBeNull()
  expect(s.sent(f.write)).toHaveLength(1)
})

it('says of a merchant added again that the earlier try may have stored it, at the name field', async () => {
  const taken = () => fail(409, 'merchant_alias_taken', 'taken')
  let rows = [LIDL]
  const s = app('/merchants', { 'GET /api/v1/merchants': () => page(rows), 'POST /api/v1/merchants': inTurn(lost, taken) })
  const [d] = await form('add a merchant').open(s.user)
  await submit(s.user, d, 'Add merchant')
  await within(d).findByText(/Not confirmed/)
  rows = [LIDL, merchant('I00', 'Iki')]
  await submit(s.user, d, 'Add merchant')
  expect(await within(d).findByText('A merchant already has the name or alias Iki, perhaps from your earlier try: check the list.')).toBeInTheDocument()
  await waitFor(() => expect(within(d).getByLabelText('Display name')).toHaveFocus())
  expect(within(d).queryByText(/Another merchant already has|Nothing was changed/i)).toBeNull()
  // The list behind is read again, so that there is something to check.
  expect((await screen.findAllByRole('link', { name: 'Iki', hidden: true }))[0]).toBeInTheDocument()
})

it('does not say that a merchant is named what is only an alias, when an add is pressed again', async () => {
  const taken = () => fail(409, 'merchant_alias_taken', 'taken')
  // The first add never arrived; the name is an alias of another merchant.
  const s = app('/merchants', { 'GET /api/v1/merchants': page([{ ...LIDL, aliases: [...LIDL.aliases, { ...LIDL.aliases[0]!, id: 'A99', name: 'Iki' }] }]), 'POST /api/v1/merchants': inTurn(lost, taken) })
  const [d] = await form('add a merchant').open(s.user)
  await submit(s.user, d, 'Add merchant')
  await within(d).findByText(/Not confirmed/)
  await submit(s.user, d, 'Add merchant')
  expect(await within(d).findByText('A merchant already has the name or alias Iki, perhaps from your earlier try: check the list.')).toBeInTheDocument()
  expect(within(d).queryByText(/merchant named Iki/)).toBeNull()
})

it('keeps the refusal of a taken name when no add went unanswered', async () => {
  const s = app('/merchants', { 'POST /api/v1/merchants': () => fail(409, 'merchant_alias_taken', 'taken') })
  const [d] = await form('add a merchant').open(s.user)
  await submit(s.user, d, 'Add merchant')
  expect(await within(d).findByText(/^Another merchant already has this name or alias/)).toBeInTheDocument()
})

it('says of a merchant add with a lost answer to check the list', async () => {
  const s = app('/merchants', { 'POST /api/v1/merchants': lost })
  const [d] = await form('add a merchant').open(s.user)
  await submit(s.user, d, 'Add merchant')
  expect(await within(d).findByText('Not confirmed: there is no connection to the server. It may be saved: check the list before you try again.')).toBeInTheDocument()
})

it('says of an end with a lost answer that it is not confirmed', async () => {
  const s = app('/commitments/c-rent', { 'PATCH /api/v1/commitments/c-rent': lost })
  const [d] = await form('end a commitment').open(s.user)
  await submit(s.user, d, 'End commitment')
  expect(await within(d).findByText('Not confirmed: there is no connection to the server. It may be saved: check the end date on this page before you try again.')).toBeInTheDocument()
})

it('says of a label added again that the earlier try may have stored it, at the name field', async () => {
  const taken = () => fail(409, 'duplicate_name', 'A label named Fees already exists.', { field: 'name' })
  let rows = [TAX]
  const s = app('/organisation?kind=label', { 'GET /api/v1/labels': () => page(rows), 'POST /api/v1/labels': inTurn(lost, taken) })
  const [d] = await form('add a label').open(s.user)
  await submit(s.user, d, 'Add label')
  await within(d).findByText(/Not confirmed/)
  rows = [TAX, def('label', 'N00', 'Fees')]
  await submit(s.user, d, 'Add label')
  expect(await within(d).findByText('A label named Fees already exists, perhaps from your earlier try: check the list.')).toBeInTheDocument()
  await waitFor(() => expect(within(d).getByLabelText('Name')).toHaveFocus())
  // The list behind is read again, so that there is something to check.
  expect(await screen.findByRole('button', { name: 'Actions for Fees', hidden: true })).toBeInTheDocument()
})

it('goes back to the last field used after the password prompt, not to the first', async () => {
  const s = app('/organisation', {
    'GET /api/v1/categories': page([def('category', 'C00', 'Home')]),
    'GET /api/v1/auth/methods': ok({ password: true, oidc: null }),
    'POST /api/v1/categories': () => fail(403, 'reauthentication_required', 'confirm'),
  })
  await press(s.user, (await screen.findByRole('button', { name: 'Add category' })).textContent!)
  const d = await dialog('Add a category')
  await s.user.type(within(d).getByLabelText('Name'), 'Fees')
  const parent = within(d).getByLabelText('Parent category')
  await within(d).findByRole('option', { name: 'Home' })
  await s.user.selectOptions(parent, 'Home')
  await submit(s.user, d, 'Add category')
  const prompt = await dialog('Confirm your password')
  await s.user.type(await within(prompt).findByLabelText('Password'), 'x')
  await press(s.user, 'Cancel', prompt)
  await waitFor(() => expect(prompt).not.toBeInTheDocument())
  await s.user.keyboard('{Escape}')
  await press(s.user, 'Keep editing', await question())
  await waitFor(() => expect(parent).toHaveFocus())
})
