import type { ReactNode } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { ApiError } from '@/lib/api'
import { AboutThis } from '@/components/about-this'
import { InstantText } from '@/components/formatted'
import { QueryState } from '@/components/query-state'
import { LoadingState } from '@/components/state-panels'
import { SourceChip, ValueWell } from '@/features/settings/shared'
import type { ProviderName, SettingsMeta, TaskName } from './types'
import { lostAnswer } from '@/lib/saves'

/** The providers and tasks in words. A name outside the known ones (an older or newer server) is shown as it is. */
export const PROVIDER_NAME: Record<ProviderName, string> = { openrouter: 'OpenRouter', openai: 'OpenAI', anthropic: 'Anthropic', typesafe: 'TypeSafe' }
export const TASK_NAME: Record<TaskName, string> = { categorisation: 'Categorisation', label_suggestion: 'Label suggestions', alerts: 'Alert wording', payment_matching: 'Payment matching' }
export const TASK_TEXT: Record<TaskName, string> = {
  categorisation: 'Suggests a category for a transaction or commitment',
  label_suggestion: 'Suggests labels for an object',
  alerts: 'Optional extra wording for an alert',
  payment_matching: 'Helps choose between candidate payments',
}
export const providerName = (p: string) => PROVIDER_NAME[p as ProviderName] ?? p
export const taskName = (t: string) => TASK_NAME[t as TaskName] ?? t

/** The fields a decision task may send (ADR-0060), with what each carries. The four never-sent ones are named in NEVER_SENT. */
export const SENDABLE_FIELDS: { name: string; label: string; what: string }[] = [
  { name: 'description', label: 'Description', what: 'the bank\'s payment description text' },
  { name: 'amount', label: 'Amount', what: 'the transaction amount' },
  { name: 'currency', label: 'Currency', what: 'its currency' },
  { name: 'booking_date', label: 'Booking date', what: 'the booking date' },
  { name: 'merchant_name', label: 'Merchant name', what: 'the merchant\'s name (it may carry a person\'s name)' },
  { name: 'candidate_names', label: 'Names to choose from', what: 'the names of the categories, labels or commitments the model may choose from' },
]
/** Field identifiers as words, in the order given; one this build does not know stays an identifier. */
export const fieldNames = (fields: readonly string[]) => fields.map((f) => SENDABLE_FIELDS.find((x) => x.name === f)?.label ?? f).join(', ')
export const NEVER_SENT = 'account numbers (IBAN), counterparty names and balances'

export const ATTESTATIONS: Record<string, { label: string; text: string }> = {
  no_data_collection: { label: 'No data collection', text: 'I have denied data collection for my OpenRouter account and for requests.' },
  zdr_only: { label: 'Zero-data-retention only', text: 'I have limited routing to zero-data-retention endpoints.' },
}

export const isPinned = (m: SettingsMeta, member: string) => m.pinned.some((p) => p === member || p.endsWith('.' + member))

/**
 * Splits an error into messages for the members a form shows (the server names configuration keys, such as
 * decisions.tasks.alerts.timeout) and one for the form, which also takes every message about a member the form does not
 * show: none is dropped.
 */
export function memberErrors(err: unknown, shown: readonly string[]): { fields: Record<string, string>; form?: string } {
  if (!err) return { fields: {} }
  if (!(err instanceof ApiError)) return { fields: {}, form: err instanceof Error ? err.message : 'Something went wrong.' }
  const known: Record<string, string> = {
    version_conflict: 'Not saved: this changed elsewhere. The latest values have been loaded; review them and save again.',
    setting_pinned: 'Not saved: a member you changed is set by configuration and cannot be changed here.',
    root_token_required: 'Not saved: changing these settings with an API token needs the root token of the root account.',
    reauthentication_required: 'Not saved: this needs a recent sign-in and the check was not completed. Nothing was changed.',
    secret_unreadable: 'Not saved: a stored key does not open with the key-encryption key. Write the key again.',
    forbidden: 'Not saved: you do not hold the integrations:write grant. Nothing was changed.',
  }
  if (known[err.code]) return { fields: {}, form: known[err.code] }
  const fields: Record<string, string> = {}
  const rest: string[] = []
  for (const e of err.errors) {
    const m = e.field.split(/[.[]/).find((x) => shown.includes(x))
    if (m) fields[m] ??= e.message
    else rest.push(e.message)
  }
  return { fields, form: err.errors.length === 0 ? err.message : rest.join(' ') || undefined }
}

/** The same words for a confirmed action, whose dialog shows an error's message. A lost answer is the dialog's to word. */
export async function explained<T>(action: Promise<T>): Promise<T> {
  try {
    return await action
  } catch (e) {
    if (lostAnswer(e)) throw e
    throw new Error(memberErrors(e, []).form ?? 'The action failed.', { cause: e })
  }
}

/** Whether nothing of a provider or task is stored here: what a reset leaves. */
export const atDefaults = (s: SettingsMeta) => !Object.values(s.sources).includes('api')

export const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean)
export const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i])
/** Same members, whatever the order (the order of a field list means nothing). */
export const sameSet = (a: readonly string[], b: readonly string[]) => new Set(a).size === new Set(b).size && a.every((x) => b.includes(x))

