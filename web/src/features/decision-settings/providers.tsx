import { useRef, useState } from 'react'
import { CircleOff, KeyRound } from 'lucide-react'
import { ActionsMenu, backTo, type MenuAction } from '@/components/actions-menu'
import { useAnnounce } from '@/components/announcer'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { areaClass } from '@/components/form-parts'
import { Pairs, RecordHead, Records, Settled, Sub } from '@/components/records'
import { Sheet, SheetContent } from '@/components/sheet'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Facts, Flag, SourceChip } from '@/features/settings/shared'
import { formatInstant } from '@/lib/format'
import { useSheetForm } from '@/lib/sheet-form'
import { usePatchDecisionObject, useResetDecisionObject, type Loaded } from './api'
import { explained, isPinned, lines, LockedMember, memberErrors, Origins, PROVIDER_NAME, sameList, taskName } from './shared'
import type { DecisionProviderSettings, ProviderName, TaskName } from './types'
import { NameCell } from './name-cell'

type Row = { name: ProviderName; s: DecisionProviderSettings }
type Tasks = Loaded<'decision-tasks', TaskName>[]

const keySource = (s: DecisionProviderSettings) => (s.api_key_set ? (s.api_key_source ?? s.sources.api_key) : s.sources.api_key)

function KeyState({ s }: { s: DecisionProviderSettings }) {
  if (!s.api_key_set)
    return (
      <>
        <Settled icon={CircleOff} off>No key</Settled>
        <Sub>No task can use it</Sub>
      </>
    )
  const written = s.api_key_set_at ? 'Written ' + formatInstant(s.api_key_set_at) : undefined
  if (s.api_key_state === 'unreadable')
    return (
      <>
        <Flag tone="error">Key unreadable</Flag>
        {written && <Sub>{written}</Sub>}
      </>
    )
  return (
    <>
      <Settled icon={KeyRound}>Key set</Settled>
      {s.api_key_source && s.api_key_source !== 'api' ? <Sub>Set outside Ledger</Sub> : written && <Sub>{written}</Sub>}
    </>
  )
}

/** The tasks that ask this provider, on their main route or as a fallback; not said while a task could not be read. */
function chosenBy(name: ProviderName, tasks: Tasks) {
  if (tasks.some((t) => t.query.isPending)) return <span className="text-muted-foreground">Checking…</span>
  if (tasks.some((t) => !t.query.data)) return <span className="text-muted-foreground">Not known: the tasks could not be loaded</span>
  const used = tasks.filter(({ query: { data: t } }) => t && (t.provider === name || t.fallback.some((r) => r.split(':')[0] === name)))
  return used.length ? used.map((t) => taskName(t.name)).join(', ') : <span className="text-muted-foreground">No task</span>
}

const Upstreams = ({ s }: { s: DecisionProviderSettings }) =>
  s.allowed_upstreams === undefined ? null : (
    <Sub className="[overflow-wrap:anywhere]">{s.allowed_upstreams.length ? 'Forwards only to ' + s.allowed_upstreams.join(', ') : 'No upstream allowed, so no task can use it'}</Sub>
  )

