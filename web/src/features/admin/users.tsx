import { useEffect, useRef, useState } from 'react'
import { changedSince, lostAnswer, mayBeSaved, maybeSavedText } from '@/lib/saves'
import { Link, useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CircleOff, Plus } from 'lucide-react'
import { apiFetch, setCsrfToken } from '@/lib/api'
import { api, holds, useMe } from '@/lib/auth'
import { isVersionConflict } from '@/lib/optimistic-save'
import { usePagedList } from '@/lib/paged'
import type { ListedUser, User } from '@/lib/types'
import { cn } from '@/lib/utils'
import { ActionsMenu, backTo, type MenuAction } from '@/components/actions-menu'
import { Breadcrumb } from '@/components/breadcrumb'
import { Card } from '@/components/card'
import { SignOutDialog } from '@/components/sign-out-dialog'
import { releasePerson } from '@/lib/page-person'
import { useSignOutRequest, keepLateSaves } from '@/lib/sign-out'
import { FormError } from '@/components/form-error'
import { InstantText } from '@/components/formatted'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Pairs, RecordHead, Records, Sub } from '@/components/records'
import { Button } from '@/components/ui/button'
import { initials } from '@/features/bank-data/accounts-model'
import { NoReadBand, ReadOnlyBand } from '@/components/band'
import { Outcome, Tag } from '@/features/settings/shared'
import { roleName } from './areas'
import { LastSignIn, SingleSignOn, TwoFactor } from './user-facts'
import { PasswordSheet, refusal, UserSheet } from './user-sheets'

/** What is open over the page. A user is named by id, so the sheet follows a reload of the list. */
type Open = { what: 'add' } | { what: 'edit' | 'password' | 'disable-own'; id: string }

const setDisabled = (u: User, disabled: boolean) =>
  apiFetch<User>(api('/users/' + u.id), { method: 'PATCH', headers: { 'If-Match': `"${u.version}"` }, json: { disabled } })
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

const DISABLE_OWN = 'You are signed out at once, here and everywhere else, and your API tokens stop working. Only another administrator can enable the account again.'

function Person({ u, own }: { u: ListedUser; own: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <span aria-hidden className={cn('grid size-9 shrink-0 place-items-center rounded-full text-xs font-semibold @max-[14rem]:hidden', u.disabled ? 'bg-muted text-muted-foreground' : 'bg-secondary text-secondary-foreground')}>
        {initials(u.display_name ?? u.username)}
      </span>
      <span className="min-w-0">
        <span className="font-medium [overflow-wrap:anywhere]">{u.display_name ?? u.username}</span>
        {own && <span className="text-xs text-muted-foreground"> (you)</span>}
        <Sub className="[overflow-wrap:anywhere]">{u.display_name ? u.username : 'No display name'}</Sub>
      </span>
    </span>
  )
}

/** A disabled user keeps their role; the chip under it says since when. */
const Access = ({ u }: { u: ListedUser }) => (
  <>
    {roleName(u.role)}
    {u.disabled && (
      <span className="mt-1 block">
        <Tag icon={CircleOff}>Disabled{u.disabled_at && <> <InstantText value={u.disabled_at} wrap="whole-date" /></>}</Tag>
      </span>
    )}
  </>
)

/**
 * The users of this Ledger and how each one signs in (ADR-0110). Users are disabled, never deleted. Every write needs
 * users:write and a recent sign-in. The server alone decides that an administrator remains; this page says beforehand why
 * a change to the only one is off, and asks first when it would shut the person out of their own account.
 */
