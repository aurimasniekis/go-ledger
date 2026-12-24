// A session that ends under an open page (ADR-0036, C-S10-SESS-2). The signed-in gate drives it; this holds what the
// rest of the app needs to know: whether the session is over, whether the page is being kept for what is typed on it,
// and what counts as typed. Nothing here stores, copies or logs a value.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

export interface SessionEnd {
  /** The session is over: the page sends no more requests. */
  over: boolean
  /** The page is kept for the person to copy what they typed, with the notice on it. */
  held: boolean
  /** Something typed on the page was not saved, or was sent and not confirmed. */
  unsaved: Unsaved | undefined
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

/** 'typed': not saved. 'sent': out, or its answer was lost, so it may be saved. 'both': the page has each kind. */
export type Unsaved = 'typed' | 'sent' | 'both'

const LIVE = { over: false, held: false, unsaved: undefined, cleared: false, removed: undefined, refusal: undefined }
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
  set({ held: true, unsaved: hasUnsaved() ? unsavedKind() : undefined })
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
  forgetSaves()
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

const guarded = new Set<{ current: () => Unsaved }>()
const typed = (): Unsaved => 'typed'

/**
 * For the guards: while `unsaved`, a session that ends keeps the page. `kind` is asked then, and says what became of it
 * where the report's own save is known (lib/saves, sentFrom).
 */
export function useReportUnsaved(unsaved: boolean, kind: () => Unsaved = typed) {
  const latest = useRef(kind)
  useEffect(() => {
    latest.current = kind
  })
  useEffect(() => {
    if (!unsaved) return
    guarded.add(latest)
    return () => void guarded.delete(latest)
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

const edited = ([f, was]: [Field, string]) => f.isConnected && !f.closest(OWN) && read(f) !== was && read(f).trim() !== ''

export function hasUnsaved() {
  return guarded.size > 0 || [...entered].some(edited)
}

// The saves this page sent that have no confirmation: still out, or the answer was lost. Only for what the notice says.

interface Sent {
  key: string
  /** The form that was submitted for it, if one was, and what its fields held then. */
  form?: HTMLFormElement
  values?: Map<Field, string>
}
const unconfirmed = new Set<Sent>()
let submitted: Pick<Sent, 'form' | 'values'> | undefined

const fieldsOf = (form: HTMLFormElement) => [...form.querySelectorAll<Field>('input, textarea, select')].filter((f) => !f.matches(SECRET) && !f.matches(IGNORED))
document.addEventListener(
  'submit',
  (e) => {
    if (e.target instanceof HTMLFormElement) submitted = { form: e.target, values: new Map(fieldsOf(e.target).map((f) => [f, read(f)])) }
  },
  true,
)
// A press elsewhere sends something else: a submit that sent nothing (a field was invalid) is forgotten. A question the
// form asks before it sends is not elsewhere.
document.addEventListener(
  'click',
  (e) => {
    const at = e.target
    if (submitted && at instanceof Element && !submitted.form!.contains(at) && !at.closest('[role="alertdialog"]')) submitted = undefined
  },
  true,
)

/**
 * A save is about to be sent (lib/api). The result says how it ended: a save that succeeds also settles an earlier one
 * to the same place, a refusal says nothing about an earlier one, and 'lost' (or no call at all) leaves it unconfirmed.
 */
export function noteSave(key: string) {
  const mine: Sent = { key, ...submitted }
  submitted = undefined
  unconfirmed.add(mine)
  return (end: 'saved' | 'refused' | 'lost') => {
    if (end === 'refused') unconfirmed.delete(mine)
    if (end === 'saved') unconfirmed.forEach((s) => s.key === key && unconfirmed.delete(s))
  }
}

/** The page is left: what became of its saves is no longer said on the next one. */
export function forgetSaves() {
  unconfirmed.clear()
  submitted = undefined
}

/** 'sent' when a save from inside `el` is not confirmed; for a form that reports its own unsaved state. */
export const sentFrom = (el: Element | null): Unsaved => ([...unconfirmed].some((s) => s.form && el?.contains(s.form)) ? 'sent' : 'typed')

function unsavedKind(): Unsaved {
  const reports = [...guarded].map((g) => g.current())
  // A form that has left the page holds nothing on it any more.
  const saves = [...unconfirmed].filter((s) => !s.form || s.form.isConnected)
  const sent = saves.length > 0 || reports.some((r) => r !== 'typed')
  const changedSince = ({ form, values }: Sent) => !!form && fieldsOf(form).some((f) => (values!.has(f) ? read(f) !== values!.get(f) : entered.has(f) && edited([f, entered.get(f)!])))
  const onlyTyped =
    reports.some((r) => r !== 'sent') || [...entered].some((e) => edited(e) && !saves.some((s) => s.form?.contains(e[0]))) || saves.some(changedSince)
  return !sent ? 'typed' : onlyTyped ? 'both' : 'sent'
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
