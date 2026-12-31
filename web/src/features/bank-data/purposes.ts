// Account purposes as the UI presents them (spec v2 section 4, ADR-0089, ADR-0093): names, hints, the bank's type in
// words, and the purpose API. The server owns every figure and every counting decision; nothing here adds money.
import { useQuery, type QueryKey } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { attentionKey } from '@/lib/attention'
import { connectionsKey } from '@/features/banking/api'
import type { AccountPurpose } from '@/features/outlook/types'
import { bankDataKey } from './api'
import type { BankAccountEntry } from './types'

export type { AccountPurpose }

/** The built-in purposes in display order (spec v2 4.1): the order of the Accounts groups and of the PurposeControl. */
export const PURPOSE_ORDER: AccountPurpose[] = ['day_to_day', 'savings', 'emergency_fund', 'credit_card', 'loan', 'investment', 'other']

/** Name and one-line hint of each purpose (spec v2 4.2). */
export const PURPOSES: Record<AccountPurpose, { label: string; hint: string }> = {
  day_to_day: { label: 'Day-to-day', hint: 'Current accounts you pay from' },
  savings: { label: 'Savings', hint: 'Money you set aside' },
  emergency_fund: { label: 'Emergency fund', hint: 'Kept for the unexpected' },
  credit_card: { label: 'Credit card', hint: 'Shown as owed, never added to Balance' },
  loan: { label: 'Loan', hint: 'Shown as owed, never added to Balance' },
  investment: { label: 'Investment', hint: 'Long-term holdings' },
  other: { label: 'Other', hint: 'Anything else' },
}

export const purposeLabel = (p: AccountPurpose | undefined) => (p ? (PURPOSES[p]?.label ?? p) : 'Day-to-day')

/** Credit cards and loans: money owed, never counted in Balance whatever is stored (ADR-0093 point 2). */
export const isOwed = (p: AccountPurpose) => p === 'credit_card' || p === 'loan'

// The bank codes whose meaning the adapter maps (ADR-0089 point 3). Any other code is shown as the code alone.
const BANK_TYPE_NAME: Record<string, string> = { CACC: 'Current', SVGS: 'Savings', CARD: 'Card', LOAN: 'Loan' }
const BANK_TYPE_LONG: Record<string, string> = { CACC: 'current account', SVGS: 'savings account', CARD: 'card account', LOAN: 'loan account' }

type Typed = Pick<BankAccountEntry, 'provider_account_type' | 'purpose_source'>

/**
 * The bank's type as a short fact: "bank type Current (CACC)", "bank type TRAN", "type not read yet", or "bank gave no
 * type · treated as day-to-day" (ADR-0093 point 10), which says why such an account is in the day-to-day group unless
 * the person chose a purpose.
 */
export function bankTypeText(a: Typed): string {
  if (a.purpose_source === 'not_read') return 'type not read yet'
  const code = a.provider_account_type
  if (!code) return a.purpose_source === 'user' ? 'bank gave no type' : 'bank gave no type · treated as day-to-day'
  const name = BANK_TYPE_NAME[code]
  return name ? `bank type ${name} (${code})` : `bank type ${code}`
}

/** "SVGS (savings account)" or "TRAN", for the PurposeControl's provenance sentence; null without a code. */
export function bankTypeLong(code: string | null | undefined): string | null {
  if (!code) return null
  const long = BANK_TYPE_LONG[code]
  return long ? `${code} (${long})` : code
}

/** The person chose this account's purpose (a correction beside the bank's type, never in its place). */
export const userSet = (a: Pick<BankAccountEntry, 'purpose_source'>) => a.purpose_source === 'user'

/** GET /bank-account-purposes: one counting setting per purpose (ADR-0089 point 5, ADR-0093). */
export interface PurposeSetting {
  purpose: AccountPurpose
  counts_toward_balance: boolean
  owed: boolean
  /** True while the person has not set it. */
  default: boolean
  set_at: string | null
  version: number | null
}

export const purposeSettingsKey = [...bankDataKey, 'purpose-settings'] as const

export function usePurposeSettings(enabled = true) {
  return useQuery({
    queryKey: purposeSettingsKey,
    enabled,
    queryFn: ({ signal }) => readPurposeSettings(signal),
  })
}

export async function readPurposeSettings(signal?: AbortSignal): Promise<PurposeSetting[]> {
  return (await apiFetch<{ items: PurposeSetting[] }>('/api/v1/bank-account-purposes', { signal })).items
}

/**
 * Every cached query a purpose or counting change touches: the bank data (accounts, the account, the settings), the
 * outlook (Balance and its by_purpose groups), the connection cards (their accounts carry the purpose) and the attention
 * counts. A save stays pending until they are refetched, so the figures shown are always the server's.
 */
export const PURPOSE_KEYS: QueryKey[] = [bankDataKey, ['outlook'], ['estimate'], connectionsKey, attentionKey]

const ifMatch = (v: number | null | undefined): Record<string, string> => (v ? { 'If-Match': `"${v}"` } : {})
const accountPath = (id: string) => `/api/v1/bank-accounts/${encodeURIComponent(id)}/purpose`

/**
 * Sets the person's purpose. A first choice is sent without a version; replacing one names its version (If-Match),
 * so a change made elsewhere is a 409 version_conflict and never overwritten. Returns the account.
 */
export function setAccountPurpose(id: string, purpose: AccountPurpose, version: number | null | undefined): Promise<BankAccountEntry> {
  return apiFetch<BankAccountEntry>(accountPath(id), { method: 'PUT', json: { purpose }, headers: ifMatch(version) })
}

/** Removes the person's choice: the account goes back to the bank's default. Needs the choice's version. Returns the account. */
export function resetAccountPurpose(id: string, version: number): Promise<BankAccountEntry> {
  return apiFetch<BankAccountEntry>(accountPath(id), { method: 'DELETE', headers: ifMatch(version) })
}

/**
 * Undoes a reset: `removed` is the version the reset took away. The server makes the choice again only while there is none
 * and that was the last removal, else 409 (ADR-0011). Returns the account.
 */
export function restoreAccountPurpose(id: string, purpose: AccountPurpose, removed: number): Promise<BankAccountEntry> {
  return apiFetch<BankAccountEntry>(`${accountPath(id)}?removed_version=${removed}`, { method: 'PUT', json: { purpose } })
}

/** The account's purpose as it is now, and whether it is the person's choice. */
export function readAccountPurpose(id: string): Promise<{ purpose: AccountPurpose; purpose_source: BankAccountEntry['purpose_source'] }> {
  return apiFetch(accountPath(id))
}

/** Sets whether accounts of a purpose count toward Balance and the outlook (settings:write). Returns the setting. */
export function setPurposeCounting(purpose: AccountPurpose, counts: boolean, version: number | null | undefined): Promise<PurposeSetting> {
  return apiFetch<PurposeSetting>(`/api/v1/bank-account-purposes/${encodeURIComponent(purpose)}`, {
    method: 'PUT',
    json: { counts_toward_balance: counts },
    headers: ifMatch(version),
  })
}
