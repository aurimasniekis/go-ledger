import { useId, useRef, useState } from 'react'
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

/**
 * The version of the consent statement template in consentStatement() below. ANY change to that wording bumps this number
 * (and the pinned text in the unit test and docs/settings.md), so a stored consent names the exact text that was accepted.
 */
export const CONSENT_STATEMENT_VERSION = 1
/** The API's required `terms`: names the statement version the person accepted. */
export const CONSENT_TERMS = 'ledger-ui-consent-statement-' + CONSENT_STATEMENT_VERSION

/** "Consent statement version 1" for a stored `terms` value; anything else is shown as recorded. */
export function termsLabel(terms: string): string {
  const m = /^ledger-ui-consent-statement-(\d+)$/.exec(terms)
  return m ? 'Consent statement version ' + m[1] : 'Consent text ' + terms
}

const OPENROUTER_ONLY: Attestation[] = ['no_data_collection', 'zdr_only']

const actor = (a: Actor) => (a.kind === 'user' ? 'a person' : a.kind === 'token' ? 'an API token' : 'the system') + (a.via && a.via !== a.kind ? ' (via ' + a.via + ')' : '')

const GRANT_ERRORS: Record<string, string> = {
  consent_exists: 'Not recorded: an active consent already exists for this provider and purpose. Revoke it first, then grant the new one.',
  root_token_required: 'Not recorded: granting consent with an API token needs the root token of the root account.',
  reauthentication_required: 'Not recorded: this needs a recent sign-in and the check was not completed.',
  forbidden: 'Not recorded: you do not hold the integrations:write grant.',
}

/** The statement the person accepts, built from exactly what they chose: provider, purpose, fields and the unverifiable attestations. Template pinned at CONSENT_STATEMENT_VERSION. */
export function consentStatement(provider: ProviderName, purpose: TaskName, fields: string[], attestations: Attestation[]): string {
  return (
    'I allow Ledger to send these fields from each ' + purpose + ' request to ' + provider + ', a third party outside this machine: ' +
    (fields.length ? fields.join(', ') : '(no fields chosen)') +
    '. Nothing else is covered: ' + NEVER_SENT + ' are never sent, and sending anything more needs a new consent.' +
    ' Revoking this consent stops future sends only; it cannot recall data already sent.' +
    (attestations.length ? ' I state that: ' + attestations.map((a) => ATTESTATIONS[a]?.text ?? a).join(' ') + ' Ledger cannot verify this.' : '')
  )
}

function GrantDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  // Always mounted, so closing runs Radix's focus return to the opener; the form inside mounts per opening and so starts empty.
  const [pending, setPending] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent title="Record a consent" description="A consent covers one provider and one purpose and exactly the fields you tick. It cannot be edited: to change it, revoke it and grant a new one. It enables nothing by itself; a task still needs to be turned on. This asks for a recent sign-in.">
        <GrantForm onClose={onClose} onPending={setPending} />
      </DialogContent>
    </Dialog>
  )
}

function GrantForm({ onClose, onPending }: { onClose: () => void; onPending: (p: boolean) => void }) {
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
  onPending(grant.isPending)
  return (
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
            <span className="min-w-0 [overflow-wrap:anywhere]">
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
        <p className="text-xs text-muted-foreground">{termsLabel(CONSENT_TERMS)}: this exact text is what you accept.</p>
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
        Granted by {actor(c.granted_by)} <InstantText value={c.granted_at} wrap />. {termsLabel(c.terms)}.
        {c.revoked_at && c.revoked_by && (
          <>
            {' '}
            Revoked by {actor(c.revoked_by)} <InstantText value={c.revoked_at} wrap />.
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
  const [revokeOpen, setRevokeOpen] = useState(false)
  const [revokedMsg, setRevokedMsg] = useState('')
  const revoked = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const revoke = useRevokeConsent()
  return (
    <section aria-labelledby="consents-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="consents-title" ref={heading} tabIndex={-1} className="text-lg font-semibold focus:outline-none focus-visible:outline-2 focus-visible:outline-ring">
          Consent
        </h2>
        {canWrite && (
          <Button
            size="sm"
            onClick={() => {
              setRevokedMsg('')
              setGranting(true)
            }}
          >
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
                <ConsentRow key={c.id} c={c} canWrite={canWrite} onRevoke={() => {
                    setRevokedMsg('')
                    setRevoking(c)
                    setRevokeOpen(true)
                  }} />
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
      <GrantDialog open={granting} onClose={() => setGranting(false)} />
      {revoking && (
        <ConfirmDialog
          open={revokeOpen}
          onOpenChange={setRevokeOpen}
          title={'Revoke the ' + revoking.provider + ' consent for ' + revoking.purpose + '?'}
          description={
            <>
              From the next request, nothing is sent to {revoking.provider} for {revoking.purpose} (the run is refused). The record stays as history. A revoked consent cannot be reinstated: to allow it again you grant a new one. This asks for a recent sign-in.
            </>
          }
          confirmLabel="Revoke consent"
          // The Revoke button is gone once the consent is revoked: focus goes to the Consent heading, not to the main region.
          onCloseAutoFocus={(e) => {
            if (revoked.current) {
              revoked.current = false
              e.preventDefault()
              heading.current?.focus()
            }
          }}
          onConfirm={async () => {
            revoked.current = false
            await revoke.mutateAsync(revoking.id)
            revoked.current = true
            setRevokedMsg('Consent revoked. It is kept in the list as revoked. Revoking stops future sends only; data already sent cannot be recalled.')
          }}
        />
      )}
      <p role="status" aria-live="polite" data-testid="revoke-status" className="text-sm">
        {revokedMsg}
      </p>
    </section>
  )
}
