import { useId, useRef, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, splitErrors } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { formatInstant } from '@/lib/format'
import { isVersionConflict, useOptimisticSave } from '@/lib/optimistic-save'
import { useAnnounce } from '@/components/announcer'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, Dialog, DialogContent } from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { Notice } from '@/components/notice'
import { QueryState } from '@/components/query-state'
import { StatusBadge } from '@/components/status-badge'
import { Mono } from '@/components/mono'
import { groupKey, patchGroup, resetGroup, settingsKey, useSettingsGroup, type PatchVars } from './api'
import { GuardHelp, PasswordGuardNote, RotationSteps } from './signin-guide'
import { groupDef, type GroupDef, type MemberDef } from './registry'
import { ApplyBadge, isLayer, SOURCE_LABEL } from './shared'
import type { SettingsGroup, SettingsSource } from './types'
import { AfterTitle } from '@/components/shell/header-slots'

type Draft = Record<string, string | boolean>
const isSecret = (m: MemberDef) => m.kind === 'secret' || m.kind === 'secret-multiline'
const asText = (v: unknown): string | boolean => (typeof v === 'boolean' ? v : v === null || v === undefined ? '' : Array.isArray(v) ? v.join(', ') : String(v))
const secretInfo = (g: SettingsGroup, m: MemberDef) => ({
  set: g[m.name + '_set'] === true,
  source: g[m.name + '_source'] as SettingsSource | undefined,
  state: g[m.name + '_state'] as 'ok' | 'unreadable' | undefined,
  setAt: g[m.name + '_set_at'] as string | null | undefined,
})

/** The changed members as a merge patch, and what is wrong with the edits. Secrets are written through their own dialog, never here. */
function buildPatch(def: GroupDef, g: SettingsGroup, draft: Draft) {
  const patch: Record<string, unknown> = {}
  const errors: Record<string, string> = {}
  for (const m of def.members) {
    if (isSecret(m) || !(m.name in draft) || g.pinned.includes(m.name)) continue
    const value = draft[m.name]!
    if (value === asText(g[m.name])) continue
    if (typeof value === 'boolean') {
      patch[m.name] = value
      continue
    }
    const text = m.kind === 'pem' ? value : value.trim()
    if (text.trim() === '') {
      // Clearing removes the stored value; a value that is not stored here has nothing to remove.
      if (g.sources[m.name] === 'api') patch[m.name] = null
      else errors[m.name] = `This value comes from ${g.sources[m.name] ? SOURCE_LABEL[g.sources[m.name]!] : 'configuration or the default'}; set a value instead.`
    } else if (m.kind === 'list') {
      patch[m.name] = text.split(/[\s,]+/).filter(Boolean)
    } else if (m.kind === 'int') {
      if (/^\d+$/.test(text)) patch[m.name] = Number(text)
      else errors[m.name] = 'Enter a whole number.'
    } else patch[m.name] = text
  }
  return { patch, errors }
}

export function SettingsGroupPage({ name }: { name: string }) {
  const def = groupDef(name)
  if (!def) {
    return (
      <section className="space-y-3">
        <h1 className="text-2xl font-semibold">Settings group not found</h1>
        <p className="text-muted-foreground">Ledger has no settings group called <Mono>{name}</Mono> in this screen.</p>
        <AfterTitle />
        <Link to="/admin/settings" className="underline">Back to settings</Link>
      </section>
    )
  }
  return <GroupPage def={def} />
}

function GroupPage({ def }: { def: GroupDef }) {
  const q = useSettingsGroup(def.name)
  return (
    <section className="space-y-4" aria-labelledby="settings-title">
      <nav aria-label="Breadcrumb" className="text-sm">
        <Link to="/admin/settings" className="underline">Settings</Link>
      </nav>
      <h1 id="settings-title" tabIndex={-1} className="text-2xl font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{def.title} settings</h1>
      <p className="text-sm text-muted-foreground">{def.summary}</p>
      <AfterTitle />
      <QueryState query={q} label={`${def.title.toLowerCase()} settings`}>{(g) => <GroupForm def={def} g={g} />}</QueryState>
    </section>
  )
}

