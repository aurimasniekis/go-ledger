// A session that ends under an open page (ADR-0036, C-S10-SESS-2). The signed-in gate drives it; this holds what the
// rest of the app needs to know: whether the session is over, whether the page is being kept for what is typed on it,
// and what counts as typed. Nothing here stores, copies or logs a value.
import { useEffect, useState, useSyncExternalStore } from 'react'

export interface SessionEnd {
  /** The session is over: the page sends no more requests. */
  over: boolean
  /** The page is kept for the person to copy what they typed, with the notice on it. */
  held: boolean
  /** Something typed on the page was not saved. */
  unsaved: boolean
  /** A password or code that had been typed was emptied. */
  cleared: boolean
  /** What was taken off the screen because it is shown only once. */
  removed: Removed | undefined
  /** The server's words for refusing a request without a session: a form does not repeat them on a held page. */
  refusal: string | undefined
  /** The notice goes in the place mounted last: the page, or the topmost dialog over it. */
  top: string | undefined
}

export type Removed = 'token' | 'recovery-codes' | 'setup-key'

const LIVE = { over: false, held: false, unsaved: false, cleared: false, removed: undefined, refusal: undefined }
let state: SessionEnd = { ...LIVE, top: undefined }
let signInAgain = () => {}
const places: string[] = []
const listeners = new Set<() => void>()
const left = new Set<() => void>()

function set(patch: Partial<SessionEnd>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

export const sessionEnd = () => state
export const useSessionEnd = () => useSyncExternalStore(subscribe, sessionEnd)

export const markSessionOver = () => set({ over: true })
export function holdPage(leave: () => void) {
  signInAgain = leave
  set({ held: true, unsaved: hasUnsaved() })
}
export const signInFromHeldPage = () => signInAgain()
export const noteSecretRemoved = (removed: Removed) => set({ removed })
export const noteRefusal = (refusal: string) => set({ refusal })

/**
 * The open state of a menu or popover, which closes when the session ends: left open it would lie over the notice, hide
 * it from a screen reader and keep the page's pointer events to itself while the page is read-only.
 */
export function useEndableOpen() {
  const [open, setOpen] = useState(false)
  const { over } = useSessionEnd()
  if (over && open) setOpen(false)
  return { open: open && !over, onOpenChange: setOpen }
}

/** The page is left: what was kept for it goes, and so does whatever shows the earlier person's data outside it. */
export function resetSessionEnd() {
  if (!state.over) return
  signInAgain = () => {}
  set(LIVE)
  left.forEach((l) => l())
}
export function onSessionLeft(l: () => void) {
  left.add(l)
  return () => void left.delete(l)
}

export function addNoticePlace(id: string) {
  places.push(id)
  set({ top: id })
  return () => {
    places.splice(places.lastIndexOf(id), 1)
    set({ top: places.at(-1) })
  }
}

// What is typed and unsaved: what a leave or close guard reports, and any field of a form that was edited.

const guarded = new Set<object>()

/** For the guards: while `unsaved`, a session that ends keeps the page. */
export function useReportUnsaved(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return
    const mine = {}
    guarded.add(mine)
    return () => void guarded.delete(mine)
  }, [unsaved])
}

const SECRET = 'input[type="password"], [autocomplete="one-time-code"], [name="recovery_code"], [name="current_recovery_code"], [data-secret]'
// Search boxes and page controls are not text of the person's own to lose.
const IGNORED = 'input[type="search"], [role="search"] *, input[type="button"], input[type="submit"], input[type="hidden"], input[type="file"]'

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
const isField = (e: unknown): e is Field => e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || e instanceof HTMLSelectElement
const read = (f: Field) => (f instanceof HTMLInputElement && (f.type === 'checkbox' || f.type === 'radio') ? String(f.checked) : f.value)

/** What each form field held when it was first entered. */
let entered = new Map<Field, string>()
document.addEventListener(
  'focusin',
  (e) => {
    const f = e.target
    if (!isField(f) || entered.has(f) || !f.closest('form') || f.matches(SECRET) || f.matches(IGNORED)) return
    // Fields that have left the page are forgotten here, so the map holds no more than the page does.
    entered = new Map([...entered].filter(([k]) => k.isConnected))
    entered.set(f, read(f))
  },
  true,
)

// A form that reports its own unsaved state (useReportUnsaved) and stays open after a save says so with this attribute:
// what its fields held when they were first entered is older than what was saved.
const OWN = 'form[data-own-unsaved]'

export function hasUnsaved() {
  return guarded.size > 0 || [...entered].some(([f, was]) => f.isConnected && !f.closest(OWN) && read(f) !== was && read(f).trim() !== '')
}

/** Empties every password, code and key field, through the input event so the form's own state is emptied too. */
export function clearSecretFields() {
  for (const f of document.querySelectorAll(SECRET)) {
    if (!(f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement) || f.value === '') continue
    const proto = f instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(f, '')
    f.dispatchEvent(new Event('input', { bubbles: true }))
    set({ cleared: true })
  }
}
