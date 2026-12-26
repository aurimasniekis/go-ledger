import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { splitErrors, ApiError } from '@/lib/api'
import { useSave, type Sent } from '@/lib/saves'
import { isVersionConflict } from '@/lib/optimistic-save'
import { useSheetForm, type FormMembers } from '@/lib/sheet-form'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { areaClass, CheckRow, FieldPair } from '@/components/form-parts'
import { Sheet, SheetContent } from '@/components/sheet'
import { ValueWell } from '@/features/settings/shared'
import { createApplication, managedKey, updateApplication } from './api'
import { ENVIRONMENT, MODE } from './shared'
import type { ApplicationDraft, ManagedApplication } from './types'

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
const FIELDS = ['name', 'mode', 'environment', 'app_id', 'base_url', 'enabled', 'private_key']

const draftOf = (a?: ManagedApplication): ApplicationDraft => ({
  name: a?.name ?? '',
  mode: a?.mode ?? 'app',
  environment: a?.environment ?? 'production',
  app_id: a?.app_id ?? '',
  base_url: a?.base_url ?? '',
  enabled: a?.enabled ?? true,
  private_key: '',
})

const MEMBERS: FormMembers<ManagedApplication, ApplicationDraft> = {
  name: { label: 'Name' },
  mode: { label: 'Mode', show: (m) => MODE[m] },
  environment: { label: 'Environment', show: (e) => ENVIRONMENT[e] },
  app_id: { label: 'Application id' },
  base_url: { label: 'API address', show: (u) => u.trim() || 'the shared address' },
  enabled: { label: 'Enabled' },
  // The key is never compared or shown: only that it was written since.
  private_key: { label: 'Private key', written: (a) => [a.private_key_set_at, a.public_key_sha256].join() },
}
/** Connections record these, so they cannot change while any uses the application. */
const RECORDED: (keyof ApplicationDraft)[] = ['name', 'mode', 'environment', 'app_id']

/** What one press sends, all read at the press: a save that waits for the network takes nothing changed after it. */
interface Press {
  app: ManagedApplication | undefined
  /** The new application, or the merge patch of `app`. */
  body: Record<string, unknown>
}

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

/** A member that connections recorded: its value as text. */
const Fixed = ({ label, children }: { label: string; children: ReactNode }) => (
  <div>
    <p className="mb-1 text-sm font-medium">{label}</p>
    <ValueWell>{children}</ValueWell>
  </div>
)

/**
 * Adds a stored bank application, or changes one. The private key is write-only: it lives in this sheet's state, is sent once
 * with the request and is never shown again; the sheet (and with it the value) is gone as soon as the server answers.
 * Saving is a sensitive write: a stale sign-in asks for confirmation first, over this sheet.
 */
