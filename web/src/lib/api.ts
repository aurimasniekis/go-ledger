import { anotherPersonSignedIn, heldPerson, stillThisPersons } from '@/lib/page-person'
import { noteRefusal, noteSave, sessionEnd, type Submitted } from '@/lib/session-end'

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
  }
}

// The CSRF token of the signed-in session (ADR-0026 §6). It comes from sign-in and
// GET /auth/session, lives only in memory and is sent with every state-changing request.
let csrfToken: string | null = null
export function setCsrfToken(token: string | null) {
  csrfToken = token
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

// Posts that save nothing: a lost answer to one of them leaves nothing to check.
const NOT_A_SAVE = /\/(sign-in(\/second-factor)?|sign-out|reauthenticate|evaluate)$/

// When the server asks for a recent password check (403 reauthentication_required) the
// handler prompts the user; true means the check passed and the request is retried once.
// leaveTold says that the request's own page accounts for leaving to the identity provider with its edits unsaved.
type ReauthHandler = (leaveTold: boolean) => Promise<boolean>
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
  /** Set by the retry after a password check: what the first try was sent from (lib/session-end). */
  sentFrom?: Submitted
}

/** Fetches `path` (which must start with /api/) and returns the parsed JSON body. */
export async function apiFetch<T>(path: string, init: ApiInit = {}): Promise<T> {
  if (!path.startsWith('/api/')) throw new Error(`API paths start with /api/: ${path}`)
  const { json, noReauth, leaveTold, sentFrom, ...rest } = init
  // A page kept after its session ended sends nothing and loads nothing: the request never settles, so the page does not
  // change under the person either (ADR-0036).
  if (sessionEnd().over) return new Promise<T>(() => {})
  // Nor does a page whose person is no longer the one signed in: this would go out under another's session (ADR-0117).
  if (!stillThisPersons()) return new Promise<T>(() => {})
  const method = (rest.method ?? 'GET').toUpperCase()
  const headers: Record<string, string> = { Accept: 'application/json', ...(rest.headers as Record<string, string>) }
  if (!SAFE_METHODS.has(method) && csrfToken) headers['X-CSRF-Token'] = csrfToken
  // The server refuses the request if somebody else's session cookie goes out with it (ADR-0117).
  const person = heldPerson()
  if (person !== null) headers['X-Ledger-User'] = person
  let body: string | undefined
  if (json !== undefined) {
    body = JSON.stringify(json)
    headers['Content-Type'] = method === 'PATCH' ? 'application/merge-patch+json' : 'application/json'
  }
  const saving = SAFE_METHODS.has(method) || NOT_A_SAVE.test(path) ? undefined : noteSave(method + ' ' + path.split('?')[0], sentFrom)
  let res: Response
  try {
    res = await fetch(path, { ...rest, method, headers, body })
    saving?.(res.ok ? 'saved' : res.status < 500 ? 'refused' : 'lost')
  } catch (e) {
    // fetch rejects with a TypeError when the request could not be made; an abort is not a connection problem.
    if (e instanceof TypeError) throw new NetworkError(e)
    throw e
  }
  // Somebody else signed in while it was out: neither data nor a refusal reaches the page.
  if (!stillThisPersons()) return new Promise<T>(() => {})
  if (!res.ok) {
    let errBody: Partial<ErrorBody> = {}
    try {
      errBody = (await res.json()) as Partial<ErrorBody>
    } catch {
      // A proxy or crash page: fall back to the status text.
    }
    const ra = Number(res.headers.get('Retry-After'))
    const err = new ApiError(res.status, errBody, Number.isFinite(ra) && ra > 0 ? ra : undefined)
    // Somebody else is signed in (ADR-0117): no data, no refusal and nothing about a save reaches this page.
    if (err.code === 'signed_in_user_changed') {
      anotherPersonSignedIn()
      return new Promise<T>(() => {})
    }
    if (err.code === 'reauthentication_required' && reauthHandler && !noReauth && (await reauthHandler(leaveTold === true))) {
      return apiFetch<T>(path, { ...init, noReauth: true, sentFrom: saving?.from })
    }
    // The session request is left out: its own 401 is its answer, and asking again for it would never end.
    if (err.status === 401 && err.code === 'unauthenticated' && path !== '/api/v1/auth/session' && sessionLostHandler) {
      noteRefusal(err.message)
      sessionLostHandler()
    }
    throw err
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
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
