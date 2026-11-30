import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { holds, useMe } from '@/lib/auth'
import { formatInstant } from '@/lib/format'
import { isVersionConflict } from '@/lib/optimistic-save'
import { useAnnounce } from '@/components/announcer'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { FormError } from '@/components/form-error'
import { Mono } from '@/components/mono'
import { QueryState } from '@/components/query-state'
import { StatusBadge } from '@/components/status-badge'
import { useConnections } from '@/features/banking/api'
import { useDeploymentSettings } from '@/features/settings/api'
import { ApplyBadge, SOURCE_LABEL } from '@/features/settings/shared'
import type { SettingsSource } from '@/features/settings/types'
import { ApplicationDialog } from './application-dialog'
import { deleteApplication, managedKey, updateApplication, useManagedApplications } from './api'
import type { ManagedApplication } from './types'
import { AfterTitle } from '@/components/shell/header-slots'

/** The list key of an application: stored ones have an id, and a stored one can share its name with a configured slot. */
const keyOf = (a: ManagedApplication) => a.id ?? a.name
/** A stored application whose name a configured slot holds (C-S7c-shadow): it is not in force, and only its id reaches it. */
const isShadowed = (list: ManagedApplication[] | undefined, a: ManagedApplication) =>
  a.source === 'api' && !!list?.some((x) => x.source === 'config' && x.name === a.name)
/** What a write addresses: the id of a shadowed row, otherwise the name. */
const refOf = (list: ManagedApplication[] | undefined, a: ManagedApplication) => (isShadowed(list, a) ? a.id! : a.name)

/**
 * The Enable Banking applications (ADR-0066 point 8, task S7): the two defined by the configuration, read-only with the layer
 * that sets them, and the ones stored here, which an administrator adds, changes, disables and deletes. The private key is
 * write-only. Listing needs connections:read (the connect flow needs it too); every write needs integrations:write and, like
 * the other sensitive writes, a recent sign-in.
 */
