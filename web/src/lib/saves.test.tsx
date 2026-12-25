import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { typeAndAtOnce } from '@/test/close-question'
import { Sheet, SheetContent } from '@/components/sheet'
import { GuardedSheet, SheetCancel, useSheetUnsaved } from '@/components/sheet-guard'
import { ToastProvider } from '@/components/toast'
import { ApiError, NetworkError } from '@/lib/api'
import { Unanswered, useSave } from './saves'
import { useSheetForm } from './sheet-form'

// Closing a form while its save waits or runs (C-S10-UI-10, ADR-0116), for both kinds of form Sheet.

beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
})
afterEach(() => act(() => onlineManager.setOnline(true)))

interface FormProps {
  request: (value: string) => Promise<unknown>
  onDone: () => void
  onClose: () => void
  /** Runs before the request, as a form's own preparation does. */
  onMutate?: () => Promise<void>
  /** A form's own words for the question. */
  asks?: { sent: string; unanswered: string }
}
const useValueSave = ({ request, onDone, onMutate, asks }: FormProps) => useSave({ what: 'The payment', gcTime: 0, asks, mutationFn: request, onMutate, onSuccess: () => onDone() })

function Inside(p: FormProps) {
  const [value, setValue] = useState('')
  const save = useValueSave(p)
  useSheetUnsaved(value !== '', save.tracked)
  return (
    <>
      <input aria-label="Value" value={value} disabled={save.isPending} onChange={(e) => setValue(e.target.value)} />
      {save.isError && <p>{save.error.message}</p>}
      <SheetCancel onCancel={p.onClose} busy={save.isPending}>Cancel</SheetCancel>
      <button type="button" onClick={() => save.mutate(value)}>Save</button>
    </>
  )
}
const Guarded = (p: FormProps) => (
  <GuardedSheet onClose={p.onClose}>
    <SheetContent title="A form">
      <Inside {...p} />
    </SheetContent>
  </GuardedSheet>
)
function OnSheetForm(p: FormProps) {
  const save = useValueSave(p)
  const f = useSheetForm<object, { value: string }>({ latest: undefined, draftOf: () => ({ value: '' }), members: { value: { label: 'Value' } }, error: save.error, pending: save.isPending, save: save.tracked, onClose: p.onClose })
  return (
    <Sheet open onOpenChange={f.onOpenChange}>
      {f.closeQuestion}
      <SheetContent title="A form">
        <input aria-label="Value" value={f.v.value} onChange={(e) => f.set({ value: e.target.value })} />
        {save.isError && <p>{save.error.message}</p>}
        <button type="button" onClick={f.cancel}>Cancel</button>
        <button type="button" onClick={() => save.mutate(f.v.value)}>Save</button>
      </SheetContent>
    </Sheet>
  )
}

/** A request answered by the test. */
function answered() {
  const waiting: { resolve: (v?: unknown) => void; reject: (e: unknown) => void }[] = []
  const request = vi.fn<(value: string) => Promise<unknown>>(() => new Promise((resolve, reject) => waiting.push({ resolve, reject })))
  return { request, resolve: () => act(async () => waiting.shift()!.resolve({})), reject: (e: unknown) => act(async () => waiting.shift()!.reject(e)) }
}

