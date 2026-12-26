import { MutationCache, QueryCache, QueryClient, type Mutation } from '@tanstack/react-query'
import { ApiError } from '@/lib/api'
import { attentionKey } from '@/lib/attention'
import { mayBeSaved, nameOf } from '@/lib/saves'
import { answerStillOut, noteNotSaved, noteStillOut, sessionEnd } from '@/lib/session-end'

// A response that says the session is confined to enrolment means the cached session is out of date: refetch it so the
// gate in RequireSession reacts. (A session that is gone is noticed by apiFetch, for every request.)
function sessionChanged(client: () => QueryClient) {
  return (err: unknown, key: readonly unknown[] | undefined) => {
    if (!(err instanceof ApiError) || key?.[0] === 'session') return
    if (err.code === 'two_factor_enrollment_required') {
      void client().invalidateQueries({ queryKey: ['session'] })
    }
  }
}

// The saves that had to wait for the network. One that is refused for an ended session when it is sent at last was
// waiting all along, so the notice names it (lib/session-end). And those whose answer has come.
const waited = new WeakSet<object>()
const answered = new WeakSet<object>()

/** A save that had waited, has been sent and has no answer yet. */
export const waitedAndOut = (m: Mutation<unknown, Error, unknown, unknown>) =>
  m.state.status === 'pending' && !m.state.isPaused && !m.meta?.readOnly && waited.has(m) && !answered.has(m)

export function makeQueryClient() {
  const react = sessionChanged(() => client)
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: (err, q) => react(err, q.queryKey) }),
    mutationCache: new MutationCache({
      onError: (err, _v, _c, m) => {
        answered.add(m)
        // Also when a read the save makes first is what was refused, and the save says that in other words.
        const ended = sessionEnd().refusal !== undefined || (err instanceof ApiError && err.status === 401 && err.code === 'unauthenticated')
        // Only what the error proves: after a lost answer it may be stored.
        const counted = answerStillOut(m, mayBeSaved(err) ? 'lost' : 'refused')
        // A lost answer that comes before the page takes in the end of the session is named as not known.
        if (!counted && ended && waited.has(m) && !m.meta?.readOnly) {
          if (mayBeSaved(err)) noteStillOut(m, nameOf(m))
          else noteNotSaved(nameOf(m))
        }
        react(err, m.options.mutationKey)
      },
      // The shell's attention counts (Review badge, AreaNav) are cached for 5 min; any successful write may change them
      // (a confirmed match, a dismissed alert, a recorded payment, a refreshed bank), so it marks them stale.
      onSuccess: (_d, _v, _c, m) => {
        answered.add(m)
        answerStillOut(m, 'saved')
        void client.invalidateQueries({ queryKey: attentionKey })
      },
    }),
    defaultOptions: {
      queries: {
        // Read also when the browser reports no network: Ledger often runs on the same machine (ADR-0116). A request
        // that really fails is shown as failed. Mutations keep the default: a save made offline waits for the network.
        networkMode: 'always',
        // Off by default with 'always'; a page that failed while offline loads by itself when the network returns.
        refetchOnReconnect: true,
        // A 4xx will not change on retry; transient failures get two more tries.
        retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
        refetchOnWindowFocus: true,
      },
    },
  })
  client.getMutationCache().subscribe((e) => {
    if (e.type === 'updated' && e.mutation.state.isPaused) waited.add(e.mutation)
  })
  return client
}
