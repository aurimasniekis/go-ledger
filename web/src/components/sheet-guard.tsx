import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react'
import { useCloseGuard } from '@/components/leave-guard'
import { Sheet } from '@/components/sheet'
import { Button } from '@/components/ui/button'
import type { TrackedSave } from '@/lib/saves'

interface Held {
  unsaved: boolean
  save?: TrackedSave
}
/** What the guard inside the Sheet offers to the buttons in it. */
interface Doors {
  request: () => void
  cancel: (then: () => void) => void
}
interface Api {
  report: (id: string, held: Held | null) => void
  doors: Doors
}
const Guarded = createContext<Api | null>(null)

/**
 * For a form inside a GuardedSheet: says that closing would lose what was entered (`unsaved`), and names the form's
 * `save` (useSave), so that the question can say what becomes of it. Outside a GuardedSheet it does nothing.
 *
 * It says so from a layout effect, so that the guard knows before the next key or press: an update from there is rendered
 * at once, one from useEffect only in a later task, and an Escape right after typing closed the Sheet unasked.
 */
export function useSheetUnsaved(unsaved: boolean, save?: TrackedSave) {
  const report = useContext(Guarded)?.report
  const id = useId()
  useLayoutEffect(() => {
    if (!report || !(unsaved || save)) return
    report(id, { unsaved, save })
    return () => report(id, null)
  }, [report, id, unsaved, save])
}

/** For a button inside a Sheet that closes it without being Cancel: it asks as ✕ does. */
export function useSheetClose(onClose: () => void) {
  return useContext(Guarded)?.doors.request ?? onClose
}

/**
 * Cancel of a form in a GuardedSheet. It is the explicit choice, so it asks nothing about what was typed; while a save is
 * under way it asks what ✕ asks, about the whole Sheet. Outside a Sheet it waits for the save (`busy`).
 */
export function SheetCancel({ onCancel, busy, ...props }: Omit<ComponentProps<typeof Button>, 'onClick' | 'disabled'> & { onCancel: () => void; busy: boolean }) {
  const doors = useContext(Guarded)?.doors
  return <Button type="button" {...props} disabled={!doors && busy} onClick={() => (doors ? doors.cancel(onCancel) : onCancel())} />
}

/**
 * A Sheet whose form keeps its own state (not useSheetForm), with the same question before unsaved input is dropped
 * (useCloseGuard, ADR-0109). The form says so with `unsaved` and `save`, or from inside with useSheetUnsaved. A finished
 * save closes it from the page, so it asks nothing. `losing` says what is lost where that is not what was changed.
 */
export function GuardedSheet({ open = true, onClose, unsaved = false, save, losing, children }: { open?: boolean; onClose: () => void; unsaved?: boolean; save?: TrackedSave; losing?: string; children: ReactNode }) {
  const [held, setHeld] = useState<ReadonlyMap<string, Held>>(new Map())
  const doorsRef = useRef<Doors>({ request: onClose, cancel: (then) => then() })
  const report = useCallback((id: string, h: Held | null) => {
    setHeld((was) => {
      const next = new Map(was)
      if (h) next.set(id, h)
      else next.delete(id)
      return next
    })
  }, [])
  const [doors] = useState<Doors>(() => ({ request: () => doorsRef.current.request(), cancel: (then) => doorsRef.current.cancel(then) }))
  const [api] = useState<Api>(() => ({ report, doors }))
  const saves = useMemo(() => [save, ...[...held.values()].map((h) => h.save)].filter((s) => s !== undefined), [save, held])
  return (
    <Sheet open={open} onOpenChange={(o) => !o && doors.request()}>
      <Guarded value={api}>
        {/* Only while open, so a question and a navigation it holds back end with the Sheet. */}
        {open && <Guard doorsRef={doorsRef} unsaved={unsaved || [...held.values()].some((h) => h.unsaved)} saves={saves} losing={losing} onClose={onClose} />}
        {children}
      </Guarded>
    </Sheet>
  )
}

/** The same guard around a form in a Dialog: a Sheet and a Dialog have the same root. */
export const GuardedDialog = GuardedSheet

const FIELDS = ':is(input, select, textarea):not(:disabled)'
/** Where a guarded form's fields are: the body of a Sheet, or a Dialog. */
const BODY = ':is([data-sheet-body], [data-dialog])'

function Guard({ doorsRef, unsaved, saves, losing, onClose }: { doorsRef: RefObject<Doors>; unsaved: boolean; saves: readonly TrackedSave[]; losing?: string; onClose: () => void }) {
  const lastField = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const note = (e: FocusEvent) => {
      // Not the password prompt that a save may open over the form: it is a Dialog too, and gone when the question comes.
      if (e.target instanceof HTMLElement && e.target.matches(FIELDS) && e.target.closest(BODY) && !e.target.closest('[data-reauth]')) lastField.current = e.target
    }
    document.addEventListener('focusin', note, true)
    return () => document.removeEventListener('focusin', note, true)
  }, [])
  const guard = useCloseGuard({
    unsaved,
    saves,
    losing,
    onClose,
    // Keep editing goes back to the field, not to the close button that was pressed. While a save runs the fields can be
    // off: then the Sheet itself has the focus.
    onKeep: () =>
      (lastField.current?.matches(FIELDS) && lastField.current.isConnected ? lastField.current : (document.querySelector<HTMLElement>(BODY + ' ' + FIELDS) ?? document.querySelector<HTMLElement>(':is([data-sheet], [data-dialog])')))?.focus(),
  })
  useEffect(() => {
    doorsRef.current = guard
  })
  return guard.question
}
