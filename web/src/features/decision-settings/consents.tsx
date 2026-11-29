import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { QueryState } from '@/components/query-state'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { StatusBadge } from '@/components/status-badge'
import { InstantText } from '@/components/formatted'
import { ApiError } from '@/lib/api'
import { useGrantConsent, useRevokeConsent } from './api'
import { ATTESTATIONS, NEVER_SENT, SENDABLE_FIELDS } from './shared'
import { PROVIDERS, TASKS, type Actor, type Attestation, type DecisionConsent, type ProviderName, type TaskName } from './types'

/** Names the consent text the person accepted (the API's required `terms`). The statement is shown in the grant dialog; its wording is an open product question. */
export const CONSENT_TERMS = 'ledger-ui-consent-statement-1'

const OPENROUTER_ONLY: Attestation[] = ['no_data_collection', 'zdr_only']

const actor = (a: Actor) => (a.kind === 'user' ? 'a person' : a.kind === 'token' ? 'an API token' : 'the system') + (a.via && a.via !== a.kind ? ' (via ' + a.via + ')' : '')

const GRANT_ERRORS: Record<string, string> = {
  consent_exists: 'Not recorded: an active consent already exists for this provider and purpose. Revoke it first, then grant the new one.',
  root_token_required: 'Not recorded: granting consent with an API token needs the root token of the root account.',
  reauthentication_required: 'Not recorded: this needs a recent sign-in and the check was not completed.',
  forbidden: 'Not recorded: you do not hold the integrations:write grant.',
}

/** The statement the person accepts, built from exactly what they chose: provider, purpose, fields and the unverifiable attestations. */
export function consentStatement(provider: ProviderName, purpose: TaskName, fields: string[], attestations: Attestation[]): string {
  return (
    'I allow Ledger to send ' + (fields.length ? fields.join(', ') : '(no fields chosen)') + ' of each ' + purpose + ' request to ' + provider +
    '. Nothing else is covered: ' + NEVER_SENT + ' are never sent, and sending anything more needs a new consent.' +
    (attestations.length ? ' I state that: ' + attestations.map((a) => ATTESTATIONS[a]?.text ?? a).join(' ') + ' Ledger cannot verify this.' : '')
  )
}

