import { useEffect, useState } from 'react'
import { useMutation, useQueryClient, type Mutation, type QueryClient, type UseMutationOptions, type UseMutationResult } from '@tanstack/react-query'
import { holdsSent } from '@/lib/same-value'
import type { ToastInput } from '@/components/toast'
import { answerUnknown, ApiError, isGone, NetworkError } from '@/lib/api'
import type { Unsaved } from '@/lib/session-end'

// What became of a form's save, for the question before its Sheet closes (ADR-0116): a save that has not left the browser
// can be dropped, one that has cannot be taken back.

/**
 * 'waiting': not sent, it waits for the network. 'sent': out, no answer yet. 'unanswered': an earlier one was sent and
 * its answer was lost, so it may be saved. 'retrying': the same, and a new try waits
 * for the network, the only one that closing drops. Anything that cannot be told apart counts as sent.
 */
export type SaveState = 'idle' | 'waiting' | 'sent' | 'unanswered' | 'retrying'

export { isGone }

/** Said instead of the server's "no such resource". `ours`: an earlier try of this delete got no answer. */
export const goneToast = (name: string, ours = false): ToastInput => ({ tone: 'info', title: ours ? `${name} was deleted, perhaps by your earlier try` : `${name} was already deleted` })

/** Thrown by a save that finds out, before it asks the server, that it cannot be made. */
export class NotSent extends Error {}

/**
 * Whether the server may have saved it all the same: no answer, a 5xx, or a 404 that is not Ledger's "not found". That
 * one, and another 4xx, is a refusal.
 */
export const mayBeSaved = (e: unknown) => (e instanceof ApiError ? answerUnknown(e) : !(e instanceof NotSent))

/** A request whose answer did not come, or does not say what became of it. Another error is already in its thrower's words. */
export const lostAnswer = (e: unknown) => (e instanceof ApiError || e instanceof NetworkError) && mayBeSaved(e)

/**
 * A refusal because the version moved or the thing is gone, also when a caller has put its own words around it. It may be
 * the person's own change: of a try whose answer was lost, or of a request the browser sent twice. So nothing says who.
 */
export const movedOn = (e: unknown) =>
  [e, e instanceof Error ? e.cause : undefined].some((x) => x instanceof ApiError && (x.code === 'version_conflict' || isGone(x)))

/**
 * What a confirmation finds when it reads again: the wanted state already stands, or what does, with the version that was
 * read. Once that is said, the action may be pressed on that version.
 */
export type Standing = { done: string } | { changed: string; version: number }

/** `not`: "Not disconnected". `what`: "this bank". */
export const changedSince = (not: string, what: string, stands: string) => `${not}: ${what} changed since this page was read. ${stands}`

/** A read for that: null when the thing is gone. */
export const orGone = <T>(read: Promise<T>): Promise<T | null> =>
  read.catch((e: unknown) => {
    if (isGone(e)) return null
    throw e
  })

/** What is said after such a failure, beside "Not confirmed": never that nothing was saved. */
export const MAY_BE_SAVED = 'It may be saved: check before you try again.'

/** What the server or the browser said, as a sentence of its own, with what that leaves open behind it. */
export const maybeSavedText = (said = 'The request failed.', open = MAY_BE_SAVED) => said.replace(/[.\s]+$/, '') + '. ' + open

/** A save that got no answer, or a 5xx, as said beside its form. */
export const notConfirmedText = (e: unknown, open = MAY_BE_SAVED) =>
  'Not confirmed: ' + (e instanceof NetworkError ? 'there is no connection to the server. ' + open : maybeSavedText(e instanceof Error ? e.message : undefined, open))

/** What a confirmation dialog says about its action's error. `check` names what is not known, and where to look. */
export const actionProblem = (e: unknown, check: string) => (lostAnswer(e) ? notConfirmedText(e, check) : e instanceof Error ? e.message : 'The action failed.')

/** What a save writes, and the version it names. Never with a secret: the loaded object cannot show one. */
export interface Sent<V = Record<string, unknown>> {
  version: number
  values: V
}

/** `settled`: a later save was accepted on the same version, so this one had not been stored by then. */
type Kept<V> = Sent<V> & { settled?: boolean }

/** A refused save, after an earlier one of the same form that turned out to be stored with other values. */
export class StoredBefore extends NotSent {}

