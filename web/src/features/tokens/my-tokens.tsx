import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { apiFetch } from '@/lib/api'
import { api } from '@/lib/auth'
import { usePagedList } from '@/lib/paged'
import type { ApiToken, CreatedApiToken } from '@/lib/types'
import { Card } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { ShowOnceDialog } from '@/components/show-once-dialog'
import { Button } from '@/components/ui/button'
import { CreateTokenSheet } from '@/features/tokens/create-token-sheet'
import { TokenTable } from '@/features/tokens/token-table'

export function MyTokensPage() {
  const qc = useQueryClient()
  const list = usePagedList<ApiToken>(['my-tokens'], api('/auth/tokens'))
  const [creating, setCreating] = useState(false)
  // The secret lives only here, only while its dialog is open; Done drops it for good.
  const [created, setCreated] = useState<CreatedApiToken | null>(null)
  const [revoking, setRevoking] = useState<ApiToken | null>(null)
  const revoked = useRef(false)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['all-tokens'] })
    return qc.invalidateQueries({ queryKey: ['my-tokens'] })
  }

  return (
    <section aria-labelledby="my-tokens-title">
      <PageHeader
        title="Your API tokens"
        titleId="my-tokens-title"
        titleRef={titleRef}
        description="A token lets a script or tool use the API as you, within what you allow. It skips two-factor and password checks."
        actions={
          <Button id="create-token-button" data-command="token" onClick={() => setCreating(true)}>
            <Plus aria-hidden className="size-4 shrink-0" />
            Create token
          </Button>
        }
      />
      <QueryState query={list} label="your tokens" stamp="none">
        {(tokens) => (
          <Card>
            <TokenTable tokens={tokens} caption="Your API tokens" onRevoke={setRevoking} />
            {list.hasNextPage && (
              <div className="border-t border-border px-[min(1rem,5vw)] py-3 sm:px-5">
                <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                  {list.isFetchingNextPage ? 'Loading…' : 'Load more tokens'}
                </Button>
              </div>
            )}
          </Card>
        )}
      </QueryState>

      {creating && (
        <CreateTokenSheet
          onClose={() => setCreating(false)}
          onCreated={(c) => {
            setCreating(false)
            setCreated(c)
            void refresh()
          }}
        />
      )}
      {created && (
        <ShowOnceDialog
          kind="token"
          title={`Token “${created.token.name}” created`}
          description="Copy the token now and keep it somewhere safe."
          lines={[created.secret]}
          listLabel="API token"
          returnFocusId="create-token-button"
          warning={created.warning}
          filename={`ledger-token-${created.token.id}.txt`}
          onDone={() => setCreated(null)}
        />
      )}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={`Revoke “${revoking?.name ?? ''}”?`}
        description="Anything using this token stops working at once. This cannot be undone; create a new token if you need one again."
        confirmLabel="Revoke token"
        check="It is not known whether this token was revoked: check the list before you try again."
        reread={refresh}
        onCloseAutoFocus={(e) => {
          // A revoked token has no Revoke button to go back to.
          if (!revoked.current) return
          revoked.current = false
          e.preventDefault()
          titleRef.current?.focus()
        }}
        onConfirm={async () => {
          await apiFetch(api(`/auth/tokens/${revoking!.id}`), { method: 'DELETE' })
          revoked.current = true
          await refresh()
        }}
      />
    </section>
  )
}
