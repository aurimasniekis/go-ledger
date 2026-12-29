// What the spending pages make of the server's answers. No money is added or subtracted here; a Number made from an
// amount is for the length of a bar and nothing else.
import { TONES } from '@/lib/tones'
import { MONTH_NAMES } from '@/lib/format'
import type { Change, GroupBy, Look, Money, SpendingLine } from './types'

export const KIND_NAMES: Record<string, string> = { cash: 'Cash withdrawn' }

export const NONE_NAMES: Record<GroupBy, string> = { category: 'No category', label: 'No label', merchant: 'No merchant' }

export const lookOfLine = (l: SpendingLine): Look | undefined => l.category ?? l.label ?? l.merchant

export function lineName(l: SpendingLine, by: GroupBy): string {
  return lookOfLine(l)?.name ?? (l.kind ? (KIND_NAMES[l.kind] ?? l.kind) : NONE_NAMES[by])
}

/** The CSS colour of a chart mark in this look; a merchant has none of its own. */
export function fillOf(look: Look | null | undefined): string {
  if (!look) return 'var(--tone-slate-fill)'
  if (!look.color) return 'var(--chart-1)'
  return `var(--tone-${(TONES as readonly string[]).includes(look.color) ? look.color : 'slate'}-fill)`
}

/** For geometry only. */
export const size = (m: Money | null | undefined): number => Math.max(0, Number(m?.amount ?? 0))

export const monthName = (m: string): string => MONTH_NAMES[Number(m.slice(5, 7)) - 1] ?? m
export const shortMonth = (m: string): string => monthName(m).slice(0, 3)
export const daysIn = (m: string): number => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate()

export const payments = (n: number) => (n === 1 ? '1 payment' : `${n} payments`)

/** "as usual", or how much more or less than usual; null when there is no usual figure yet. */
export function usualText(change: Change | null, shown: (amount: string) => string): string | null {
  if (!change) return null
  if (change.direction === 'same') return 'as usual'
  return `${shown(change.amount.amount)} ${change.direction} than usual`
}

/** A month before the first imported transaction: nothing is known of it, so nothing is shown, not 0.00. */
export const beforeData = (month: string, historyFrom: string | null | undefined) => !!historyFrom && month < historyFrom.slice(0, 7)

/** The largest money out of the lines, for bars against the largest. */
export const largest = (lines: SpendingLine[]) => Math.max(0, ...lines.map((l) => size(l.money_out)))