function GroupForm({ def, g }: { def: GroupDef; g: SettingsGroup }) {
  const qc = useQueryClient()
  const me = useMe()
  const canWrite = holds(me.data?.grants, def.grant + ':write')
  const [draft, setDraft] = useState<Draft>({})
  const [local, setLocal] = useState<Record<string, string>>({})
  /** A save waiting for the person to confirm a change of the reporting zone. */
  const [asking, setAsking] = useState<{ vars: PatchVars; from: string; to: string } | null>(null)
  const [secretFor, setSecretFor] = useState<MemberDef | null>(null)
  const [clearing, setClearing] = useState<MemberDef | null>(null)
  const [resetting, setResetting] = useState(false)
  /** The members the last save cleared, to say where each one now comes from. */
  const [cleared, setCleared] = useState<string[]>([])
  const zoneConfirmed = useRef(false)
  /** A save that turns password sign-in off, waiting for the person to confirm it. */
  const [askingOff, setAskingOff] = useState<PatchVars | null>(null)
  const offConfirmed = useRef(false)
  // Single sign-on credentials cannot change while password sign-in is off (ADR-0066 point 19a); the oidc page reads that from the auth group.
  const authQ = useSettingsGroup('auth', def.name === 'oidc')
  const passwordOn = def.name === 'auth' ? g['password.enabled'] === true : authQ.data ? authQ.data['password.enabled'] === true : undefined
  const locked = (m: MemberDef) => def.name === 'oidc' && m.credential === true && passwordOn === false
  /** Set once a Clear or Reset succeeded: only then did the action take away what opened its dialog. */
  const clearedSecret = useRef<string | null>(null)
  const resetDone = useRef(false)
  const statusRef = useRef<HTMLSpanElement>(null)
  const staleConflict = (e: unknown) => {
    // A conflict means the loaded version is old: reload it, so the retry sends the current If-Match.
    if (!isVersionConflict(e)) throw e
    void qc.invalidateQueries({ queryKey: groupKey(def.name) })
    throw new Error('These settings were changed elsewhere. The latest values have been loaded; try again.')
  }
  /** Where focus goes when a dialog closes after an action removed what opened it: never a disabled button or the page body. */
  const focusAfter = (e: Event, target: () => HTMLElement | null | undefined) => {
    const el = target() ?? document.getElementById('settings-title')
    if (!el) return
    e.preventDefault()
    el.focus()
  }

  const save = useOptimisticSave<PatchVars, SettingsGroup, SettingsGroup>({
    queryKey: groupKey(def.name),
    mutationFn: (v) => patchGroup(def.name, v),
    reconcile: (_c, server) => server,
    onSaved: () => {
      setDraft({})
      void qc.invalidateQueries({ queryKey: [...settingsKey, 'list'] })
      // A new zone or currency changes what other screens show.
      if (def.name === 'reporting') void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'settings' && q.queryKey[0] !== 'session' && q.queryKey[0] !== 'me' })
    },
    messages: {
      saved: (s) => (s.apply_state.state === 'failed' ? `${def.title} settings saved, but not applied (${s.apply_state.code ?? 'apply_failed'}).` : `${def.title} settings saved.`),
      failed: (e) => (e instanceof ApiError && e.code === 'reclassification_required' ? '' : `Not saved: ${e.message}`),
    },
  })

  const { patch, errors } = buildPatch(def, g, draft)
  const dirty = Object.keys(patch).length > 0 || Object.keys(errors).length > 0
  const known = def.members.flatMap((m) => [m.name, def.prefix + m.name])
  const server = splitErrors(save.phase === 'failed' ? save.error : undefined, known)
  const fieldError = (m: MemberDef) => local[m.name] ?? server.fields[m.name] ?? server.fields[def.prefix + m.name]
  const err = save.phase === 'failed' ? save.error : undefined
  // The server asks for the confirmation itself when a write changes the zone in a way this form did not foresee (removing a stored zone).
  const ask = err instanceof ApiError && err.code === 'reclassification_required' ? err.reclassification : undefined
  const conflict = isVersionConflict(err)
  const formMessage = conflict
    ? 'These settings were changed elsewhere. The latest values have been loaded and your edits are kept; review them and save again.'
    : ask
      ? undefined
      : server.form

  const submit = () => {
    setLocal(errors)
    if (Object.keys(errors).length > 0 || Object.keys(patch).length === 0) return
    const vars: PatchVars = { version: g.version, patch }
    setCleared(Object.keys(patch).filter((k) => patch[k] === null))
    if (def.name === 'reporting' && 'timezone' in patch) {
      setAsking({ vars, from: String(g.timezone ?? ''), to: patch.timezone === null ? 'the zone captured at the first start' : String(patch.timezone) })
      return
    }
    if (def.name === 'auth' && patch['password.enabled'] === false) {
      setAskingOff(vars)
      return
    }
    save.save(vars)
  }
  const confirmZone = (vars: PatchVars) => {
    setAsking(null)
    zoneConfirmed.current = true
    save.save({ ...vars, reclassify: true })
  }
  const firstUnreadable = def.members.find((m) => isSecret(m) && secretInfo(g, m).state === 'unreadable')?.name
  const storedAny = def.members.some((m) => (isSecret(m) ? secretInfo(g, m).source === 'api' : g.sources[m.name] === 'api'))
  const pending = save.phase === 'pending'

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-border bg-surface p-3 text-sm">
        <ApplyBadge state={g.apply_state} detailed />
        <span className="text-muted-foreground">
          Version {g.version}. {g.updated_at ? <>Last stored {formatInstant(g.updated_at)}.</> : 'Nothing stored here yet: the values come from configuration and defaults.'}
        </span>
      </div>
      {g.apply_state.state === 'failed' && (
        <p role="alert" className="rounded-md border border-status-error bg-status-error-bg p-3 text-sm text-status-error">
          The last change is stored but Ledger could not apply it{g.apply_state.code ? <> (<Mono>{g.apply_state.code}</Mono>)</> : null}. The component this group controls may be off.
          Check the values, or write the secret again if one is unreadable, then save.
        </p>
      )}
      {g.apply_state.state === 'restart_required' && <Notice>The stored values are valid but take effect only at the next start of Ledger.</Notice>}
      {def.caution && <Notice>{def.caution}</Notice>}
      {def.members.some((m) => m.sensitive) && (
        <p className="text-xs text-muted-foreground">Settings marked Sensitive send data out or affect sign-in: saving one asks you to confirm it is you again if you have not signed in recently.</p>
      )}
      {def.name === 'auth' && <PasswordGuardNote />}
      {def.name === 'oidc' && passwordOn === false && (
        <Notice role="alert">
          Password sign-in is off, so the client ID, client secret, redirect URL and scopes cannot be changed here. Follow the steps below: turn password sign-in on first.
        </Notice>
      )}
      {def.name === 'oidc' && <RotationSteps passwordOn={passwordOn} ssoOn={g.enabled === true && canWrite} />}
      {!canWrite && <p className="text-sm text-muted-foreground">You can read these settings but not change them.</p>}

      <form
        className="space-y-5"
        noValidate
        aria-label={`${def.title} settings`}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <FormError message={formMessage} />
        <GuardHelp error={err} />
        {def.members.map((m) =>
          isSecret(m) ? (
            <SecretRow key={m.name} m={m} g={g} canWrite={canWrite && !locked(m)} alert={g.apply_state.state !== 'failed' && m.name === firstUnreadable} onSet={() => setSecretFor(m)} onClear={() => setClearing(m)} />
          ) : (
            <MemberField
              key={m.name}
              m={m}
              g={g}
              value={draft[m.name] ?? asText(g[m.name])}
              disabled={!canWrite || g.pinned.includes(m.name) || locked(m)}
              error={fieldError(m)}
              onChange={(v) => {
                setDraft((d) => ({ ...d, [m.name]: v }))
                setLocal((l) => Object.fromEntries(Object.entries(l).filter(([k]) => k !== m.name)))
              }}
            />
          ),
        )}
        {canWrite && (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={!dirty || pending}>
              {pending ? 'Saving…' : 'Save changes'}
            </Button>
            <Button type="button" variant="outline" disabled={!dirty || pending} onClick={() => { setDraft({}); setLocal({}); save.discard() }}>
              Discard changes
            </Button>
            <span ref={statusRef} tabIndex={-1} role="status" className="flex items-center gap-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              {pending && <StatusBadge status="pending" />}
              {save.phase === 'failed' && !ask && <StatusBadge status="save_failed" />}
              {save.phase === 'saved' && !dirty && (
                <span>
                  Saved.
                  {cleared.map((n) => {
                    const m = def.members.find((x) => x.name === n)
                    const src = g.sources[n]
                    return m && src ? ` ${m.label} now comes from ${SOURCE_LABEL[src]}.` : ''
                  })}
                </span>
              )}
              {dirty && save.phase !== 'pending' && <span className="text-muted-foreground">Unsaved changes.</span>}
            </span>
          </div>
        )}
      </form>

      {canWrite && storedAny && (
        <div className="space-y-1 border-t border-border pt-3">
          <Button variant="outline" data-reset-button onClick={() => setResetting(true)}>Reset stored values</Button>
          <p className="text-xs text-muted-foreground">Removes every value and secret stored here. Values set by configuration are kept and the rest fall back to configuration or the defaults.</p>
        </div>
      )}

      <ZoneDialog
        open={asking !== null || ask !== undefined}
        from={asking?.from ?? ask?.current ?? ''}
        to={asking?.to ?? ask?.resulting ?? ''}
        onCloseAutoFocus={(e) => {
          if (!zoneConfirmed.current) return // cancelled: focus goes back to where it was, the form is unchanged
          zoneConfirmed.current = false
          focusAfter(e, () => statusRef.current)
        }}
        onCancel={() => {
          setAsking(null)
          save.discard()
        }}
        onConfirm={() => {
          const vars = asking?.vars ?? save.vars
          if (vars) confirmZone(vars)
        }}
      />
      <AlertDialog open={askingOff !== null} onOpenChange={(o) => !o && setAskingOff(null)}>
        <AlertDialogContent
          title="Turn off password sign-in?"
          onCloseAutoFocus={(e) => {
            if (!offConfirmed.current) return // cancelled: focus goes back to where it was
            offConfirmed.current = false
            focusAfter(e, () => statusRef.current)
          }}
          description={
            <>
              Nobody will be able to sign in with a password. Ledger checks first that single sign-on works for you and refuses the change when it does not, so you cannot lock yourself out.
              If something goes wrong later, set <Mono>LEDGER_AUTH_PASSWORD_ENABLED=true</Mono> in the environment and restart, or run <Mono>ledger auth recovery-sign-in</Mono> on the host.
            </>
          }
        >
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialogCancel asChild>
              <Button variant="outline">Keep password sign-in</Button>
            </AlertDialogCancel>
            <Button
              onClick={() => {
                const vars = askingOff
                setAskingOff(null)
                offConfirmed.current = true
                if (vars) save.save(vars)
              }}
            >
              Turn off password sign-in
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {secretFor && <SecretDialog def={def} m={secretFor} g={g} onClose={() => setSecretFor(null)} />}
      <ConfirmDialog
        open={clearing !== null}
        onOpenChange={(o) => !o && setClearing(null)}
        title={`Clear ${clearing?.label ?? 'the secret'}?`}
        description="The stored secret is removed. The feature that uses it stops working until you set a new one."
        confirmLabel="Clear secret"
        onCloseAutoFocus={(e) => {
          // The Clear button is gone once the secret is unset: its row's Set button takes focus. After a cancel the opener is still there and keeps it.
          const name = clearedSecret.current
          clearedSecret.current = null
          if (name) focusAfter(e, () => document.querySelector<HTMLElement>(`[data-secret-row="${name}"] button`))
        }}
        onConfirm={async () => {
          let s: SettingsGroup
          try {
            s = await patchGroup(def.name, { version: g.version, patch: { [clearing!.name]: null } })
          } catch (e) {
            return staleConflict(e)
          }
          clearedSecret.current = clearing!.name
          qc.setQueryData(groupKey(def.name), s)
          void qc.invalidateQueries({ queryKey: settingsKey })
        }}
      />
      <ConfirmDialog
        open={resetting}
        onOpenChange={setResetting}
        title={`Reset ${def.title.toLowerCase()} settings?`}
        description={
          def.name === 'reporting'
            ? 'Every value and secret stored here is removed. If a reporting zone was stored here, the zone falls back to the configured or captured one, which reclassifies due dates and monthly views. Confirming here confirms that reclassification.'
            : 'Every value and secret stored here is removed. Values set by configuration are kept.'
        }
        confirmLabel="Reset stored values"
        onCloseAutoFocus={(e) => {
          if (!resetDone.current) return // cancelled: the opener keeps focus
          resetDone.current = false
          focusAfter(e, () => document.querySelector<HTMLElement>('[data-reset-button]'))
        }}
        onConfirm={async () => {
          let s: SettingsGroup
          try {
            s = await resetGroup(def.name, { version: g.version, reclassify: def.name === 'reporting' })
          } catch (e) {
            return staleConflict(e)
          }
          resetDone.current = true
          qc.setQueryData(groupKey(def.name), s)
          setDraft({})
          void qc.invalidateQueries({ queryKey: settingsKey })
        }}
      />
    </div>
  )
}