/** The providers and their write-only keys. A key is never shown: only whether one exists, where it comes from and when it was written. */
export function Providers({ rows, tasks, canWrite }: { rows: Row[]; tasks: Tasks; canWrite: boolean }) {
  const [editing, setEditing] = useState<ProviderName | null>(null)
  const [asking, setAsking] = useState<{ what: 'clear' | 'reset'; name: ProviderName } | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const open = rows.find((r) => r.name === editing)
  const ask = (what: 'clear' | 'reset', name: ProviderName) => (trigger: HTMLElement | null) => {
    opener.current = trigger
    setAsking({ what, name })
  }
  const actions = ({ name, s }: Row) => {
    if (!canWrite) return null
    const menu: MenuAction[] = [
      ...(s.api_key_set && s.api_key_source === 'api' ? [{ key: 'clear', label: 'Clear stored key', destructive: true, onSelect: ask('clear', name) }] : []),
      { key: 'reset', label: 'Reset to defaults', onSelect: ask('reset', name) },
    ]
    const add = !s.api_key_set && name !== 'openrouter'
    return (
      <>
        <Button variant="outline" size="sm" aria-label={(add ? 'Add key for ' : 'Edit ') + PROVIDER_NAME[name]} onClick={() => setEditing(name)}>
          {add ? 'Add key' : 'Edit'}
        </Button>
        <ActionsMenu id={'provider-menu-' + name} name={PROVIDER_NAME[name]} actions={menu} />
      </>
    )
  }
  const name = (r: Row, strong = false) => (
    <NameCell strong={strong} onOpen={canWrite ? undefined : () => setEditing(r.name)} sub={<Upstreams s={r.s} />}>
      {PROVIDER_NAME[r.name]}
    </NameCell>
  )
  return (
    <>
      <Records
        caption="Decision providers"
        rows={rows}
        keyOf={(r) => r.name}
        columns={[
          { head: 'Provider', width: 'w-[24%]', cell: (r) => name(r) },
          { head: 'API key', width: 'w-[24%]', cell: (r) => <KeyState s={r.s} /> },
          { head: 'Where it comes from', width: 'w-[18%]', cell: (r) => <SourceChip source={keySource(r.s)} /> },
          { head: 'Chosen by', cell: (r) => chosenBy(r.name, tasks) },
          ...(canWrite ? [{ head: 'Actions', width: 'w-40', actions: true, cell: actions }] : []),
        ]}
        block={(r) => (
          <>
            <RecordHead actions={actions(r)}>{name(r, true)}</RecordHead>
            <Pairs items={[['API key', <KeyState key="k" s={r.s} />], ['Comes from', <SourceChip key="s" source={keySource(r.s)} />], ['Chosen by', chosenBy(r.name, tasks)]]} />
          </>
        )}
      />
      {open && <ProviderSheet key={open.name} row={open} tasks={tasks} canWrite={canWrite} onClose={() => setEditing(null)} />}
      {rows.map((r) => (
        <Confirmations key={r.name} row={r} what={asking?.name === r.name ? asking.what : null} onClose={() => setAsking(null)} onCloseAutoFocus={(e) => backTo(opener.current)() && e.preventDefault()} />
      ))}
    </>
  )
}

function Confirmations({ row: { name, s }, what, onClose, onCloseAutoFocus }: { row: Row; what: 'clear' | 'reset' | null; onClose: () => void; onCloseAutoFocus: (e: Event) => void }) {
  const patch = usePatchDecisionObject('decision-providers', name)
  const reset = useResetDecisionObject('decision-providers', name)
  const announce = useAnnounce()
  const label = PROVIDER_NAME[name]
  return (
    <>
      <ConfirmDialog
        open={what === 'clear'}
        onOpenChange={(o) => !o && onClose()}
        onCloseAutoFocus={onCloseAutoFocus}
        title={'Clear the ' + label + ' key?'}
        description="The stored key is removed. Tasks that use this provider stop working until a key is written again, and the server refuses to clear it while an enabled task uses the provider. Consent records are not changed. This asks for a recent sign-in."
        confirmLabel="Clear key"
        destructive
        onConfirm={async () => {
          await explained(patch.mutateAsync({ version: s.version, patch: { api_key: null } }))
          announce(label + ' key cleared.')
        }}
      />
      <ConfirmDialog
        open={what === 'reset'}
        onOpenChange={(o) => !o && onClose()}
        onCloseAutoFocus={onCloseAutoFocus}
        title={'Reset ' + label + ' to its defaults?'}
        description="Every value stored here is removed, the stored key included; values set by configuration stay. Tasks that use this provider stop working until a key is written again. This asks for a recent sign-in."
        confirmLabel="Reset"
        onConfirm={async () => {
          await explained(reset.mutateAsync(s.version))
          announce(label + ' reset to its defaults.')
        }}
      />
    </>
  )
}

