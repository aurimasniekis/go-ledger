import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { Notice } from '@/components/notice'
import { QueryState } from '@/components/query-state'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { InstantText } from '@/components/formatted'
import { useDecisionObject, usePatchDecisionObject, useResetDecisionObject } from './api'
import { ApplyBadge, ApplyNote, Card, isPinned, lines, memberErrors, sameList, Source, SOURCE_TEXT, Written } from './shared'
import type { DecisionProviderSettings, ProviderName } from './types'

const API_KEY_SOURCE: Record<string, string> = { api: SOURCE_TEXT.api, environment: SOURCE_TEXT.environment, dotenv: SOURCE_TEXT.dotenv, file: SOURCE_TEXT.file }

function KeyStatus({ s }: { s: DecisionProviderSettings }) {
  return (
    <div data-testid="key-status" className="space-y-1">
      <p>
        <span className="font-medium">API key:</span>{' '}
        {s.api_key_set ? (
          <>
            set{s.api_key_source ? ' (' + (API_KEY_SOURCE[s.api_key_source] ?? s.api_key_source) + ')' : ''}
            {s.api_key_set_at && (
              <>
                , written <InstantText value={s.api_key_set_at} wrap />
              </>
            )}
            . The key itself is never shown.
          </>
        ) : (
          'not set. No task can use this provider until a key is written.'
        )}
      </p>
      {s.api_key_state === 'unreadable' && (
        <Notice role="alert">
          The stored key does not open with the key-encryption key, so this provider cannot be used. Write the key again, or run the reseal command on the host.
        </Notice>
      )}
    </div>
  )
}

type Patch = ReturnType<typeof usePatchDecisionObject>
type Reset = ReturnType<typeof useResetDecisionObject>

// The mutations live in ProviderCard, which is not remounted when the version changes, so a conflict message survives the reload that follows it.
function ProviderForm({ name, s, canWrite, patch, reset }: { name: ProviderName; s: DecisionProviderSettings; canWrite: boolean; patch: Patch; reset: Reset }) {
  const [key, setKey] = useState('')
  const [upstreams, setUpstreams] = useState((s.allowed_upstreams ?? []).join('\n'))
  const [confirm, setConfirm] = useState<'clear' | 'reset' | null>(null)
  const keyPinned = isPinned(s, 'api_key')
  const upPinned = isPinned(s, 'allowed_upstreams')
  const isRouter = name === 'openrouter'
  const { fields, form } = memberErrors(patch.error)

  const body: Record<string, unknown> = {}
  if (key !== '' && !keyPinned) body.api_key = key
  if (isRouter && !upPinned && !sameList(lines(upstreams), s.allowed_upstreams ?? [])) body.allowed_upstreams = lines(upstreams)
  const dirty = Object.keys(body).length > 0
  const clearOff = !s.api_key_set ? 'No key is stored, so there is nothing to clear.' : s.api_key_source !== 'api' ? 'The key comes from ' + (API_KEY_SOURCE[s.api_key_source ?? ''] ?? 'configuration') + ', outside Ledger: it cannot be cleared here.' : undefined

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        patch.mutate({ version: s.version, patch: body })
      }}
    >
      <FormError message={form} />
      <Field
        label="New API key"
        name="api_key"
        error={fields.api_key}
        hint={
          keyPinned
            ? 'The key is set by configuration and cannot be changed here.'
            : 'Write-only: it is sealed on the server and never shown again, not even to you. Leave empty to keep the current key.'
        }
      >
        {(p) => <Input {...p} type="password" autoComplete="off" spellCheck={false} disabled={!canWrite || keyPinned} value={key} onChange={(e) => setKey(e.target.value)} />}
      </Field>
      {isRouter && (
        <Field
          label="Allowed upstream providers"
          name="allowed_upstreams"
          error={fields.allowed_upstreams}
          hint={
            upPinned
              ? 'Set by configuration; it cannot be changed here.'
              : 'One per line. OpenRouter may only forward to these. Empty means no task may use OpenRouter.'
          }
        >
          {(p) => (
            <textarea
              {...p}
              rows={3}
              disabled={!canWrite || upPinned}
              value={upstreams}
              onChange={(e) => setUpstreams(e.target.value)}
              className="w-full rounded-md border border-border-control bg-surface px-3 py-2 font-mono text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 aria-[invalid=true]:border-status-error"
            />
          )}
        </Field>
      )}
      {canWrite && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" disabled={!dirty || patch.isPending}>
            {patch.isPending ? 'Saving…' : 'Save changes'}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={clearOff !== undefined || patch.isPending} aria-describedby={clearOff ? 'clear-why-' + name : undefined} onClick={() => setConfirm('clear')}>
            Clear stored key
          </Button>
          {clearOff && (
            <span id={'clear-why-' + name} className="text-xs text-muted-foreground">
              {clearOff}
            </span>
          )}
          <Button type="button" size="sm" variant="outline" disabled={patch.isPending || reset.isPending} onClick={() => setConfirm('reset')}>
            Reset to defaults
          </Button>
          {patch.isPending && <span className="text-xs text-muted-foreground">Not saved yet…</span>}
        </div>
      )}
      <ConfirmDialog
        open={confirm === 'clear'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={'Clear the ' + name + ' key?'}
        description="The stored key is removed. Tasks that use this provider stop working until a key is written again, and the server refuses to clear it while an enabled task uses the provider. Consent records are not changed. This asks for a recent sign-in."
        confirmLabel="Clear key"
        onConfirm={() => patch.mutateAsync({ version: s.version, patch: { api_key: null } })}
      />
      <ConfirmDialog
        open={confirm === 'reset'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={'Reset ' + name + ' to its defaults?'}
        description="Every value stored here is removed, the stored key included; values set by configuration stay. Tasks that use this provider stop working until a key is written again. This asks for a recent sign-in."
        confirmLabel="Reset"
        onConfirm={() => reset.mutateAsync(s.version)}
      />
    </form>
  )
}

/** One decision provider: key status, where each value comes from, whether it is in force, and the write-only key form. */
export function ProviderCard({ name, canWrite }: { name: ProviderName; canWrite: boolean }) {
  const q = useDecisionObject('decision-providers', name)
  const patch = usePatchDecisionObject('decision-providers', name)
  const reset = useResetDecisionObject('decision-providers', name)
  return (
    <QueryState query={q} label={name + ' provider settings'}>
      {(s) => (
        <Card id={'provider-' + name} title={name} aside={<ApplyBadge state={s.apply_state} />}>
          <p className="text-xs text-muted-foreground">
            <Written meta={s} />. Version {s.version}.
          </p>
          <ApplyNote state={s.apply_state} />
          <KeyStatus s={s} />
          <p className="text-xs">
            Key origin: <Source meta={s} member="api_key" />
            {name === 'openrouter' && (
              <>
                {' · '}Upstreams: <Source meta={s} member="allowed_upstreams" />
              </>
            )}
          </p>
          <ProviderForm key={s.version} name={name} s={s} canWrite={canWrite} patch={patch} reset={reset} />
          {/* Outside the keyed form: a save changes the version and remounts the form, which would drop the message. */}
          <p role="status" aria-live="polite" data-testid={'saved-' + name} className="text-xs text-muted-foreground">
            {patch.isSuccess ? 'Saved. Check "Settings applied" above to see whether it is in force.' : ''}
          </p>
        </Card>
      )}
    </QueryState>
  )
}
