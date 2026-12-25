import type { ReactNode } from 'react'
import { NoReadBand } from '@/components/band'
import { PageHeader } from '@/components/page-header'
import { Skeleton } from '@/components/skeleton'
import { holds, useMe } from '@/lib/auth'

/**
 * A page of bank data. Without connections:read it says so in place of the page and asks for none of it: the server
 * refuses, so there is nothing to try again. The grants decide what is asked for, so nothing is until they are known.
 * When they cannot be read, the page asks as before and each part says what failed.
 */
export function BankReadGate({ title, description, hidden, children }: { title: string; description?: string; hidden: string; children: ReactNode }) {
  const me = useMe()
  if (!me.isPending && (!me.data || holds(me.data.grants, 'connections:read'))) return <>{children}</>
  return (
    <div>
      <PageHeader title={title} description={description} />
      {me.data ? (
        <NoReadBand grant="connections:read" what="bank connections">
          {hidden}
        </NoReadBand>
      ) : (
        <div role="status">
          <span className="sr-only">Loading {title.toLowerCase()}…</span>
          <Skeleton className="h-48 w-full rounded-card" />
        </div>
      )}
    </div>
  )
}
