import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useQueryClient, type Mutation, type MutationCache } from '@tanstack/react-query'

// Signing out clears the page, and with it every change still waiting to be sent (ADR-0116).

/**
 * A change made while the browser reported no network. A mutation that only reads (a dry run, confirming who you are)
 * says so with meta.readOnly and is not counted.
 */
const isWaiting = (m: Mutation<unknown, Error, unknown, unknown>) => m.state.status === 'pending' && m.state.isPaused && !m.meta?.readOnly
export const waitingIn = (cache: MutationCache) => cache.getAll().filter(isWaiting)

export function useWaitingSaves() {
  const cache = useQueryClient().getMutationCache()
  const subscribe = useCallback((fn: () => void) => cache.subscribe(fn), [cache])
  return useSyncExternalStore(subscribe, () => waitingIn(cache).length)
}

const NOTHING_SENT: { any: boolean; refused: Error[] } = { any: false, refused: [] }

/** While a question is open: whether a change it saw waiting has gone out, and the errors of those that were not saved. */
export function useSentSaves(open: boolean) {
  const cache = useQueryClient().getMutationCache()
  const [sent, setSent] = useState(NOTHING_SENT)
  useEffect(() => {
    if (!open) return
    const seen = new Set<ReturnType<typeof waitingIn>[number]>()
    const read = () => {
      waitingIn(cache).forEach((m) => seen.add(m))
      const gone = [...seen].filter((m) => !isWaiting(m))
      setSent({ any: gone.length > 0, refused: gone.flatMap((m) => (m.state.status === 'error' ? [m.state.error as Error] : [])) })
    }
    read()
    const stop = cache.subscribe(read)
    return () => {
      stop()
      setSent(NOTHING_SENT)
    }
  }, [open, cache])
  return sent
}

/** Changes made while a sign-out was out, which were not confirmed. `disabled`: the person disabled their own account. */
export type LateSaves = { count: number; disabled?: boolean }

// Held in memory only, for the sign-in page to say once: never in the address or the history, which a reload, Back or
// the next person to sign in would read again.
let lateSaves: LateSaves | null = null
export const keepLateSaves = (v: LateSaves) => void (lateSaves = v.count > 0 ? v : null)
export const readLateSaves = () => lateSaves
export const forgetLateSaves = () => void (lateSaves = null)

/**
 * Sends a request that signs the person out. The changes waiting when it is sent were asked about before; one that starts
 * to wait while the request is out was not. The returned count, read just before the page is cleared, is how many of
 * those the server did not confirm, to be said on the sign-in page.
 */
export function useSignOutRequest() {
  const cache = useQueryClient().getMutationCache()
  return useCallback(
    async (send: () => Promise<unknown>) => {
      const asked = new Set(waitingIn(cache))
      const late = new Set<ReturnType<typeof waitingIn>[number]>()
      const stop = cache.subscribe(() => waitingIn(cache).forEach((m) => asked.has(m) || late.add(m)))
      try {
        await send()
      } catch (e) {
        stop()
        throw e
      }
      return () => {
        stop()
        return [...late].filter((m) => m.state.status !== 'success').length
      }
    },
    [cache],
  )
}
