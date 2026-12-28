import { useId, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { changedSince, type Standing } from '@/lib/saves'
import { CircleOff, ShieldCheck, TriangleAlert } from 'lucide-react'
import { ActionsMenu, backTo } from '@/components/actions-menu'
import { useAnnounce } from '@/components/announcer'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { areaClass, CheckRow, FieldGroup, FieldPair } from '@/components/form-parts'
import { Pairs, RecordHead, Records, Settled, Sub } from '@/components/records'
import { Sheet, SheetContent } from '@/components/sheet'
import { Switch } from '@/components/switch'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Flag } from '@/features/settings/shared'
import { formatCount } from '@/lib/format'
import { cn } from '@/lib/utils'
import { sameDecimal, sameDuration, type Same } from '@/lib/same-value'
import { useSheetForm, type FormMembers } from '@/lib/sheet-form'
import { decisionObjectPath, decisionSettingsKey, usePatchDecisionObject, useResetDecisionObject } from './api'
import { NameCell } from './name-cell'
import { atDefaults, explained, fieldNames, isPinned, lines, LockedMember, memberErrors, NEVER_SENT, Origins, PROVIDER_NAME, providerName, sameList, sameSet, SENDABLE_FIELDS, TASK_NAME, TASK_TEXT } from './shared'
import { PROVIDERS, type DecisionConsent, type DecisionTaskSettings, type TaskName } from './types'

type Row = { name: TaskName; s: DecisionTaskSettings }
/** The consents read so far; `complete` once all are, so "none" is only said about the whole list. */
export interface ConsentList {
  items: DecisionConsent[]
  complete: boolean
  failed: boolean
}

const DEFAULT_FLOOR = '0.90'
const floorOf = (s: DecisionTaskSettings) => s.auto_apply_min_confidence || DEFAULT_FLOOR

/** What the active consent for one route's provider and this task says about the fields that route sends. */
function Coverage({ route, fields, task, on, consents }: { route: string; fields: string[]; task: TaskName; on: boolean; consents: ConsentList }) {
  const provider = route.split(':')[0]!
  const active = consents.items.find((c) => c.state === 'active' && c.provider === provider && c.purpose === task)
  // An older list can miss a consent that was revoked since, so it proves nothing either way.
  if (consents.failed) return <Sub>Consent not checked: the consents could not be {consents.complete ? 'refreshed' : 'loaded'}</Sub>
  if (!active && !consents.complete) return <Sub>Checking the consent…</Sub>
  const missing = active ? fields.filter((f) => !active.fields.includes(f)) : []
  if (active && missing.length === 0) return <Settled icon={ShieldCheck}>Consent covers this</Settled>
  const problem = active ? 'Consent lacks ' + fieldNames(missing) + ': refused' : 'No active consent: nothing is sent'
  // While the task is off nothing is refused yet, so it is said without the amber.
  return on ? <Flag tone="stale" icon={TriangleAlert}>{problem}</Flag> : <Settled icon={TriangleAlert} off>{problem}</Settled>
}

const sent = (fields: string[]) => (fields.length ? fieldNames(fields) : 'No fields')

/**
 * What would leave the process for this task, against the consent on record. The fields come only from the API's
 * effective_fields_by_route (the runner's own computation); a server that omits it gives an unknown state, never a guess.
 */