/** Said when a save was refused and the loaded values show that the form's earlier one, which got no answer, was stored. */
export const storedText = (more: boolean, elsewhere = false) =>
  'Your earlier save was stored.' +
  (elsewhere ? ' Something else was changed elsewhere: see below.' : '') +
  (more ? ' What you changed after it is not saved yet: save again.' : elsewhere ? '' : ' There is nothing left to save.')

/** Said about a refusal after such a save until the latest values are here to compare. */
export const maybeOwnText = (what: string) => `Not confirmed: ${what} changed since, perhaps by your earlier save. The latest values have not loaded yet; what you typed is kept.`

/**
 * A form's saves whose answer was lost, so that a later refusal for a newer version is not blamed on somebody else
 * (ADR-0116, point 8). Only a value this form sent is ever taken for its own.
 */
export class Unanswered<V = Record<string, unknown>> {
  private all: Kept<V>[] = []

  add = (sent: Sent<V>) => {
    this.all = [...this.all, sent]
  }
  /** A save on `version` was accepted: what went before it on that version no longer makes a value count as changed. */
  accepted = (version: number) => {
    this.all = this.all.map((s) => (s.version === version ? { ...s, settled: true } : s))
  }
  /** Sends a save that useSave does not. */
  async send<T>(sent: Sent<V>, request: () => Promise<T>): Promise<T> {
    try {
      const answer = await request()
      this.accepted(sent.version)
      return answer
    } catch (e) {
      if (mayBeSaved(e)) this.add(sent)
      throw e
    }
  }
  /**
   * `base` as each save on `version` that got no answer would have left it. A form also sends what differs from any of
   * these, so a value put back to what it was is sent, not taken for unchanged.
   */
  // Each one by itself: any of them may be what is stored, and laid over each other a later one hides an earlier one.
  lefts = <T extends object>(version: number | null | undefined, base: T): T[] =>
    this.all.filter((s) => s.version === version && !s.settled).map((s) => ({ ...base, ...s.values }))
  /** Whether a save on this version has had no answer. */
  on = (version: number | undefined) => this.all.some((s) => s.version === version)
  /** What was sent on `version` and is stored: the server takes one save per version, and `holds` finds all its values in the loaded object. */
  stored = (version: number | undefined, holds: (values: V) => boolean) => this.all.findLast((s) => s.version === version && holds(s.values))?.values

  /**
   * For a form too small to list what changed (a rename). After a refusal the object is read once (`load`). When nothing
   * but an earlier save of the form was stored since, a refused one that says the same is done; other values are the
   * person's to save again, on what was read (`onto`). Anything else stays the refusal it was. Nothing is sent again.
   */
  async save<T extends { version: number }>(sent: Sent<V>, request: () => Promise<T>, load: () => Promise<T>, onto?: (now: T) => void): Promise<T> {
    try {
      return await this.send(sent, request)
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'version_conflict' && this.on(sent.version))) throw e
      const now = await load().catch(() => undefined)
      if (now?.version !== sent.version + 1 || !this.stored(sent.version, (v) => holdsSent(v as object, now))) throw e
      if (holdsSent(sent.values as object, now)) return now
      if (!onto) throw e
      onto(now)
      throw new StoredBefore(storedText(true))
    }
  }
}

type Run = Mutation<unknown, Error, unknown, unknown>
/** The runs whose request was handed to the network. The library's own "paused" is not used: it can lag behind a reconnect. */
const sent = new WeakSet<Run>()
let keys = 0

interface Words<T, V> {
  /** What is saved, as the start of a sentence: "The payment" (was not saved). */
  what: string
  /**
   * What to say when it is saved after its Sheet was closed. 'itself': onSuccess says it (and runs then too). Without it
   * a notice says that `what` was saved. Any other onSuccess and onError are for the open Sheet and do not run then.
   */
  late?: 'itself' | ((data: T, vars: V) => ToastInput)
  /** For a save that deletes: the name of what it deletes, for the notices after closing that did not end well. */
  deletes?: string
  /** The question's sentence where the usual one does not fit. */
  asks?: { sent: string; unanswered: string }
  /** The notice after closing over an answer that never came, or a 5xx, where the save cannot have changed anything. */
  unconfirmed?: () => ToastInput
  /** For a form that names a version: what the save writes on which one. Undefined when it writes a secret. */
  sends?: (vars: V) => Sent | undefined
  /** The waiting save was dropped: for state the caller keeps about it. */
  onDrop?: () => void
  /**
   * The answer to a save that was let go (a confirmation left while its request was out). onSuccess does not run then,
   * and the notice says it: a form that is still there takes the answer here, so that it is not left behind it.
   */
  unheard?: (data: T, vars: V) => void
}

