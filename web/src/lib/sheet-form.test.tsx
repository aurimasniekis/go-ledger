import { useEffect, useState } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createBrowserHistory, createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, type RouterHistory } from '@tanstack/react-router'
import { describe, expect, it, vi } from 'vitest'
import { AnnouncerProvider } from '@/components/announcer'
import { Sheet, SheetContent } from '@/components/sheet'
import { ApiError } from '@/lib/api'
import { takeOver, useSheetForm, type FormMembers } from './sheet-form'

interface D {
  model: string
  fields: string[]
  key: string
}
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))
const members: FormMembers<object, D> = {
  model: { label: 'Model' },
  fields: { label: 'Fields', show: (x) => x.join(', ') || 'none', same: sameSet, set: true },
  key: { label: 'Key', written: () => 1 },
}
const d = (over: Partial<D> = {}): D => ({ model: 'm', fields: ['a', 'b'], key: '', ...over })
const run = (now: Partial<D>, edits: Partial<D>, locked: (k: keyof D) => boolean = () => false, was = d()) => takeOver(was, { ...was, ...now }, edits, members, locked)

describe('takeOver', () => {
  it('keeps an edit of a member only this person changed, and drops one that was taken back', () => {
    expect(run({}, { model: 'mine' })).toEqual({ edits: { model: 'mine' }, changes: [] })
    expect(run({ model: 'theirs' }, { model: 'm ' })).toEqual({ edits: {}, changes: [{ member: 'model', text: 'Now theirs (was m).' }] })
  })

  it('takes the server’s value where both changed one, with the other beside it unless they agree', () => {
    expect(run({ model: 'theirs' }, { model: 'mine' })).toEqual({ edits: {}, changes: [{ member: 'model', text: 'Now theirs (was m).', mine: { value: 'mine', text: 'mine' } }] })
    expect(run({ model: 'same' }, { model: 'same' }).changes[0]!.mine).toBeUndefined()
  })

  it('merges a set name by name: nothing either side removed comes back', () => {
    expect(run({ fields: ['b', 'd'] }, { fields: ['a', 'b', 'c'] }).edits).toEqual({ fields: ['b', 'd', 'c'] })
    expect(run({ fields: ['a', 'b', 'c'] }, { fields: ['b'] }).edits).toEqual({ fields: ['b', 'c'] })
  })

  it('names what was added to and removed from a set, not both lists', () => {
    expect(run({ fields: ['a'] }, {}).changes[0]!.text).toBe('b was removed.')
    expect(run({ fields: ['b', 'c', 'd'] }, {}).changes[0]!.text).toBe('c and d were added. a was removed.')
    expect(run({ fields: ['a', 'b', 'c', 'd', 'e'] }, {}).changes[0]!.text).toBe('c, d and e were added.')
    // A repeated name is named once; where only the repeating changed, both values are said.
    expect(run({ fields: ['a', 'b', 'c', 'c'] }, {}).changes[0]!.text).toBe('c was added.')
    expect(run({ fields: ['a', 'b', 'b'] }, {}).changes[0]!.text).toBe('Now a, b, b (was a, b).')
    expect(run({ fields: ['a'] }, { fields: ['a', 'b', 'c'] }).changes[0]!.text).toBe('b was removed. With your changes: a, c.')
    // An empty set can mean the default: both values are said.
    expect(run({ fields: [] }, {}).changes[0]!.text).toBe('Now none (was a, b).')
  })

  it('does not merge to or from an empty set, which can mean the default', () => {
    // Each removed one of the two: together nothing would be left, and that would send the provider's default.
    expect(run({ fields: ['a'] }, { fields: ['b'] })).toEqual({ edits: {}, changes: [{ member: 'fields', text: 'b was removed.', mine: { value: ['b'], text: 'b' } }] })
    expect(run({ fields: [] }, { fields: ['a', 'b', 'c'] }).edits).toEqual({})
  })

  it('drops an edit nobody can make any more and says so, and keeps a typed key without naming it', () => {
    const gone = 'You had: mine. It can no longer be changed here, so that is not saved.'
    expect(run({ model: 'pinned' }, { model: 'mine' }, (k) => k === 'model')).toEqual({ edits: {}, changes: [{ member: 'model', text: 'Now pinned (was m). ' + gone }] })
    // Pinned with the value it had: nothing changed there, but the edit is gone all the same.
    expect(run({}, { model: 'mine' }, (k) => k === 'model')).toEqual({ edits: {}, changes: [{ member: 'model', text: gone }] })
    expect(run({}, {}, (k) => k === 'model').changes).toEqual([])
    expect(run({}, { key: 'secret' })).toEqual({ edits: { key: 'secret' }, changes: [] })
    const key = run({}, { key: 'secret' }, (k) => k === 'key')
    expect(key).toEqual({ edits: {}, changes: [{ member: 'key', text: 'It can no longer be changed here, so what you typed is not saved.' }] })
  })

  describe('after an earlier conflict', () => {
    const mine = { value: 'mine', text: 'mine' }
    const before = [{ member: 'model' as const, text: 'Now theirs (was m).', mine }]
    const was = d({ model: 'theirs' })
    const again = (now: Partial<D>, edits: Partial<D> = {}, locked: (k: keyof D) => boolean = () => false) => takeOver(was, { ...was, ...now }, edits, members, locked, before)

    it('keeps their waiting value beside the form, whether the member changed again or not', () => {
      expect(again({ fields: ['a'] }).changes).toEqual([before[0], { member: 'fields', text: 'b was removed.' }])
      expect(again({ model: 'newer' }).changes).toEqual([{ member: 'model', text: 'Now newer (was theirs).', mine }])
    })

    it('keeps a waiting set beside the form while newer edits of it are merged', () => {
      const mineSet = { value: ['a', 'c'], text: 'a, c' }
      const waiting = [{ member: 'fields' as const, text: 'Now a, b (was a).', mine: mineSet }]
      const next = takeOver(d(), d({ fields: ['a', 'b', 'e'] }), { fields: ['a', 'b', 'x'] }, members, () => false, waiting)
      expect(next.edits).toEqual({ fields: ['a', 'b', 'e', 'x'] })
      expect(next.changes).toEqual([{ member: 'fields', text: 'e was added. With your changes: a, b, e, x.', mine: mineSet }])
    })

    it('lets it go once the server has it, it is in the form, or something else was typed over it', () => {
      expect(again({ model: 'mine' }).changes).toEqual([{ member: 'model', text: 'Now mine (was theirs).' }])
      expect(again({}, { model: 'mine' })).toEqual({ edits: { model: 'mine' }, changes: [] })
      expect(again({ model: 'newer' }, { model: 'third' }).changes).toEqual([{ member: 'model', text: 'Now newer (was theirs).', mine: { value: 'third', text: 'third' } }])
    })

    it('says so when it can no longer be used', () => {
      expect(again({}, {}, (k) => k === 'model')).toEqual({ edits: {}, changes: [{ member: 'model', text: 'You had: mine. It can no longer be changed here, so that is not saved.' }] })
    })
  })
})

