import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@/components/toast'
import { DialogContent } from '@/components/ui/dialog'
import { ApiError, NetworkError } from '@/lib/api'
import { kindOfUnsaved, mayBeSaved, useSave } from '@/lib/saves'
import { holdPage, markSessionOver, resetSessionEnd, sessionEnd } from '@/lib/session-end'
import { useLeaveGuard } from './leave-guard'
import { GuardedDialog, useSheetUnsaved } from './sheet-guard'

// A form of the page and one in a dialog over it: every way out asks one question, and its answer counts for both
// (ADR-0118, point 6).

afterEach(() =>
  act(() => {
    onlineManager.setOnline(true)
    resetSessionEnd()
  }),
)

type Request = () => Promise<unknown>
function Form({ label, request, guard, onDone }: { label: string; request: Request; guard: 'page' | 'dialog'; onDone?: () => void }) {
  const [value, setValue] = useState('')
  const save = useSave({ what: 'The ' + label, mutationFn: request, onSuccess: () => onDone?.() })
  const unsaved = value !== ''
  const dialog = useLeaveGuard(guard === 'page' && (unsaved || save.isPending || (save.isError && mayBeSaved(save.error))), () => kindOfUnsaved([save.tracked]), save.tracked.drop)
  useSheetUnsaved(guard === 'dialog' && unsaved, save.tracked)
  return (
    <>
      <input aria-label={label} value={value} onChange={(e) => setValue(e.target.value)} />
      <button type="button" onClick={() => save.mutate()}>{'Save ' + label}</button>
      {save.isError && <p>{label + ' failed'}</p>}
      {dialog}
    </>
  )
}

function answered() {
  const waiting: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = []
  const request = vi.fn<Request>(() => new Promise((resolve, reject) => waiting.push({ resolve, reject })))
  return { request, resolve: () => act(async () => waiting.shift()!.resolve({})), reject: (e: unknown) => act(async () => waiting.shift()!.reject(e)) }
}

/** What became of a form: nothing entered, typed only, a save that waits for the network, one that is out, one whose answer was lost. */
type State = 'nothing' | 'typed' | 'waiting' | 'sent' | 'lost'

async function start(page: State, over: State) {
  const alias = answered()
  const name = answered()
  function Page() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <h1>The page</h1>
        <Form label="alias" guard="page" request={alias.request} />
        <button type="button" onClick={() => setOpen(true)}>Open</button>
        <GuardedDialog open={open} onClose={() => setOpen(false)}>
          <DialogContent title="Rename">{open && <Form label="name" guard="dialog" request={name.request} onDone={() => setOpen(false)} />}</DialogContent>
        </GuardedDialog>
      </>
    )
  }
  const root = createRootRoute({ component: Outlet })
  const at = (path: string, component: () => React.JSX.Element) => createRoute({ getParentRoute: () => root, path, component })
  const router = createRouter({ routeTree: root.addChildren([at('/', Page), at('/other', () => <h1>Another page</h1>)]), history: createMemoryHistory({ initialEntries: ['/'] }) })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <RouterProvider router={router as never} />
      </ToastProvider>
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  const bring = async (label: string, api: typeof alias, state: State) => {
    const field = await screen.findByLabelText(label)
    if (state !== 'nothing') await user.type(field, 'my ' + label)
    if (state === 'nothing' || state === 'typed') return
    if (state === 'waiting') act(() => onlineManager.setOnline(false))
    await user.click(screen.getByRole('button', { name: 'Save ' + label }))
    if (state === 'lost') {
      await api.reject(new NetworkError(new TypeError('gone')))
      await screen.findByText(label + ' failed')
    }
  }
  await bring('alias', alias, page)
  await user.click(screen.getByRole('button', { name: 'Open' }))
  await bring('name', name, over)
  await user.click(screen.getByLabelText('name'))
  return { user, alias, name, go: () => act(async () => void router.navigate({ to: '/other' } as never)) }
}
const questions = () => screen.queryAllByRole('alertdialog')
const press = (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(within(questions()[0]!).getByRole('button', { name }))
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)))
const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value

const TYPED = ['Leave without saving?', 'Stay', 'Leave without saving'] as const
const SENT = ['Leave this page?', 'Stay', 'Leave anyway'] as const
const CASES: [State, State, readonly [string, string, string]][] = [
  // Only the page.
  ['typed', 'nothing', TYPED],
  ['waiting', 'nothing', TYPED],
  ['sent', 'nothing', SENT],
  ['lost', 'nothing', SENT],
  // Only the dialog: its own words.
  ['nothing', 'typed', ['Close without saving?', 'Keep editing', 'Close without saving']],
  ['nothing', 'waiting', ['Close without saving?', 'Keep waiting', 'Close without saving']],
  ['nothing', 'sent', ['Close this form?', 'Keep open', 'Close anyway']],
  ['nothing', 'lost', ['Close this form?', 'Keep open', 'Close anyway']],
  // Both: the page's words, which are true of either.
  ['typed', 'typed', TYPED],
  ['typed', 'waiting', TYPED],
  ['typed', 'sent', SENT],
  ['typed', 'lost', SENT],
  ['waiting', 'typed', TYPED],
  ['waiting', 'waiting', TYPED],
  ['sent', 'typed', SENT],
  ['sent', 'waiting', SENT],
  ['sent', 'sent', SENT],
  ['lost', 'typed', SENT],
  ['lost', 'waiting', SENT],
  ['lost', 'lost', SENT],
]

