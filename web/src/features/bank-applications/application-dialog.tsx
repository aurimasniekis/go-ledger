import { useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { splitErrors, ApiError } from '@/lib/api'
import { isVersionConflict } from '@/lib/optimistic-save'
import { useAnnounce } from '@/components/announcer'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { StatusBadge } from '@/components/status-badge'
import { createApplication, managedKey, updateApplication } from './api'
import type { ApplicationDraft, ManagedApplication } from './types'

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
const FIELDS = ['name', 'mode', 'environment', 'app_id', 'base_url', 'enabled', 'private_key']
const area =
  'min-h-32 w-full rounded-md border border-border-control bg-surface px-3 py-2 font-mono text-xs text-foreground [-webkit-text-security:disc] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 aria-[invalid=true]:border-status-error'

const draftOf = (a?: ManagedApplication): ApplicationDraft => ({
  name: a?.name ?? '',
  mode: a?.mode ?? 'app',
  environment: a?.environment ?? 'production',
  app_id: a?.app_id ?? '',
  base_url: a?.base_url ?? '',
  enabled: a?.enabled ?? true,
  private_key: '',
})

/** The merge patch of what changed. The private key is included only when one was typed; base_url empty returns to the shared address. */
export function buildPatch(a: ManagedApplication, d: ApplicationDraft): Record<string, unknown> {
  const p: Record<string, unknown> = {}
  if (d.name.trim() !== a.name) p.name = d.name.trim()
  if (d.mode !== a.mode) p.mode = d.mode
  if (d.environment !== a.environment) p.environment = d.environment
  if (d.app_id.trim() !== (a.app_id ?? '')) p.app_id = d.app_id.trim()
  if (d.base_url.trim() !== (a.base_url ?? '')) p.base_url = d.base_url.trim() === '' ? null : d.base_url.trim()
  if (d.enabled !== a.enabled) p.enabled = d.enabled
  if (d.private_key !== '') p.private_key = d.private_key
  return p
}

const NAME_IN_USE =
  'Bank connections already use this name with another mode or environment. A name is adopted only when the mode and environment match what those connections recorded: use the same ones, or choose a different name.'

/**
 * Adds a stored bank application, or changes one. The private key is write-only: it lives in this dialog's state, is sent once
 * with the request and is never shown again; the dialog (and with it the value) is gone as soon as the server answers.
 * Saving is a sensitive write: a stale sign-in asks for confirmation first, outside this dialog.
 */
export function ApplicationDialog({
  app,
  countOf,
  onClose,
  onDone,
}: {
  /** The application being changed; absent when adding one. */
  app?: ManagedApplication
  /** How many bank connections record an application name (they pin the name, mode, environment and application id of a stored application). */
  countOf: (name: string) => number
  onClose: () => void
  onDone: (saved: ManagedApplication, adopted: number, renamed: boolean) => void
}) {
  const qc = useQueryClient()
  const announce = useAnnounce()
  const uid = useId()
  const [d, setD] = useState<ApplicationDraft>(() => draftOf(app))
  const [local, setLocal] = useState<Record<string, string>>({})
  const set = <K extends keyof ApplicationDraft>(k: K, v: ApplicationDraft[K]) => {
    setD((x) => ({ ...x, [k]: v }))
    setLocal((l) => Object.fromEntries(Object.entries(l).filter(([n]) => n !== k)))
  }
  const connections = app ? countOf(app.name) : 0
  const pinned = app !== undefined && connections > 0
  const patch = app ? buildPatch(app, d) : {}
  const mut = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      if (!app) {
        const body: Record<string, unknown> = { name: d.name.trim(), mode: d.mode, environment: d.environment, app_id: d.app_id.trim(), enabled: d.enabled, private_key: d.private_key }
        if (d.base_url.trim() !== '') body.base_url = d.base_url.trim()
        return createApplication(body)
      }
      return updateApplication(app.name, app.version!, patch)
    },
    onSuccess: (saved) => {
      void qc.invalidateQueries({ queryKey: ['bank-applications'] })
      void qc.invalidateQueries({ queryKey: ['bank-connections'] })
      // A new name, by create or rename, may be one that existing connections recorded: they are served by this application now.
      const renamed = app !== undefined && saved.name !== app.name
      const adopted = !app || renamed ? countOf(saved.name) : 0
      const serves = adopted > 0 ? ` It now serves ${adopted} ${adopted === 1 ? 'connection' : 'connections'}.` : ''
      announce(app ? `${saved.name} saved.${serves}` : `${saved.name} added.${serves}`)
      onDone(saved, adopted, renamed)
    },
    onError: (e) => {
      if (isVersionConflict(e)) void qc.invalidateQueries({ queryKey: managedKey })
    },
  })
  const { fields, form } = splitErrors(mut.error, FIELDS)
  const err = mut.error
  const message = isVersionConflict(err)
    ? 'This application was changed elsewhere. The latest values have been loaded; review your edits and save again.'
    : err instanceof ApiError && err.code === 'bank_application_name_in_use'
      ? undefined
      : form
  const nameError = local.name ?? (err instanceof ApiError && err.code === 'bank_application_name_in_use' ? NAME_IN_USE : fields.name)

  const submit = () => {
    const l: Record<string, string> = {}
    if (!NAME.test(d.name.trim())) l.name = 'Use 1 to 64 characters: lower-case letters, digits, hyphens and underscores, starting with a letter or digit.'
    if (d.app_id.trim() === '') l.app_id = 'Enter the application id from the provider control panel.'
    if (!app && d.private_key.trim() === '') l.private_key = 'Paste the application’s private key (PEM).'
    setLocal(l)
    if (Object.keys(l).length > 0) return
    if (app && Object.keys(patch).length === 0) return
    mut.mutate()
  }
  const hint = (t: string) => <>{t}</>
  return (
    <Dialog open onOpenChange={(o) => !o && !mut.isPending && onClose()}>
      <DialogContent
        title={app ? `Change ${app.name}` : 'Add a bank application'}
        description="An Enable Banking application of yours. This is the application's own key, never a bank login. The private key is sealed and stored, and is never shown again."
      >
        <form
          className="space-y-4"
          noValidate
          aria-label={app ? 'Change bank application' : 'Add bank application'}
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <FormError message={message} />
          {pinned && (
            <p role="note" className="text-sm text-muted-foreground">
              {connections === 1 ? '1 bank connection records' : `${connections} bank connections record`} this application, so its name, mode, environment and application id cannot change. Disable it instead if you need to stop using it.
            </p>
          )}
          <Field label="Name" name="name" error={nameError} hint={hint('Connections record this name. Lower-case letters, digits, hyphens and underscores.')}>
            {(p) => <Input {...p} value={d.name} disabled={pinned} autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={64} onChange={(e) => set('name', e.target.value)} />}
          </Field>
          <Field
            label="Mode"
            name="mode"
            error={fields.mode}
            hint={hint('Ledger’s name for the application kind: app mode is an unrestricted production application, developer mode a restricted one that reaches only accounts linked to it. Neither means sandbox.')}
          >
            {(p) => (
              <Select {...p} value={d.mode} disabled={pinned} onChange={(e) => set('mode', e.target.value as ApplicationDraft['mode'])}>
                <option value="app">App mode</option>
                <option value="developer">Developer mode</option>
              </Select>
            )}
          </Field>
          <Field label="Environment" name="environment" error={fields.environment}>
            {(p) => (
              <Select {...p} value={d.environment} disabled={pinned} onChange={(e) => set('environment', e.target.value as ApplicationDraft['environment'])}>
                <option value="production">Production</option>
                <option value="sandbox">Sandbox</option>
              </Select>
            )}
          </Field>
          <Field label="Application id" name="app_id" error={local.app_id ?? fields.app_id} hint={hint('From the Enable Banking control panel (a UUID).')}>
            {(p) => <Input {...p} value={d.app_id} disabled={pinned} autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={(e) => set('app_id', e.target.value)} />}
          </Field>
          <Field
            label="API address (optional)"
            name="base_url"
            error={fields.base_url}
            hint={hint('Leave empty to use the shared Enable Banking address from the banking settings. https only; http is accepted only on this machine.')}
          >
            {(p) => <Input {...p} value={d.base_url} inputMode="url" autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={(e) => set('base_url', e.target.value)} />}
          </Field>
          <div className="space-y-1">
            <label className="flex min-h-9 items-center gap-2 text-sm font-medium">
              <input type="checkbox" className="size-5" checked={d.enabled} aria-describedby={uid + '-enabled'} onChange={(e) => set('enabled', e.target.checked)} />
              Enabled
            </label>
            <p id={uid + '-enabled'} className="text-xs text-muted-foreground">
              A disabled application stays listed but cannot start a connection. Its existing connections keep their data and show as disconnected until it is enabled again.
            </p>
          </div>
          <Field
            label={app ? 'New private key (optional)' : 'Private key'}
            name="private_key"
            error={local.private_key ?? fields.private_key}
            hint={hint(
              app
                ? 'Leave empty to keep the stored key. A new key replaces it. PEM, RSA, 2048 bits or more. The value is never shown.'
                : 'PEM, RSA, 2048 bits or more, from the Enable Banking control panel. The value is never shown again.',
            )}
          >
            {(p) => <textarea {...p} className={area} autoComplete="off" autoCapitalize="none" spellCheck={false} value={d.private_key} onChange={(e) => set('private_key', e.target.value)} />}
          </Field>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={mut.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={mut.isPending || (app !== undefined && Object.keys(patch).length === 0)}>
              {mut.isPending ? 'Saving…' : app ? 'Save changes' : 'Add application'}
            </Button>
          </div>
          {mut.isPending && (
            <p role="status">
              <StatusBadge status="pending" />
            </p>
          )}
        </form>
      </DialogContent>
    </Dialog>
  )
}