export function UsersPage() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const me = useMe()
  const canWrite = holds(me.data?.grants, 'users:write')
  // Without the grant the list is not asked for. Someone who gives up their own role loses it from the screen too; the
  // refresh after that save still sends one request, which the server refuses.
  const noRead = !!me.data && !holds(me.data.grants, 'users:read')
  const list = usePagedList<ListedUser>(['users'], api('/users'), {}, { enabled: me.data ? !noRead : me.isError })
  const [open, setOpen] = useState<Open | null>(null)
  const [notice, setNotice] = useState<{ text: string; changed?: User } | null>(null)
  const [problem, setProblem] = useState<string>()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const noticeBox = useRef<HTMLDivElement>(null)
  /** The ⋯ button that opened a sheet or a question. */
  const opener = useRef<HTMLElement | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['users'] })
  const isOwn = (u: User) => u.id === me.data?.user_id
  // Known only once every page has been read; a partial list says nothing and leaves it to the server.
  const isOnlyAdmin = (u: User) =>
    !!list.data && !list.hasNextPage && !list.isError && u.role === 'administrator' && !u.disabled && !list.data.some((x) => x.id !== u.id && x.role === 'administrator' && !x.disabled)

  // Disabling is reversible, so it acts at once, says what happened and offers Undo. The notice appears only after the
  // server has accepted the change.
  const toggle = useMutation({
    meta: { what: (u: User) => (u.disabled ? 'The enabling of ' : 'The disabling of ') + u.username },
    mutationFn: (u: User) => setDisabled(u, !u.disabled),
    onMutate: () => {
      setProblem(undefined)
      setNotice(null)
    },
    onSuccess: async (u) => {
      await refresh()
      setNotice({ text: u.disabled ? `${u.username} is disabled; their sessions and tokens stopped working.` : `${u.username} is enabled again.`, changed: u })
    },
    onError: (e, u) => {
      const what = u.disabled ? 'enabled' : 'disabled'
      setProblem(
        mayBeSaved(e)
          ? `Not confirmed that ${u.username} was ${what}. ${maybeSavedText(refusal(e), 'Check the list before you try again.')}`
          : `${u.username} was not ${what}. ${isVersionConflict(e) ? 'That user was changed elsewhere. The list is refreshed; check it and try again.' : refusal(e)}`,
      )
      void refresh()
    },
  })

  // The row can be far down a long list: focus goes to the notice, which holds Undo.
  useEffect(() => {
    if (!notice?.changed) return
    // After the closing ⋯ menu has given focus back to its button, which a quick answer would otherwise lose to.
    const t = setTimeout(() => noticeBox.current?.focus())
    return () => clearTimeout(t)
  }, [notice])

  const signOut = useSignOutRequest()
  const close = () => setOpen(null)
  const back = () => backTo(opener.current)()
  const start = (o: Open) => (trigger: HTMLElement | null) => {
    opener.current = trigger
    setNotice(null)
    setProblem(undefined)
    setOpen(o)
  }
  const done = async (text: string, u?: User) => {
    // Your own name, role and password are also in the shell and on the account pages.
    // They come first: a role just given up decides whether the list may still be read.
    if (u && isOwn(u)) await qc.invalidateQueries({ queryKey: ['me'] })
    await refresh()
    close()
    setNotice({ text })
  }

  const menu = (u: ListedUser) => {
    if (!canWrite) return null
    const actions: MenuAction[] = [
      { key: 'edit', label: 'Edit', onSelect: start({ what: 'edit', id: u.id }) },
      { key: 'password', label: 'Set password', onSelect: start({ what: 'password', id: u.id }) },
      u.disabled
        ? { key: 'enable', label: 'Enable', disabled: toggle.isPending, onSelect: () => toggle.mutate(u) }
        : {
            key: 'disable',
            label: 'Disable',
            disabled: toggle.isPending,
            why: isOnlyAdmin(u) ? 'The only enabled administrator. Make someone else one first.' : undefined,
            onSelect: isOwn(u) ? start({ what: 'disable-own', id: u.id }) : () => toggle.mutate(u),
          },
    ]
    return <ActionsMenu id={'user-menu-' + u.id} name={u.username} actions={actions} />
  }
  const shown = open && 'id' in open ? list.data?.find((u) => u.id === open.id) : undefined
  return (
    <section aria-labelledby="users-title">
      <Breadcrumb>
        <Link to="/admin/settings">Settings</Link>
      </Breadcrumb>
      <PageHeader
        title="Users"
        titleId="users-title"
        titleRef={titleRef}
        description="Who can sign in, and as what. A user is disabled, never deleted, so the history stays whole."
        actions={
          canWrite && (
            <Button data-command="user" onClick={(e) => start({ what: 'add' })(e.currentTarget)}>
              <Plus aria-hidden className="size-4 shrink-0" />
              Add user
            </Button>
          )
        }
      />
      {noRead && <NoReadBand grant="users:read" what="the users" />}
      {me.data && !noRead && !canWrite && <ReadOnlyBand grant="users:write" what="the users" />}
      <Outcome
        box={noticeBox}
        text={notice?.text}
        undo={
          notice?.changed && {
            disabled: toggle.isPending,
            run: () => toggle.mutate(notice.changed!),
          }
        }
        onDismiss={() => {
          setNotice(null)
          titleRef.current?.focus()
        }}
      />
      {problem && (
        <div className="mb-4">
          <FormError message={problem} />
        </div>
      )}
      {!noRead && (
        <QueryState query={list} label="users" stamp="none">
          {(users) => (
            <Card>
              <Records
                top={false}
                caption="Users"
                rows={users}
                keyOf={(u) => u.id}
                columns={[
                  { head: 'User', width: 'w-[27%]', cell: (u) => <Person u={u} own={isOwn(u)} /> },
                  { head: 'Role', width: 'w-[18%]', cell: (u) => <Access u={u} /> },
                  { head: 'Two-factor', width: 'w-[14%]', cell: (u) => <TwoFactor on={u.two_factor_enabled} /> },
                  { head: 'Single sign-on', width: 'w-[15%]', cell: (u) => <SingleSignOn on={u.sso_linked} /> },
                  { head: 'Last sign-in', cell: (u) => <LastSignIn at={u.last_sign_in_at} /> },
                  ...(canWrite ? [{ head: 'Actions', width: 'w-16', actions: true, cell: menu }] : []),
                ]}
                block={(u) => (
                  <>
                    <RecordHead actions={menu(u)}>
                      <Person u={u} own={isOwn(u)} />
                    </RecordHead>
                    <Pairs
                      items={[
                        ['Role', <Access key="r" u={u} />],
                        ['Two-factor', <TwoFactor key="t" on={u.two_factor_enabled} />],
                        ['Single sign-on', <SingleSignOn key="s" on={u.sso_linked} />],
                        ['Last sign-in', <LastSignIn key="l" at={u.last_sign_in_at} />],
                      ]}
                    />
                  </>
                )}
              />
              {list.hasNextPage && (
                <div className="border-t border-border px-[min(1rem,5vw)] py-3 sm:px-5">
                  <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                    {list.isFetchingNextPage ? 'Loading…' : 'Load more users'}
                  </Button>
                </div>
              )}
            </Card>
          )}
        </QueryState>
      )}

      {open?.what === 'add' && <UserSheet focusInstead={back} onClose={close} onDone={(u) => done(`${u.username} was added. Set a password so they can sign in.`)} />}
      {open?.what === 'edit' && shown && (
        <UserSheet user={shown} own={isOwn(shown)} only={isOnlyAdmin(shown)} focusInstead={back} onClose={close} onDone={(u) => done(`${u.username} was saved.`, u)} />
      )}
      {open?.what === 'password' && shown && (
        <PasswordSheet
          user={shown}
          own={isOwn(shown)}
          focusInstead={back}
          onClose={close}
          onDone={(n) => done(`Password set for ${shown.username}; ${n === 0 ? 'no session was open' : plural(n, 'session') + ' ended'}.`, shown)}
        />
      )}
      <SignOutDialog
        open={open?.what === 'disable-own'}
        onOpenChange={(o) => !o && close()}
        title="Disable your own account?"
        description={DISABLE_OWN}
        confirmLabel="Disable my account"
        check="It is not known whether your account was disabled: reload the page to check."
        waitingTitle="Disable your account and discard what is not saved?"
        waitingLabel="Disable and discard"
        consequence={DISABLE_OWN}
        discards="Disabling your account discards"
        destructive
        version={shown?.version}
        standing={async () => {
          if (open?.what !== 'disable-own') throw new Error('No account is asked about.')
          const now = await apiFetch<User>(api('/users/' + open.id))
          void refresh()
          if (now.disabled) return { done: 'Your account is already disabled.' }
          return { version: now.version, changed: changedSince('Not disabled', 'your account', 'It is still enabled. Check it before you try again.') }
        }}
        onCloseAutoFocus={(e) => back() && e.preventDefault()}
        onConfirm={async () => {
          if (!shown) throw new Error('This user is no longer listed.')
          let unsaved: () => number
          try {
            unsaved = await signOut(() => setDisabled(shown, true))
          } catch (e) {
            void refresh()
            // A lost answer is the dialog's to word.
            if (lostAnswer(e)) throw e
            // A refusal for a newer version is read again by the dialog, through the cause.
            throw new Error(`Disabling failed: ${refusal(e)}`, { cause: e })
          }
          setCsrfToken(null)
          releasePerson()
          keepLateSaves({ count: unsaved(), disabled: true })
          qc.clear()
          await navigate({ to: '/sign-in', search: {} })
        }}
      />
    </section>
  )
}