export function Sends({ task, s, consents }: { task: TaskName; s: DecisionTaskSettings; consents: ConsentList }) {
  if (!s.provider) return <span data-testid="send-summary"><Sub>Nothing is sent</Sub></span>
  const routes = s.effective_fields_by_route
  const main = routes?.[0]
  if (!routes || !main)
    return (
      <span data-testid="send-summary" role="status">
        <span className="block text-small font-medium">Fields sent: unknown</span>
        <Sub>This server did not report them, so no consent was checked</Sub>
      </span>
    )
  // Fallbacks that send the same fields under a consent of their own need no line each: one tick speaks for them all.
  const covered = (r: { route: string; fields: string[] }) => consents.items.some((c) => c.state === 'active' && c.provider === r.route.split(':')[0] && c.purpose === task && r.fields.every((f) => c.fields.includes(f)))
  const alike = routes.every((r) => sameSet(r.fields, main.fields) && (consents.failed || covered(r)))
  return (
    <div data-testid="send-summary" className="space-y-1.5">
      {(alike ? [main] : routes).map((r, i) => (
        <div key={r.route + i} data-route={r.route}>
          {i > 0 && <Sub className="[overflow-wrap:anywhere]">Then to {r.route}:</Sub>}
          <span data-fields className="block text-small">{(s.enabled ? '' : 'When on: ') + sent(r.fields)}</span>
          <span className="mt-1 block text-xs">
            <Coverage route={r.route} fields={r.fields} task={task} on={s.enabled} consents={consents} />
          </span>
        </div>
      ))}
    </div>
  )
}

function Asks({ s }: { s: DecisionTaskSettings }) {
  if (!s.provider) return <span className="text-muted-foreground">Not chosen</span>
  return (
    <>
      <span className="font-mono text-xs [overflow-wrap:anywhere]">{s.provider + (s.model ? ':' + s.model : '')}</span>
      {!(PROVIDERS as readonly string[]).includes(s.provider) && <Sub>Unavailable: this build has no such provider</Sub>}
      {!s.model && <Sub>No model chosen</Sub>}
      {s.fallback.map((r) => (
        <Sub key={r} className="[overflow-wrap:anywhere]">Then {r}</Sub>
      ))}
    </>
  )
}

const OnOff = ({ on }: { on: boolean }) => (on ? <Settled>On</Settled> : <Settled icon={CircleOff} off>Off</Settled>)

const Limits = ({ task, s }: Record<'s', DecisionTaskSettings> & { task: TaskName }) => (
  <>
    <span className="block text-small tabular-nums">
      {formatCount(s.monthly_requests)} a month · {s.timeout} · {s.retries === 0 ? 'no retry' : s.retries === 1 ? '1 retry' : s.retries + ' retries'}
    </span>
    {task === 'categorisation' && s.auto_apply && <Sub>Applies at {floorOf(s)} confidence or more</Sub>}
  </>
)

/** The four decision tasks: whether each asks, whom, what it sends against the consents, and its limits. */
export function Tasks({ rows, consents, canWrite }: { rows: Row[]; consents: ConsentList; canWrite: boolean }) {
  const [editing, setEditing] = useState<TaskName | null>(null)
  const [resetting, setResetting] = useState<TaskName | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const open = rows.find((r) => r.name === editing)
  const actions = ({ name }: Row) =>
    canWrite ? (
      <>
        <Button variant="outline" size="sm" aria-label={'Edit ' + TASK_NAME[name]} onClick={() => setEditing(name)}>
          Edit
        </Button>
        <ActionsMenu
          id={'task-menu-' + name}
          name={TASK_NAME[name]}
          actions={[
            {
              key: 'reset',
              label: 'Reset to defaults',
              onSelect: (trigger) => {
                opener.current = trigger
                setResetting(name)
              },
            },
          ]}
        />
      </>
    ) : null
  const name = (r: Row, strong = false) => (
    <NameCell strong={strong} onOpen={canWrite ? undefined : () => setEditing(r.name)} sub={<Sub>{TASK_TEXT[r.name]}</Sub>}>
      {TASK_NAME[r.name]}
    </NameCell>
  )
  return (
    <>
      <Records
        caption="Decision tasks"
        rows={rows}
        keyOf={(r) => r.name}
        columns={[
          { head: 'Task', width: 'w-[21%]', cell: (r) => name(r) },
          { head: 'State', width: 'w-20', cell: (r) => <OnOff on={r.s.enabled} /> },
          { head: 'Asks', width: 'w-[17%]', cell: (r) => <Asks s={r.s} /> },
          { head: 'Sends', cell: (r) => <Sends task={r.name} s={r.s} consents={consents} /> },
          { head: 'Limits', width: 'w-[17%]', cell: (r) => <Limits task={r.name} s={r.s} /> },
          ...(canWrite ? [{ head: 'Actions', width: 'w-36', actions: true, cell: actions }] : []),
        ]}
        block={(r) => (
          <>
            <RecordHead actions={actions(r)}>{name(r, true)}</RecordHead>
            <Pairs
              items={[
                ['State', <OnOff key="o" on={r.s.enabled} />],
                ['Asks', <Asks key="a" s={r.s} />],
                ['Sends', <Sends key="s" task={r.name} s={r.s} consents={consents} />],
                ['Limits', <Limits key="l" task={r.name} s={r.s} />],
              ]}
            />
          </>
        )}
      />
      {open && <TaskSheet key={open.name} task={open.name} latest={open.s} canWrite={canWrite} onClose={() => setEditing(null)} />}
      {rows.map((r) => (
        <ResetDialog key={r.name} row={r} open={resetting === r.name} onClose={() => setResetting(null)} onCloseAutoFocus={(e) => backTo(opener.current)() && e.preventDefault()} />
      ))}
    </>
  )
}

