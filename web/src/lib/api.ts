import { adoptPerson, anotherPersonSignedIn, heldPerson, markedPerson, stillThisPersons } from '@/lib/page-person'
import { noteRefusal, noteSave, sessionEnd, type Submitted } from '@/lib/session-end'
import type { CurrentSession } from '@/lib/types'
import type { RuleFields } from '@/features/sorting/types'

// Minimal API client. Server state is read through TanStack Query hooks built on
// apiFetch; nothing here caches or copies it.

/** One invalid field from the error envelope's errors[] (ADR-0015). */
export interface FieldDetail {
  field: string
  message: string
}

/** The JSON error envelope the server sends for every non-2xx API response (ADR-0006). */
export interface ErrorBody {
  code: string
  message: string
  field?: string
  errors?: FieldDetail[]
  request_id: string
  reconciliation?: { current_version: number; current?: unknown }
  /** On 409 reclassification_required (ADR-0066 point 6a): the zone in force and the zone the write would give. */
  reclassification?: { key: string; current: string; resulting: string }
  /** On 409 sorting_rule_conflict and sorting_rule_in_use: the rules in the way (ADR-0123). */
  sorting_rules?: SortingRuleRef[]
}

export interface SortingRuleRef {
  id: string
  merchant_name?: string
  match?: RuleFields['match']
  set?: RuleFields['set']
}

/** The request never reached the server (offline, refused, DNS). Any other thrown error is a defect, not a connection problem. */
export class NetworkError extends Error {
  constructor(cause?: unknown) {
    super('Cannot reach the server.', { cause })
    this.name = 'NetworkError'
  }
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly field?: string
  /** Every invalid field; the first entry repeats field and message. Empty when the error is not about fields. */
  readonly errors: FieldDetail[]
  readonly requestId?: string
  /** Seconds from Retry-After (rate_limited), when the server sent one. */
  readonly retryAfter?: number
  /** On a version conflict (409 version_conflict): the server's current version, and its current state when sent. */
  readonly reconciliation?: ErrorBody['reconciliation']
  /** On 409 reclassification_required: the zones named by the server (IANA names, never other values). */
  readonly reclassification?: ErrorBody['reclassification']
  readonly sortingRules?: ErrorBody['sorting_rules']

  constructor(status: number, body: Partial<ErrorBody>, retryAfter?: number) {
    super(body.message ?? 'The request failed.')
    this.name = 'ApiError'
    this.status = status
    this.code = body.code ?? 'unknown'
    this.field = body.field
    this.errors = body.errors?.length ? body.errors : body.field ? [{ field: body.field, message: this.message }] : []
    this.requestId = body.request_id
    this.retryAfter = retryAfter
    this.reconciliation = body.reconciliation
    this.reclassification = body.reclassification
    this.sortingRules = body.sorting_rules
  }
}

/**
 * Ledger's own "not found": what was asked for is not there, whoever removed it. Only its status and its code together
 * say so. A 404 with another code, or with no error body (a proxy with no route to Ledger, say), tells nothing about that.
 */
export const isGone = (e: unknown) => e instanceof ApiError && e.status === 404 && e.code === 'not_found'

/** An answer that does not say what became of the request: a 5xx, or a 404 that is not Ledger's "not found". */
export const answerUnknown = (e: ApiError) => e.status >= 500 || (e.status === 404 && !isGone(e))

