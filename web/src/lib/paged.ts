import { useInfiniteQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import type { Page } from '@/lib/types'

/** A row that moved down between two reads is on both pages: it is listed where it was first. */
function once<T>(rows: T[]): T[] {
  const seen = new Set<unknown>()
  return rows.filter((r) => {
    const id = (r as { id?: unknown } | null)?.id
    if (id === undefined) return true
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

/** A cursor-paged list (ADR-0011): pages are fetched on request and flattened into one array. */
export function usePagedList<T>(key: readonly unknown[], path: string, params: Record<string, string | string[] | undefined> = {}, opts: { enabled?: boolean; refetchInterval?: number | false | ((pages: Page<T>[]) => number | false) } = {}) {
  return useInfiniteQuery({
    queryKey: [...key, params],
    enabled: opts.enabled,
    refetchInterval: (q: { state: { data?: { pages: Page<T>[] } } }) => {
      const ri = opts.refetchInterval
      return typeof ri === 'function' ? ri(q.state.data?.pages ?? []) : (ri ?? false)
    },
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams()
      for (const [k, v] of Object.entries(params)) {
        if (Array.isArray(v)) for (const x of v) q.append(k, x)
        else if (v) q.set(k, v)
      }
      if (pageParam) q.set('cursor', pageParam)
      const qs = q.toString()
      return apiFetch<Page<T>>(qs ? `${path}?${qs}` : path)
    },
    // The server gives a cursor only when there are more rows: an empty page ends the list, whatever it says.
    getNextPageParam: (last) => (last.items.length ? (last.next_cursor ?? undefined) : undefined),
    select: (d) => once(d.pages.flatMap((p) => p.items)),
  })
}
