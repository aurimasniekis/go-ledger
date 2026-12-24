import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { SheetContent } from '@/components/sheet'
import { GuardedSheet, useSheetUnsaved } from './sheet-guard'

function Field({ label }: { label: string }) {
  const [value, setValue] = useState('')
  useSheetUnsaved(value !== '')
  return <input aria-label={label} value={value} onChange={(e) => setValue(e.target.value)} />
}

function Page() {
  const [open, setOpen] = useState(true)
  const [second, setSecond] = useState(true)
  return (
    <>
      <h1>The page</h1>
      <GuardedSheet open={open} onClose={() => setOpen(false)}>
        {open && (
          <SheetContent title="Two forms">
            <Field label="First" />
            {second && <Field label="Second" />}
            <button type="button" onClick={() => setSecond(false)}>
              Drop the second form
            </button>
          </SheetContent>
        )}
      </GuardedSheet>
      <button type="button" onClick={() => setOpen(true)}>
        Open again
      </button>
    </>
  )
}

async function start() {
  const root = createRootRoute({ component: Outlet })
  const at = (path: string, component: () => React.JSX.Element) => createRoute({ getParentRoute: () => root, path, component })
  const router = createRouter({ routeTree: root.addChildren([at('/', Page), at('/other', () => <h1>Another page</h1>)]), history: createMemoryHistory({ initialEntries: ['/'] }) })
  render(<RouterProvider router={router as never} />)
  await screen.findByRole('dialog', { name: 'Two forms' })
  return { user: userEvent.setup(), go: () => act(() => void router.navigate({ to: '/other' } as never)) }
}
const question = () => screen.findByRole('alertdialog', { name: 'Close without saving?' })

describe('GuardedSheet', () => {
  it('asks on the way to another page and goes there once the person lets the input go', async () => {
    const { user, go } = await start()
    await user.type(screen.getByLabelText('First'), 'mine')
    go()
    await user.click(within(await question()).getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByLabelText('First')).toHaveValue('mine')
    go()
    await user.click(within(await question()).getByRole('button', { name: 'Close without saving' }))
    expect(await screen.findByRole('heading', { name: 'Another page' })).toBeInTheDocument()
  })

  it('counts every form that says so, and forgets one that left the Sheet', async () => {
    const { user } = await start()
    await user.type(screen.getByLabelText('Second'), 'mine')
    await user.keyboard('{Escape}')
    await user.click(within(await question()).getByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await user.click(screen.getByRole('button', { name: 'Drop the second form' }))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('starts clean when the Sheet is opened again', async () => {
    const { user } = await start()
    await user.type(screen.getByLabelText('First'), 'mine')
    await user.keyboard('{Escape}')
    await user.click(within(await question()).getByRole('button', { name: 'Close without saving' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await user.click(screen.getByRole('button', { name: 'Open again' }))
    await screen.findByRole('dialog', { name: 'Two forms' })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