function ResetDialog({ row: { name, s }, open, onClose, onCloseAutoFocus }: { row: Row; open: boolean; onClose: () => void; onCloseAutoFocus: (e: Event) => void }) {
  const reset = useResetDecisionObject('decision-tasks', name)
  const announce = useAnnounce()
  const qc = useQueryClient()
  const standing = async (): Promise<Standing> => {
    const now = await apiFetch<DecisionTaskSettings>(decisionObjectPath('decision-tasks', name))
    void qc.invalidateQueries({ queryKey: decisionSettingsKey })
    return atDefaults(now) ? { done: TASK_NAME[name] + ' is already at its defaults.' } : { version: now.version, changed: changedSince('Not reset', 'this task', 'It still holds values stored here. Check them before you try again.') }
  }
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      onCloseAutoFocus={onCloseAutoFocus}
      title={'Reset ' + TASK_NAME[name] + ' to its defaults?'}
      description="Every value stored here is removed, so the task is off again unless configuration turns it on. Values set by configuration stay. Consent records are not changed. Resetting asks you to confirm it is you, unless you signed in recently."
      confirmLabel="Reset"
      check="It is not known whether the task was reset: check it before you try again."
      save={reset}
      standing={standing}
      version={s.version}
      onConfirm={async () => {
        await explained(reset.mutateAsync(s.version))
        announce(TASK_NAME[name] + ' reset to its defaults.')
      }}
    />
  )
}

interface Draft {
  enabled: boolean
  provider: string
  model: string
  timeout: string
  monthly_requests: string
  retries: string
  auto_apply: boolean
  auto_apply_min_confidence: string
  fields: string[]
  fallback: string
}
/** The members a sheet can change, with the name each has there. */
const MEMBERS: FormMembers<DecisionTaskSettings, Draft> = {
  enabled: { label: 'Ask for suggestions' },
  provider: { label: 'Provider', show: (p) => (p ? providerName(p) : 'none') },
  model: { label: 'Model' },
  fallback: { label: 'Fallback routes', show: (x) => lines(x).join(', ') || 'none', same: (a, b) => sameList(lines(a), lines(b)) },
  fields: { label: 'Fields', show: (x) => fieldNames(x) || 'none ticked', same: sameSet, set: true },
  monthly_requests: { label: 'Requests a month' },
  timeout: { label: 'Time limit per run' },
  retries: { label: 'Retries' },
  auto_apply: { label: 'Apply suggestions automatically' },
  auto_apply_min_confidence: { label: 'Lowest confidence' },
}
const orNone = (sent: string | null, now: string) => (sent ?? '') === now
// A model name that does not exist only shows when a question is refused, so the
// field gives one as the provider writes them. Ledger does not check names.
const MODEL_EXAMPLE: Record<string, string> = { openrouter: 'anthropic/claude-sonnet-4.5', openai: 'gpt-6-luna', anthropic: 'claude-haiku-5-5', typesafe: 'jev-1.14.0' }
// The example stays on one line: cut at a hyphen it reads like a shorter name.
const modelHint = (provider: string) =>
  MODEL_EXAMPLE[provider] ? (
    <>
      The full name as the provider writes it, for example <span className="inline-block max-w-full [overflow-wrap:anywhere]">{MODEL_EXAMPLE[provider]}</span>. Saving does not check it.
    </>
  ) : (
    'The model identifier at the provider.'
  )
