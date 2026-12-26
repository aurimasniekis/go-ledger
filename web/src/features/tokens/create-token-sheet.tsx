import { useId, useRef, useState } from 'react'
import { Unread } from '@/components/query-state'
import { useQuery } from '@tanstack/react-query'
import { apiFetch, splitErrors } from '@/lib/api'
import { api, holds, useMe } from '@/lib/auth'
import { mayBeSaved, maybeSavedText, useSave } from '@/lib/saves'
import { useSheetForm } from '@/lib/sheet-form'
import type { CreatedApiToken, GrantVocabulary } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { Notice } from '@/components/notice'
import { Sheet, SheetContent } from '@/components/sheet'
import { STICKY } from '@/components/toast'
import { areasOf } from '@/features/admin/areas'

export const ROOT_WARNING =
  'A root token holds every grant your role holds, now and in later versions of Ledger, and never expires unless you set an expiry. Anyone with it can act as you through the API. Store it like a password.'

interface TokenDraft {
  name: string
  grants: string[]
  expires: string
  root: boolean
}
const EMPTY: TokenDraft = { name: '', grants: [], expires: '', root: false }
const BOX = 'size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

/**
 * Creates a token. The form offers only what the signed-in user's role holds (the server refuses the rest: no
 * escalation). Nothing is shown as created until the server answers; the secret is handed to onCreated and never kept here.
 */
