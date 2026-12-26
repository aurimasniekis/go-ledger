import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError, apiFetch, splitErrors } from '@/lib/api'
import { api } from '@/lib/auth'
import { sentence } from '@/lib/format'
import { isVersionConflict } from '@/lib/optimistic-save'
import { useSave, type Sent } from '@/lib/saves'
import { useSheetForm, type FormMembers } from '@/lib/sheet-form'
import type { ListedUser, Role, User } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { Notice } from '@/components/notice'
import { Sheet, SheetContent } from '@/components/sheet'
import { Facts } from '@/components/facts'
import { roleName } from './areas'
import { CONFIRM, LastSignIn, SingleSignOn, TwoFactor } from './user-facts'

const ROLES: Role[] = ['administrator', 'read-only']

interface UserDraft {
  username: string
  display_name: string
  role: Role
}
/** What one press sends, all read at the press: a save that waits for the network takes nothing changed after it. */
interface Press {
  u: ListedUser | undefined
  patch: Record<string, unknown>
  /** For a new user. */
  body: Record<string, unknown>
}
const draftOf = (u?: ListedUser): UserDraft => ({ username: u?.username ?? '', display_name: u?.display_name ?? '', role: u?.role ?? 'read-only' })
const MEMBERS: FormMembers<ListedUser, UserDraft> = {
  username: { label: 'Username' },
  display_name: { label: 'Display name', show: (n) => n.trim() || 'none' },
  role: { label: 'Role', show: roleName },
}

/** The merge patch of what changed; an emptied display name clears it (null). */
function patchOf(u: ListedUser, d: UserDraft): Record<string, unknown> {
  const p: Record<string, unknown> = {}
  if (d.username.trim() !== u.username) p.username = d.username.trim()
  if (d.display_name.trim() !== (u.display_name ?? '')) p.display_name = d.display_name.trim() || null
  if (d.role !== u.role) p.role = d.role
  return p
}

/** What the server said about a refused change to a user. The one conflict that names no field is about the last administrator. */
export function refusal(e: unknown): string {
  const text = e instanceof Error ? sentence(e.message).replace(/\.$/, '') + '.' : 'Something went wrong.'
  return e instanceof ApiError && e.code === 'conflict' && e.errors.length === 0 ? text + ' Make someone else an administrator first.' : text
}