// The CSRF token of the signed-in session (ADR-0026 §6). It comes from sign-in and
// GET /auth/session, lives only in memory and is sent with every state-changing request.
let csrfToken: string | null = null
// The session read that writes refused for their token are waiting on: one for all of them.
let refreshing: Promise<CurrentSession> | null = null
export function setCsrfToken(token: string | null) {
  csrfToken = token
  // A sign-in or sign-out on this page: a read still waiting for its answer is about an earlier session.
  refreshing = null
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

// Posts that save nothing: a lost answer to one of them leaves nothing to check.
const NOT_A_SAVE = /\/(sign-in(\/second-factor)?|sign-out|reauthenticate|evaluate|preview)$/

// When the server asks for a recent password check (403 reauthentication_required) the
// handler prompts the user; true means the check passed and the request is retried once.
// leaveTold says that the request's own page accounts for leaving to the identity provider with its edits unsaved.
type ReauthHandler = (leaveTold: boolean, words?: ReauthWords) => Promise<boolean>
/** What the prompt says when it is about one action with a name, instead of its general words. */
export interface ReauthWords {
  /** With a password: what needs it, and what happens on confirming. */
  text: string
  confirm: string
  /** The same for a trip to the identity provider. */
  provider: string
  destructive?: boolean
  /** Called when the prompt opens for this request, and again when it has been answered. */
  onAsk?: (open: boolean) => void
  /** Aborted when the page that asked is left: the prompt gives this request up, and does not open for it any more. */
  gone?: AbortSignal
}
let reauthHandler: ReauthHandler | null = null
export function setReauthHandler(h: ReauthHandler | null) {
  reauthHandler = h
}

// A 401 unauthenticated from any other request means the session the app holds is over (expired, or ended elsewhere):
// the handler asks the server about it, so the signed-in gate reacts.
let sessionLostHandler: (() => void) | null = null
export function setSessionLostHandler(h: (() => void) | null) {
  sessionLostHandler = h
}

export interface ApiInit extends Omit<RequestInit, 'body'> {
  /** A value sent as a JSON body (Content-Type application/json, or the merge-patch type for PATCH). */
  json?: unknown
  /** Never prompt for re-authentication (used by the re-authentication request itself). */
  noReauth?: boolean
  /**
   * This request is the page's own save of what is typed on it, so the re-authentication prompt it opens may send the
   * browser to the identity provider without its leave prompt. Leave it out for every other request.
   */
  leaveTold?: boolean
  /** The words of the re-authentication prompt for this request. */
  reauth?: ReauthWords
  /** Set by apiFetch itself: the request was sent again after a password check. */
  reauthed?: boolean
  /** Set by apiFetch itself: the request was sent again with a newer CSRF token. */
  resent?: boolean
  /** Set by apiFetch itself on either second try (after a password check, or with a newer CSRF token): what the first one was sent from (lib/session-end). */
  sentFrom?: Submitted
}

const SESSION = '/api/v1/auth/session'
// How long a refused write waits for the session read before it says that nothing was changed.
const SESSION_READ_LIMIT_MS = 10_000

/**
 * Reads this browser's own session and takes its CSRF token. Somebody else's is not taken and the answer goes nowhere,
 * as the page is being replaced (ADR-0117).
 */
export async function readSession(signal?: AbortSignal): Promise<CurrentSession> {
  const marked = markedPerson()
  const s = await apiFetch<CurrentSession>(SESSION, { signal })
  if (!adoptPerson(s.user_id, marked)) return new Promise<CurrentSession>(() => {})
  setCsrfToken(s.csrf_token)
  return s
}

// The words for a write refused because the page's token is from an earlier sign-in, when resending did not settle it.
const STALE_SIGN_IN = 'This page’s sign-in was out of date, so nothing was changed. Try again.'
/** A refusal in words that claim nothing about what was changed, for where an earlier write's fate is not known. */
export const withoutNoChangeClaim = (message: string) => message.replace(', so nothing was changed', '')

function refreshSession(): Promise<CurrentSession> {
  // Not kept: a page whose session ended reads nothing, and this would never settle.
  if (sessionEnd().over) return new Promise<CurrentSession>(() => {})
  if (refreshing) return refreshing
  // A read with no answer would leave every refused save waiting, and a late answer would send it long after.
  const read = readSession(AbortSignal.timeout(SESSION_READ_LIMIT_MS))
  refreshing = read
  const done = () => {
    if (refreshing === read) refreshing = null
  }
  read.then(done, done)
  return read
}

function sessionLost(err: ApiError) {
  if (err.status !== 401 || err.code !== 'unauthenticated' || !sessionLostHandler) return
  noteRefusal(err.message)
  sessionLostHandler()
}

/** Fetches `path` (which must start with /api/) and returns the parsed JSON body. */
export async function apiFetch<T>(path: string, init: ApiInit = {}): Promise<T> {
  if (!path.startsWith('/api/')) throw new Error(`API paths start with /api/: ${path}`)
  const { json, noReauth, leaveTold, reauth, reauthed, resent, sentFrom, ...rest } = init
  // A page kept after its session ended sends nothing and loads nothing: the request never settles, so the page does not
  // change under the person either (ADR-0036).
  if (sessionEnd().over) return new Promise<T>(() => {})
  // Nor does a page whose person is no longer the one signed in: this would go out under another's session (ADR-0117).
  if (!stillThisPersons()) return new Promise<T>(() => {})
  const method = (rest.method ?? 'GET').toUpperCase()
  const headers: Record<string, string> = { Accept: 'application/json', ...(rest.headers as Record<string, string>) }
  const token = SAFE_METHODS.has(method) ? null : csrfToken
  if (token) headers['X-CSRF-Token'] = token
  // The server refuses the request if somebody else's session cookie goes out with it (ADR-0117).
  const person = heldPerson()
  if (person !== null) headers['X-Ledger-User'] = person
  let body: string | undefined
  if (json !== undefined) {
    body = JSON.stringify(json)
    headers['Content-Type'] ??= method === 'PATCH' ? 'application/merge-patch+json' : 'application/json'
  }
  const saving = SAFE_METHODS.has(method) || NOT_A_SAVE.test(path) ? undefined : noteSave(method + ' ' + path.split('?')[0], sentFrom, body)
  let res: Response
  try {
    res = await fetch(path, { ...rest, method, headers, body })
    // A 404 is told apart once its body has been read.
    if (res.status !== 404) saving?.(res.ok ? 'saved' : res.status < 500 ? 'refused' : 'lost')
  } catch (e) {
    // fetch rejects with a TypeError when the request could not be made; an abort is not a connection problem.
    if (e instanceof TypeError) throw new NetworkError(e)
    throw e
  }
  let errBody: Partial<ErrorBody> = {}
  if (!res.ok) {
    try {
      errBody = (await res.json()) as Partial<ErrorBody>
    } catch {
      // A proxy or crash page: fall back to the status text.
    }
    if (res.status === 404) saving?.(answerUnknown(new ApiError(res.status, errBody)) ? 'lost' : 'refused')
  }
  // Somebody else signed in while it was out: neither data nor a refusal reaches the page.
  if (!stillThisPersons()) return new Promise<T>(() => {})
  if (!res.ok) {
    const ra = Number(res.headers.get('Retry-After'))
    const err = new ApiError(res.status, errBody, Number.isFinite(ra) && ra > 0 ? ra : undefined)
    // Somebody else is signed in (ADR-0117): no data, no refusal and nothing about a save reaches this page.
    if (err.code === 'signed_in_user_changed') {
      anotherPersonSignedIn()
      return new Promise<T>(() => {})
    }
    if (err.code === 'reauthentication_required' && reauthHandler && !noReauth && !reauthed && (await reauthHandler(leaveTold === true, reauth))) {
      return apiFetch<T>(path, { ...init, reauthed: true, sentFrom: saving?.from })
    }
    // The same person signed in again from another tab, so the page holds the token of the earlier session (ADR-0117,
    // point 9). The server refuses that before anything is read or changed, so the request can be sent once more.
    if (err.code === 'csrf_failed' && !SAFE_METHODS.has(method) && person !== null) {
      const stale = () => new ApiError(err.status, { ...errBody, message: STALE_SIGN_IN })
      if (resent) throw stale()
      let current: CurrentSession
      try {
        current = await refreshSession()
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 401)) throw stale()
        sessionLost(e)
        throw e
      }
      // The same token: the refusal is about something else, such as the request's origin, and stands as it is.
      if (current.csrf_token !== token && current.user_id === person && heldPerson() === person) {
        // The new session may ask for the password again, also after this one already did.
        return apiFetch<T>(path, { ...init, reauthed: false, resent: true, sentFrom: saving?.from })
      }
    }
    // The session request is left out: its own 401 is its answer, and asking again for it would never end.
    if (path !== SESSION) sessionLost(err)
    throw err
  }
  if (res.status === 204) return undefined as T
  try {
    return (await res.json()) as T
  } catch (e) {
    // The answer broke off on the way: what became of the request is not known, as with no answer at all.
    if (e instanceof TypeError || e instanceof SyntaxError) throw new NetworkError(e)
    throw e
  }
}

/** Field-associated messages from an error, keyed by request field; and what is left for a form-level message. */
export function splitErrors(err: unknown, known: readonly string[]): { fields: Record<string, string>; form?: string } {
  if (err === null || err === undefined) return { fields: {} }
  if (!(err instanceof ApiError)) return { fields: {}, form: err instanceof Error ? err.message : 'Something went wrong.' }
  const fields: Record<string, string> = {}
  const other: string[] = []
  for (const e of err.errors) {
    // Nested members are named with dots (schedule.day): match on the top-level name too.
    const key = known.includes(e.field) ? e.field : known.find((k) => e.field.startsWith(k + '.'))
    if (key) fields[key] ??= e.message
    else other.push(e.message)
  }
  if (err.errors.length === 0) return { fields, form: err.message }
  return { fields, form: other.length ? other.join(' ') : undefined }
}