export function CreateTokenSheet({ onClose, onCreated }: { onClose: () => void; onCreated: (c: CreatedApiToken) => void }) {
  const me = useMe()
  const vocab = useQuery({ queryKey: ['grants'], queryFn: () => apiFetch<GrantVocabulary>(api('/grants')) })
  const mine = me.data?.grants
  const areas = vocab.data && mine ? areasOf(vocab.data) : []
  const all = areas.flatMap((a) => a.actions.map((x) => a.name + ':' + x))
  const offered = areas.map((a) => ({ ...a, actions: a.actions.filter((x) => holds(mine, a.name + ':' + x)) })).filter((a) => a.actions.length > 0)
  const mayRoot = all.length > 0 && all.every((g) => holds(mine, g))
  const ready = !!vocab.data && !!mine

  const [local, setLocal] = useState<Record<string, string>>({})
  // The answer holds the secret: it goes through here to onCreated, so the save's own result never has it.
  const made = useRef<CreatedApiToken | null>(null)
  const save = useSave({
    what: 'The token',
    networkMode: 'always',
    mutationFn: async (json: Record<string, unknown>) => {
      made.current = await apiFetch<CreatedApiToken>(api('/auth/tokens'), { method: 'POST', json, leaveTold: true })
    },
    onSuccess: () => {
      const created = made.current
      made.current = null
      if (created) onCreated(created)
    },
    asks: {
      sent: 'The token was asked for and may be created. If you close, its secret is not shown. Ledger will tell you the result.',
      unanswered: 'The token may be created, but its secret cannot be shown any more. If it is listed, revoke it.',
    },
    late: () => {
      made.current = null
      return { title: 'The token was created', description: 'You closed the form, so its secret was not shown. Revoke it and create another one if you need it.', duration: STICKY }
    },
  })
  const { error, isPending: pending } = save
  const uid = useId()
  const f = useSheetForm<object, TokenDraft>({
    latest: undefined,
    draftOf: () => EMPTY,
    members: {
      name: { label: 'Name' },
      grants: { label: 'May do', same: (a, b) => a.length === b.length && a.every((x) => b.includes(x)) },
      expires: { label: 'Expires' },
      root: { label: 'Root token' },
    },
    error,
    pending,
    save: save.tracked,
    onClose,
  })
  const d = f.v
  const root = d.root && mayRoot
  // The person's role can change while the form is open: what it no longer holds is not sent, and the form says so.
  const grants = d.grants.filter((g) => holds(mine, g))
  const lost = ready ? d.grants.filter((g) => !holds(mine, g)) : []
  const { fields, form } = splitErrors(error, ['name', 'grants', 'root', 'expires_at'])
  const err: Record<string, string> = { ...fields, ...local }
  const set = (e: Partial<TokenDraft>) => {
    setLocal({})
    f.set(e)
  }

  function submit() {
    if (pending || !ready) return
    const l: Record<string, string> = {}
    if (!d.name.trim()) l.name = 'Give the token a name.'
    if (!root && grants.length === 0) l.grants = mayRoot ? 'Choose at least one, or make it a root token.' : 'Choose at least one.'
    if (d.expires && new Date(d.expires).getTime() <= Date.now()) l.expires_at = 'The expiry must be in the future.'
    setLocal(l)
    if (Object.keys(l).length) return f.refused()
    save.mutate({
      name: d.name.trim(),
      ...(root ? { root: true } : { grants: [...grants].sort() }),
      ...(d.expires ? { expires_at: new Date(d.expires).toISOString() } : {}),
    })
  }

  return (
    <Sheet open onOpenChange={f.onOpenChange}>
      {f.closeQuestion}
      <SheetContent
        title="Create a token"
        description="The token is shown once, when it is created."
        form={{
          ...f.form,
          onSubmit: (e) => {
            e.preventDefault()
            submit()
          },
        }}
        footer={
          <>
            <Button type="button" variant="outline" onClick={f.cancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !ready}>
              {pending ? 'Creating…' : 'Create token'}
            </Button>
          </>
        }
      >
        {!ready ? (
          // Whichever of the two is missing is shown; one press asks for both again, as a lost connection takes both.
          <Unread
            query={me.data ? vocab : me}
            label="what your role allows"
            bare
            onRetry={() => {
              if (!me.data) void me.refetch()
              if (!vocab.data) void vocab.refetch()
            }}
          />
        ) : (
          <div className="space-y-4">
            <FormError message={form && mayBeSaved(error) ? maybeSavedText(form) : form} />
            <Field label="Name" name="name" hint="So you can recognise it later, such as the tool that uses it." error={err.name}>
              {(p) => <Input {...p} maxLength={100} data-autofocus="" autoFocus autoComplete="off" value={d.name} onChange={(e) => set({ name: e.target.value })} />}
            </Field>

            <fieldset disabled={root} data-invalid={err.grants ? '' : undefined} aria-describedby={`${uid}-hint${err.grants ? ` ${uid}-error` : ''}`} className="min-w-0">
              <legend className="text-sm font-medium">May do</legend>
              <p id={uid + '-hint'} className="text-xs text-muted-foreground">
                {root ? 'A root token holds all of it.' : 'Only what your own role holds. Change also allows reading.'}
              </p>
              {/* Above the list: the list is longer than a phone, and focus goes to its first box. */}
              {err.grants && (
                <p id={uid + '-error'} data-group-error className="mt-1 text-xs font-medium text-status-error [overflow-wrap:anywhere]">
                  {err.grants}
                </p>
              )}
              <ul className={cn('@container mt-2 divide-y divide-border rounded-xl border border-border', root && 'opacity-60')}>
                {offered.map((a) => (
                  <li key={a.name} className="flex flex-wrap items-center gap-x-4 px-3 py-1">
                    <span className={cn('min-w-[min(8rem,100%)] flex-1 text-small font-medium', !a.known && 'font-mono [overflow-wrap:anywhere]')}>{a.title}</span>
                    {a.actions.map((x) => {
                      const g = a.name + ':' + x
                      return (
                        <label key={x} className={cn('flex min-h-9 items-center gap-2 text-small max-lg:min-h-11 @min-[19rem]:w-[4.75rem]', !a.actions.includes('write') && '@min-[19rem]:mr-[5.75rem]')}>
                          <input
                            type="checkbox"
                            className={BOX}
                            checked={d.grants.includes(g)}
                            aria-label={(x === 'read' ? 'Read ' : 'Change ') + a.title}
                            onChange={(e) => set({ grants: e.target.checked ? [...d.grants, g] : d.grants.filter((y) => y !== g) })}
                          />
                          {x === 'read' ? 'Read' : 'Change'}
                        </label>
                      )
                    })}
                  </li>
                ))}
              </ul>
              {lost.length > 0 && (
                <p role="status" className="mt-1 text-xs font-medium [overflow-wrap:anywhere]">
                  Your role no longer holds {lost.join(', ')}, so the token will not have it.
                </p>
              )}
            </fieldset>

            <Field label="Expires (optional)" name="expires_at" hint="Your local time. Leave empty for a token that never expires." error={err.expires_at}>
              {(p) => <Input {...p} type="datetime-local" value={d.expires} onChange={(e) => set({ expires: e.target.value })} />}
            </Field>

            {mayRoot && (
              <div className="space-y-2">
                <label className="flex min-h-9 items-center gap-2 text-sm font-medium max-lg:min-h-11">
                  <input
                    type="checkbox"
                    className={BOX}
                    checked={d.root}
                    onChange={(e) => set({ root: e.target.checked })}
                    aria-describedby={[`${uid}-root`, err.root ? `${uid}-root-error` : ''].filter(Boolean).join(' ')}
                    aria-invalid={err.root ? true : undefined}
                  />
                  Root token
                </label>
                <Notice id={uid + '-root'} role={root ? 'alert' : 'note'} className="rounded-xl border text-xs">
                  {ROOT_WARNING}
                </Notice>
                {err.root && (
                  <p id={uid + '-root-error'} className="text-xs font-medium text-status-error">
                    {err.root}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
