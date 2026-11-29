import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { QueryState } from '@/components/query-state'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { StatusBadge } from '@/components/status-badge'
import { useDecisionObject, usePatchDecisionObject, useResetDecisionObject } from './api'
import { ApplyBadge, ApplyNote, Card, isPinned, lines, memberErrors, sameList, sameSet, Source, SENDABLE_FIELDS, Written } from './shared'
import { PROVIDERS, type DecisionConsent, type DecisionTaskSettings, type TaskName } from './types'

export const TASK_TEXT: Record<TaskName, string> = {
  categorisation: 'Categorisation: suggests a category for a transaction or commitment',
  label_suggestion: 'Label suggestions: suggests labels for an object',
  alerts: 'Alerts: optional extra wording for an alert',
  payment_matching: 'Payment matching: helps choose between candidate payments',
}

type Route = { provider: string; model: string }
const routeOf = (r: string): Route => {
  const i = r.indexOf(':')
  return i < 0 ? { provider: r, model: '' } : { provider: r.slice(0, i), model: r.slice(i + 1) }
}

/** What the API reports the runner sends for one route (S8f). */
type EffectiveRoute = { route: string; fields: string[] }

function activeConsent(consents: DecisionConsent[], provider: string, task: TaskName) {
  return consents.find((c) => c.state === 'active' && c.provider === provider && c.purpose === task)
}

/** What the active consent for a provider and purpose says about the fields a route sends, as reported by the API. */
function coverageText(consents: DecisionConsent[] | undefined, route: EffectiveRoute, task: TaskName): string {
  if (consents === undefined) return 'consent status is loading'
  const active = activeConsent(consents, routeOf(route.route).provider, task)
  if (!active) return 'no active consent, so nothing is sent'
  const missing = route.fields.filter((f) => !active.fields.includes(f))
  return missing.length ? 'the active consent does not cover ' + missing.join(', ') : 'the active consent covers these fields'
}

const fieldList = (fields: string[]) => (fields.length ? fields.join(', ') : 'no fields')

/**
 * What would leave the process for this task, against the consent on record. The fields come only from the API's
 * effective_fields_by_route (the runner's own computation); an older server that omits it shows an unknown state, never a guess.
 */