export function BankApplicationsPage() {
  const me = useMe()
  const qc = useQueryClient()
  const announce = useAnnounce()
  const canWrite = holds(me.data?.grants, 'integrations:write')
  const q = useManagedApplications()
  const conns = useConnections()
  const deployment = useDeploymentSettings()
  const [dialog, setDialog] = useState<{ edit?: string } | null>(null)
  const [disabling, setDisabling] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [adopted, setAdopted] = useState<string>()
  const [problem, setProblem] = useState<{ name: string; message: string }>()
  const addRef = useRef<HTMLButtonElement>(null)
  const removed = useRef(false)
  const disabled = useRef<string | undefined>(undefined)

  // The server has no per-application count or filter: every page of the connection list is read, and a count is shown only
  // once the list is complete, so a delete is never allowed or refused on a partial count.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = conns
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !conns.isError) void fetchNextPage()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, conns.isError])
  const complete = !!conns.data && !hasNextPage
  const count = (name: string) => (conns.data ?? []).filter((c) => c.application === name).length
  /** The count a rule may rely on: zero is not claimed while the list is partial. */
  const known = (name: string) => (complete ? count(name) : 0)
  /** The layer that defines a configured slot: the deployment view names it per key (its application id key tells it). */
  const layer = (a: ManagedApplication): string => {
    const key = `banking.enable_banking.${a.mode}.app_id`
    const s = deployment.data?.find((i) => i.key === key)?.source as SettingsSource | undefined
    return s ? SOURCE_LABEL[s] : 'configuration'
  }
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['bank-applications'] })
    void qc.invalidateQueries({ queryKey: ['bank-connections'] })
  }
  const stale = (e: unknown) => {
    if (isVersionConflict(e)) {
      void qc.invalidateQueries({ queryKey: managedKey })
      throw new Error('This application was changed elsewhere. The latest values have been loaded; try again.')
    }
    throw e
  }
  const toggle = useMutation({
    mutationFn: (a: ManagedApplication) => updateApplication(refOf(q.data, a), a.version!, { enabled: !a.enabled }),
    onSuccess: (s) => {
      setProblem(undefined)
      refresh()
      announce(`${s.name} ${s.enabled ? 'enabled' : 'disabled'}.`)
    },
    onError: (e, a) => {
      setProblem({ name: keyOf(a), message: isVersionConflict(e) ? 'This application was changed elsewhere. The latest values have been loaded; try again.' : e.message })
      if (isVersionConflict(e)) void qc.invalidateQueries({ queryKey: managedKey })
    },
  })
  const focusDisabled = (e: Event) => {
    const name = disabled.current
    if (!name) return // cancelled or failed: the opener keeps focus
    disabled.current = undefined
    e.preventDefault()
    document.getElementById(`app-${name}-title`)?.focus()
  }
  const focusTitle = (e: Event) => {
    if (!removed.current) return // cancelled: the opener keeps focus
    removed.current = false
    e.preventDefault()
    document.getElementById('apps-title')?.focus()
  }

  return (
    <section className="space-y-4" aria-labelledby="apps-title">
      <nav aria-label="Breadcrumb" className="text-sm">
        <Link to="/admin/settings" className="underline">Settings</Link>
      </nav>
      <h1 id="apps-title" tabIndex={-1} className="text-2xl font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Bank applications</h1>
      <p className="text-sm text-muted-foreground">
        The Enable Banking applications Ledger connects banks through. Ledger never collects a bank login: the only secret here is the application’s own private key, which is sealed, never shown again
        and never sent anywhere but to the provider as a signature. App mode and developer mode are Ledger’s names for an unrestricted and a restricted production application; neither means sandbox.
      </p>
      <AfterTitle />
      {!canWrite && <p className="text-sm text-muted-foreground">You can read the applications but not change them.</p>}
      {canWrite && (
        <p className="text-xs text-muted-foreground">Adding, changing and deleting asks you to confirm it is you again if you have not signed in recently.</p>
      )}
      {adopted && <p role="status" className="rounded-md border border-border bg-surface p-3 text-sm">{adopted}</p>}
      {canWrite && (
        <Button ref={addRef} onClick={() => setDialog({})}>Add an application</Button>
      )}
      <QueryState query={q} label="bank applications">
        {(items) => {
          if (items.length === 0) {
            return <p className="text-sm">No bank application is set up. Add one to connect a bank.</p>
          }
          return (
            <ul className="grid gap-3" aria-label="Bank applications">
              {items.map((a) => {
                const n = known(a.name)
                const stored = a.source === 'api'
                const shadowed = isShadowed(items, a)
                const titleId = `app-${keyOf(a)}-title`
                return (
                  <li key={keyOf(a)} data-application={a.name} data-shadowed={shadowed || undefined} aria-labelledby={titleId} className="space-y-3 rounded-md border border-border bg-surface p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 id={titleId} tabIndex={-1} className="text-lg font-semibold break-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{a.name}</h2>
                      <StatusBadge status={a.enabled ? 'fresh' : 'never_fetched'} label={a.enabled ? 'Enabled' : 'Disabled'} />
                      <span className="rounded-md border border-border px-2 py-0.5 text-xs">{a.mode === 'app' ? 'App mode' : 'Developer mode'}</span>
                      <span className="rounded-md border border-border px-2 py-0.5 text-xs">{a.environment === 'sandbox' ? 'Sandbox' : 'Production'}</span>
                      {stored ? <span className="text-xs text-muted-foreground">Stored here</span> : <StatusBadge status="stale" label="Set by configuration" />}
                      {stored && <ApplyBadge state={a.apply_state} detailed />}
                    </div>
                    {!stored && (
                      <p className="text-sm text-muted-foreground">
                        Defined by the {layer(a)} (<Mono>banking.enable_banking.{a.mode}</Mono>). It cannot be changed or deleted here; change it there and restart Ledger.
                      </p>
                    )}
                    {shadowed && (
                      <p role="alert" className="rounded-md border border-status-error bg-status-error-bg p-2 text-sm text-status-error">
                        This stored application has the same name as the one the configuration defines, so it is not in use (<Mono>name_conflict</Mono>). Disable or delete it here before the configuration drops that
                        application: when the name is free, a stored application is built only if its mode and environment match the connections that record the name (otherwise <Mono>adoption_refused</Mono>).
                      </p>
                    )}
                    {problem?.name === keyOf(a) && <FormError message={problem.message} />}
                    {stored && !shadowed && a.apply_state.state === 'failed' && (
                      <p role="alert" className="rounded-md border border-status-error bg-status-error-bg p-2 text-sm text-status-error">
                        {a.apply_state.code === 'adoption_refused'
                          ? <>Bank connections record this name with another mode or environment, so this application does not take them over (<Mono>adoption_refused</Mono>). Disable or delete it, or use a different name.</>
                          : <>The change is stored but this application is not in force{a.apply_state.code ? <> (<Mono>{a.apply_state.code}</Mono>)</> : null}. Check the values or write the private key again.</>}
                      </p>
                    )}
                    <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
                      {stored && (
                        <>
                          <dt className="text-muted-foreground">Application id</dt>
                          <dd className="break-all"><Mono>{a.app_id}</Mono></dd>
                          <dt className="text-muted-foreground">API address</dt>
                          <dd className="break-all">{a.base_url ? <Mono>{a.base_url}</Mono> : 'The shared banking address'}</dd>
                        </>
                      )}
                      <dt className="text-muted-foreground">Private key</dt>
                      <dd>
                        {a.private_key_state === 'unreadable' ? (
                          <StatusBadge status="error" label="Unreadable" />
                        ) : a.private_key_set ? (
                          <StatusBadge status="fresh" label="Set" />
                        ) : (
                          <StatusBadge status="never_fetched" label={stored ? 'Not set' : 'Set by configuration'} />
                        )}{' '}
                        <span className="text-xs text-muted-foreground">
                          The value is never shown.{stored && a.private_key_set_at ? <> Written {formatInstant(a.private_key_set_at)}.</> : null}
                        </span>
                      </dd>
                      {a.public_key_sha256 && (
                        <>
                          <dt className="text-muted-foreground">Public key fingerprint (SHA-256)</dt>
                          <dd className="break-all"><Mono>{a.public_key_sha256}</Mono></dd>
                        </>
                      )}
                      <dt className="text-muted-foreground">Accounts reachable</dt>
                      <dd>{a.account_access === 'all' ? 'Every account you approve at the bank' : 'Only accounts linked to this application at the provider'}</dd>
                      <dt className="text-muted-foreground">Bank connections</dt>
                      <dd>
                        {complete ? (
                          <>
                            {n} {n === 1 ? 'connection uses' : 'connections use'} {shadowed ? 'this name (served by the configured application, except those made with this stored application\'s own mode and environment, which block deleting it)' : 'it'}
                          </>
                        ) : conns.isError ? (
                          conns.data ? (
                            <>
                              {count(a.name)} or more connections use it (the list could not be read in full)
                            </>
                          ) : (
                            'Could not be counted'
                          )
                        ) : (
                          'Counting…'
                        )}
                      </dd>
                    </dl>
                    {a.private_key_state === 'unreadable' && (
                      <p role="alert" className="text-sm text-status-error">
                        The stored key cannot be opened with the current encryption key, so this application cannot be used. Replace the key to repair it (or run <Mono>ledger settings reseal</Mono> on the host after a key change).
                      </p>
                    )}
                    {canWrite && stored && (
                      <div className="flex flex-wrap gap-2">
                        {!shadowed && <Button variant="outline" size="sm" aria-label={`Change ${a.name}`} onClick={() => setDialog({ edit: a.name })}>Change</Button>}
                        {a.enabled ? (
                          <Button variant="outline" size="sm" aria-label={`Disable ${a.name}`} disabled={toggle.isPending} onClick={() => setDisabling(keyOf(a))}>Disable</Button>
                        ) : shadowed ? null : (
                          <Button variant="outline" size="sm" aria-label={`Enable ${a.name}`} disabled={toggle.isPending} onClick={() => { setProblem(undefined); toggle.mutate(a) }}>
                            {toggle.isPending && toggle.variables?.name === a.name ? 'Enabling…' : 'Enable'}
                          </Button>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Delete ${a.name}`}
                          aria-describedby={n > 0 && !shadowed ? `${titleId}-del` : undefined}
                          disabled={(n > 0 && !shadowed) || !complete}
                          onClick={() => setDeleting(keyOf(a))}
                        >
                          Delete
                        </Button>
                        {n > 0 && !shadowed && (
                          <span id={`${titleId}-del`} className="self-center text-xs text-muted-foreground">
                            Connections use this application: disable it instead of deleting it.
                          </span>
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )
        }}
      </QueryState>

      {dialog && (
        <ApplicationDialog
          app={dialog.edit ? q.data?.find((x) => x.name === dialog.edit) : undefined}
          countOf={known}
          onClose={() => setDialog(null)}
          onDone={(saved, adoptedCount, renamed) => {
            setDialog(null)
            setProblem(undefined)
            setAdopted(adoptedCount > 0 ? `${saved.name} was ${renamed ? 'renamed' : 'added'} and now serves ${adoptedCount} existing bank ${adoptedCount === 1 ? 'connection' : 'connections'} that recorded this name.` : undefined)
          }}
        />
      )}
      <ConfirmDialog
        open={disabling !== null}
        onOpenChange={(o) => !o && setDisabling(null)}
        title={`Disable ${q.data?.find((x) => keyOf(x) === disabling)?.name ?? 'the application'}?`}
        description="It stays listed, but cannot start a connection or list banks. Its existing connections keep their data and show as disconnected until it is enabled again."
        confirmLabel="Disable application"
        onCloseAutoFocus={focusDisabled}
        onConfirm={async () => {
          const a = q.data?.find((x) => keyOf(x) === disabling)
          if (!a) throw new Error('This application is no longer listed.')
          try {
            const s = await updateApplication(refOf(q.data, a), a.version!, { enabled: false })
            disabled.current = keyOf(a)
            refresh()
            announce(`${s.name} disabled.`)
          } catch (e) {
            return stale(e)
          }
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete ${q.data?.find((x) => keyOf(x) === deleting)?.name ?? 'the application'}?`}
        description="The application and its sealed private key are removed. This cannot be undone; you would need the key again to add it back."
        confirmLabel="Delete application"
        onCloseAutoFocus={focusTitle}
        onConfirm={async () => {
          const a = q.data?.find((x) => keyOf(x) === deleting)
          if (!a) throw new Error('This application is no longer listed.')
          try {
            await deleteApplication(refOf(q.data, a), a.version!)
          } catch (e) {
            return stale(e)
          }
          removed.current = true
          refresh()
          announce(`${a.name} deleted.`)
        }}
      />
    </section>
  )
}