function ProviderSheet({ row, tasks, canWrite, onClose }: { row: Row; tasks: Tasks; canWrite: boolean; onClose: () => void }) {
  const label = PROVIDER_NAME[row.name]
  const patch = usePatchDecisionObject('decision-providers', row.name)
  const f = useSheetForm({ latest: row.s, error: patch.error })
  const s = f.s!
  const [key, setKey] = useState('')
  const [typed, setTyped] = useState<string>()
  const router = s.allowed_upstreams !== undefined
  const upstreams = typed ?? (s.allowed_upstreams ?? []).join('\n')
  const keyLocked = !canWrite || isPinned(s, 'api_key')
  const upLocked = !canWrite || isPinned(s, 'allowed_upstreams')
  const { fields, form } = memberErrors(patch.error, [...(keyLocked ? [] : ['api_key']), ...(router && !upLocked ? ['allowed_upstreams'] : [])])
  const body: Record<string, unknown> = {}
  if (key !== '' && !keyLocked) body.api_key = key
  if (router && !upLocked && !sameList(lines(upstreams), s.allowed_upstreams ?? [])) body.allowed_upstreams = lines(upstreams)
  const dirty = Object.keys(body).length > 0
  // What the sheet was opened for: a save makes the key exist before the sheet has closed.
  const [adds] = useState(!s.api_key_set && !router && !keyLocked)
  const editable = !keyLocked || (router && !upLocked)
  return (
    <Sheet open onOpenChange={(o) => !o && !patch.isPending && onClose()}>
      <SheetContent
        title={!canWrite ? label : adds ? 'Add a key for ' + label : 'Edit ' + label}
        description={editable ? 'Saving asks you to confirm it is you, unless you signed in recently.' : 'Decision provider'}
        form={
          editable
            ? {
                ref: f.formRef,
                onSubmit: (e) => {
                  e.preventDefault()
                  if (dirty && !patch.isPending) patch.mutate({ version: s.version, patch: body }, { onSuccess: () => f.saved(label + ' saved.', onClose) })
                },
              }
            : undefined
        }
        footer={
          editable ? (
            <>
              <Button type="button" variant="outline" disabled={patch.isPending} onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={!dirty || patch.isPending}>{patch.isPending ? 'Saving…' : 'Save changes'}</Button>
            </>
          ) : (
            <Button type="button" variant="outline" onClick={onClose}>Close</Button>
          )
        }
      >
        <div className="space-y-4">
          <FormError message={form} />
          <Facts
            items={[
              ['Current key', <KeyState key="k" s={s} />],
              ['Comes from', <SourceChip key="s" source={keySource(s)} />],
              ['Chosen by', chosenBy(row.name, tasks)],
            ]}
          />
          {keyLocked ? (
            canWrite && <p className="text-xs text-muted-foreground">The key is set by configuration and cannot be changed here.</p>
          ) : (
            <Field label={adds ? 'API key' : 'New API key'} name="api_key" error={fields.api_key} hint={'Sealed when you save and never shown again.' + (s.api_key_set ? ' Leave empty to keep the current key.' : '')}>
              {(p) => <Input {...p} data-autofocus type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />}
            </Field>
          )}
          {router &&
            (upLocked ? (
              <LockedMember label="Allowed upstream providers" name="allowed_upstreams" s={s}>
                {s.allowed_upstreams!.join(', ') || 'None, so no task may use OpenRouter'}
              </LockedMember>
            ) : (
              <Field label="Allowed upstream providers" name="allowed_upstreams" error={fields.allowed_upstreams} hint="One per line. OpenRouter may forward only to these. Empty means no task may use OpenRouter.">
                {(p) => <textarea {...p} rows={3} spellCheck={false} autoCapitalize="none" value={upstreams} onChange={(e) => setTyped(e.target.value)} className={areaClass} />}
              </Field>
            ))}
          <Origins s={s} members={[['api_key', 'API key'], ...(router ? [['allowed_upstreams', 'Allowed upstream providers'] as [string, string]] : [])]} />
          {patch.isPending && <p role="status" className="text-small text-muted-foreground">Not saved yet</p>}
        </div>
      </SheetContent>
    </Sheet>
  )
}
