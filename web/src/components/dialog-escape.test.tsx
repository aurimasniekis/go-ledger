import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { Sheet, SheetContent } from '@/components/sheet'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, Dialog, DialogContent } from '@/components/ui/dialog'

// Radix listens for Escape only one render after a layer appears, and until then the layer underneath still does. Focus
// is inside the new layer before that, so these tests press Escape the instant focus arrives there: forced, not raced.
let stop = () => {}
afterEach(() => stop())
function escapeOnFocus(name: string) {
  const on = (e: FocusEvent) => {
    const target = e.target as HTMLElement
    if (target.textContent !== name) return
    stop()
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  }
  stop = () => document.removeEventListener('focusin', on)
  document.addEventListener('focusin', on)
}

function OverSheet({ kind }: { kind: 'alert' | 'dialog' }) {
  const [sheet, setSheet] = useState(true)
  const [over, setOver] = useState(false)
  return (
    <Sheet open={sheet} onOpenChange={setSheet}>
      <SheetContent title="Under">
        <button onClick={() => setOver(true)}>Open</button>
      </SheetContent>
      {kind === 'alert' ? (
        <AlertDialog open={over} onOpenChange={setOver}>
          <AlertDialogContent title="Over" description="Over the sheet.">
            <AlertDialogCancel>Keep</AlertDialogCancel>
          </AlertDialogContent>
        </AlertDialog>
      ) : (
        <Dialog open={over} onOpenChange={setOver}>
          <DialogContent title="Over">
            <button>Keep</button>
          </DialogContent>
        </Dialog>
      )}
    </Sheet>
  )
}

describe('Escape in a layer over a sheet', () => {
  it('closes an alert dialog even before Radix listens for it there, and leaves the sheet open', async () => {
    render(<OverSheet kind="alert" />)
    escapeOnFocus('Keep')
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByRole('dialog', { name: 'Under' })).toBeInTheDocument()
  })

  it('never closes the sheet under a dialog', async () => {
    render(<OverSheet kind="dialog" />)
    escapeOnFocus('Keep')
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(screen.getByRole('dialog', { name: 'Over' })).toBeInTheDocument()
    expect(screen.getByText('Under', { selector: 'h2' })).toBeInTheDocument()
    // Once it listens, the next Escape closes the dialog and only the dialog.
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Over' })).toBeNull())
    expect(screen.getByRole('dialog', { name: 'Under' })).toBeInTheDocument()
  })

  it('still closes the sheet itself', async () => {
    render(<OverSheet kind="alert" />)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('closes an alert dialog when focus has left it for the page', async () => {
    render(<OverSheet kind="alert" />)
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    ;(document.activeElement as HTMLElement).blur()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByRole('dialog', { name: 'Under' })).toBeInTheDocument()
  })
})
