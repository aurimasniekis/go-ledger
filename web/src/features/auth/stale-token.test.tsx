import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, NetworkError, apiFetch, setCsrfToken, setReauthHandler, setSessionLostHandler } from '@/lib/api'
import { adoptPerson, newPage, resetPagePerson } from '@/lib/page-person'
import { resetSessionEnd, sentFrom } from '@/lib/session-end'
import { fail, installApi, ok, session, type Handler } from '@/test/fake-api'
import type { CurrentSession } from '@/lib/types'

// The same person signed in again from another tab: this page still holds the earlier session's CSRF token (ADR-0117, point 9).

const me = session().user_id
const current = session({ csrf_token: 'csrf-new' })
const STALE = 'This page’s sign-in was out of date, so nothing was changed. Try again.'
const refusal = () => fail(403, 'csrf_failed', 'missing or invalid CSRF token, or a cross-origin request')

let load: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  load = vi.spyOn(newPage, 'load').mockImplementation(() => {})
  adoptPerson(me)
  setCsrfToken('csrf-old')
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
  resetPagePerson()
  resetSessionEnd()
  setCsrfToken(null)
  setReauthHandler(null)
  setSessionLostHandler(null)
})

/** A write route that takes only the new token; `then` says what it answers to that one. */
function server({ read = () => ok(current), then = () => ok({ saved: true }) }: { read?: Handler; then?: Extract<Handler, (...args: never[]) => unknown> } = {}) {
  const write: Handler = (call) => (call.headers['X-CSRF-Token'] === 'csrf-new' ? then(call) : refusal())
  const calls = installApi({ 'GET /api/v1/auth/session': read, 'POST /api/v1/things': write })
  const writes = () => calls.filter((c) => c.method === 'POST')
  const reads = () => calls.filter((c) => c.path === '/api/v1/auth/session')
  return { writes, reads }
}

const save = () => apiFetch('/api/v1/things', { method: 'POST', json: { name: 'typed' } })
const failure = async (p: Promise<unknown>) => (await p.then(() => undefined, (e: unknown) => e)) as ApiError
const settle = () => new Promise<void>((r) => setTimeout(r, 50))

