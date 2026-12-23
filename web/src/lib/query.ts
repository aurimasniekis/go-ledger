import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'
import { ApiError } from '@/lib/api'
import { attentionKey } from '@/lib/attention'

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

export function makeQueryClient() {
  const react = sessionChanged(() => client)
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: (err, q) => react(err, q.queryKey) }),
    mutationCache: new MutationCache({
      onError: (err, _v, _c, m) => react(err, m.options.mutationKey),
      // The shell's attention counts (Review badge, AreaNav) are cached for 5 min; any successful write may change them
      // (a confirmed match, a dismissed alert, a recorded payment, a refreshed bank), so it marks them stale.
      onSuccess: () => void client.invalidateQueries({ queryKey: attentionKey }),
    }),
    defaultOptions: {
      queries: {
        // Read also when the browser reports no network: Ledger often runs on the same machine (ADR-0115). A request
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
  return client
}
