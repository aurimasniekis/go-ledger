// Month and time helpers for the monthly view. Calendar arithmetic only; no money.

import { MONTH_NAMES } from '@/lib/format'
import { relativeTime } from '@/lib/relative-time'
import type { MonthItem } from './types'

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/

export function isMonth(s: unknown): s is string {
  return typeof s === 'string' && MONTH.test(s)
}

/** The month before or after m (n may be negative). */
export function shiftMonth(m: string, n: number): string {
  const [y, mo] = m.split('-').map(Number) as [number, number]
  const idx = y * 12 + (mo - 1) + n
  return `${String(Math.floor(idx / 12)).padStart(4, '0')}-${String((idx % 12) + 1).padStart(2, '0')}`
}

/** The month a Date falls in, in the browser's time zone. */
export function monthOf(d: Date): string {
  return `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function monthLabel(m: string): string {
  const [y, mo] = m.split('-').map(Number) as [number, number]
  return `${MONTH_NAMES[mo - 1] ?? ''} ${y}`
}

/** A timestamp as "2026-11-21 12:00 UTC": unambiguous, and the same wherever it is read. */
export function utcStamp(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ') + ' UTC'
}

/** How long ago, in the one wording used everywhere: "just now", "7 min ago", "3 h ago", "2 days ago" (S0 relativeTime). */
export function ageLabel(fromMs: number, nowMs: number): string {
  return relativeTime(fromMs, nowMs)
}

/** True for a decimal string that is zero ("0", "0.00"): a text check, not arithmetic. */
export function isZeroAmount(a: string): boolean {
  return /^0(\.0*)?$/.test(a)
}

/**
 * Whether a row offers "Plan a later date", and "Manage plan" for a plan that exists. It mirrors the server's guard for a
 * new plan, deferrals.CheckOccurrence: a cancelled or paid occurrence, one with nothing outstanding and one "not recorded"
 * (due before its commitment was created, ADR-0042) are refused, so they are not offered it. An existing plan stays
 * manageable whatever its occurrence's state, because its undo is not guarded by that check.
 */
export function canPlanLater(i: Pick<MonthItem, 'payment' | 'deferral'>): boolean {
  if (i.deferral) return true
  const p = i.payment
  return p.status !== 'paid' && p.status !== 'cancelled' && p.timing !== 'not_recorded' && !isZeroAmount(p.outstanding_amount.amount)
}
