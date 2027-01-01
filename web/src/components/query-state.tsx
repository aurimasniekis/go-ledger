import { useEffect, useState, type ReactNode } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { useAnnounce } from '@/components/announcer'
import { useSaysMeUnread } from '@/components/me-unread'
import { DisconnectedState, FailedState, LoadingState, StaleNotice } from '@/components/state-panels'
import { useSessionEnd } from '@/lib/session-end'
import { formatInstantUtc } from '@/lib/format'
import { isNetworkError } from '@/lib/connection'

/** What a paged list adds to a query. */
type NextPage = { isFetchingNextPage?: boolean; isFetchNextPageError?: boolean }

/** A further page that failed leaves what is shown as current as it was: the end of the list says so (MoreRows). */
const stale = (query: { isError: boolean } & NextPage) => query.isError && !query.isFetchNextPageError

/**
 * Makes every state of a query visible: loading, failed with nothing to show (or disconnected), failed
 * but showing earlier data (stale), refreshing, and loaded with the time of the last successful fetch.
 * Built on the shared state panels.
 */
export function QueryState<T>({
  query,
  label,
  children,
  stamp = 'line',
  head,
  bare = false,
  onRetry,
  held,
}: {
  query: Pick<UseQueryResult<T>, 'data' | 'error' | 'isError' | 'isPending' | 'isFetching' | 'dataUpdatedAt' | 'refetch'> & NextPage
  label: string
  children: (data: T) => ReactNode
  /** 'none': the caller shows the "Updated …" stamp itself (UpdatedStamp, in a header row or a description line). A failed refresh still shows its StaleNotice here. */
  stamp?: 'line' | 'none'
  /** The page's heading, shown while there is nothing to show: for a page whose heading is inside `children`. */
  head?: ReactNode
  /** Inside a card: the failed panel without a box of its own. */
  bare?: boolean
  /** What "Try again" does while nothing has loaded, when it is more than this query's own refetch. */
  onRetry?: () => void
  /** For a panel that stands over content already shown, not in its place: what cannot be done until the query answers. Said instead of "Nothing is shown…". */
  held?: string
}) {
  const { over, refusal } = useSessionEnd()
  const retry = onRetry ?? (() => void query.refetch())
  if (query.data === undefined) {
    return (
      <>
        {head}
        {query.isPending ? (
          <LoadingState label={label} />
        ) : isNetworkError(query.error) ? (
          <DisconnectedState onRetry={retry} brief={<>Could not load {label}. {held}</>}>Could not load {label}: there is no connection to the server. {held ?? 'Nothing is shown because nothing has loaded yet.'}</DisconnectedState>
        ) : (
          // On a page kept after its session ended the notice says why nothing loads: the server's words for it would
          // read as a second, different problem.
          !(over && refusal && query.error?.message.includes(refusal)) && (
            <FailedState bare={bare} title={`Could not load ${label}`} error={query.error} onRetry={retry}>{held}</FailedState>
          )
        )}
      </>
    )
  }
  return (
    <div className="space-y-3">
      {stale(query) ? (
        <StaleNotice label={label} updatedAt={query.dataUpdatedAt} offline={isNetworkError(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        stamp === 'line' && (
          <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <UpdatedText query={query} label={label} />
          </p>
        )
      )}
      {children(query.data)}
    </div>
  )
}

/**
 * In the place of whatever cannot be drawn until a query has answered, most often /me and its grants: loading, then why it
 * could not be read, with "Try again". Render it while `!query.data`, never on `isPending`: a failed query that is asked
 * again is pending again, so a page that swaps what it draws on that mounts new askers, for ever.
 * Every use waits for /me (or for something that waits for /me), so the shell's own line about /me stands back for it.
 */
export function Unread(props: Omit<Parameters<typeof QueryState>[0], 'children' | 'stamp' | 'head'>) {
  useSaysMeUnread(props.query.data === undefined)
  return <QueryState {...props}>{() => null}</QueryState>
}

/**
 * Whether to show Unread over content that is already there: at once after a failure, and after a second when the first
 * answer is slow, so that a usual load does not move the page. The slow case is spoken too: the panel's own live region
 * arrives together with its text, which is often not announced.
 */
export function useUnread(query: Pick<UseQueryResult<unknown>, 'data' | 'isFetched'>, label: string): boolean {
  const announce = useAnnounce()
  const waiting = query.data === undefined && !query.isFetched
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => {
      setSlow(true)
      announce(`Loading ${label}…`)
    }, 1000)
    return () => clearTimeout(timer)
  }, [waiting, label, announce])
  return query.data === undefined && (query.isFetched || slow)
}

type Stamped = Pick<UseQueryResult<unknown>, 'data' | 'isError' | 'isFetching' | 'dataUpdatedAt'> & NextPage

function UpdatedText({ query, label, lower = false }: { query: Stamped; label: string; lower?: boolean }) {
  // A further page is not a refresh: the end of the list says that itself, and this line is read out when it changes.
  if (query.isFetching && !query.isFetchingNextPage) return <span>Refreshing {label}…</span>
  return (
    <span>
      {lower ? 'updated' : 'Updated'} <time dateTime={new Date(query.dataUpdatedAt).toISOString()}>{formatInstantUtc(query.dataUpdatedAt)}</time>
    </span>
  )
}

/**
 * The "Updated …" (or "Refreshing …") stamp of a QueryState given stamp="none", for the caller to place: at the end of a
 * card's header row, or inside a record's description line (inline, lower case after a separator). Nothing while
 * loading or after a failed refresh: QueryState shows those states itself.
 */
export function UpdatedStamp({ query, label, inline = false, className }: { query: Stamped; label: string; inline?: boolean; className?: string }) {
  if (query.data === undefined || stale(query)) return null
  return (
    <span role="status" className={inline ? className : ['text-xs text-muted-foreground', className].filter(Boolean).join(' ')}>
      {inline && <span aria-hidden> · </span>}
      <UpdatedText query={query} label={label} lower={inline} />
    </span>
  )
}
