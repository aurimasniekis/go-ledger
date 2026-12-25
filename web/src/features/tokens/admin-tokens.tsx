import { useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { api, holds, useMe } from '@/lib/auth'
import { usePagedList } from '@/lib/paged'
import type { ApiToken, User } from '@/lib/types'
import { Breadcrumb } from '@/components/breadcrumb'
import { Card } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { useLoadAll } from '@/features/organisation/api'
import { NoReadBand, ReadOnlyBand } from '@/components/band'
import { TokenTable } from '@/features/tokens/token-table'

/** Every user's API tokens (tokens:read); revoking needs tokens:write. */
export function AdminTokensPage() {
  const qc = useQueryClient()
  const me = useMe()
  const mayRevoke = holds(me.data?.grants, 'tokens:write')
  const mayListUsers = holds(me.data?.grants, 'users:read')
  const [owner, setOwner] = useState('')
  const users = usePagedList<User>(['users'], api('/users'), { limit: '200' }, { enabled: mayListUsers })
  useLoadAll(users)
  const noRead = !!me.data && !holds(me.data.grants, 'tokens:read')
  const list = usePagedList<ApiToken>(['all-tokens'], api('/tokens'), { owner_id: owner || undefined }, { enabled: me.data ? !noRead : me.isError })
  const [revoking, setRevoking] = useState<ApiToken | null>(null)
  const revoked = useRef(false)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const names = new Map((users.data ?? []).map((u) => [u.id, u.username]))

  return (
    <section aria-labelledby="all-tokens-title">
      <Breadcrumb>
        <Link to="/admin/settings">Settings</Link>
      </Breadcrumb>
      <PageHeader title="All API tokens" titleId="all-tokens-title" titleRef={titleRef} description="Every user’s tokens, including expired and revoked ones. Only a hint is ever shown, never the token." />
      {noRead && <NoReadBand grant="tokens:read" what="the tokens" />}
      {me.data && !noRead && !mayRevoke && <ReadOnlyBand grant="tokens:write" what="the tokens" />}
      {!noRead && (
        <Card>
          {mayListUsers && (
            <div className="px-[min(1rem,5vw)] py-3 sm:px-5">
              <label className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small font-medium">
                Owner
                <Select name="owner" className="w-auto max-w-full min-w-[min(10rem,100%)]" value={owner} onChange={(e) => setOwner(e.target.value)}>
                  <option value="">Everyone</option>
                  {(users.data ?? []).map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.username}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
          )}
          {/* The table runs to the card's edge; what is said while it loads or fails does not. */}
          <div className={list.data && !list.isError ? undefined : 'px-[min(1rem,5vw)] py-4 sm:px-5'}>
            <QueryState bare query={list} label="tokens" stamp="none">
              {(tokens) => (
                <div>
                  <TokenTable
                    tokens={tokens}
                    caption="All API tokens"
                    empty={owner ? 'This user has no API tokens.' : undefined}
                    ownerLabel={(id) => names.get(id) ?? id}
                    onRevoke={mayRevoke ? setRevoking : undefined}
                  />
                  {list.hasNextPage && (
                    <div className="border-t border-border px-[min(1rem,5vw)] py-3 sm:px-5">
                      <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                        {list.isFetchingNextPage ? 'Loading…' : 'Load more tokens'}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </QueryState>
          </div>
        </Card>
      )}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={`Revoke “${revoking?.name ?? ''}”?`}
        description={`Anything using this token stops working at once, whoever owns it${revoking ? ` (${names.get(revoking.owner_id) ?? revoking.owner_id})` : ''}. This cannot be undone.`}
        confirmLabel="Revoke token"
        check="It is not known whether this token was revoked: check the list before you try again."
        reread={() => qc.invalidateQueries({ queryKey: ['all-tokens'] })}
        onCloseAutoFocus={(e) => {
          // A revoked token has no Revoke button to go back to.
          if (!revoked.current) return
          revoked.current = false
          e.preventDefault()
          titleRef.current?.focus()
        }}
        onConfirm={async () => {
          await apiFetch(api(`/tokens/${revoking!.id}`), { method: 'DELETE' })
          revoked.current = true
          void qc.invalidateQueries({ queryKey: ['my-tokens'] })
          await qc.invalidateQueries({ queryKey: ['all-tokens'] })
        }}
      />
    </section>
  )
}