export function SendSummary({ task, s, consents }: { task: TaskName; s: DecisionTaskSettings; consents: DecisionConsent[] | undefined }) {
  if (!s.provider) return <p data-testid="send-summary">No provider is chosen, so nothing is sent for this task.</p>
  const routes = s.effective_fields_by_route
  const main = routes?.[0]
  if (!routes || !main) {
    return (
      <p data-testid="send-summary" role="status" className="font-medium">
        Fields sent: unknown. This server did not report what this task would send, so this screen cannot say what leaves the process or whether a consent covers it. Treat it as not checked.
      </p>
    )
  }
  const fallbacks = routes.slice(1)
  const { provider } = routeOf(main.route)
  const active = consents && activeConsent(consents, provider, task)
  const missing = active ? main.fields.filter((f) => !active.fields.includes(f)) : []
  return (
    <div data-testid="send-summary" className="space-y-1 [overflow-wrap:anywhere]">
      <p>
        When on, each request for this task sends <span className="font-medium" data-testid="effective-fields">{fieldList(main.fields)}</span> to{' '}
        <span className="font-medium font-mono">{main.route}</span>, as reported by the server. Never sent: account numbers, counterparty names, balances.
      </p>
      {consents === undefined ? (
        <p>Consent status is loading.</p>
      ) : !active ? (
        <p className="font-medium">
          No active consent for {provider} and {task}: nothing is sent, even when the task is on. Record one under Consent below.
        </p>
      ) : missing.length > 0 ? (
        <p className="font-medium">The active consent does not cover {missing.join(', ')}: a run that includes them is refused. Grant a wider consent.</p>
      ) : (
        <p>The active consent covers {fieldList(main.fields)}.</p>
      )}
      {fallbacks.length > 0 && (
        <div data-testid="fallback-check">
          <p>After an outage, requests go to these routes in order, each sending the fields shown and needing its own consent and key (the key is not checked here):</p>
          <ul className="list-disc pl-5">
            {fallbacks.map((r, i) => (
              <li key={r.route + i}>
                <span className="font-mono">{r.route}</span> sends {fieldList(r.fields)}: {coverageText(consents, r, task)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

type Patch = ReturnType<typeof usePatchDecisionObject>
type Reset = ReturnType<typeof useResetDecisionObject>

function TaskForm({ task, s, canWrite, patch, reset }: { task: TaskName; s: DecisionTaskSettings; canWrite: boolean; patch: Patch; reset: Reset }) {
  const [v, setV] = useState({
    enabled: s.enabled, provider: s.provider, model: s.model, timeout: s.timeout, monthly: String(s.monthly_requests), retries: String(s.retries),
    autoApply: s.auto_apply, floor: s.auto_apply_min_confidence || '0.90', fields: s.fields, fallback: s.fallback.join('\n'),
  })
  const [confirm, setConfirm] = useState(false)
  const { fields: errs, form } = memberErrors(patch.error)
  const off = (m: string) => !canWrite || isPinned(s, m)
  const pinHint = (m: string, hint: string) => (isPinned(s, m) ? 'Set by configuration; it cannot be changed here.' : hint)

  const body: Record<string, unknown> = {}
  const put = (m: string, changed: boolean, value: unknown) => {
    if (changed && !isPinned(s, m)) body[m] = value
  }
  put('enabled', v.enabled !== s.enabled, v.enabled)
  put('provider', v.provider !== s.provider, v.provider === '' ? null : v.provider)
  put('model', v.model !== s.model, v.model === '' ? null : v.model)
  put('timeout', v.timeout !== s.timeout, v.timeout)
  put('monthly_requests', v.monthly !== String(s.monthly_requests), Number(v.monthly))
  put('retries', v.retries !== String(s.retries), Number(v.retries))
  put('auto_apply', v.autoApply !== s.auto_apply, v.autoApply)
  put('auto_apply_min_confidence', v.floor.trim() !== (s.auto_apply_min_confidence || '0.90'), v.floor.trim())
  put('fields', !sameSet(v.fields, s.fields), v.fields)
  put('fallback', !sameList(lines(v.fallback), s.fallback), lines(v.fallback))
  const dirty = Object.keys(body).length > 0

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        patch.mutate({ version: s.version, patch: body })
      }}
    >
      <FormError message={form} />
      <Field label="Task on" name="enabled" error={errs.enabled} hint={pinHint('enabled', 'Even when on, nothing is sent until a consent for this provider and purpose is recorded. Needs a provider, a model and the provider\'s key.')}>
        {(p) => (
          <label className="flex items-center gap-2 text-sm">
            <input {...p} type="checkbox" className="size-4" disabled={off('enabled')} checked={v.enabled} onChange={(e) => setV({ ...v, enabled: e.target.checked })} />
            Ask the provider for suggestions
          </label>
        )}
      </Field>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
        <Field label="Provider" name="provider" error={errs.provider} hint={pinHint('provider', '')}>
          {(p) => (
            <Select {...p} disabled={off('provider')} value={v.provider} onChange={(e) => setV({ ...v, provider: e.target.value })}>
              <option value="">None</option>
              {v.provider !== '' && !(PROVIDERS as readonly string[]).includes(v.provider) && <option value={v.provider}>unavailable: {v.provider}</option>}
              {PROVIDERS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Model" name="model" error={errs.model} hint={pinHint('model', 'The model identifier at the provider.')}>
          {(p) => <Input {...p} disabled={off('model')} value={v.model} onChange={(e) => setV({ ...v, model: e.target.value })} />}
        </Field>
        <Field label="Time limit per run" name="timeout" error={errs.timeout} hint={pinHint('timeout', '1s to 2m, with a unit, such as 30s. Retries are included.')}>
          {(p) => <Input {...p} disabled={off('timeout')} value={v.timeout} onChange={(e) => setV({ ...v, timeout: e.target.value })} />}
        </Field>
        <Field label="Requests per month" name="monthly_requests" error={errs.monthly_requests} hint={pinHint('monthly_requests', '1 to 1000000, every attempt counted, calendar month in UTC.')}>
          {(p) => <Input {...p} type="number" inputMode="numeric" disabled={off('monthly_requests')} value={v.monthly} onChange={(e) => setV({ ...v, monthly: e.target.value })} />}
        </Field>
        <Field label="Retries" name="retries" error={errs.retries} hint={pinHint('retries', '0 to 2, only for a request the provider refused before generating anything.')}>
          {(p) => <Input {...p} type="number" inputMode="numeric" disabled={off('retries')} value={v.retries} onChange={(e) => setV({ ...v, retries: e.target.value })} />}
        </Field>
        {task === 'categorisation' && (
          <Field label="Automatic application" name="auto_apply" error={errs.auto_apply} hint={pinHint('auto_apply', 'Applies suggestions without review as a model-origin category any person or rule outranks. Categorisation only; each can be reverted.')}>
            {(p) => (
              <label className="flex items-center gap-2 text-sm">
                <input {...p} type="checkbox" className="size-4" disabled={off('auto_apply')} checked={v.autoApply} onChange={(e) => setV({ ...v, autoApply: e.target.checked })} />
                Apply suggestions automatically
              </label>
            )}
          </Field>
        )}
        {task === 'categorisation' && (
          <Field label="Auto-apply minimum confidence" name="auto_apply_min_confidence" error={errs.auto_apply_min_confidence} hint={pinHint('auto_apply_min_confidence', 'A decimal above 0 and at most 1, such as 0.90. Only a suggestion with a choice and a confidence at or above this is applied automatically; the rest wait for review. It is the model\'s own estimate, not proof.')}>
            {(p) => <Input {...p} inputMode="decimal" disabled={off('auto_apply_min_confidence')} value={v.floor} onChange={(e) => setV({ ...v, floor: e.target.value })} />}
          </Field>
        )}
      </div>
      <fieldset className="space-y-1" disabled={off('fields')} aria-describedby={'fields-hint-' + task}>
        <legend className="text-sm font-medium">Fields sent to the provider</legend>
        <p id={'fields-hint-' + task} className="text-xs text-muted-foreground">
          {pinHint('fields', 'Tick what may be sent. None ticked means the provider\'s default. Account numbers, counterparty names and balances can never be sent.')}
        </p>
        {errs.fields && <p className="text-xs font-medium text-status-error">{errs.fields}</p>}
        {SENDABLE_FIELDS.map((f) => (
          <label key={f.name} className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4"
              checked={v.fields.includes(f.name)}
              onChange={(e) => setV({ ...v, fields: e.target.checked ? [...v.fields, f.name] : v.fields.filter((x) => x !== f.name) })}
            />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="font-mono">{f.name}</span>: {f.what}
            </span>
          </label>
        ))}
      </fieldset>
      <Field label="Fallback routes" name="fallback" error={errs.fallback} hint={pinHint('fallback', 'One provider:model per line, tried in order only after an outage. Each needs its own consent and key. Empty means no fallback.')}>
        {(p) => (
          <textarea
            {...p}
            rows={2}
            disabled={off('fallback')}
            value={v.fallback}
            onChange={(e) => setV({ ...v, fallback: e.target.value })}
            className="w-full rounded-md border border-border-control bg-surface px-3 py-2 font-mono text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
          />
        )}
      </Field>
      {canWrite && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" disabled={!dirty || patch.isPending}>
            {patch.isPending ? 'Saving…' : 'Save changes'}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={patch.isPending || reset.isPending} onClick={() => setConfirm(true)}>
            Reset to defaults
          </Button>
          {patch.isPending && <StatusBadge status="pending" />}
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={'Reset the ' + task + ' task to its defaults?'}
        description="Every value stored here is removed, so the task is off again unless configuration turns it on. Values set by configuration stay. Consent records are not changed. This asks for a recent sign-in."
        confirmLabel="Reset"
        onConfirm={() => reset.mutateAsync(s.version)}
      />
    </form>
  )
}

/** One decision task: where each value comes from, whether it is in force, what exactly would be sent to whom, and the form. */
export function TaskCard({ task, canWrite, consents }: { task: TaskName; canWrite: boolean; consents: DecisionConsent[] | undefined }) {
  const q = useDecisionObject('decision-tasks', task)
  const patch = usePatchDecisionObject('decision-tasks', task)
  const reset = useResetDecisionObject('decision-tasks', task)
  return (
    <QueryState query={q} label={task + ' task settings'}>
      {(s) => (
        <Card
          id={'task-' + task}
          title={task}
          aside={
            <span className="flex flex-wrap items-center gap-2">
              <span data-testid={'task-state-' + task} className="text-xs font-medium">
                {s.enabled ? 'On' : 'Off'}
              </span>
              <ApplyBadge state={s.apply_state} />
            </span>
          }
        >
          <p className="text-xs text-muted-foreground">
            {TASK_TEXT[task]}. <Written meta={s} />. Version {s.version}.
          </p>
          <ApplyNote state={s.apply_state} />
          <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr_auto]">
            {(['enabled', 'provider', 'model', 'timeout', 'monthly_requests', 'retries', 'auto_apply', ...(task === 'categorisation' ? (['auto_apply_min_confidence'] as const) : []), 'fields', 'fallback', 'capability'] as const).map((m) => (
              <div key={m} className="contents">
                <dt className="font-mono text-xs [overflow-wrap:anywhere]">{m}</dt>
                <dd className="text-xs [overflow-wrap:anywhere]">{(() => {
                  const x = s[m]
                  if (m === 'auto_apply_min_confidence' && (x === '' || x == null)) return '0.90 (default)'
                  return Array.isArray(x) ? (x.length ? x.join(', ') : 'none') : x === '' ? 'not set' : x === undefined ? '0.90 (default)' : String(x)
                })()}</dd>
                <dd>
                  <Source meta={s} member={m} />
                </dd>
              </div>
            ))}
          </dl>
          <SendSummary task={task} s={s} consents={consents} />
          <TaskForm key={s.version} task={task} s={s} canWrite={canWrite} patch={patch} reset={reset} />
          {/* Outside the keyed form: a save changes the version and remounts the form, which would drop the message. */}
          <p role="status" aria-live="polite" data-testid={'saved-' + task} className="text-xs text-muted-foreground">
            {patch.isSuccess ? 'Saved. Check "Settings applied" above to see whether it is in force.' : ''}
          </p>
        </Card>
      )}
    </QueryState>
  )
}