/** Adds a user, or changes one. The server decides what is allowed; the form says what is likely to be refused and what it means for the person's own account. */
export function UserSheet({
  user: latest,
  own = false,
  only = false,
  focusInstead,
  onClose,
  onDone,
}: {
  /** The user being changed; absent when adding one. */
  user?: ListedUser
  /** It is the signed-in person's own account. */
  own?: boolean
  /** It is the only enabled administrator, as far as the complete list says. */
  only?: boolean
  focusInstead?: () => boolean
  onClose: () => void
  onDone: (u: User) => void | Promise<void>
}) {
  const qc = useQueryClient()
  const [local, setLocal] = useState<string>()
  const mut = useSave<User, Press>({
    what: 'The user',
    sends: ({ u, patch }): Sent | undefined => (u ? { version: u.version, values: patch } : undefined),
    mutationFn: ({ u, patch, body }) =>
      u
        ? apiFetch<User>(api('/users/' + u.id), { method: 'PATCH', headers: { 'If-Match': `"${u.version}"` }, json: patch, leaveTold: true })
        : apiFetch<User>(api('/users'), { method: 'POST', json: body, leaveTold: true }),
    onSuccess: (saved) => onDone(saved),
    onError: (e) => {
      if (isVersionConflict(e)) void qc.invalidateQueries({ queryKey: ['users'] })
    },
  })
  const f = useSheetForm<ListedUser, UserDraft>({ latest, draftOf, members: MEMBERS, error: mut.error, pending: mut.isPending, save: mut.tracked, onClose })
  const u = f.s
  const d = f.v
  // With what a save without an answer would have changed: putting that back is a change to save.
  const patch: Record<string, unknown> = u ? Object.assign({}, ...[...mut.tracked.unanswered.lefts(u.version, u), u].map((x) => patchOf(x, d))) : {}
  const unchanged = u !== undefined && Object.keys(patch).length === 0
  const { fields, form } = splitErrors(mut.error, ['username', 'display_name', 'role'])
  const demotes = u?.role === 'administrator' && d.role !== 'administrator'
  const submit = () => {
    if (mut.isPending || unchanged) return
    if (!d.username.trim()) {
      setLocal('Enter a username.')
      return f.refused()
    }
    mut.mutate({ u, patch, body: { username: d.username.trim(), role: d.role, ...(d.display_name.trim() ? { display_name: d.display_name.trim() } : {}) } })
  }
  return (
    <Sheet open onOpenChange={f.onOpenChange}>
      {f.closeQuestion}
      <SheetContent
        title={u ? 'Edit ' + u.username : 'Add a user'}
        description={(u ? '' : 'The user starts enabled and without a password. Set one afterwards so they can sign in. ') + CONFIRM}
        focusInstead={focusInstead}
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
            <Button type="submit" disabled={mut.isPending || unchanged}>
              {mut.isPending ? 'Saving…' : u ? 'Save changes' : 'Add user'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormError message={f.conflict ?? (form && refusal(mut.error))} />
          {f.changedElsewhere}
          <Field label="Username" name="username" hint="Lower-case letters, digits, dots, dashes and underscores." error={local ?? fields.username}>
            {(p) => (
              <Input
                {...p}
                data-autofocus=""
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                maxLength={64}
                readOnly={mut.isPending}
                value={d.username}
                onChange={(e) => {
                  setLocal(undefined)
                  f.set({ username: e.target.value })
                }}
              />
            )}
          </Field>
          <Field label="Display name (optional)" name="display_name" error={fields.display_name}>
            {(p) => <Input {...p} autoComplete="off" maxLength={100} readOnly={mut.isPending} value={d.display_name} onChange={(e) => f.set({ display_name: e.target.value })} />}
          </Field>
          <Field
            label="Role"
            name="role"
            error={fields.role}
            hint={only ? 'This is the only enabled administrator. Ledger refuses another role until someone else is one.' : 'Read-only can see commitments and how things are organised, and change nothing but its own account.'}
          >
            {(p) => (
              <Select {...p} value={d.role} disabled={mut.isPending} onChange={(e) => f.set({ role: e.target.value as Role })}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {roleName(r)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {own && demotes && !only && (
            <Notice role="alert" className="rounded-xl border text-xs">
              This is your own account. Once saved, you can no longer change users or settings, and only another administrator can give the role back.
            </Notice>
          )}
          {u && (
            <div className="border-t border-border pt-2">
              <Facts
                items={[
                  ['Two-factor', <TwoFactor key="t" on={u.two_factor_enabled} />],
                  ['Single sign-on', <SingleSignOn key="s" on={u.sso_linked} />],
                  ['Last sign-in', <LastSignIn key="l" at={u.last_sign_in_at} />],
                ]}
              />
            </div>
          )}
          {mut.isPending && (
            <p role="status" className="text-small text-muted-foreground">
              Not confirmed yet
            </p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

/** Sets a user's password. It lives in this sheet's state only and is sent once. */
export function PasswordSheet({ user, own, focusInstead, onClose, onDone }: { user: User; own: boolean; focusInstead?: () => boolean; onClose: () => void; onDone: (sessionsEnded: number) => void }) {
  const mut = useSave<{ sessions_ended: number }, string>({
    what: 'The password of ' + user.username,
    gcTime: 0,
    mutationFn: (password) => apiFetch(api(`/users/${user.id}/password`), { method: 'PUT', json: { password }, leaveTold: true }),
    onSuccess: (r) => onDone(r.sessions_ended),
  })
  const f = useSheetForm<User, { password: string }>({
    latest: undefined,
    draftOf: () => ({ password: '' }),
    members: { password: { label: 'New password', written: () => undefined } },
    error: mut.error,
    pending: mut.isPending,
    save: mut.tracked,
    onClose,
  })
  const { fields, form } = splitErrors(mut.error, ['password'])
  return (
    <Sheet open onOpenChange={f.onOpenChange}>
      {f.closeQuestion}
      <SheetContent
        title={'Set a password for ' + user.username}
        description={(own ? 'Your other sessions are signed out. This one stays. ' : 'Every session of this user is signed out. ') + CONFIRM}
        focusInstead={focusInstead}
        form={{
          ...f.form,
          onSubmit: (e) => {
            e.preventDefault()
            if (!mut.isPending && f.v.password !== '') mut.mutate(f.v.password)
          },
        }}
        footer={
          <>
            <Button type="button" variant="outline" onClick={f.cancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={mut.isPending || f.v.password === ''}>
              {mut.isPending ? 'Saving…' : 'Set password'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormError message={form && sentence(form)} />
          <Field label="New password" name="password" error={fields.password && sentence(fields.password)}>
            {(p) => <Input {...p} type="password" autoComplete="new-password" data-autofocus="" readOnly={mut.isPending} value={f.v.password} onChange={(e) => f.set({ password: e.target.value })} />}
          </Field>
        </div>
      </SheetContent>
    </Sheet>
  )
}