interface Thing {
  version: number
  model: string
  limit: string
  /** When the write-only key was last written, and whether the configuration sets it. */
  keyAt?: string
  keyLocked?: boolean
}
interface Props {
  latest: Thing
  error: unknown
  pending: boolean
}
const thing = (version: number, over: Partial<Thing> = {}): Thing => ({ version, model: 'm', limit: '30s', ...over })
const refusal = (current_version: number) => new ApiError(409, { code: 'version_conflict', message: 'stale', reconciliation: { current_version } })

function ThingForm({ latest, error, pending, onClose }: Props & { onClose: () => void }) {
  const f = useSheetForm<Thing, { model: string; limit: string; key: string }>({
    latest,
    draftOf: (s) => ({ model: s?.model ?? '', limit: s?.limit ?? '', key: '' }),
    members: { model: { label: 'Model' }, limit: { label: 'Limit' }, key: { label: 'Key', written: (s) => s.keyAt } },
    locked: (k, s) => k === 'key' && s?.keyLocked === true,
    error,
    pending,
    onClose,
  })
  return (
    <Sheet open onOpenChange={f.onOpenChange}>
      {f.closeQuestion}
      <SheetContent title="Change it" form={{ ...f.form, onSubmit: (e) => e.preventDefault() }}>
        <p>{f.conflict}</p>
        {f.changedElsewhere}
        <input aria-label="Model" value={f.v.model} onChange={(e) => f.set({ model: e.target.value })} />
        <input aria-label="Key" value={f.v.key} onChange={(e) => f.set({ key: e.target.value })} />
        <input aria-label="Limit" value={f.v.limit} onChange={(e) => f.set({ limit: e.target.value })} />
      </SheetContent>
    </Sheet>
  )
}

/** The form open on a page of an app with two other places. `give` changes what the page passes to it; `saved` closes it as a finished save does. */
async function open(history: RouterHistory = createMemoryHistory({ initialEntries: ['/'] })) {
  const from: { props: (p: Partial<Props>) => void; saved: () => void } = { props: () => {}, saved: () => {} }
  const closed = vi.fn()
  function Page() {
    const [p, setP] = useState<Props>({ latest: thing(1), error: null, pending: false })
    const [shown, setShown] = useState(true)
    useEffect(() => {
      from.props = (x) => setP((o) => ({ ...o, ...x }))
      from.saved = () => setShown(false)
    }, [])
    return (
      <>
        <h1>The form's page</h1>
        {shown && <ThingForm {...p} onClose={() => { closed(); setShown(false) }} />}
      </>
    )
  }
  const root = createRootRoute({ component: Outlet })
  const at = (path: string, component: () => React.JSX.Element) => createRoute({ getParentRoute: () => root, path, component })
  const router = createRouter({
    routeTree: root.addChildren([at('/', Page), at('/other', () => <h1>Another page</h1>), at('/sign-in', () => <h1>Sign in</h1>)]),
    history,
  })
  render(
    <AnnouncerProvider>
      <RouterProvider router={router as never} />
    </AnnouncerProvider>,
  )
  const user = userEvent.setup()
  if (history.location.pathname !== '/') {
    await screen.findByRole('heading', { name: 'Another page' })
    act(() => void router.navigate({ to: '/' } as never))
  }
  await screen.findByRole('dialog', { name: 'Change it' })
  return { user, closed, router, give: (p: Partial<Props>) => act(() => from.props(p)), saved: () => act(() => from.saved()), go: (to: string) => act(() => void router.navigate({ to } as never)) }
}
const type = async (user: ReturnType<typeof userEvent.setup>, label: string, text: string) => {
  await user.clear(screen.getByLabelText(label))
  await user.type(screen.getByLabelText(label), text)
}
const question = { name: 'Close without saving?' }