export function ApplicationSheet({
  app: latest,
  atKey = false,
  countOf,
  focusInstead,
  onClose,
  onDone,
}: {
  /** The application being changed; absent when adding one. */
  app?: ManagedApplication
  /** Opened by Replace key: focus starts on the key. */
  atKey?: boolean
  /** How many bank connections record an application name (they pin the name, mode, environment and application id of a stored application). */
  countOf: (name: string) => number
  focusInstead?: () => boolean
  onClose: () => void
  onDone: (saved: ManagedApplication, adopted: number, renamed: boolean) => void
}) {
  const qc = useQueryClient()
  const [local, setLocal] = useState<Record<string, string>>({})
  const mut = useSave<ManagedApplication, Press>({
    what: 'The bank application',
    gcTime: 0,
    // A key cannot be found again in what the server shows, so a save with one is not compared.
    sends: ({ app, body }): Sent | undefined => (app && !('private_key' in body) ? { version: app.version!, values: body } : undefined),
    mutationFn: ({ app, body }) => (app ? updateApplication(app.name, app.version!, body, { leaveTold: true }) : createApplication(body)),
    onSuccess: (saved, { app }) => {
      void qc.invalidateQueries({ queryKey: ['bank-applications'] })
      void qc.invalidateQueries({ queryKey: ['bank-connections'] })
      // A new name, by create or rename, may be one that existing connections recorded: they are served by this application now.
      const renamed = app !== undefined && saved.name !== app.name
      const adopted = !app || renamed ? countOf(saved.name) : 0
      const serves = adopted > 0 ? ` It now serves ${adopted} ${adopted === 1 ? 'connection' : 'connections'}.` : ''
      f.saved(app ? `${saved.name} saved.${serves}` : `${saved.name} added.${serves}`, () => onDone(saved, adopted, renamed))
    },
    onError: (e) => {
      if (isVersionConflict(e)) void qc.invalidateQueries({ queryKey: managedKey })
    },
  })
  const f = useSheetForm<ManagedApplication, ApplicationDraft>({
    latest,
    draftOf,
    members: MEMBERS,
    locked: (m, a) => a !== undefined && RECORDED.includes(m) && countOf(a.name) > 0,
    error: mut.error,
    pending: mut.isPending,
    save: mut.tracked,
    onClose,
  })
  const app = f.s
  const d = f.v
  const set = (e: Partial<ApplicationDraft>) => {
    f.set(e)
    setLocal((l) => Object.fromEntries(Object.entries(l).filter(([n]) => !(n in e))))
  }
  const connections = app ? countOf(app.name) : 0
  const pinned = app !== undefined && connections > 0
  // With what a save without an answer would have changed: putting that back is a change to save.
  const patch: Record<string, unknown> = app ? Object.assign({}, ...[...mut.tracked.unanswered.lefts(app.version, app), app].map((x) => buildPatch(x as ManagedApplication, d))) : {}
  const { fields, form } = splitErrors(mut.error, FIELDS)
  const err = mut.error
  const inUse = err instanceof ApiError && err.code === 'bank_application_name_in_use'
  const message = f.conflict ?? (inUse && !pinned ? undefined : form)
  const nameError = local.name ?? (inUse ? NAME_IN_USE : fields.name)

  const submit = () => {
    if (mut.isPending) return
    const l: Record<string, string> = {}
    if (!NAME.test(d.name.trim())) l.name = 'Use 1 to 64 characters: lower-case letters, digits, hyphens and underscores, starting with a letter or digit.'
    if (d.app_id.trim() === '') l.app_id = 'Enter the application id from the provider control panel.'
    if (!app && d.private_key.trim() === '') l.private_key = 'Paste the application’s private key (PEM).'
    setLocal(l)
    if (Object.keys(l).length > 0) return f.refused()
    if (app && Object.keys(patch).length === 0) return
    if (app) return mut.mutate({ app, body: patch })
    const body: Record<string, unknown> = { name: d.name.trim(), mode: d.mode, environment: d.environment, app_id: d.app_id.trim(), enabled: d.enabled, private_key: d.private_key }
    if (d.base_url.trim() !== '') body.base_url = d.base_url.trim()
    mut.mutate({ app, body })
  }
  const plain = { autoCapitalize: 'none', autoComplete: 'off', spellCheck: false } as const
  return (
    <Sheet open onOpenChange={f.onOpenChange}>
      {f.closeQuestion}
      <SheetContent
        title={app ? `Change ${app.name}` : 'Add a bank application'}
        description="Your own Enable Banking application. This is never a bank login. Saving asks you to confirm it is you, unless you signed in recently."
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
            <Button type="submit" disabled={mut.isPending || (app !== undefined && Object.keys(patch).length === 0)}>
              {mut.isPending ? 'Saving…' : app ? 'Save changes' : 'Add application'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormError message={message} />
          {f.changedElsewhere}
          {pinned && (
            <p role="note" className="text-small text-muted-foreground">
              {connections === 1 ? '1 bank connection records' : `${connections} bank connections record`} this application, so its name, mode, environment and application id cannot change. Disable it instead if you need to stop using it.
            </p>
          )}
          {pinned ? (
            <Fixed label="Name">{app.name}</Fixed>
          ) : (
            <Field label="Name" name="name" error={nameError} hint="Connections record this name. Lower-case letters, digits, hyphens and underscores.">
              {(p) => <Input {...p} {...plain} data-autofocus={atKey ? undefined : ''} value={d.name} maxLength={64} readOnly={mut.isPending} onChange={(e) => set({ name: e.target.value })} />}
            </Field>
          )}
          <FieldPair>
            {pinned ? (
              <>
                <Fixed label="Mode">{MODE[app.mode]}</Fixed>
                <Fixed label="Environment">{ENVIRONMENT[app.environment]}</Fixed>
              </>
            ) : (
              <>
                <Field label="Mode" name="mode" error={fields.mode}>
                  {(p) => (
                    <Select {...p} value={d.mode} disabled={mut.isPending} onChange={(e) => set({ mode: e.target.value as ApplicationDraft['mode'] })}>
                      <option value="app">{MODE.app}</option>
                      <option value="developer">{MODE.developer}</option>
                    </Select>
                  )}
                </Field>
                <Field label="Environment" name="environment" error={fields.environment}>
                  {(p) => (
                    <Select {...p} value={d.environment} disabled={mut.isPending} onChange={(e) => set({ environment: e.target.value as ApplicationDraft['environment'] })}>
                      <option value="production">{ENVIRONMENT.production}</option>
                      <option value="sandbox">{ENVIRONMENT.sandbox}</option>
                    </Select>
                  )}
                </Field>
              </>
            )}
          </FieldPair>
          <p className="text-xs text-muted-foreground">App mode is an unrestricted production application. Developer mode is a restricted one that reaches only accounts linked to it. Neither means sandbox.</p>
          {pinned ? (
            <Fixed label="Application id">
              <span className="font-mono text-xs">{app.app_id}</span>
            </Fixed>
          ) : (
            <Field label="Application id" name="app_id" error={local.app_id ?? fields.app_id} hint="A UUID from the Enable Banking control panel.">
              {(p) => <Input {...p} {...plain} value={d.app_id} readOnly={mut.isPending} onChange={(e) => set({ app_id: e.target.value })} />}
            </Field>
          )}
          <Field
            label={app ? 'New private key (optional)' : 'Private key'}
            name="private_key"
            error={local.private_key ?? fields.private_key}
            hint={'PEM, RSA, 2048 bits or more. Sealed when you save and never shown again.' + (app ? ' Leave empty to keep the stored key.' : '')}
          >
            {(p) => (
              <textarea {...p} {...plain} data-secret data-autofocus={atKey || pinned ? '' : undefined} className={areaClass + ' [-webkit-text-security:disc]'} readOnly={mut.isPending} value={d.private_key} onChange={(e) => set({ private_key: e.target.value })} />
            )}
          </Field>
          <Field label="API address (optional)" name="base_url" error={fields.base_url} hint="Leave empty to use the shared Enable Banking address from the banking settings. https only, except on this machine.">
            {(p) => <Input {...p} {...plain} inputMode="url" value={d.base_url} readOnly={mut.isPending} onChange={(e) => set({ base_url: e.target.value })} />}
          </Field>
          <CheckRow
            label="Enabled"
            hint="A disabled application stays listed but cannot start a connection. Its existing connections keep their data and show as Application off until it is turned on again. Their last balances still count."
            error={fields.enabled}
            checked={d.enabled}
            disabled={mut.isPending}
            onChange={(enabled) => set({ enabled })}
          />
          {mut.isPending && (
            <p role="status" className="text-small text-muted-foreground">Not confirmed yet</p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
