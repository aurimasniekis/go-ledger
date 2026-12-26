import { useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link2, Plus } from 'lucide-react'
import { holds, useMe } from '@/lib/auth'
import { isVersionConflict } from '@/lib/optimistic-save'
import { AboutThis } from '@/components/about-this'
import { ActionsMenu, backTo, type MenuAction } from '@/components/actions-menu'
import { useAnnounce } from '@/components/announcer'
import { useToast } from '@/components/toast'
import { goneToast, isGone } from '@/lib/saves'
import { Breadcrumb } from '@/components/breadcrumb'
import { Card } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { FormError } from '@/components/form-error'
import { Mono } from '@/components/mono'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Pairs, RecordHead, Records, Sub } from '@/components/records'
import { Button } from '@/components/ui/button'
import { useConnections } from '@/features/banking/api'
import { useLoadAll } from '@/features/organisation/api'
import { useDeploymentSettings } from '@/features/settings/api'
import { Band, ReadOnlyBand } from '@/components/band'
import type { SettingsSource } from '@/features/settings/types'
import { ApplicationDetail } from './application-detail'
import { ApplicationSheet } from './application-sheet'
import { applicationPath, deleteApplication, managedKey, updateApplication, useManagedApplications } from './api'
import { ComesFrom, ENVIRONMENT, isShadowed, keyOf, KeyState, MODE, refOf, State, UsedBy, type Uses } from './shared'
import type { ManagedApplication } from './types'
import { apiFetch } from '@/lib/api'
import { changedSince, orGone, type Standing } from '@/lib/saves'

const CONFLICT = 'This application changed since this page was read. The latest values have been loaded; try again.'

/** What is open over the page. Each names its application by key, so it follows a reload and a rename. */
type Open = { what: 'detail' | 'disable' | 'delete'; key: string } | { what: 'edit'; key: string; atKey?: boolean } | { what: 'add' }

/**
 * The Enable Banking applications (ADR-0066 point 8, task S7, ADR-0109): the two defined by the configuration, read-only
 * with the layer that sets them, and the ones stored here, which an administrator adds, changes, disables and deletes. The
 * private key is write-only. Listing needs connections:read (the connect flow needs it too); every write needs
 * integrations:write and, like the other sensitive writes, a recent sign-in.
 */