/** A member nobody can change here (pinned by configuration, or no write grant): its value as text, with where it comes from. */
export function LockedMember({ label, name, s, children }: { label: string; name: string; s: SettingsMeta; children: ReactNode }) {
  return (
    <div data-member={name}>
      <p className="mb-1 text-sm font-medium">{label}</p>
      <ValueWell className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="min-w-0">{children}</span>
        <SourceChip source={s.sources[name]} />
      </ValueWell>
    </div>
  )
}

/** Where every value of one provider or task comes from, and when it was last written: closed until asked for. */
export function Origins({ s, members, children }: { s: SettingsMeta; members: [string, string][]; children?: ReactNode }) {
  return (
    <AboutThis summary="Where each value comes from">
      <dl className="@container space-y-2">
        {members.map(([m, label]) => (
          <div key={m} data-origin={m} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <dt>{label}</dt>
            <dd>
              <SourceChip source={s.sources[m]} />
            </dd>
          </div>
        ))}
      </dl>
      <p>A pinned value is set by configuration: change it there, not here.</p>
      {children}
      <p>
        {s.updated_at ? (
          <>
            Last written here <InstantText value={s.updated_at} wrap />
          </>
        ) : (
          'Nothing written here yet: every value is a configured value or a default'
        )}
        . Version {s.version}.
      </p>
    </AboutThis>
  )
}

type Request = Pick<UseQueryResult<unknown>, 'data' | 'error' | 'isError' | 'isPending' | 'isFetching' | 'dataUpdatedAt' | 'refetch'>
/** One kind of data a segment is built from: what it is called, and the request or requests that read it. */
export interface Source {
  label: string
  items: { label: string; query: Request }[]
}

/**
 * Every request behind the open segment that failed, above its records: one that has nothing to show, and one whose reload
 * failed, with how old its data is. That includes data of another segment (a task row speaks about the consents) and what
 * the band above the card is made from. When all requests of a kind failed it is one problem, and when everything did
 * (no connection) that is one too.
 */
export function Problems({ sources }: { sources: Source[] }) {
  const as = (label: string, items: Source['items']) => {
    // The one with nothing to show, else the oldest.
    const age = (i: Source['items'][number]) => (i.query.data === undefined ? 0 : i.query.dataUpdatedAt)
    const query = [...items].sort((a, b) => age(a) - age(b))[0]!.query
    return { label, query: { ...query, refetch: () => Promise.all(items.map((i) => i.query.refetch())).then((r) => r[0]!) } as Request }
  }
  const failed = (s: Source) => s.items.filter((i) => i.query.isError)
  const all = sources.flatMap((s) => s.items)
  const problems = all.every((i) => i.query.isError)
    ? [as('decision settings', all)]
    : sources.flatMap((s) => (failed(s).length === s.items.length ? [as(s.label, s.items)] : failed(s)))
  if (problems.length === 0) return null
  return (
    <div className="space-y-3 border-t border-border px-4 py-3 sm:px-5">
      {problems.map((p) => (
        <QueryState bare key={p.label} query={p.query} label={p.label} stamp="none">
          {() => null}
        </QueryState>
      ))}
    </div>
  )
}

/** The records of one segment once every request has been answered. Problems says which failed; the others stay usable. */
export function LoadedRecords<S, N extends string>({ items, label, children }: { items: { name: N; query: UseQueryResult<S> }[]; label: string; children: (rows: { name: N; s: S }[]) => ReactNode }) {
  if (items.some((i) => i.query.isPending))
    return (
      <div className="border-t border-border px-4 py-4 sm:px-5">
        <LoadingState label={label} />
      </div>
    )
  const rows = items.flatMap((i) => (i.query.data !== undefined ? [{ name: i.name, s: i.query.data }] : []))
  return rows.length > 0 && children(rows)
}