describe.each(CASES)('leaving with the page %s and the dialog %s', (page, over, [title, stay, leave]) => {
  it('asks once: staying keeps both and the focus, leaving asks nothing more', async () => {
    const { user, alias, name, go } = await start(page, over)
    const before = [value('alias'), value('name')]
    const sent = [alias.request.mock.calls.length, name.request.mock.calls.length]
    await go()
    await waitFor(() => expect(questions()).toHaveLength(1))
    expect(questions()[0]).toHaveTextContent(title)
    await press(user, stay)
    await waitFor(() => expect(questions()).toHaveLength(0))
    await settle()
    expect(questions()).toHaveLength(0)
    expect(screen.getByRole('dialog', { name: 'Rename' })).toBeInTheDocument()
    expect([value('alias'), value('name')]).toEqual(before)
    expect(screen.getByLabelText('name')).toHaveFocus()

    await go()
    await waitFor(() => expect(questions()).toHaveLength(1))
    await press(user, leave)
    expect(await screen.findByRole('heading', { name: 'Another page' })).toBeInTheDocument()
    await settle()
    expect(questions()).toHaveLength(0)
    // What waited is dropped for good, in the page and in the dialog.
    act(() => onlineManager.setOnline(true))
    await settle()
    expect([alias.request.mock.calls.length, name.request.mock.calls.length]).toEqual(sent)
    // The dialog's save is let go of as its own Close does it: a notice says what became of it.
    if (over === 'sent') await name.resolve()
    if (over === 'sent') expect((await screen.findAllByText('The name was saved'))[0]).toBeInTheDocument()
    if (over === 'lost') expect((await screen.findAllByText('The name is not confirmed as saved'))[0]).toBeInTheDocument()
  })
})

describe('a page and a dialog with something unsaved', () => {
  it('asks nothing when neither holds anything', async () => {
    const { go } = await start('nothing', 'nothing')
    await go()
    expect(await screen.findByRole('heading', { name: 'Another page' })).toBeInTheDocument()
    expect(questions()).toHaveLength(0)
  })

  it('asks only about the dialog when only the dialog is closed', async () => {
    const { user } = await start('typed', 'typed')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(questions()).toHaveLength(1))
    expect(questions()[0]).toHaveTextContent('Close without saving?')
    await press(user, 'Close without saving')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(questions()).toHaveLength(0)
    expect(value('alias')).toBe('my alias')
  })

  it('changes its words when a save is refused under it', async () => {
    const { name, go } = await start('typed', 'sent')
    await go()
    await waitFor(() => expect(questions()[0]).toHaveTextContent('Leave this page?'))
    await name.reject(new ApiError(422, { code: 'invalid', message: 'no' }))
    await waitFor(() => expect(questions()[0]).toHaveTextContent('Leave without saving?'))
    expect(questions()).toHaveLength(1)
  })

  it('goes when the dialog is saved under it, and keeps the text of the page', async () => {
    const { name, go } = await start('typed', 'sent')
    await go()
    await waitFor(() => expect(questions()).toHaveLength(1))
    await name.resolve()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(questions()).toHaveLength(0))
    expect(screen.getByRole('heading', { name: 'The page' })).toBeInTheDocument()
    expect(value('alias')).toBe('my alias')
    // The next departure asks again, about what is left.
    await go()
    await waitFor(() => expect(questions()).toHaveLength(1))
    expect(questions()[0]).toHaveTextContent('Leave without saving?')
  })

  it.each([
    ['typed', 'typed', 'typed'],
    ['typed', 'lost', 'both'],
    ['lost', 'typed', 'both'],
    ['lost', 'lost', 'sent'],
  ] as const)('a session that ends drops the question and keeps the page: the page %s, the dialog %s', async (page, over, unsaved) => {
    const { go } = await start(page, over)
    await go()
    await waitFor(() => expect(questions()).toHaveLength(1))
    act(() => {
      markSessionOver()
      holdPage(() => {})
    })
    await waitFor(() => expect(questions()).toHaveLength(0))
    expect(sessionEnd().unsaved).toBe(unsaved)
    expect(value('alias')).toBe('my alias')
    expect(value('name')).toBe('my name')
  })
})