/** One form's save, as the close guard sees it. */
export class TrackedSave {
  readonly key = ['form-save', ++keys]
  private readonly client: QueryClient
  private words: Words<never, never> & { reset: () => void } = { what: 'The change', reset: () => {} }
  private lost = false
  /** What was sent and got no answer, for a form that names a version (`sends`). */
  readonly unanswered = new Unanswered()
  private closed = false
  /** Requests under way: handed to the network and not yet answered. */
  private inFlight = 0
  private readonly listeners = new Set<() => void>()

  constructor(client: QueryClient) {
    this.client = client
  }
  get asks() {
    return this.words.asks
  }
  private cache = () => this.client.getMutationCache()
  private running = () => this.cache().findAll({ mutationKey: this.key, exact: true, status: 'pending' }) as Run[]

  use(words: Words<never, never> & { reset: () => void }) {
    this.words = words
  }
  /** The form has dealt with the save's refusal: its error is over. */
  forget = () => this.words.reset()
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    const stop = this.cache().subscribe(fn)
    return () => {
      stop()
      this.listeners.delete(fn)
    }
  }
  now = (): SaveState => {
    const all = this.running()
    return all.some((r) => sent.has(r)) ? 'sent' : this.lost ? (all.length > 0 ? 'retrying' : 'unanswered') : all.length > 0 ? 'waiting' : 'idle'
  }
  /** Whether the form is still there for the answer. */
  heard = () => !this.closed || this.words.late === 'itself'

  /** Whether a request is out without an answer yet. Not so once it has one, also while the run still deals with it. */
  out = () => this.inFlight > 0

  /** Whether a run is under way. Asked on submit: a second press can come before the button is off. */
  busy = () => this.running().length > 0

  /** The only way to the network: what was dropped is not in the cache any more and never gets past here. */
  async send<T>(request: () => Promise<T>, what?: Sent): Promise<T> {
    const all = this.running()
    if (all.length === 0) return new Promise<T>(() => {})
    all.forEach((r) => sent.add(r))
    // A save after one that was let go is heard again, in a form that stayed.
    this.closed = false
    this.inFlight++
    this.listeners.forEach((fn) => fn())
    try {
      const answer = await request()
      this.lost = false
      if (what) this.unanswered.accepted(what.version)
      return answer
    } catch (e) {
      // Kept until a save succeeds: a later refusal says nothing about the one whose answer was lost.
      if (mayBeSaved(e)) {
        this.lost = true
        if (what) this.unanswered.add(what)
      }
      throw e
    } finally {
      this.inFlight--
    }
  }

  /** Drops what has not been sent, with everything it holds. */
  drop = () => {
    const waiting = this.running().filter((r) => !sent.has(r))
    if (waiting.length === 0) return
    // First the form lets go of it: removing it from the cache then also ends its timer, and nothing keeps its values.
    this.words.reset()
    waiting.forEach((r) => this.cache().remove(r as never))
    this.words.onDrop?.()
  }

  /** The Sheet closes over a save that cannot be taken back: a notice says what became of it. */
  letGo = (toast: (t: ToastInput) => void) => {
    const out = this.running().filter((r) => sent.has(r))
    if (out.length === 0) {
      this.drop()
      if (!this.lost) return
      // The answer is already gone: the list behind is fetched again, so that "check" shows what is there.
      void this.client.invalidateQueries()
      toast(this.unconfirmed())
      return
    }
    this.closed = true
    out.forEach((r) => this.follow(r, toast))
  }

  private unconfirmed = () => {
    const { unconfirmed, deletes, what } = this.words
    if (unconfirmed) return unconfirmed()
    return deletes === undefined ? notConfirmed(what + ' is not confirmed as saved', MAY_BE_SAVED) : notConfirmed(deletes + ' is not confirmed as deleted', 'It may be deleted: check before you try again.')
  }

  private follow(run: Run, toast: (t: ToastInput) => void) {
    const { what, late, deletes } = this.words
    const stop = this.cache().subscribe(() => {
      const { status, data, variables, error } = run.state
      if (status === 'pending') {
        // Signing out clears the cache: the page that would have shown the result is gone.
        if (!this.cache().getAll().includes(run as never)) stop()
        return
      }
      stop()
      // The page behind may show what was there before.
      void this.client.invalidateQueries()
      if (status === 'success') {
        if (late !== 'itself') toast(late ? late(data as never, variables as never) : { title: what + ' was saved' })
      } else if (this.lost || mayBeSaved(error)) toast(this.unconfirmed())
      else toast({ tone: 'error', title: deletes === undefined ? what + ' was not saved' : deletes + ' was not deleted', description: error?.message, duration: UNTIL_READ })
    })
  }
}