describe('a write refused for the token of an earlier sign-in', () => {
  it('takes the token from the session read and is sent once more, naming the person again', async () => {
    const { writes, reads } = server()
    await expect(save()).resolves.toEqual({ saved: true })
    expect(reads()).toHaveLength(1)
    expect(writes().map((c) => [c.headers['X-CSRF-Token'], c.headers['X-Ledger-User'], c.body])).toEqual([
      ['csrf-old', me, { name: 'typed' }],
      ['csrf-new', me, { name: 'typed' }],
    ])
  })

  it('shares one read among the writes refused together, and sends each again once', async () => {
    const { writes, reads } = server()
    await Promise.all([save(), save(), save()])
    expect(reads()).toHaveLength(1)
    expect(writes()).toHaveLength(6)
  })

  it('keeps the server’s words when the token is not out of date', async () => {
    const { writes } = server({ read: () => ok(session({ csrf_token: 'csrf-old' })) })
    expect((await failure(save())).message).toContain('CSRF')
    expect(writes()).toHaveLength(1)
  })

  it('says nothing was changed when the session cannot be read', async () => {
    const { writes } = server({
      read: () => {
        throw new TypeError('offline')
      },
    })
    const err = await failure(save())
    expect([err.status, err.code, err.message]).toEqual([403, 'csrf_failed', STALE])
    expect(writes()).toHaveLength(1)
  })

  it('says nothing was changed when the second try is refused too, and tries no third time', async () => {
    const { writes, reads } = server({ then: refusal })
    expect((await failure(save())).message).toBe(STALE)
    expect(writes()).toHaveLength(2)
    expect(reads()).toHaveLength(1)
  })

  it('does not say so when the second try gets a server error: it may be saved', async () => {
    server({ then: () => fail(500, 'internal', 'internal error') })
    const err = await failure(save())
    expect([err.status, err.message]).toEqual([500, 'internal error'])
  })

  it('does not say so when the answer to the second try is lost', async () => {
    server({
      then: () => {
        throw new TypeError('gone')
      },
    })
    await expect(save()).rejects.toBeInstanceOf(NetworkError)
  })

  it('takes no token of another person, and sends nothing again', async () => {
    const other: CurrentSession = session({ user_id: '01JD3Y4C8V9M2Q7W5R6T0XZBNB', csrf_token: 'csrf-new' })
    const { writes } = server({ read: () => ok(other) })
    const settled = vi.fn()
    void save().then(settled, settled)
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    await settle()
    expect(settled).not.toHaveBeenCalled()
    expect(writes()).toHaveLength(1)
  })

  it('replaces the page when another person signed in between the read and the second try', async () => {
    const { writes } = server({ then: () => fail(409, 'signed_in_user_changed', 'another user is signed in') })
    const settled = vi.fn()
    void save().then(settled, settled)
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    await settle()
    expect(settled).not.toHaveBeenCalled()
    expect(writes()[1]!.headers['X-Ledger-User']).toBe(me)
  })

  it('reports the ended session when the read finds nobody signed in', async () => {
    const lost = vi.fn()
    setSessionLostHandler(lost)
    server({ read: () => fail(401, 'unauthenticated', 'invalid credentials') })
    expect((await failure(save())).status).toBe(401)
    expect(lost).toHaveBeenCalledTimes(1)
  })

  it('asks for the password when the new session wants it, then saves', async () => {
    let checked = false
    const prompt = vi.fn(async () => (checked = true))
    setReauthHandler(prompt)
    const { writes } = server({ then: () => (checked ? ok({ saved: true }) : fail(403, 'reauthentication_required', 'confirm your password')) })
    await expect(save()).resolves.toEqual({ saved: true })
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(writes()).toHaveLength(3)
  })

  it('asks again when the sign-in changed after a password check', async () => {
    // Recent password, then a new session in the other tab, then the new session asks in its turn.
    const answers = [
      () => fail(403, 'reauthentication_required', 'confirm your password'),
      refusal,
      () => fail(403, 'reauthentication_required', 'confirm your password'),
      () => ok({ saved: true }),
    ]
    const prompt = vi.fn(async () => true)
    setReauthHandler(prompt)
    installApi({ 'GET /api/v1/auth/session': ok(current), 'POST /api/v1/things': () => answers.shift()!() })
    await expect(save()).resolves.toEqual({ saved: true })
    expect(prompt).toHaveBeenCalledTimes(2)
  })

  it('asks for the password once when the server keeps asking, then reports that', async () => {
    // Bounded here too, so that a loop fails the test instead of hanging it.
    const prompt = vi.fn(async (): Promise<boolean> => prompt.mock.calls.length < 5)
    setReauthHandler(prompt)
    const { writes } = server({ then: () => fail(403, 'reauthentication_required', 'confirm your password') })
    setCsrfToken('csrf-new')
    expect((await failure(save())).code).toBe('reauthentication_required')
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(writes()).toHaveLength(2)
  })

  it('gives up on a session read with no answer after 10 s, and the next save reads again', async () => {
    const limit = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal)
    const { writes } = server()
    const answering = fetch
    let silent = true
    vi.stubGlobal('fetch', (input: string, init: RequestInit) =>
      silent && input === '/api/v1/auth/session'
        ? new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
        : answering(input, init),
    )
    const first = failure(save())
    await vi.waitFor(() => expect(timeout).toHaveBeenCalledWith(10_000))
    limit.abort(new DOMException('timed out', 'TimeoutError'))
    expect((await first).message).toBe(STALE)
    expect(writes()).toHaveLength(1)
    silent = false
    await expect(save()).resolves.toEqual({ saved: true })
  })

  it('keeps a lost answer to the second try as not confirmed for the form it was sent from, not one submitted meanwhile', async () => {
    const [mine, other] = [document.createElement('form'), document.createElement('form')]
    document.body.append(mine, other)
    const submit = (form: HTMLFormElement) => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    server({
      read: () => {
        submit(other)
        return ok(current)
      },
      then: () => {
        throw new TypeError('gone')
      },
    })
    submit(mine)
    await expect(save()).rejects.toBeInstanceOf(NetworkError)
    expect([sentFrom(mine), sentFrom(other)]).toEqual(['sent', 'typed'])
    mine.remove()
    other.remove()
  })
})
