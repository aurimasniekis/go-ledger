import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { api } from '@/lib/auth'
import type { DeploymentSetting, SettingsGroup, SettingsGroupSummary } from './types'

export const settingsKey = ['settings'] as const
export const groupKey = (group: string) => [...settingsKey, 'group', group] as const

export function useSettingsList(enabled = true) {
  return useQuery({
    enabled,
    queryKey: [...settingsKey, 'list'],
    queryFn: ({ signal }) => apiFetch<{ items: SettingsGroupSummary[] }>(api('/settings'), { signal }).then((p) => p.items),
  })
}

export const readGroup = (group: string, signal?: AbortSignal) => apiFetch<SettingsGroup>(api('/settings/' + group), { signal })

export function useSettingsGroup(group: string, enabled = true) {
  return useQuery({ enabled, queryKey: groupKey(group), queryFn: ({ signal }) => readGroup(group, signal) })
}

export function useDeploymentSettings() {
  return useQuery({
    queryKey: [...settingsKey, 'deployment'],
    queryFn: ({ signal }) => apiFetch<{ items: DeploymentSetting[] }>(api('/settings/deployment'), { signal }).then((p) => p.items),
  })
}

export interface PatchVars {
  version: number
  /** A merge patch: a value sets a member, null removes its stored value. May hold a write-only secret: never render or log it. */
  patch: Record<string, unknown>
  /** Confirms a change of the reporting zone (ADR-0066 point 6a). */
  reclassify?: boolean
}

export const patchGroup = (group: string, v: PatchVars, o?: { leaveTold: boolean }) =>
  apiFetch<SettingsGroup>(api('/settings/' + group), {
    ...o,
    method: 'PATCH',
    headers: { 'If-Match': `"${v.version}"` },
    json: v.reclassify ? { ...v.patch, reclassify: true } : v.patch,
  })

export const resetGroup = (group: string, v: { version: number; reclassify?: boolean }) =>
  apiFetch<SettingsGroup>(api('/settings/' + group), {
    method: 'DELETE',
    headers: { 'If-Match': `"${v.version}"` },
    json: v.reclassify ? { reclassify: true } : undefined,
  })
