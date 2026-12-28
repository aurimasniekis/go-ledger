// A session that ends under an open page (ADR-0036, C-S10-SESS-2). The signed-in gate drives it; this holds what the
// rest of the app needs to know: whether the session is over, whether the page is being kept for what is typed on it,
// and what counts as typed. Nothing here stores, copies or logs a value.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { heldValue } from '@/lib/ghost'

export interface SessionEnd {
  /** The session is over: the page sends no more requests. */
  over: boolean
  /** The page is kept for the person to copy what they typed, with the notice on it. */
  held: boolean
  /** Something typed on the page was not saved, or was sent and not confirmed. */
  unsaved: Unsaved | undefined
  /** Saves and actions that were waiting to be sent, by name: they are not made (lib/saves, nameOf). */
  notSaved: readonly string[]
  /** Saves that had waited and were out when the session ended, by name: whether they were saved is not known. */
  notKnown: readonly string[]
  /** A password or code that had been typed was emptied. */
  cleared: boolean
  /** What the notice says about something sent that had no answer when the session ended. */
  sent: string | undefined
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

const LIVE = { over: false, held: false, unsaved: undefined, sent: undefined, notSaved: [] as readonly string[], notKnown: [] as readonly string[], cleared: false, removed: undefined, refusal: undefined }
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
  set({ held: true, unsaved: hasUnsaved() ? unsavedKind() : undefined, sent: [...sentOut].at(-1)?.text })
}

// What must not be lost from sight with the session, such as a deletion whose result is not known: the page is kept for
// it, and the notice says the sentence.
const sentOut = new Set<{ text: string }>()
export const hasSentOut = () => sentOut.size > 0
/** Returns what takes the note back, once the result is known. */
export function noteSentOut(text: string) {
  const note = { text }
  sentOut.add(note)
  return () => void sentOut.delete(note)
}
export const signInFromHeldPage = () => signInAgain()
export const noteSecretRemoved = (removed: Removed) => set({ removed })
export const noteRefusal = (refusal: string) => set({ refusal })
export const noteNotSaved = (name: string) => set({ notSaved: [...state.notSaved, name] })

// Saves that had waited and were still out when the session ended. Each stays counted here, so it is never named twice.
const counted = new WeakSet<object>()
const out = new Map<object, string>()
const notKnown = () => [...out.values()]
export function noteStillOut(save: object, name: string) {
  counted.add(save)
  out.set(save, name)
  set({ notKnown: notKnown() })
}
/** The save's own answer, which decides while the page is kept. False: it was not counted above. */
export function answerStillOut(save: object, end: 'saved' | 'refused' | 'lost') {
  const name = out.get(save)
  if (name !== undefined && end !== 'lost') {
    out.delete(save)
    set({ notKnown: notKnown(), notSaved: end === 'refused' ? [...state.notSaved, name] : state.notSaved })
  }
  return counted.has(save)
}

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
// An amount field shows dots in Ghost mode: what it holds is asked for.
const read = (f: Field) => (f instanceof HTMLInputElement && (f.type === 'checkbox' || f.type === 'radio') ? String(f.checked) : (heldValue(f) ?? f.value))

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

/** The form that was submitted for a save, if one was, and what its fields held then. */
export interface Submitted {
  form?: HTMLFormElement
  values?: Map<HTMLElement, string>
}
interface Sent extends Submitted {
  key: string
}
const unconfirmed = new Set<Sent>()
let submitted: Submitted | undefined
/** What was sent to a place that refused it: a button that sends it again submits no form. */
const refused = new Map<string, { from: Submitted; body?: string }>()

// A password, key or code is not kept once its request ended: the rest is what two bodies are compared by. A test holds
// this to the members the OpenAPI document marks as secret (openapi-secrets.json).
const SECRET_MEMBER = /password|private_key|secret|token|api_key|creds|code/i
export const withoutSecrets = (body: string | undefined) => body && JSON.stringify(JSON.parse(body, (k, v: unknown) => (SECRET_MEMBER.test(k) ? undefined : v)))

/** Whether `body` says all that the refused one said. It may say more, such as that the person has now confirmed it. */
function saysTheSame(was: string | undefined, body: string | undefined) {
  if (was === undefined || body === undefined) return was === body
  const now = JSON.parse(body) as Record<string, unknown>
  return Object.entries(JSON.parse(was) as Record<string, unknown>).every(([k, v]) => JSON.stringify(now[k]) === JSON.stringify(v))
}

// A switch is a button, so it is not a field that can be typed in. What it showed when its form was sent counts all the same.
const fieldsOf = (form: HTMLFormElement) =>
  [...form.querySelectorAll<HTMLElement>('input, textarea, select, [role="switch"]')].filter((f) => !f.matches(SECRET) && !f.matches(IGNORED))
const shown = (f: HTMLElement) => (isField(f) ? read(f) : String(f.getAttribute('aria-checked')))
document.addEventListener(
  'submit',
  (e) => {
    if (e.target instanceof HTMLFormElement) submitted = { form: e.target, values: new Map(fieldsOf(e.target).map((f) => [f, shown(f)])) }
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
 *
 * What it was sent from is the form just submitted. The same request sent again after a password check names what the
 * first one was sent from (`again`, the result's `from`): the form submitted last is then the password's. A button that
 * sends a refused save again submits no form, so it takes the refused one's. Another body to the same place (an Undo that
 * adds something) is not that save.
 */
export function noteSave(key: string, again?: Submitted, body?: string) {
  const before = refused.get(key)
  const from: Submitted = again ?? submitted ?? (before?.from.form?.isConnected && saysTheSame(before.body, body) ? before.from : {})
  const mine: Sent = { key, ...from }
  submitted = undefined
  refused.delete(key)
  unconfirmed.add(mine)
  const ended = (end: 'saved' | 'refused' | 'lost') => {
    if (end === 'refused') {
      unconfirmed.delete(mine)
      refused.set(key, { from, body: withoutSecrets(body) })
    }
    if (end === 'saved') unconfirmed.forEach((s) => s.key === key && unconfirmed.delete(s))
  }
  return Object.assign(ended, { from })
}

/** The page is left: what became of its saves is no longer said on the next one. */
export function forgetSaves() {
  unconfirmed.clear()
  refused.clear()
  submitted = undefined
  out.clear()
  if (state.notSaved.length > 0 || state.notKnown.length > 0) set({ notSaved: [], notKnown: [] })
}

/** 'sent' when a save from inside `el` is not confirmed; for a form that reports its own unsaved state. */
export const sentFrom = (el: Element | null): Unsaved => ([...unconfirmed].some((s) => s.form && el?.contains(s.form)) ? 'sent' : 'typed')

function unsavedKind(): Unsaved {
  const reports = [...guarded].map((g) => g.current())
  // A form that has left the page holds nothing on it any more.
  const saves = [...unconfirmed].filter((s) => !s.form || s.form.isConnected)
  const sent = saves.length > 0 || reports.some((r) => r !== 'typed')
  const changedSince = ({ form, values }: Sent) => !!form && fieldsOf(form).some((f) => (values!.has(f) ? shown(f) !== values!.get(f) : isField(f) && entered.has(f) && edited([f, entered.get(f)!])))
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
