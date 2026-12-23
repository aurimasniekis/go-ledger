import { useCallback, useSyncExternalStore } from 'react'
import { useQueryClient, type Mutation, type MutationCache } from '@tanstack/react-query'

// Signing out clears the page, and with it every change still waiting to be sent (ADR-0116).

/**
 * A change made while the browser reported no network. A mutation that only reads (a dry run, confirming who you are)
 * says so with meta.readOnly and is not counted.
 */
const isWaiting = (m: Mutation<unknown, Error, unknown, unknown>) => m.state.status === 'pending' && m.state.isPaused && !m.meta?.readOnly
const waitingIn = (cache: MutationCache) => cache.getAll().filter(isWaiting)

export function useWaitingSaves() {
  const cache = useQueryClient().getMutationCache()
  const subscribe = useCallback((fn: () => void) => cache.subscribe(fn), [cache])
  return useSyncExternalStore(subscribe, () => waitingIn(cache).length)
}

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
