import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { api } from '@/lib/auth'
import { patchGroup, readGroup } from '@/features/settings/api'

export interface AlertKindState {
  kind: string
  group: 'money' | 'commitments' | 'banks_and_ledger'
  title: string
  /** When it is raised, with the setting written in. */
  raised: string
  /** The same sentence with {value} where the setting goes. */
  template: string
  cleared: string
  unit: 'days' | 'hours' | 'percent' | 'times' | 'amount' | null
  value: number | null
  amount: string | null
  currency: string | null
  enabled: boolean
  pulse: boolean
  available: boolean
  last_checked_at: string | null
  next_check_at: string | null
  open: number
}

export const alertKindsKey = ['alert-kinds'] as const

export function useAlertKinds(enabled = true) {
  return useQuery({
    enabled,
    queryKey: alertKindsKey,
    queryFn: ({ signal }) => apiFetch<{ items: AlertKindState[] }>(api('/alert-kinds'), { signal }).then((p) => p.items),
  })
}

/** Changes members of one kind's settings, over the version read just now: each control sets only its own member. */
export async function saveAlertKind(kind: string, patch: Record<string, unknown>) {
  const group = 'alert_kinds.' + kind
  const now = await readGroup(group)
  return patchGroup(group, { version: now.version, patch })
}
