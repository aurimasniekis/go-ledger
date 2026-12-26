import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { SheetContent } from '@/components/sheet'
import { GuardedSheet, useSheetUnsaved } from '@/components/sheet-guard'
import { ToastProvider } from '@/components/toast'
import { NetworkError } from '@/lib/api'
import { hasUnsaved } from '@/lib/session-end'
import { useSave } from './saves'

// Saves that wait behind one that may be saved (ADR-0116): what the question says, and that the page counts as unsaved,
// so that a session that ends keeps it. Nothing is typed here: only the saves can make the page unsaved.

beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
})
afterEach(() => act(() => onlineManager.setOnline(true)))

const lost = () => Promise.reject(new NetworkError(new TypeError('gone')))
const out = () => new Promise<never>(() => {})

function Form({ name, unanswered, request = lost }: { name: string; unanswered?: string; request?: () => Promise<never> }) {
  const save = useSave({ what: 'The ' + name, gcTime: 0, asks: unanswered ? { sent: 'Out.', unanswered } : undefined, mutationFn: request })
  useSheetUnsaved(false, save.tracked)
  return (
    <>
      <button type="button" onClick={() => save.mutate()}>
        Save {name}
      </button>
      {save.isError && <p>{name} failed</p>}
    </>
  )
}

async function start(unanswered?: string) {
  const root = createRootRoute({
    component: () => (
      <GuardedSheet onClose={() => {}}>
        <SheetContent title="Two forms">
          <Form name="payment" unanswered={unanswered} />
          <Form name="plan" />
          <Form name="fee" request={out} />
        </SheetContent>
      </GuardedSheet>
    ),
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <RouterProvider router={createRouter({ routeTree: root, history: createMemoryHistory() }) as never} />
      </ToastProvider>
    </QueryClientProvider>,
  )
  // The Sheet's dialog itself can still have pointer-events: none while it opens (Radix locks the page on body, which stays
  // none, so the ancestors cannot be checked as waitClickable does): wait until the dialog takes clicks.
  const sheet = await screen.findByRole('dialog')
  await waitFor(() => expect(getComputedStyle(sheet).pointerEvents).not.toBe('none'))
  const user = userEvent.setup()
  const press = (name: string) => user.click(screen.getByRole('button', { name }))
  const ask = async () => {
    await user.keyboard('{Escape}')
    return screen.findByRole('alertdialog', { name: 'Close this form?' })
  }
  return { press, ask }
}

describe('a save waiting behind one that may be saved', () => {
  it.each([
    ['the usual words', undefined, 'Ledger did not confirm an earlier one, so it may be saved: check it.'],
    ['the form’s own words', 'The payment may be recorded.', 'The payment may be recorded.'],
  ])('is named in the question beside it, when it is another save: %s', async (_what, unanswered, earlier) => {
    const { press, ask } = await start(unanswered)
    await press('Save payment')
    await screen.findByText('payment failed')
    act(() => onlineManager.setOnline(false))
    await press('Save plan')
    await waitFor(() => expect(hasUnsaved()).toBe(true))
    expect(await ask()).toHaveTextContent('Close this form?Another change is not sent: closing drops it. ' + earlier)
    expect(screen.getByRole('button', { name: 'Keep waiting' })).toBeInTheDocument()
  })

  it('is named beside a second try of the first one', async () => {
    const { press, ask } = await start()
    await press('Save payment')
    await screen.findByText('payment failed')
    act(() => onlineManager.setOnline(false))
    await press('Save payment')
    await press('Save plan')
    await waitFor(() => expect(hasUnsaved()).toBe(true))
    expect(await ask()).toHaveTextContent('Another change is not sent: closing drops it. Ledger did not confirm an earlier one, so it may be saved: check it.')
  })

  it('gives way to one that is out, which cannot be taken back', async () => {
    const { press, ask } = await start()
    await press('Save payment')
    await screen.findByText('payment failed')
    await press('Save fee')
    act(() => onlineManager.setOnline(false))
    await press('Save plan')
    expect(await ask()).toHaveTextContent('Your change was sent and may be saved. Closing does not take it back.')
  })

  it('counts as unsaved when it is a second try of the same one', async () => {
    const { press } = await start()
    await press('Save payment')
    await screen.findByText('payment failed')
    expect(hasUnsaved()).toBe(false)
    act(() => onlineManager.setOnline(false))
    await press('Save payment')
    await waitFor(() => expect(hasUnsaved()).toBe(true))
  })
})
