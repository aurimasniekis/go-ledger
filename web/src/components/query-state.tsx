import type { ReactNode } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { FormError } from '@/components/form-error'
import { DisconnectedState, LoadingState, StaleNotice } from '@/components/state-panels'
import { formatInstantUtc } from '@/lib/format'
import { isNetworkError } from '@/lib/connection'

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
}: {
  query: Pick<UseQueryResult<T>, 'data' | 'error' | 'isError' | 'isPending' | 'isFetching' | 'dataUpdatedAt' | 'refetch'>
  label: string
  children: (data: T) => ReactNode
  /** 'none': the caller shows the "Updated …" stamp itself (UpdatedStamp, in a header row or a description line). A failed refresh still shows its StaleNotice here. */
  stamp?: 'line' | 'none'
  /** The page's heading, shown while there is nothing to show: for a page whose heading is inside `children`. */
  head?: ReactNode
}) {
  if (query.data === undefined) {
    return (
      <>
        {head}
        {query.isPending ? (
          <LoadingState label={label} />
        ) : isNetworkError(query.error) ? (
          <DisconnectedState onRetry={() => void query.refetch()}>Could not load {label}: there is no connection to the server. Nothing is shown because nothing has loaded yet.</DisconnectedState>
        ) : (
          <div data-state-panel className="clear-both space-y-2">
            <FormError message={`Could not load ${label}: ${query.error?.message ?? 'unknown error'}`} />
            <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </div>
        )}
      </>
    )
  }
  return (
    <div className="space-y-3">
      {query.isError ? (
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

type Stamped = Pick<UseQueryResult<unknown>, 'data' | 'isError' | 'isFetching' | 'dataUpdatedAt'>

function UpdatedText({ query, label, lower = false }: { query: Stamped; label: string; lower?: boolean }) {
  if (query.isFetching) return <span>Refreshing {label}…</span>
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
  if (query.data === undefined || query.isError) return null
  return (
    <span role="status" className={inline ? className : ['text-xs text-muted-foreground', className].filter(Boolean).join(' ')}>
      {inline && <span aria-hidden> · </span>}
      <UpdatedText query={query} label={label} lower={inline} />
    </span>
  )
}
