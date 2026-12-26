import { useId, useRef, useState, type RefObject } from 'react'
import { Ban, ShieldCheck } from 'lucide-react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { CheckRow, FieldGroup, FieldPair } from '@/components/form-parts'
import { InstantText } from '@/components/formatted'
import { Pairs, RecordHead, Records, Settled, Sub } from '@/components/records'
import { Sheet, SheetContent } from '@/components/sheet'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { ApiError, splitErrors } from '@/lib/api'
import { useSheetForm, type FormMembers } from '@/lib/sheet-form'
import { lostAnswer } from '@/lib/saves'
import { useGrantConsent, useRevokeConsent } from './api'
import { NameCell } from './name-cell'
import { ATTESTATIONS, explained, fieldNames, NEVER_SENT, PROVIDER_NAME, providerName, sameSet, SENDABLE_FIELDS, TASK_NAME, taskName } from './shared'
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

/** Who did it. A person in this app is the ordinary case; any other way in is named. */
const actor = (a: Actor) => (a.kind === 'user' ? 'a person' : a.kind === 'token' ? 'an API token' : 'the system') + (a.via && a.via !== a.kind && a.via !== 'session' ? ' (via ' + a.via + ')' : '')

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

interface Draft {
  provider: ProviderName
  purpose: TaskName
  fields: string[]
  att: Attestation[]
  agree: boolean
}
const EMPTY: Draft = { provider: 'openrouter', purpose: 'categorisation', fields: [], att: [], agree: false }
const MEMBERS: FormMembers<object, Draft> = {
  provider: { label: 'Provider' },
  purpose: { label: 'Purpose' },
  fields: { label: 'Fields', same: sameSet },
  att: { label: 'Your statements', same: sameSet },
  agree: { label: 'Consent' },
}

