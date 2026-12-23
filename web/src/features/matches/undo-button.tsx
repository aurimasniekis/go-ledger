import { useRef } from 'react'
import { Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { PaymentMatch } from './types'
import { canUndo, undoWords, useTakeBack } from './undo'

/**
 * Undo on a decided card, under Recently decided and in the Confirmed and Closed lists: only while the server says it
 * would take this decision back (`undo`), and never again after it has refused.
 */
export function UndoButton({ m, offline, describedBy }: { m: PaymentMatch; offline: boolean; describedBy?: string }) {
  const { undoing, refused, undo } = useTakeBack()
  const button = useRef<HTMLButtonElement>(null)
  if (!canUndo(m) || refused) return null
  const words = undoWords(m)
  const press = async () => {
    const card = button.current?.closest<HTMLElement>('[data-review-card]')
    await undo(m)
    // The button is gone by now: keyboard focus goes to its card, else to the page, never to nowhere.
    setTimeout(() => {
      if (document.activeElement === document.body) (card?.isConnected ? card : document.getElementById('main'))?.focus({ preventScroll: true })
    }, 0)
  }
  return (
    <Button ref={button} size="sm" variant="ghost" className="shrink-0 text-link aria-disabled:opacity-50" disabled={offline} aria-disabled={undoing || undefined} aria-describedby={offline ? describedBy : undefined}
      onClick={(e) => {
        // The second click of a double click was aimed at what was here before.
        if (!undoing && e.detail < 2) void press()
      }}>
      <Undo2 aria-hidden className="size-4" />
      {undoing ? 'Undoing…' : words.label}
      {' '}
      <span className="sr-only">{words.of}</span>
    </Button>
  )
}