export function BankApplicationsPage() {
  const me = useMe()
  const qc = useQueryClient()
  const announce = useAnnounce()
  const toast = useToast()
  const canWrite = holds(me.data?.grants, 'integrations:write')
  const q = useManagedApplications()
  const conns = useConnections()
  const deployment = useDeploymentSettings()
  const [open, setOpen] = useState<Open | null>(null)
  const [adopted, setAdopted] = useState<string>()
  const [asked, setAsked] = useState<{ key: string; name: string; ref: string }>()
  const [problem, setProblem] = useState<string>()
  const titleRef = useRef<HTMLHeadingElement>(null)
  /** What opened a sheet or a dialog: the name or the ⋯ button of the row, also when one sheet led to the next. */
  const opener = useRef<HTMLElement | null>(null)
  const removed = useRef(false)
  const leading = useRef(false)

  // The server has no per-application count or filter: every page of the connection list is read, and a count is shown only
  // once the list is complete, so a delete is never allowed or refused on a partial count.
  useLoadAll(conns)
  const uses: Uses = {
    complete: !!conns.data && !conns.hasNextPage,
    failed: conns.isError,
    count: (name) => (conns.data ?? []).filter((c) => c.application === name).length,
  }
  /** The count a rule may rely on: zero is not claimed while the list is partial. */
  const known = (name: string) => (uses.complete ? uses.count(name) : 0)
  /** The layer that defines a configured slot: the deployment view names it per key (its application id key tells it). */
  const layer = (a: ManagedApplication) => deployment.data?.find((i) => i.key === `banking.enable_banking.${a.mode}.app_id`)?.source as SettingsSource | undefined
  const find = (key: string) => q.data?.find((x) => keyOf(x) === key)
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['bank-applications'] })
    void qc.invalidateQueries({ queryKey: ['bank-connections'] })
  }
  const stale = (e: unknown): never => {
    if (!isVersionConflict(e)) throw e
    void qc.invalidateQueries({ queryKey: managedKey })
    throw new Error(CONFLICT, { cause: e })
  }
  /** What stands after a refusal for a newer version, or for an application that is gone. */
  const standing = async (action: 'disable' | 'delete'): Promise<Standing> => {
    const now = await orGone(apiFetch<ManagedApplication>(applicationPath(asked!.ref)))
    if (!now || (action === 'disable' && !now.enabled)) {
      removed.current = !now
      refresh()
      return { done: !now ? `There is no bank application called ${asked!.name} any more. It was deleted or renamed: check the list.` : `${asked!.name} is already disabled.` }
    }
    void qc.invalidateQueries({ queryKey: managedKey })
    return { version: now.version!, changed: changedSince(action === 'disable' ? 'Not disabled' : 'Not deleted', 'this application', action === 'disable' ? 'It is still enabled. Check it before you try again.' : 'It is still listed. Check it before you try again.') }
  }
  const enable = useMutation({
    meta: { what: 'The enabling of a bank application' },
    mutationFn: (a: ManagedApplication) => updateApplication(refOf(q.data, a), a.version!, { enabled: true }),
    onMutate: () => setProblem(undefined),
    onSuccess: (s) => {
      refresh()
      announce(`${s.name} enabled.`)
    },
    onError: (e, a) => {
      setProblem(`${a.name} was not enabled. ${isVersionConflict(e) ? CONFLICT : e.message}`)
      if (isVersionConflict(e)) void qc.invalidateQueries({ queryKey: managedKey })
    },
  })
  const start = (o: Open) => (trigger: HTMLElement | null) => {
    opener.current = trigger
    setOpen(o)
  }
  /** From the detail sheet to the next one: focus is the next one's, and in the end the opener's of the first. */
  const lead = (o: Open) => {
    leading.current = true
    setOpen(o)
  }
  const back = () => backTo(opener.current)()
  const close = () => setOpen(null)

  const menu = (a: ManagedApplication, items: ManagedApplication[]) => {
    if (!canWrite || a.source !== 'api') return null
    const key = keyOf(a)
    const shadowed = isShadowed(items, a)
    // A connection that records the name of a shadowed one belongs to the configured application: the server decides there.
    const why = !uses.complete ? (uses.failed ? 'The connections could not be read.' : 'Counting the connections…') : known(a.name) > 0 && !shadowed ? 'Connections use it. Disable it instead.' : undefined
    const actions: MenuAction[] = [
      ...(shadowed
        ? []
        : [
            { key: 'change', label: 'Change', onSelect: start({ what: 'edit', key }) },
            { key: 'key', label: 'Replace key', onSelect: start({ what: 'edit', key, atKey: true }) },
          ]),
      ...(a.enabled ? [{ key: 'disable', label: 'Disable', onSelect: start({ what: 'disable', key }) }] : shadowed ? [] : [{ key: 'enable', label: 'Enable', disabled: enable.isPending, onSelect: () => enable.mutate(a) }]),
      {
        key: 'delete',
        label: 'Delete',
        why,
        destructive: true,
        onSelect: start({ what: 'delete', key }),
      },
    ]
    return <ActionsMenu id={'app-menu-' + key} name={a.name + ', stored here'} actions={actions} />
  }
  const name = (a: ManagedApplication, items: ManagedApplication[]) => (
    <>
      <button
        type="button"
        id={'app-name-' + keyOf(a)}
        onClick={(e) => start({ what: 'detail', key: keyOf(a) })(e.currentTarget)}
        className="rounded-sm text-left font-medium text-link [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11 max-lg:min-w-11"
      >
        {a.name}
      </button>
      {isShadowed(items, a) && <Sub className="[overflow-wrap:anywhere]">Name taken by the configured one (name_conflict)</Sub>}
    </>
  )
  const kind = (a: ManagedApplication) => (
    <>
      {MODE[a.mode]}
      <Sub>{ENVIRONMENT[a.environment]}</Sub>
    </>
  )

  const shown = open && 'key' in open ? find(open.key) : undefined
  // The application a question was opened about: its name stays when a reread takes it off the list under the question.
  if ((open?.what === 'disable' || open?.what === 'delete') && shown && (asked?.key !== open.key || asked.name !== shown.name)) setAsked({ key: open.key, name: shown.name, ref: refOf(q.data, shown) })
  return (
    <section aria-labelledby="apps-title">
      <Breadcrumb>
        <Link to="/admin/settings">Settings</Link>
      </Breadcrumb>
      <PageHeader
        title="Bank applications"
        titleId="apps-title"
        titleRef={titleRef}
        description="The Enable Banking applications Ledger connects banks through. Ledger never asks for a bank login."
        actions={
          canWrite && (
            <Button onClick={() => setOpen({ what: 'add' })}>
              <Plus aria-hidden className="size-4 shrink-0" />
              Add application
            </Button>
          )
        }
      />
      {me.data && !canWrite && <ReadOnlyBand grant="integrations:write" />}
      <div role="status">{adopted && <Band tone="neutral" icon={Link2} title={adopted} />}</div>
      {problem && (
        <div className="mb-4">
          <FormError message={problem} />
        </div>
      )}
      <QueryState query={q} label="bank applications" stamp="none">
        {(items) => (
          <>
            {items.map((a) => (
              <Problem key={keyOf(a)} a={a} shadowed={isShadowed(items, a)} />
            ))}
            <Card>
              {items.length === 0 ? (
                <p className="px-4 py-6 text-sm sm:px-5">No bank application is set up. Add one to connect a bank.</p>
              ) : (
                <Records
                  top={false}
                  caption="Bank applications"
                  rows={items}
                  keyOf={keyOf}
                  columns={[
                    { head: 'Name', width: 'w-[17%]', cell: (a) => name(a, items) },
                    { head: 'Kind', width: 'w-[15%]', cell: kind },
                    { head: 'State', width: 'w-[14%]', cell: (a) => <State a={a} shadowed={isShadowed(items, a)} /> },
                    { head: 'Private key', width: 'w-[20%]', cell: (a) => <KeyState a={a} /> },
                    { head: 'Used by', cell: (a) => <UsedBy a={a} shadowed={isShadowed(items, a)} uses={uses} /> },
                    { head: 'Comes from', width: 'w-[15%]', cell: (a) => <ComesFrom a={a} layer={layer(a)} /> },
                    ...(canWrite ? [{ head: 'Actions', width: 'w-16', actions: true, cell: (a: ManagedApplication) => menu(a, items) }] : []),
                  ]}
                  block={(a) => (
                    <>
                      <RecordHead actions={menu(a, items)}>{name(a, items)}</RecordHead>
                      <Pairs
                        items={[
                          ['Kind', kind(a)],
                          ['State', <State key="s" a={a} shadowed={isShadowed(items, a)} />],
                          ['Private key', <KeyState key="k" a={a} />],
                          ['Used by', <UsedBy key="u" a={a} shadowed={isShadowed(items, a)} uses={uses} />],
                          ['Comes from', <ComesFrom key="c" a={a} layer={layer(a)} />],
                        ]}
                      />
                    </>
                  )}
                />
              )}
            </Card>
          </>
        )}
      </QueryState>
      <AboutThis className="mt-4" summary="App mode, developer mode and sandbox">
        <p>App mode and developer mode are Ledger’s names for an unrestricted and a restricted production application. Neither means sandbox: that is the environment, chosen separately.</p>
        <p>The only secret here is the application’s own private key. It is sealed, never shown again, and used only to sign requests to the provider.</p>
      </AboutThis>

      {open?.what === 'detail' && shown && (
        <ApplicationDetail
          a={shown}
          shadowed={isShadowed(q.data, shown)}
          layer={layer(shown)}
          uses={uses}
          canWrite={canWrite}
          focusInstead={() => {
            const next = leading.current
            leading.current = false
            return next || back()
          }}
          onClose={close}
          onChange={() => lead({ what: 'edit', key: keyOf(shown) })}
          onDisable={() => lead({ what: 'disable', key: keyOf(shown) })}
        />
      )}
      {(open?.what === 'add' || open?.what === 'edit') && (
        <ApplicationSheet
          app={open.what === 'edit' ? shown : undefined}
          atKey={open.what === 'edit' && open.atKey}
          countOf={known}
          focusInstead={open.what === 'edit' ? back : undefined}
          onClose={close}
          onDone={(saved, adoptedCount, renamed) => {
            close()
            setProblem(undefined)
            setAdopted(adoptedCount > 0 ? `${saved.name} was ${renamed ? 'renamed' : 'added'} and now serves ${adoptedCount} existing bank ${adoptedCount === 1 ? 'connection' : 'connections'} that recorded this name.` : undefined)
          }}
        />
      )}
      <ConfirmDialog
        open={open?.what === 'disable'}
        onOpenChange={(o) => !o && close()}
        title={`Disable ${shown?.name ?? asked?.name ?? 'the application'}?`}
        description="It stays listed, but cannot start a connection or list banks. Its existing connections keep their data and show as Application off until it is turned on again. Their last balances still count."
        confirmLabel="Disable application"
        check="It is not known whether the application was disabled: check the list before you try again."
        reread={refresh}
        standing={() => standing('disable')}
        version={shown?.version ?? undefined}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (!back()) titleRef.current?.focus()
          removed.current = false
        }}
        onConfirm={async () => {
          if (!shown) throw new Error('This application is no longer listed.')
          const s = await updateApplication(refOf(q.data, shown), shown.version!, { enabled: false }).catch(stale)
          refresh()
          announce(`${s.name} disabled.`)
        }}
      />
      <ConfirmDialog
        open={open?.what === 'delete'}
        onOpenChange={(o) => !o && close()}
        title={`Delete ${shown?.name ?? asked?.name ?? 'the application'}?`}
        description="The application and its sealed private key are removed. This cannot be undone; you would need the key again to add it back."
        confirmLabel="Delete application"
        check="It is not known whether the application was deleted: check the list before you try again."
        reread={refresh}
        standing={() => standing('delete')}
        version={shown?.version ?? undefined}
        destructive
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          // The row is gone after a delete, also one that got no answer; after Cancel its menu has the focus back.
          if (removed.current || !back()) titleRef.current?.focus()
          removed.current = false
        }}
        onConfirm={async () => {
          if (!shown) throw new Error('This application is no longer listed.')
          let gone = false
          const ref = refOf(q.data, shown)
          await deleteApplication(ref, shown.version!).catch((e: unknown) => {
            if (!isGone(e)) return stale(e)
            gone = true
          })
          removed.current = true
          refresh()
          // By name, a 404 cannot tell a deleted application from a renamed one.
          if (gone && ref === shown.name) toast({ tone: 'info', title: `There is no bank application called ${shown.name} any more.`, description: 'It was deleted or renamed: check the list.' })
          else if (gone) toast(goneToast(shown.name))
          else announce(`${shown.name} deleted.`)
        }}
      />
    </section>
  )
}