/** Records one consent. It enables nothing by itself: a task still has to be turned on. */
export function ConsentSheet({ onClose }: { onClose: () => void }) {
  const grant = useGrantConsent()
  const f = useSheetForm<object, Draft>({ latest: undefined, draftOf: () => EMPTY, members: MEMBERS, error: grant.error, pending: grant.isPending, save: grant.tracked, onClose })
  const { provider, purpose, fields, att, agree } = f.v
  const statementId = useId()
  const attestations = provider === 'openrouter' ? att : []
  const known = grant.error instanceof ApiError ? GRANT_ERRORS[grant.error.code] : undefined
  const errs = known ? { fields: {}, form: known } : splitErrors(grant.error, ['provider', 'purpose', 'fields', 'attestations'])
  const fieldErrors: Record<string, string> = errs.fields
  return (
    <Sheet open onOpenChange={f.onOpenChange}>
      {f.closeQuestion}
      <SheetContent
        title="Record a consent"
        description="One provider, one purpose, exactly the fields you tick. It can be revoked, never edited, and it turns no task on. Recording asks you to confirm it is you, unless you signed in recently."
        form={{
          ...f.form,
          onSubmit: (e) => {
            e.preventDefault()
            if (grant.isPending || fields.length === 0 || !agree) return
            grant.mutate(
              { provider, purpose, terms: CONSENT_TERMS, fields, ...(attestations.length ? { attestations } : {}) },
              { onSuccess: () => f.saved('Consent recorded.') },
            )
          },
        }}
        footer={
          <>
            <Button type="button" variant="outline" onClick={f.cancel}>Cancel</Button>
            <Button type="submit" disabled={grant.isPending || fields.length === 0 || !agree}>{grant.isPending ? 'Recording…' : 'Record consent'}</Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormError message={errs.form} />
          <FieldPair>
            <Field label="Provider" name="provider" error={fieldErrors.provider}>
              {(p) => (
                <Select {...p} data-autofocus value={provider} onChange={(e) => f.set({ provider: e.target.value as ProviderName })}>
                  {PROVIDERS.map((n) => (
                    <option key={n} value={n}>{PROVIDER_NAME[n]}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Purpose" name="purpose" error={fieldErrors.purpose}>
              {(p) => (
                <Select {...p} value={purpose} onChange={(e) => f.set({ purpose: e.target.value as TaskName })}>
                  {TASKS.map((n) => (
                    <option key={n} value={n}>{TASK_NAME[n]}</option>
                  ))}
                </Select>
              )}
            </Field>
          </FieldPair>
          <FieldGroup title="Fields that may be sent" error={fieldErrors.fields}>
            <div>
              {SENDABLE_FIELDS.map((x) => (
                <CheckRow key={x.name} label={x.label} hint={x.what} checked={fields.includes(x.name)} onChange={(on) => f.set({ fields: on ? [...fields, x.name] : fields.filter((y) => y !== x.name) })} />
              ))}
            </div>
            <p className="text-xs text-muted-foreground">Never available: {NEVER_SENT}.</p>
          </FieldGroup>
          {provider === 'openrouter' && (
            <FieldGroup title="Your statements about OpenRouter (optional)" error={fieldErrors.attestations}>
              <div>
                {OPENROUTER_ONLY.map((a) => (
                  <CheckRow key={a} label={ATTESTATIONS[a]!.text} checked={att.includes(a)} onChange={(on) => f.set({ att: on ? [...att, a] : att.filter((x) => x !== a) })} />
                ))}
              </div>
              <p className="text-xs text-muted-foreground">Recorded as your own statements. Ledger cannot check them.</p>
            </FieldGroup>
          )}
          <div className="rounded-xl bg-muted p-3" data-testid="consent-statement">
            <p className="text-xs font-semibold">{termsLabel(CONSENT_TERMS)}: this exact text is what you accept</p>
            <p id={statementId} className="mt-1 text-small [overflow-wrap:anywhere]">
              {consentStatement(provider, purpose, fields, attestations)}
            </p>
          </div>
          <CheckRow label="I have read the statement above and consent." describedBy={statementId} checked={agree} onChange={(on) => f.set({ agree: on })} />
          {grant.isPending && <p role="status" className="text-small text-muted-foreground">Not confirmed yet</p>}
        </div>
      </SheetContent>
    </Sheet>
  )
}

const State = ({ c }: { c: DecisionConsent }) =>
  c.state === 'active' ? (
    <Settled icon={ShieldCheck}>Active</Settled>
  ) : (
    <>
      <Settled icon={Ban} off>Revoked</Settled>
      {c.revoked_at && <Sub><InstantText value={c.revoked_at} wrap /></Sub>}
      {c.revoked_by && <Sub>By {actor(c.revoked_by)}</Sub>}
    </>
  )
const Granted = ({ c }: { c: DecisionConsent }) => (
  <>
    <InstantText value={c.granted_at} wrap className="block text-small" />
    <Sub>
      By {actor(c.granted_by)} · {termsLabel(c.terms).replace(/^Consent /, '')}
    </Sub>
  </>
)
const MaySend = ({ c }: { c: DecisionConsent }) => (
  <>
    <span className="block text-small">{fieldNames(c.fields)}</span>
    {c.attestations.length > 0 && <Sub>Your {c.attestations.length === 1 ? 'statement' : 'statements'}, not checked: {c.attestations.map((a) => ATTESTATIONS[a]?.label ?? a).join(', ')}</Sub>}
  </>
)

/** Consent records, active and revoked. The history stays: a consent is revoked, never edited or deleted. */
export function Consents({ rows, canWrite, revokedRef, onRevoked, onStart }: { rows: DecisionConsent[]; canWrite: boolean; /** The message that says a consent was revoked: the Revoke button is gone by then, so focus goes there. */ revokedRef: RefObject<HTMLElement | null>; onRevoked: () => void; onStart: () => void }) {
  const [revoking, setRevoking] = useState<DecisionConsent | null>(null)
  const [open, setOpen] = useState(false)
  /** The consents whose revocation got no answer: the save is one for all of them. */
  const [unanswered, setUnanswered] = useState<readonly string[]>([])
  const revoked = useRef(false)
  const revoke = useRevokeConsent()
  const title = (c: DecisionConsent) => providerName(c.provider) + ' consent for ' + taskName(c.purpose)
  const action = (c: DecisionConsent) =>
    canWrite && c.state === 'active' ? (
      <Button
        variant="outline"
        size="sm"
        aria-label={'Revoke the ' + title(c)}
        onClick={() => {
          onStart()
          setRevoking(c)
          setOpen(true)
        }}
      >
        Revoke
      </Button>
    ) : null
  const name = (c: DecisionConsent, strong = false) => <NameCell strong={strong} sub={<Sub>for {taskName(c.purpose)}</Sub>}>{providerName(c.provider)}</NameCell>
  return (
    <>
      <Records
        caption="Consents, active and revoked"
        rows={rows}
        keyOf={(c) => c.id}
        columns={[
          { head: 'Consent', width: 'w-[20%]', cell: (c) => name(c) },
          { head: 'May send', cell: (c) => <MaySend c={c} /> },
          { head: 'Granted', width: 'w-[22%]', cell: (c) => <Granted c={c} /> },
          { head: 'State', width: 'w-[18%]', cell: (c) => <State c={c} /> },
          ...(canWrite ? [{ head: 'Actions', width: 'w-28', actions: true, cell: action }] : []),
        ]}
        block={(c) => (
          <>
            <RecordHead actions={action(c)}>{name(c, true)}</RecordHead>
            <Pairs items={[['State', <State key="s" c={c} />], ['May send', <MaySend key="m" c={c} />], ['Granted', <Granted key="g" c={c} />]]} />
          </>
        )}
      />
      {revoking && (
        <ConfirmDialog
          open={open}
          onOpenChange={setOpen}
          title={'Revoke the ' + title(revoking) + '?'}
          description={
            <>
              From the next request, nothing is sent to {providerName(revoking.provider)} for {taskName(revoking.purpose)} (the run is refused). The record stays as history. A revoked consent cannot be reinstated: to allow it again you grant a new one. Revoking asks you to confirm it is you, unless you signed in recently.
            </>
          }
          confirmLabel="Revoke consent"
          check="It is not known whether the consent was revoked: treat it as still given until the list shows otherwise."
          save={revoke}
          earlierLost={unanswered.includes(revoking.id)}
          onCloseAutoFocus={(e) => {
            if (revoked.current) {
              revoked.current = false
              e.preventDefault()
              revokedRef.current?.focus()
            }
          }}
          onConfirm={async () => {
            revoked.current = false
            await explained(revoke.mutateAsync(revoking.id)).catch((e: unknown) => {
              if (lostAnswer(e)) setUnanswered((ids) => [...ids, revoking.id])
              throw e
            })
            revoked.current = true
            onRevoked()
          }}
        />
      )}
    </>
  )
}