describe('the close guard', () => {
  it('asks on the way to another page, and lets the sign-in page through', async () => {
    const { user, go, router } = await open()
    await type(user, 'Model', 'mine')
    go('/other')
    await user.click(within(await screen.findByRole('alertdialog', question)).getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(router.state.location.pathname).toBe('/')
    go('/sign-in')
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('gives up a navigation it held back when the save finishes under the question', async () => {
    // The browser has already gone back when the question opens: answering it puts the address right again.
    window.history.replaceState(null, '', '/other')
    const { user, saved, router } = await open(createBrowserHistory())
    await type(user, 'Model', 'mine')
    act(() => window.history.back())
    await screen.findByRole('alertdialog', question)
    expect(window.location.pathname).toBe('/other')
    saved()
    await waitFor(() => expect(window.location.pathname).toBe('/'))
    expect(router.state.location.pathname).toBe('/')
    act(() => window.history.back())
    expect(await screen.findByRole('heading', { name: 'Another page' })).toBeInTheDocument()
  })

  it('ignores a close while a save runs, with changes and without', async () => {
    const { user, give, closed } = await open()
    give({ pending: true })
    await user.keyboard('{Escape}')
    give({ pending: false })
    await type(user, 'Model', 'mine')
    give({ pending: true })
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(closed).not.toHaveBeenCalled()
    give({ pending: false })
    await user.keyboard('{Escape}')
    expect(await screen.findByRole('alertdialog', question)).toBeInTheDocument()
  })

  it('counts a value of theirs that waits beside the form as unsaved', async () => {
    const { user, give, closed } = await open()
    await type(user, 'Model', 'mine')
    give({ error: refusal(2), latest: thing(2, { model: 'theirs' }) })
    expect(screen.getByLabelText('Model')).toHaveValue('theirs')
    await user.keyboard('{Escape}')
    expect(await screen.findByRole('alertdialog', question)).toBeInTheDocument()
    expect(closed).not.toHaveBeenCalled()
  })
})

describe('a refused save', () => {
  it('keeps a value that waits beside the form through a second refusal about something else', async () => {
    const { user, give } = await open()
    await type(user, 'Model', 'mine')
    give({ error: refusal(2), latest: thing(2, { model: 'theirs' }) })
    give({ error: refusal(3), latest: thing(3, { model: 'theirs', limit: '60s' }) })
    const list = screen.getByRole('region', { name: 'Changed elsewhere' })
    expect(list).toHaveTextContent('Limit. Now 60s (was 30s).')
    expect(list).toHaveTextContent('Model. Now theirs (was m). You had: mine.')
    await user.click(within(list).getByRole('button', { name: 'Use mine for Model' }))
    expect(screen.getByLabelText('Model')).toHaveValue('mine')
  })

  it('lists a key that was written again and is set by configuration by now only once', async () => {
    const { user, give } = await open()
    await type(user, 'Key', 'k-example')
    give({ error: refusal(2), latest: thing(2, { keyAt: 'later', keyLocked: true }) })
    const entries = within(screen.getByRole('region', { name: 'Changed elsewhere' })).getAllByRole('listitem')
    expect(entries.map((e) => e.textContent)).toEqual(['Key. It can no longer be changed here, so what you typed is not saved.'])
  })

  it('waits for the version the refusal names: an older reload is not the latest', async () => {
    const { give } = await open()
    give({ error: refusal(3), latest: thing(2, { model: 'older' }) })
    expect(screen.getByText(/have not loaded yet/)).toBeInTheDocument()
    expect(screen.getByLabelText('Model')).toHaveValue('m')
    give({ latest: thing(3, { model: 'newest' }) })
    expect(screen.getByText(/have been loaded/)).toBeInTheDocument()
    expect(screen.getByLabelText('Model')).toHaveValue('newest')
  })

  it('does not claim the latest values were loaded for a pinned member either, before they are', async () => {
    const { user, give } = await open()
    await type(user, 'Model', 'mine')
    give({ error: new ApiError(409, { code: 'setting_pinned', message: 'pinned' }) })
    expect(screen.getByText(/set by configuration and cannot be changed here. The latest values have not loaded yet/)).toBeInTheDocument()
    give({ latest: thing(2) })
    expect(screen.getByText(/set by configuration and cannot be changed here. The latest values have been loaded/)).toBeInTheDocument()
  })
})