async function start(Form: (p: FormProps) => React.JSX.Element, request: FormProps['request'], onMutate?: FormProps['onMutate'], asks?: FormProps['asks']) {
  const client = new QueryClient()
  const done = vi.fn()
  function Page() {
    const [open, setOpen] = useState(true)
    return (
      <>
        <h1>The page</h1>
        <button type="button" onClick={() => setOpen(true)}>Open</button>
        {open && <Form request={request} asks={asks} onMutate={onMutate} onDone={() => { done(); setOpen(false) }} onClose={() => setOpen(false)} />}
      </>
    )
  }
  const root = createRootRoute({ component: Outlet })
  const at = (path: string, component: () => React.JSX.Element) => createRoute({ getParentRoute: () => root, path, component })
  const router = createRouter({ routeTree: root.addChildren([at('/', Page), at('/other', () => <h1>Another page</h1>)]), history: createMemoryHistory({ initialEntries: ['/'] }) })
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RouterProvider router={router as never} />
      </ToastProvider>
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  await user.type(await screen.findByLabelText('Value'), '1.00')
  return { user, client, done, go: () => act(() => void router.navigate({ to: '/other' } as never)) }
}
const offline = () => act(() => onlineManager.setOnline(false))
const online = () => act(async () => onlineManager.setOnline(true))
const press = (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(screen.getByRole('button', { name }))
const question = () => screen.findByRole('alertdialog')
const noQuestion = () => waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
const closed = () => waitFor(() => expect(screen.queryByRole('dialog', { name: 'A form' })).toBeNull())
/** Long enough for everything a reconnect or an answer sets off. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)))
const LOST = /lost|without saving/i

describe.each([
  ['a GuardedSheet', Guarded],
  ['a useSheetForm Sheet', OnSheetForm],
])('closing %s', (_name, Form) => {
  const ways = [
    ['✕', (user) => user.click(within(screen.getByRole('dialog', { name: 'A form' })).getByRole('button', { name: 'Close' }))],
    ['Escape', (user) => user.keyboard('{Escape}')],
    ['Cancel', (user) => press(user, 'Cancel')],
    ['a link', (_user, go) => go()],
  ] as [string, (user: ReturnType<typeof userEvent.setup>, go: () => void) => unknown][]

  it('asks on an Escape in the same task as the typing', async () => {
    const { user } = await start(Form, answered().request)
    const field = screen.getByLabelText('Value')
    await user.clear(field)
    typeAndAtOnce(field, 'mine', () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(await question()).toHaveTextContent('Close without saving?')
    expect(field).toHaveValue('mine')
  })

  it.each(ways)('while the save waits: %s asks, keeping it sends it once, closing drops it for good', async (_way, leave) => {
    const api = answered()
    const { user, client, go } = await start(Form, api.request)
    offline()
    await press(user, 'Save')
    await leave(user, go)
    expect(await question()).toHaveTextContent('Close without saving?Your change is not saved yet: it waits for the network. If you close, it is dropped and never sent.')
    await press(user, 'Keep waiting')
    await noQuestion()
    expect(client.getMutationCache().getAll()).toHaveLength(1)
    await leave(user, go)
    await question()
    await press(user, 'Close without saving')
    await closed()
    // The typed value is kept nowhere.
    expect(client.getMutationCache().getAll()).toHaveLength(0)
    await online()
    await settle()
    expect(api.request).not.toHaveBeenCalled()
  })

  it('sends a waiting save once when the network returns, and the next one after a drop', async () => {
    const api = answered()
    const { user, done } = await start(Form, api.request)
    offline()
    await press(user, 'Save')
    await user.keyboard('{Escape}')
    await question()
    await press(user, 'Close without saving')
    await closed()
    await press(user, 'Open')
    await user.type(await screen.findByLabelText('Value'), '2.00')
    await press(user, 'Save')
    await online()
    await settle()
    expect(api.request.mock.calls).toEqual([['2.00']])
    await api.resolve()
    await closed()
    expect(done).toHaveBeenCalledOnce()
  })

  it.each(ways)('while the save runs: %s asks without calling it lost, and the form can be closed', async (_way, leave) => {
    const api = answered()
    const { user, done, go } = await start(Form, api.request)
    await press(user, 'Save')
    await leave(user, go)
    const asked = await question()
    expect(asked).toHaveTextContent('Close this form?Your change was sent and may be saved. Closing does not take it back. Ledger will tell you the result.')
    expect(asked).not.toHaveTextContent(LOST)
    await press(user, 'Close anyway')
    await closed()
    await api.resolve()
    expect((await screen.findAllByText('The payment was saved'))[0]).toBeInTheDocument()
    // What the save does for its open form is not done to whatever is on the screen now.
    expect(done).not.toHaveBeenCalled()
  })

  it('says a refusal, and an answer that never came, after the form was closed', async () => {
    const api = answered()
    const { user } = await start(Form, api.request)
    const saveAndClose = async () => {
      await press(user, 'Save')
      await user.keyboard('{Escape}')
      await question()
      await press(user, 'Close anyway')
      await closed()
    }
    await saveAndClose()
    await api.reject(new ApiError(422, { code: 'invalid', message: 'The amount is too high.' }))
    expect((await screen.findAllByText('The payment was not saved'))[0]).toBeInTheDocument()
    expect(screen.getAllByText('The amount is too high.')[0]).toBeInTheDocument()
    await press(user, 'Open')
    await user.type(await screen.findByLabelText('Value'), '2.00')
    await saveAndClose()
    await api.reject(new NetworkError(new TypeError('gone')))
    expect((await screen.findAllByText('The payment is not confirmed as saved'))[0]).toBeInTheDocument()
  })

  it.each([
    ['a lost answer', new NetworkError(new TypeError('gone'))],
    ['a 5xx', new ApiError(502, { message: 'bad gateway' })],
  ])('after %s the form never calls the save lost, also when the next try is refused', async (_what, error) => {
    const api = answered()
    const { user } = await start(Form, api.request)
    await press(user, 'Save')
    await api.reject(error)
    await screen.findByText(error.message)
    await press(user, 'Cancel')
    expect(await question()).toHaveTextContent('Close this form?Ledger did not confirm your change, so it may be saved. Check before you send it again.')
    await press(user, 'Keep open')
    await noQuestion()
    await press(user, 'Save')
    await api.reject(new ApiError(422, { code: 'invalid', message: 'refused' }))
    await screen.findByText('refused')
    await user.keyboard('{Escape}')
    const asked = await question()
    expect(asked).not.toHaveTextContent(LOST)
    await press(user, 'Close anyway')
    await closed()
    expect((await screen.findAllByText('The payment is not confirmed as saved'))[0]).toBeInTheDocument()
  })

  it.each([
    ['the usual words', undefined, 'The first one may be saved: check it.'],
    ['the form’s own words', { sent: 'The token is out.', unanswered: 'The token may be created.' }, 'The token may be created.'],
  ])('with a second try waiting behind a first one that was not confirmed, closing drops only the second: %s', async (_what, asks, first) => {
    const api = answered()
    const { user, client } = await start(Form, api.request, undefined, asks)
    await press(user, 'Save')
    await api.reject(new ApiError(503, { message: 'unavailable' }))
    await screen.findByText('unavailable')
    offline()
    await press(user, 'Save')
    await user.keyboard('{Escape}')
    const asked = await question()
    expect(asked).toHaveTextContent('Close this form?Your new try is not sent: closing drops it. ' + first)
    await press(user, 'Keep waiting')
    await noQuestion()
    await user.keyboard('{Escape}')
    await question()
    await press(user, 'Close anyway')
    await closed()
    expect((await screen.findAllByText('The payment is not confirmed as saved'))[0]).toBeInTheDocument()
    expect(screen.getAllByText('It may be saved: check before you try again.')[0]).toBeInTheDocument()
    await online()
    await settle()
    expect(api.request).toHaveBeenCalledOnce()
    expect(client.getMutationCache().getAll().filter((m) => m.state.status === 'pending')).toEqual([])
  })

  it('a refused save is known not to be saved: it asks about what was typed, and Cancel closes at once', async () => {
    const api = answered()
    const { user } = await start(Form, api.request)
    await press(user, 'Save')
    await api.reject(new ApiError(422, { code: 'invalid', message: 'refused' }))
    await screen.findByText('refused')
    await user.keyboard('{Escape}')
    expect(await question()).toHaveTextContent('What you changed in this form will be lost.')
    await press(user, 'Keep editing')
    await noQuestion()
    await press(user, 'Cancel')
    await closed()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('changes its words when the network returns under the question, with the focus on staying', async () => {
    const api = answered()
    const { user } = await start(Form, api.request)
    offline()
    await press(user, 'Save')
    await user.keyboard('{Escape}')
    await question()
    screen.getByRole('button', { name: 'Close without saving' }).focus()
    await online()
    await settle()
    expect(await question()).toHaveTextContent('Close this form?')
    expect(screen.getByRole('button', { name: 'Keep open' })).toHaveFocus()
    expect(api.request).toHaveBeenCalledOnce()
  })

  it('a press that comes with the reconnect does not close over a save that has just gone out', async () => {
    const api = answered()
    const { user } = await start(Form, api.request)
    offline()
    await press(user, 'Save')
    await user.keyboard('{Escape}')
    await question()
    const close = screen.getByRole('button', { name: 'Close without saving' })
    // The request leaves before the words can change: the press answers a question that is no longer true.
    await act(async () => {
      onlineManager.setOnline(true)
      while (api.request.mock.calls.length === 0) await Promise.resolve()
      expect(close).toHaveTextContent('Close without saving')
      close.click()
    })
    expect(screen.getByLabelText('Value')).toBeInTheDocument()
    expect(await question()).toHaveTextContent('Close this form?')
  })

  it('a save dropped while it was still being prepared is never sent either', async () => {
    const api = answered()
    let ready = () => {}
    const { user } = await start(Form, api.request, () => new Promise<void>((r) => { ready = r }))
    await press(user, 'Save')
    await user.keyboard('{Escape}')
    expect(await question()).toHaveTextContent('never sent')
    await press(user, 'Close without saving')
    await closed()
    await act(async () => ready())
    await settle()
    expect(api.request).not.toHaveBeenCalled()
  })
})

describe('saves that got no answer', () => {
  const sent = { version: 1, values: { name: 'mine' } }
  const holds = (v: { name: string }) => v.name === 'mine'

  it('are taken for stored only on the version they were sent on', () => {
    const u = new Unanswered<{ name: string }>()
    u.add(sent)
    expect(u.stored(1, holds)).toEqual({ name: 'mine' })
    expect(u.stored(2, holds)).toBeUndefined()
  })

  it('count a value as changed by each of them on the version, until a save on it is accepted', async () => {
    const u = new Unanswered<{ name: string }>()
    const base = { name: 'opened' }
    u.add(sent)
    u.add({ version: 1, values: base })
    u.add({ version: 2, values: { name: 'other' } })
    expect(u.lefts(1, base)).toEqual([{ name: 'mine' }, base])
    await u.send({ version: 1, values: base }, () => Promise.resolve())
    expect(u.lefts(1, base)).toEqual([])
    // What was sent is still known: it may arrive late.
    expect(u.stored(1, holds)).toEqual({ name: 'mine' })
  })

  it.each([
    ['the next one', 2, 'done'],
    ['a later one, which somebody else had a part in', 3, 'refused'],
  ])('finish a refused save when the loaded version is %s', async (_what, version, outcome) => {
    const u = new Unanswered<{ name: string }>()
    u.add(sent)
    const stale = new ApiError(409, { code: 'version_conflict', message: 'stale' })
    const got = u.save(sent, () => Promise.reject(stale), () => Promise.resolve({ version, name: 'mine' }))
    if (outcome === 'done') await expect(got).resolves.toEqual({ version, name: 'mine' })
    else await expect(got).rejects.toBe(stale)
  })
})

describe('what a form’s save leaves unanswered', () => {
  it('counts no longer as changed once a later save on the same version is accepted', async () => {
    let fail = true
    const client = new QueryClient()
    const { result } = renderHook(() => useSave({ what: 'The change', sends: (name: string) => ({ version: 1, values: { name } }), mutationFn: async () => {
      if (fail) throw new NetworkError()
    } }), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
    await act(() => result.current.mutateAsync('two').catch(() => {}))
    expect(result.current.tracked.unanswered.lefts(1, { name: 'one' })).toEqual([{ name: 'two' }])
    fail = false
    await act(() => result.current.mutateAsync('one'))
    expect(result.current.tracked.unanswered.lefts(1, { name: 'one' })).toEqual([])
  })
})