const SAME_SENT: Same = { provider: orNone, model: orNone, fields: sameSet, timeout: sameDuration, auto_apply_min_confidence: sameDecimal }
const draftOf = (s: DecisionTaskSettings): Draft => ({
  enabled: s.enabled,
  provider: s.provider,
  model: s.model,
  timeout: s.timeout,
  monthly_requests: String(s.monthly_requests),
  retries: String(s.retries),
  auto_apply: s.auto_apply,
  auto_apply_min_confidence: floorOf(s),
  fields: s.fields,
  fallback: s.fallback.join('\n'),
})

function TaskSheet({ task, latest, canWrite, onClose }: { task: TaskName; latest: DecisionTaskSettings; canWrite: boolean; onClose: () => void }) {
  const label = TASK_NAME[task]
  const uid = useId()
  const patch = usePatchDecisionObject('decision-tasks', task, 'The change to ' + label)
  const auto = task === 'categorisation'
  const shown = (Object.keys(MEMBERS) as (keyof Draft)[]).filter((m) => auto || !m.startsWith('auto_apply'))
  const f = useSheetForm({
    latest,
    draftOf: (x) => draftOf(x!),
    members: MEMBERS,
    locked: (m, x) => !canWrite || !shown.includes(m) || isPinned(x!, m),
    error: patch.error,
    pending: patch.isPending,
    save: patch.tracked,
    sameSent: SAME_SENT,
    onClose,
  })
  const { v, dirty } = f
  const s = f.s!
  const [local, setLocal] = useState<Record<string, string>>({})
  const set = (e: Partial<Draft>) => {
    f.set(e)
    setLocal((l) => Object.fromEntries(Object.entries(l).filter(([k]) => !(k in e))))
  }
  const locked = (m: string) => !canWrite || isPinned(s, m)
  const editable = shown.some((m) => !locked(m))
  const refused = memberErrors(patch.error, shown.filter((m) => !locked(m)))
  const errs = { ...refused.fields, ...local }

  const values: Record<keyof Draft, unknown> = {
    ...v,
    provider: v.provider === '' ? null : v.provider,
    model: v.model === '' ? null : v.model,
    fallback: lines(v.fallback),
    monthly_requests: Number(v.monthly_requests),
    retries: Number(v.retries),
    auto_apply_min_confidence: v.auto_apply_min_confidence.trim(),
  }
  const body: Record<string, unknown> = Object.fromEntries(shown.filter(f.changed).map((m) => [m, values[m]]))

  const save = () => {
    if (!dirty || patch.isPending) return
    // An empty or unreadable number must not reach the server as 0 or null: null removes the stored value.
    const bad: Record<string, string> = {}
    for (const m of ['monthly_requests', 'retries'] as const) if (m in body && !/^\d+$/.test(v[m].trim())) bad[m] = 'Enter a whole number.'
    setLocal(bad)
    if (Object.keys(bad).length > 0) return f.refused()
    patch.mutate({ version: s.version, patch: body, leaveTold: true }, { onSuccess: () => f.saved(label + ' saved.') })
  }

  return (
    <Sheet open onOpenChange={f.onOpenChange}>
      {f.closeQuestion}
      <SheetContent
        title={canWrite ? 'Edit ' + label : label}
        description={TASK_TEXT[task] + '.'}
        form={
          editable
            ? {
                ...f.form,
                onSubmit: (e) => {
                  e.preventDefault()
                  save()
                },
              }
            : undefined
        }
        footer={
          editable ? (
            <>
              <Button type="button" variant="outline" onClick={f.cancel}>Cancel</Button>
              <Button type="submit" disabled={!dirty || patch.isPending}>{patch.isPending ? 'Saving…' : 'Save changes'}</Button>
            </>
          ) : (
            <Button type="button" variant="outline" onClick={onClose}>Close</Button>
          )
        }
      >
        <div className="space-y-5">
          <FormError message={f.conflict ?? refused.form} />
          {f.changedElsewhere}
          {locked('enabled') ? (
            <LockedMember label="Ask for suggestions" name="enabled" s={s}>{s.enabled ? 'On' : 'Off'}</LockedMember>
          ) : (
            <div data-invalid={errs.enabled ? '' : undefined}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-[min(9rem,100%)] flex-1">
                  <p id={uid + '-on'} className="text-sm font-medium">Ask for suggestions</p>
                  <p id={uid + '-on-hint'} className="text-xs text-muted-foreground">Nothing is sent without a consent for the provider, even when this is on. Needs a provider, a model and the provider’s key.</p>
                </div>
                <Switch checked={v.enabled} onChange={(enabled) => set({ enabled })} labelledBy={uid + '-on'} describedBy={uid + '-on-hint' + (errs.enabled ? ' ' + uid + '-on-error' : '')} />
              </div>
              {errs.enabled && <p id={uid + '-on-error'} className="text-xs font-medium text-status-error [overflow-wrap:anywhere]">{errs.enabled}</p>}
            </div>
          )}
          <FieldGroup title="Where it asks">
            <FieldPair>
              {locked('provider') ? (
                <LockedMember label="Provider" name="provider" s={s}>{s.provider ? providerName(s.provider) : 'None'}</LockedMember>
              ) : (
                <Field label="Provider" name="provider" error={errs.provider}>
                  {(p) => (
                    <Select {...p} value={v.provider} onChange={(e) => set({ provider: e.target.value })}>
                      <option value="">None</option>
                      {v.provider !== '' && !(PROVIDERS as readonly string[]).includes(v.provider) && <option value={v.provider}>unavailable: {v.provider}</option>}
                      {PROVIDERS.map((n) => (
                        <option key={n} value={n}>{PROVIDER_NAME[n]}</option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
              {locked('model') ? (
                <LockedMember label="Model" name="model" s={s}>{s.model || 'Not chosen'}</LockedMember>
              ) : (
                <Field label="Model" name="model" error={errs.model} hint={modelHint(v.provider)}>
                  {(p) => <Input {...p} autoCapitalize="none" autoComplete="off" spellCheck={false} value={v.model} onChange={(e) => set({ model: e.target.value })} />}
                </Field>
              )}
            </FieldPair>
            {locked('fallback') ? (
              <LockedMember label="Fallback routes" name="fallback" s={s}>{s.fallback.join(', ') || 'None'}</LockedMember>
            ) : (
              <Field label="Fallback routes" name="fallback" error={errs.fallback} hint="One provider:model per line, tried in order only after an outage. Each needs its own consent and key. Empty means no fallback.">
                {(p) => <textarea {...p} rows={2} autoCapitalize="none" spellCheck={false} value={v.fallback} onChange={(e) => set({ fallback: e.target.value })} className={cn(areaClass, 'min-h-16')} />}
              </Field>
            )}
          </FieldGroup>
          <FieldGroup title="What it sends" error={errs.fields}>
            {locked('fields') ? (
              <LockedMember label="Fields" name="fields" s={s}>{s.fields.length ? fieldNames(s.fields) : 'The provider’s default'}</LockedMember>
            ) : (
              <div>
                {SENDABLE_FIELDS.map((x) => (
                  <CheckRow key={x.name} label={x.label} hint={x.what} checked={v.fields.includes(x.name)} onChange={(on) => set({ fields: on ? [...v.fields, x.name] : v.fields.filter((y) => y !== x.name) })} />
                ))}
              </div>
            )}
            <p className="text-xs text-muted-foreground">Never sent: {NEVER_SENT}. None ticked means the provider’s default.</p>
          </FieldGroup>
          <FieldGroup title="Limits">
            <FieldPair>
              {locked('monthly_requests') ? (
                <LockedMember label="Requests a month" name="monthly_requests" s={s}>{formatCount(s.monthly_requests)}</LockedMember>
              ) : (
                <Field label="Requests a month" name="monthly_requests" error={errs.monthly_requests} hint="1 to 1000000. Every attempt counts. Calendar month in UTC.">
                  {(p) => <Input {...p} inputMode="numeric" autoComplete="off" value={v.monthly_requests} onChange={(e) => set({ monthly_requests: e.target.value })} />}
                </Field>
              )}
              {locked('timeout') ? (
                <LockedMember label="Time limit per run" name="timeout" s={s}>{s.timeout}</LockedMember>
              ) : (
                <Field label="Time limit per run" name="timeout" error={errs.timeout} hint="1s to 2m, with a unit. Retries are included.">
                  {(p) => <Input {...p} autoCapitalize="none" autoComplete="off" value={v.timeout} onChange={(e) => set({ timeout: e.target.value })} />}
                </Field>
              )}
              {locked('retries') ? (
                <LockedMember label="Retries" name="retries" s={s}>{s.retries}</LockedMember>
              ) : (
                <Field label="Retries" name="retries" error={errs.retries} hint="0 to 2, only for a request refused before anything was generated.">
                  {(p) => <Input {...p} inputMode="numeric" autoComplete="off" value={v.retries} onChange={(e) => set({ retries: e.target.value })} />}
                </Field>
              )}
            </FieldPair>
          </FieldGroup>
          {auto && (
            <FieldGroup title="Without review">
              {locked('auto_apply') ? (
                <LockedMember label="Apply suggestions automatically" name="auto_apply" s={s}>{s.auto_apply ? 'On' : 'Off'}</LockedMember>
              ) : (
                <CheckRow label="Apply suggestions automatically" hint="As a category any person or rule outranks. Each can be reverted." error={errs.auto_apply} checked={v.auto_apply} onChange={(auto_apply) => set({ auto_apply })} />
              )}
              {locked('auto_apply_min_confidence') ? (
                <LockedMember label="Lowest confidence" name="auto_apply_min_confidence" s={s}>{floorOf(s)}</LockedMember>
              ) : (
                <Field label="Lowest confidence" name="auto_apply_min_confidence" error={errs.auto_apply_min_confidence} hint="Above 0, at most 1. It is the model’s own estimate, not proof. The rest wait for review.">
                  {(p) => <Input {...p} inputMode="decimal" autoComplete="off" value={v.auto_apply_min_confidence} onChange={(e) => set({ auto_apply_min_confidence: e.target.value })} className="max-w-32" />}
                </Field>
              )}
            </FieldGroup>
          )}
          <Origins s={s} members={shown.map((m) => [m, MEMBERS[m].label])}>
            {s.capability && <p>Capability: {s.capability}. It is the task’s own and cannot be changed.</p>}
          </Origins>
          {patch.isPending && <p role="status" className="text-small text-muted-foreground">Not confirmed yet</p>}
        </div>
      </SheetContent>
    </Sheet>
  )
}