/** Until it is dismissed (STICKY in components/toast, which this module must not load). */
const UNTIL_READ = 2 ** 31 - 1
const notConfirmed = (title: string, description: string): ToastInput => ({
  tone: 'error',
  title,
  description,
  duration: UNTIL_READ,
})

/** For the notice about a session that ended (lib/session-end): whether what a form reports was sent, waits, or both. */
export function kindOfUnsaved(saves: readonly TrackedSave[]): Unsaved {
  const all = saves.map((s) => s.now())
  const sent = all.some((s) => s === 'sent' || s === 'unanswered' || s === 'retrying')
  return !sent ? 'typed' : all.some((s) => s === 'waiting' || s === 'retrying') ? 'both' : 'sent'
}

/** What a Sheet's saves add up to. 'mixed': one may be saved and another waits, so both have to be said. */
export type SheetState = SaveState | 'mixed'

/** The state of all of a Sheet's saves: what was sent comes first, since it cannot be taken back. */
export function saveStateOf(saves: readonly TrackedSave[]): SheetState {
  const all = saves.map((s) => s.now())
  if (!all.includes('sent') && all.includes('waiting') && (all.includes('unanswered') || all.includes('retrying'))) return 'mixed'
  return (['sent', 'retrying', 'unanswered', 'waiting'] as const).find((s) => all.includes(s)) ?? 'idle'
}

export type SaveOptions<T, V, C> = Omit<UseMutationOptions<T, Error, V, C>, 'mutationFn' | 'mutationKey'> & Words<T, V> & { mutationFn: (vars: V) => Promise<T> }

/**
 * What a mutation saves, for the notice about a session that ended while it waited: `meta.what`, as words or made from
 * its variables. A new try behind one that got no answer says so: the earlier one may be stored.
 */
export function nameOf<E>(m: Mutation<unknown, E, unknown, unknown>): string {
  const what = m.meta?.what as string | ((vars: unknown) => string) | undefined
  const name = typeof what === 'function' ? what(m.state.variables) : (what ?? 'A change')
  return (m.meta?.tracked as TrackedSave | undefined)?.now() === 'retrying' ? name + ' (an earlier try may have been saved)' : name
}

/** useMutation for what a form in a Sheet saves. Give `tracked` to the Sheet's guard (useSheetForm, GuardedSheet or useSheetUnsaved). */
export function useSave<T, V = void, C = unknown>({ what, late, deletes, asks, unconfirmed, onDrop, unheard, sends, mutationFn, onSuccess, onError, ...options }: SaveOptions<T, V, C>): UseMutationResult<T, Error, V, C> & { tracked: TrackedSave } {
  const client = useQueryClient()
  const [tracked] = useState(() => new TrackedSave(client))
  const m = useMutation<T, Error, V, C>({
    ...options,
    mutationKey: tracked.key,
    meta: { what, ...options.meta, tracked },
    mutationFn: (vars) => tracked.send(() => mutationFn(vars), sends?.(vars)),
    onSuccess: (...a) => (tracked.heard() ? onSuccess?.(...a) : unheard?.(a[0], a[1])),
    onError: (...a) => (tracked.heard() ? onError?.(...a) : undefined),
  })
  const { reset } = m
  useEffect(() => tracked.use({ what, late, deletes, asks, unconfirmed, onDrop, reset } as Words<never, never> & { reset: () => void }))
  return { ...m, tracked }
}