function ZoneDialog({ open, from, to, onCancel, onConfirm, onCloseAutoFocus }: { open: boolean; from: string; to: string; onCancel: () => void; onConfirm: () => void; onCloseAutoFocus: (e: Event) => void }) {
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <AlertDialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        title="Change the reporting zone?"
        description={
          <>
            The reporting zone moves from <Mono>{from || 'the current zone'}</Mono> to <Mono>{to}</Mono>. This reclassifies due dates and the monthly views: a due date near midnight can fall on another day, and in another month.
            The change is recorded in the audit log with your identity, and applies from the next request. Work already running finishes in the zone it started with.
          </>
        }
      >
        <div className="flex flex-wrap justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button variant="outline">Keep the current zone</Button>
          </AlertDialogCancel>
          <Button onClick={onConfirm}>Change zone and reclassify</Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function SourceNote({ m, g }: { m: MemberDef; g: SettingsGroup }): ReactNode {
  const src = g.sources[m.name]
  const pinned = g.pinned.includes(m.name)
  return (
    <span data-source={src}>
      Source: <strong>{src ? SOURCE_LABEL[src] : 'unknown'}</strong>
      {pinned && <> (pinned: set by configuration, so it cannot be changed here; change it there and restart Ledger)</>}
      {!pinned && src === 'captured' && <> (kept in the database; saving a zone here replaces it)</>}
      {m.sensitive && <> · Sensitive</>}
    </span>
  )
}

const area =
  'min-h-24 w-full rounded-md border border-border-control bg-surface px-3 py-2 font-mono text-xs text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 aria-[invalid=true]:border-status-error'

function MemberField({ m, g, value, disabled, error, onChange }: { m: MemberDef; g: SettingsGroup; value: string | boolean; disabled: boolean; error?: string; onChange: (v: string | boolean) => void }) {
  const uid = useId()
  const hint = (
    <>
      {m.hint && <>{m.hint} </>}
      {g.sources[m.name] === 'api' && m.kind !== 'bool' && m.kind !== 'enum' && !disabled && <>Clear to fall back to configuration or the default. </>}
      <SourceNote m={m} g={g} />
    </>
  )
  if (m.kind === 'bool') {
    const hintId = uid + '-hint'
    const errId = uid + '-error'
    return (
      <div className="space-y-1">
        <label className="flex min-h-9 items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            className="size-5"
            name={m.name}
            checked={value === true}
            disabled={disabled}
            aria-describedby={error ? hintId + ' ' + errId : hintId}
            aria-invalid={error ? true : undefined}
            onChange={(e) => onChange(e.target.checked)}
          />
          {m.label}
        </label>
        <p id={hintId} className="text-xs text-muted-foreground">{hint}</p>
        {error && <p id={errId} className="text-xs font-medium text-status-error">{error}</p>}
      </div>
    )
  }
  return (
    <Field label={m.label} name={m.name} hint={hint} error={error}>
      {(p) => {
        const text = String(value)
        if (m.kind === 'enum')
          return (
            <Select {...p} value={text} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
              {m.options!.map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </Select>
          )
        if (m.kind === 'pem') return <textarea {...p} className={area} spellCheck={false} autoCapitalize="none" value={text} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
        return (
          <>
            <Input
              {...p}
              value={text}
              disabled={disabled}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              inputMode={m.kind === 'int' ? 'numeric' : m.kind === 'url' ? 'url' : undefined}
              list={m.kind === 'zone' ? uid + '-zones' : undefined}
              onChange={(e) => onChange(e.target.value)}
            />
            {m.kind === 'zone' && (
              <datalist id={uid + '-zones'}>
                {zones().map((z) => (
                  <option key={z} value={z} />
                ))}
              </datalist>
            )}
          </>
        )
      }}
    </Field>
  )
}

let zoneCache: string[] | undefined
function zones(): string[] {
  if (zoneCache) return zoneCache
  try {
    zoneCache = (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone')
  } catch {
    zoneCache = []
  }
  return zoneCache
}

/** A write-only secret: its state and where it comes from, never its value. */
function SecretRow({ m, g, canWrite, alert, onSet, onClear }: { m: MemberDef; g: SettingsGroup; canWrite: boolean; /** Announce the unreadable state: false when the group's own failure alert already does. */ alert: boolean; onSet: () => void; onClear: () => void }) {
  const id = useId()
  const s = secretInfo(g, m)
  const pinned = g.pinned.includes(m.name) || isLayer(s.source)
  return (
    <div role="group" aria-labelledby={id + '-label'} data-secret-row={m.name} className="space-y-2 rounded-md border border-border bg-surface p-3">
      <p id={id + '-label'} className="text-sm font-medium">{m.label}</p>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        {s.state === 'unreadable' ? <StatusBadge status="error" label="Unreadable" /> : s.set ? <StatusBadge status="fresh" label="Set" /> : <StatusBadge status="never_fetched" label="Not set" />}
        <span className="text-xs text-muted-foreground">
          The value is never shown. {s.set && s.source ? <>Source: <strong>{SOURCE_LABEL[s.source]}</strong>{s.source === 'api' && s.setAt ? <>, written {formatInstant(s.setAt)}</> : null}. </> : null}
          {m.sensitive && 'Sensitive.'}
        </span>
      </p>
      {s.state === 'unreadable' && (
        <p role={alert ? 'alert' : undefined} className="text-sm text-status-error">
          The stored value cannot be opened with the current encryption key, so it is not used and nothing falls back to another source. Replace it to repair this
          (an administrator can also run <Mono>ledger settings reseal</Mono> on the host after a key change).
        </p>
      )}
      {pinned && s.set && <p className="text-xs text-muted-foreground">Set by configuration, so it cannot be changed here; change it there and restart Ledger.</p>}
      {canWrite && !pinned && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" aria-label={`${s.set ? 'Replace' : 'Set'} ${m.label}`} onClick={onSet}>
            {s.set ? 'Replace' : 'Set'}
          </Button>
          {s.set && (
            <Button type="button" variant="outline" size="sm" aria-label={`Clear ${m.label}`} onClick={onClear}>
              Clear
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/** Writes a secret. The value lives only in this dialog's state, is never rendered back and is dropped when the dialog closes. */
function SecretDialog({ def, m, g, onClose }: { def: GroupDef; m: MemberDef; g: SettingsGroup; onClose: () => void }) {
  const qc = useQueryClient()
  const announce = useAnnounce()
  const [value, setValue] = useState('')
  const [local, setLocal] = useState<string>()
  const mut = useMutation({
    gcTime: 0,
    mutationFn: (v: string) => patchGroup(def.name, { version: g.version, patch: { [m.name]: v } }),
    onSuccess: async (s) => {
      qc.setQueryData(groupKey(def.name), s)
      void qc.invalidateQueries({ queryKey: settingsKey })
      announce(`${m.label} saved.`)
      onClose()
    },
    onError: (e) => {
      if (isVersionConflict(e)) void qc.invalidateQueries({ queryKey: groupKey(def.name) })
    },
  })
  const { fields, form } = splitErrors(mut.error, [m.name, def.prefix + m.name])
  const message = isVersionConflict(mut.error) ? 'These settings were changed elsewhere. The latest values have been loaded; try again.' : form
  const had = secretInfo(g, m).set
  return (
    <Dialog open onOpenChange={(o) => !o && !mut.isPending && onClose()}>
      <DialogContent title={`${had ? 'Replace' : 'Set'} ${m.label}`} description="The value is sealed and stored, and is never shown again. It is sent only to the service this setting configures.">
        <form
          className="space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            if (value === '') return setLocal('Enter a value.')
            setLocal(undefined)
            mut.mutate(value)
          }}
        >
          <FormError message={message} />
          <GuardHelp error={mut.error} />
          <Field label={m.label} name={m.name} error={local ?? fields[m.name] ?? fields[def.prefix + m.name]}>
            {(p) =>
              m.kind === 'secret-multiline' ? (
                <textarea {...p} className={area + ' [-webkit-text-security:disc]'} autoFocus autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} />
              ) : (
                <Input {...p} type="password" autoFocus autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} />
              )
            }
          </Field>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={mut.isPending}>Cancel</Button>
            <Button type="submit" disabled={mut.isPending}>
              {mut.isPending ? 'Saving…' : 'Save secret'}
            </Button>
          </div>
          {mut.isPending && <p role="status"><StatusBadge status="pending" /></p>}
        </form>
      </DialogContent>
    </Dialog>
  )
}
