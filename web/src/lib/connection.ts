import { createContext, useSyncExternalStore } from 'react'
import { NetworkError } from '@/lib/api'

const subscribe = (cb: () => void) => {
  window.addEventListener('online', cb)
  window.addEventListener('offline', cb)
  return () => {
    window.removeEventListener('online', cb)
    window.removeEventListener('offline', cb)
  }
}

/** False when the browser reports no network. A hint only: a reachable network does not prove the server answers. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, () => navigator.onLine, () => true)
}

/** True where the shell already says that something of the page could not be loaded offline: a part then only names what is missing. */
export const OfflineSaid = createContext(false)

/** apiFetch wraps a fetch that never reached the server in a NetworkError; a bare TypeError is a programming error and is not "disconnected". */
export function isNetworkError(e: unknown): boolean {
  return e instanceof NetworkError
}
