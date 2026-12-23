import type { ListedCommitment, NextDue } from './types'

export const commitment = (over: Partial<ListedCommitment> = {}): ListedCommitment => ({
  id: 'c-rent', name: 'Rent', kind: 'service', amount: { amount: '800.00', currency: 'EUR' },
  schedule: { version: 1, frequency: 'monthly', interval: 1, day: 2 }, start_date: '2026-01-01', end_date: null, priority: 'essential', notes: null,
  match_tolerance: null, leeway: null, version: 3, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', next_due: null, ...over,
})

/** A server-computed next_due (C-UI-S8-1); occurrence_id null means the server planned it from the schedule. */
export const nextDue = (due_date: string, occurrence_id: string | null = null, status: NextDue['status'] = 'upcoming', amount = '800.00'): NextDue => ({
  due_date, amount: { amount, currency: 'EUR' }, occurrence_id, status,
})
