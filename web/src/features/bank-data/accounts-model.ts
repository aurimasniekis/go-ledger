// Pure helpers of the Accounts screens (spec v2 6.1, 6.2): which account goes in which purpose group, which balance a
// row shows and the group totals, which are the server's own by_purpose figures. Money is never parsed or combined
// here; counts and calendar days are.
import type { Money } from '@/features/month/types'
import type { Outlook } from '@/features/outlook/types'
import type { BankBalance, BankConnection } from '@/features/banking/types'
import { PURPOSE_ORDER, isOwed, type AccountPurpose, type PurposeSetting } from './purposes'
import type { BankAccountEntry } from './types'

/** One purpose card of /accounts: its accounts, and the server's totals for it (one per currency). */
export interface AccountGroup {
  purpose: AccountPurpose
  accounts: BankAccountEntry[]
  /**
   * The outlook's `currencies[].by_purpose` totals of this purpose, the reporting currency first; undefined when the
   * outlook is not available (no grant, failed, loading). An empty list: none of its accounts has a usable balance.
   */
  totals?: Money[]
  /** Whether the purpose counts in Balance, from the counting settings (else the outlook's group); undefined when unknown. */
  counts?: boolean
  owed: boolean
}

export const purposeOf = (a: Pick<BankAccountEntry, 'purpose'>): AccountPurpose => a.purpose ?? 'day_to_day'

/** The groups in the order of spec v2 4.1, only those with accounts. Accounts the bank no longer reports are left out unless shown. */
export function accountGroups(
  accounts: BankAccountEntry[],
  outlook: Outlook | undefined,
  settings: PurposeSetting[] | undefined,
  { showGone = false, reporting }: { showGone?: boolean; reporting?: string | null } = {},
): AccountGroup[] {
  const shown = accounts.filter((a) => showGone || !a.no_longer_reported)
  const currencies = outlook ? [...outlook.currencies].sort((a, b) => (a.currency === reporting ? -1 : b.currency === reporting ? 1 : 0)) : undefined
  return PURPOSE_ORDER.map((purpose) => {
    const groups = currencies?.flatMap((c) => (c.by_purpose ?? []).filter((g) => g.purpose === purpose))
    const setting = settings?.find((s) => s.purpose === purpose)
    return {
      purpose,
      accounts: shown.filter((a) => purposeOf(a) === purpose),
      totals: groups?.map((g) => g.total),
      counts: isOwed(purpose) ? false : (setting?.counts_toward_balance ?? groups?.[0]?.counts_toward_balance),
      owed: isOwed(purpose),
    }
  }).filter((g) => g.accounts.length > 0)
}

/** How many accounts the bank no longer reports (hidden until the toggle shows them). */
export const goneCount = (accounts: BankAccountEntry[]) => accounts.filter((a) => a.no_longer_reported).length

const TYPE_RANK: Record<BankBalance['type'], number> = { booked: 0, available: 1, expected: 2, other: 3 }

/** The balance a row shows: the booked one when reported, else available, expected, then any. Undefined without one. */
export function rowBalance(a: Pick<BankAccountEntry, 'balances'>): BankBalance | undefined {
  return [...a.balances].sort((x, y) => TYPE_RANK[x.type] - TYPE_RANK[y.type])[0]
}

/** "EB" for Example Bank: the bank's initials in the row's avatar. */
export function initials(name: string): string {
  const words = name.split(/\s+/).filter((w) => /\p{L}|\p{N}/u.test(w))
  return (words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0] ?? '?').slice(0, 2)).toUpperCase()
}

/** Whole days from now until the consent ends (0 once it has ended); undefined without a date. */
export function consentDaysLeft(c: Pick<BankConnection, 'consent_valid_until'>, now: number): number | undefined {
  if (!c.consent_valid_until) return undefined
  const until = Date.parse(c.consent_valid_until)
  if (Number.isNaN(until)) return undefined
  return Math.max(0, Math.floor((until - now) / 86_400_000))
}

/**
 * The stale tone of a consent date (spec v2 6.1, product-lead S4): 14 days or fewer left. The server's own flag
 * (consent_expires_soon, bankconnect.ConsentWarnDays = 14) decides when it is set; the day count covers a cached card.
 */
export function consentSoon(c: Pick<BankConnection, 'consent_valid_until' | 'consent_expires_soon' | 'status'>, now: number): boolean {
  if (c.consent_expires_soon) return true
  const left = consentDaysLeft(c, now)
  return c.status === 'active' && left !== undefined && left <= 14
}

/** "Enable Banking" for the provider identifier; the identifier itself for one this UI does not know. */
export function providerName(id: string): string {
  return id === 'enable_banking' || id === 'enablebanking' ? 'Enable Banking' : id
}

/** "connection active", "reconnect needed", ... for the account detail header. */
export function connectionWords(status: BankAccountEntry['connection_status']): string {
  switch (status) {
    case 'active':
      return 'connection active'
    case 'pending':
      return 'connection waiting for consent'
    case 'reconnect_required':
      return 'reconnect needed'
    case 'failed':
      return 'connection failed'
    case 'disconnected':
      return 'disconnected'
  }
}
