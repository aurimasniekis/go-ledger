import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useCloseGuard } from '@/components/leave-guard'
import { Sheet } from '@/components/sheet'

interface Held {
  unsaved: boolean
  pending: boolean
}
interface Api {
  report: (id: string, held: Held | null) => void
  close: () => void
}
const Guarded = createContext<Api | null>(null)

/**
 * For a form inside a GuardedSheet: says that closing would lose what was entered (`unsaved`), or that a save runs and
 * the Sheet stays (`pending`). Outside a GuardedSheet it does nothing.
 */
export function useSheetUnsaved(unsaved: boolean, pending = false) {
  const report = useContext(Guarded)?.report
  const id = useId()
  useEffect(() => {
    if (!report || !(unsaved || pending)) return
    report(id, { unsaved, pending })
    return () => report(id, null)
  }, [report, id, unsaved, pending])
}

/** For a button inside a Sheet that closes it without being Cancel: it asks as ✕ does. */
export function useSheetClose(onClose: () => void) {
  return useContext(Guarded)?.close ?? onClose
}

/**
 * A Sheet whose form keeps its own state (not useSheetForm), with the same question before unsaved input is dropped
 * (useCloseGuard, ADR-0109). The form says so with `unsaved` and `pending`, or from inside with useSheetUnsaved. Cancel
 * and a finished save close it from the page, so they ask nothing.
 */
export function GuardedSheet({ open = true, onClose, unsaved = false, pending = false, children }: { open?: boolean; onClose: () => void; unsaved?: boolean; pending?: boolean; children: ReactNode }) {
  const [held, setHeld] = useState<ReadonlyMap<string, Held>>(new Map())
  const requestRef = useRef(onClose)
  const report = useCallback((id: string, h: Held | null) => {
    setHeld((was) => {
      const next = new Map(was)
      if (h) next.set(id, h)
      else next.delete(id)
      return next
    })
  }, [])
  const close = useCallback(() => requestRef.current(), [])
  const [api] = useState<Api>(() => ({ report, close }))
  const all = [...held.values()]
  return (
    <Sheet open={open} onOpenChange={(o) => !o && close()}>
      <Guarded value={api}>
        {/* Only while open, so a question and a navigation it holds back end with the Sheet. */}
        {open && <Guard requestRef={requestRef} unsaved={unsaved || all.some((h) => h.unsaved)} pending={pending || all.some((h) => h.pending)} onClose={onClose} />}
        {children}
      </Guarded>
    </Sheet>
  )
}

const FIELDS = ':is(input, select, textarea):not(:disabled)'

function Guard({ requestRef, unsaved, pending, onClose }: { requestRef: RefObject<() => void>; unsaved: boolean; pending: boolean; onClose: () => void }) {
  const lastField = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const note = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && e.target.matches(FIELDS) && e.target.closest('[data-sheet-body]')) lastField.current = e.target
    }
    document.addEventListener('focusin', note, true)
    return () => document.removeEventListener('focusin', note, true)
  }, [])
  const guard = useCloseGuard({
    unsaved,
    pending,
    onClose,
    // Keep editing goes back to the field, not to the close button that was pressed.
    onKeep: () => (lastField.current?.matches(FIELDS) && lastField.current.isConnected ? lastField.current : document.querySelector<HTMLElement>('[data-sheet-body] ' + FIELDS))?.focus(),
  })
  useEffect(() => {
    requestRef.current = guard.request
  })
  return guard.question
}