/** What keeps a stored application from being used, above the table: the row itself only flags it. */
function Problem({ a, shadowed }: { a: ManagedApplication; shadowed: boolean }) {
  if (a.source !== 'api') return null
  const code = a.apply_state.state === 'failed' ? a.apply_state.code : undefined
  const suffix = code ? ` (${code})` : ''
  if (shadowed)
    return (
      <Band title={`${a.name}: the stored application is not in use (name_conflict)`}>
        The configuration defines an application with the same name, and that one is used. Disable or delete the stored one before the configuration drops the name.
      </Band>
    )
  if (a.private_key_state === 'unreadable')
    return (
      <Band title={`${a.name}: the stored key can’t be opened${suffix}`}>
        This application can’t be used. Replace the key, or run <Mono>ledger settings reseal</Mono> on the host after a key change.
      </Band>
    )
  if (code === 'adoption_refused')
    return (
      <Band title={`${a.name}: the stored application is not in use (adoption_refused)`}>
        Bank connections record this name with another mode or environment, so this application does not take them over. Disable or delete it, or use a different name.
      </Band>
    )
  if (a.apply_state.state === 'failed')
    return <Band title={`${a.name}: the change is stored but this application is not in force${suffix}`}>Check the values or write the private key again.</Band>
  return null
}
