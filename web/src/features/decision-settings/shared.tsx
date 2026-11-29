import type { ReactNode } from 'react'
import { ApiError } from '@/lib/api'
import { StatusBadge } from '@/components/status-badge'
import { InstantText } from '@/components/formatted'
import type { ApplyState, SettingSource, SettingsMeta } from './types'

/** The fields a decision task may send (ADR-0060), with what each carries. The four never-sent ones are named in NEVER_SENT. */
export const SENDABLE_FIELDS: { name: string; what: string }[] = [
  { name: 'description', what: 'the bank\'s payment description text' },
  { name: 'amount', what: 'the transaction amount' },
  { name: 'currency', what: 'its currency' },
  { name: 'booking_date', what: 'the booking date' },
  { name: 'merchant_name', what: 'the merchant\'s name (it may carry a person\'s name)' },
  { name: 'candidate_names', what: 'the names of the categories, labels or commitments the model may choose from' },
]
export const NEVER_SENT = 'account numbers (IBAN), counterparty names and balances'

export const ATTESTATIONS: Record<string, { label: string; text: string }> = {
  no_data_collection: { label: 'No data collection', text: 'I have denied data collection for my OpenRouter account and for requests.' },
  zdr_only: { label: 'Zero-data-retention only', text: 'I have limited routing to zero-data-retention endpoints.' },
}

export const SOURCE_TEXT: Record<SettingSource, string> = {
  default: 'built-in default',
  api: 'set here, stored in Ledger',
  captured: 'captured at first start',
  yaml: 'configuration file',
  environment: 'environment variable',
  dotenv: '.env file',
  flag: 'command-line flag',
  file: 'secret file',
}

export const isPinned = (m: SettingsMeta, member: string) => m.pinned.some((p) => p === member || p.endsWith('.' + member))

/** Where a member's value comes from, said in words; a configured value cannot be changed here. */
export function Source({ meta, member }: { meta: SettingsMeta; member: string }) {
  const s = meta.sources[member]
  const pinned = isPinned(meta, member)
  return (
    <span data-testid={`source-${member}`} className="text-xs text-muted-foreground">
      {s ? SOURCE_TEXT[s] : 'source not reported'}
      {pinned && ' · pinned: change it where it is configured, not here'}
    </span>
  )
}

const APPLY_CODES: Record<string, string> = {
  secret_unreadable: 'a stored key does not open with the key-encryption key: write it again, or run the reseal command on the host',
  provider_unavailable: 'a task names a provider this build has no adapter for',
  apply_failed: 'the decision service could not be rebuilt',
}

/** Whether the saved values are in force. A failed rebuild leaves the write stored but no task running: said plainly. */
export function ApplyBadge({ state }: { state: ApplyState }) {
  if (state.state === 'applied') return <StatusBadge status="fresh" label="Settings applied" />
  if (state.state === 'restart_required') return <StatusBadge status="pending" label="Applies at next start" />
  return <StatusBadge status="error" label="Not in force" />
}

export function ApplyNote({ state }: { state: ApplyState }) {
  if (state.state === 'applied') return null
  return (
    <p role="alert" className="rounded-md border-2 border-warning bg-warning-bg p-2 text-sm text-warning [overflow-wrap:anywhere]" data-testid="apply-note">
      {state.state === 'failed'
        ? 'The last change is saved but could not be applied: no decision task runs until this is fixed'
        : 'The last change is saved and applies at the next start'}
      {state.code && <> ({state.code}: {APPLY_CODES[state.code] ?? 'see the server log'})</>}.
      {state.at && (
        <>
          {' '}
          Checked <InstantText value={state.at} wrap />.
        </>
      )}
    </p>
  )
}

export function Written({ meta }: { meta: SettingsMeta }) {
  return meta.updated_at ? (
    <>
      Last written here <InstantText value={meta.updated_at} wrap />
    </>
  ) : (
    <>Nothing written here yet: every value is a configured value or a default</>
  )
}

/** Splits an error into messages for members (the server names configuration keys; the last segment is the member) and one for the form. */
export function memberErrors(err: unknown): { fields: Record<string, string>; form?: string } {
  if (!err) return { fields: {} }
  if (!(err instanceof ApiError)) return { fields: {}, form: err instanceof Error ? err.message : 'Something went wrong.' }
  const known: Record<string, string> = {
    version_conflict: 'Not saved: this changed elsewhere. The latest values have been loaded; review them and save again.',
    setting_pinned: 'Not saved: a member you changed is set by configuration and cannot be changed here. The page has been reloaded.',
    root_token_required: 'Not saved: changing these settings with an API token needs the root token of the root account.',
    reauthentication_required: 'Not saved: this needs a recent sign-in and the check was not completed. Nothing was changed.',
    secret_unreadable: 'Not saved: a stored key does not open with the key-encryption key. Write the key again.',
    forbidden: 'Not saved: you do not hold the integrations:write grant. Nothing was changed.',
  }
  if (known[err.code]) return { fields: {}, form: known[err.code] }
  const fields: Record<string, string> = {}
  const rest: string[] = []
  for (const e of err.errors) {
    const m = e.field.split('.').pop() ?? e.field
    if (m && m !== e.field.split('.')[0]) fields[m] ??= e.message
    else rest.push(e.message)
  }
  return { fields, form: err.errors.length === 0 ? err.message : rest.join(' ') || undefined }
}

export const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean)
export const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i])
/** Same members, whatever the order (the order of a field list means nothing). */
export const sameSet = (a: readonly string[], b: readonly string[]) => new Set(a).size === new Set(b).size && a.every((x) => b.includes(x))

export function Card({ id, title, aside, children }: { id: string; title: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="space-y-3 rounded-md border border-border bg-surface p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={id} className="text-base font-semibold [overflow-wrap:anywhere]">
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  )
}