function GrantDialog({ onClose }: { onClose: () => void }) {
  const grant = useGrantConsent()
  const [provider, setProvider] = useState<ProviderName>('openrouter')
  const [purpose, setPurpose] = useState<TaskName>('categorisation')
  const [fields, setFields] = useState<string[]>([])
  const [att, setAtt] = useState<Attestation[]>([])
  const [agree, setAgree] = useState(false)
  const statementId = useId()
  const attestations = provider === 'openrouter' ? att : []
  const err = grant.error
  const message = !err ? undefined : err instanceof ApiError ? (GRANT_ERRORS[err.code] ?? err.errors.map((e) => e.message).join(' ')) || err.message : err.message
  return (
    <Dialog open onOpenChange={(o) => !o && !grant.isPending && onClose()}>
      <DialogContent title="Record a consent" description="A consent covers one provider and one purpose and exactly the fields you tick. It cannot be edited: to change it, revoke it and grant a new one. It enables nothing by itself; a task still needs to be turned on. This asks for a recent sign-in.">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            grant.mutate({ provider, purpose, terms: CONSENT_TERMS, fields, ...(attestations.length ? { attestations } : {}) }, { onSuccess: onClose })
          }}
        >
          <FormError message={message} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Provider" name="provider">
              {(p) => (
                <Select {...p} value={provider} onChange={(e) => setProvider(e.target.value as ProviderName)}>
                  {PROVIDERS.map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Purpose" name="purpose">
              {(p) => (
                <Select {...p} value={purpose} onChange={(e) => setPurpose(e.target.value as TaskName)}>
                  {TASKS.map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <fieldset className="space-y-1">
            <legend className="text-sm font-medium">Fields that may be sent</legend>
            {SENDABLE_FIELDS.map((f) => (
              <label key={f.name} className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5 size-4" checked={fields.includes(f.name)} onChange={(e) => setFields(e.target.checked ? [...fields, f.name] : fields.filter((x) => x !== f.name))} />
                <span>
                  <span className="font-mono">{f.name}</span>: {f.what}
                </span>
              </label>
            ))}
            <p className="text-xs text-muted-foreground">Never available: {NEVER_SENT}.</p>
          </fieldset>
          {provider === 'openrouter' && (
            <fieldset className="space-y-1">
              <legend className="text-sm font-medium">Your statements about OpenRouter (optional)</legend>
              {OPENROUTER_ONLY.map((a) => (
                <label key={a} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-0.5 size-4" checked={att.includes(a)} onChange={(e) => setAtt(e.target.checked ? [...att, a] : att.filter((x) => x !== a))} />
                  <span>{ATTESTATIONS[a]!.text}</span>
                </label>
              ))}
              <p className="text-xs text-muted-foreground">These are recorded with the consent as your own statements. Ledger cannot check them.</p>
            </fieldset>
          )}
          <div className="rounded-md border border-border p-2" data-testid="consent-statement">
            <p id={statementId} className="text-sm">
              {consentStatement(provider, purpose, fields, attestations)}
            </p>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4" aria-describedby={statementId} checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>I have read the statement above and consent.</span>
          </label>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={grant.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={grant.isPending || fields.length === 0 || !agree}>
              {grant.isPending ? 'Recording…' : 'Record consent'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ConsentRow({ c, canWrite, onRevoke }: { c: DecisionConsent; canWrite: boolean; onRevoke: () => void }) {
  const id = 'consent-' + c.id
  return (
    <li aria-labelledby={id} data-testid={'consent-' + c.id} className="space-y-1 rounded-md border border-border bg-surface p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id={id} className="font-medium">
          {c.provider} for {c.purpose}
        </h4>
        {c.state === 'active' ? <StatusBadge status="fresh" label="Active" /> : <StatusBadge status="never_fetched" label="Revoked" />}
      </div>
      <p>
        Sends: <span className="font-mono">{c.fields.join(', ')}</span>. Nothing else is covered.
      </p>
      <p>
        {c.attestations.length
          ? 'Your recorded statements (not verified by Ledger): ' + c.attestations.map((a) => ATTESTATIONS[a]?.label ?? a).join(', ') + '.'
          : 'No statements about the provider were recorded.'}
      </p>
      <p className="text-xs text-muted-foreground">
        Granted by {actor(c.granted_by)} <InstantText value={c.granted_at} />. Consent text: {c.terms}.
        {c.revoked_at && c.revoked_by && (
          <>
            {' '}
            Revoked by {actor(c.revoked_by)} <InstantText value={c.revoked_at} />.
          </>
        )}
      </p>
      {c.state === 'active' && canWrite && (
        <Button size="sm" variant="outline" onClick={onRevoke}>
          Revoke…<span className="sr-only"> consent for {c.provider} and {c.purpose}</span>
        </Button>
      )}
    </li>
  )
}

type ConsentsQuery = Parameters<typeof QueryState<DecisionConsent[]>>[0]['query']

/** Consent records, active and revoked, with grant and revoke. The history stays: a consent is revoked, never edited or deleted. */
export function ConsentsSection({ query, canWrite }: { query: ConsentsQuery & { hasNextPage?: boolean; isFetchingNextPage?: boolean; fetchNextPage?: () => unknown }; canWrite: boolean }) {
  const [granting, setGranting] = useState(false)
  const [revoking, setRevoking] = useState<DecisionConsent | null>(null)
  const revoke = useRevokeConsent()
  return (
    <section aria-labelledby="consents-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="consents-title" className="text-lg font-semibold">
          Consent
        </h2>
        {canWrite && (
          <Button size="sm" onClick={() => setGranting(true)}>
            Record a consent…
          </Button>
        )}
      </div>
      <p className="text-sm">
        Nothing is sent to a decision provider without a consent for that provider and purpose, naming exactly the fields. A consent is exact, is revoked and never edited, and the list below is also the history of what was allowed.
      </p>
      <QueryState query={query} label="consents">
        {(items) =>
          items.length === 0 ? (
            <p data-testid="consents-empty" className="text-sm">
              No consent has ever been recorded, so nothing is sent to any provider.
            </p>
          ) : (
            <ul className="space-y-2">
              {items.map((c) => (
                <ConsentRow key={c.id} c={c} canWrite={canWrite} onRevoke={() => setRevoking(c)} />
              ))}
            </ul>
          )
        }
      </QueryState>
      {query.hasNextPage && (
        <Button variant="outline" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage?.()}>
          {query.isFetchingNextPage ? 'Loading…' : 'Load more consents'}
        </Button>
      )}
      {granting && <GrantDialog onClose={() => setGranting(false)} />}
      {revoking && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setRevoking(null)}
          title={'Revoke the ' + revoking.provider + ' consent for ' + revoking.purpose + '?'}
          description={
            <>
              From the next request, nothing is sent to {revoking.provider} for {revoking.purpose} (the run is refused). The record stays as history. A revoked consent cannot be reinstated: to allow it again you grant a new one. This asks for a recent sign-in.
            </>
          }
          confirmLabel="Revoke consent"
          onConfirm={() => revoke.mutateAsync(revoking.id)}
        />
      )}
      {revoke.isSuccess && (
        <p role="status" className="text-sm">
          Consent revoked. It is kept in the list as revoked.
        </p>
      )}
    </section>
  )
}
