import type { ReactNode } from 'react'
import { StatusBadge } from '@/components/status-badge'
import { formatInstant } from '@/lib/format'
import { Mono } from '@/components/mono'
import type { ApplyState, SettingsSource } from './types'

export const SOURCE_LABEL: Record<SettingsSource, string> = {
  default: 'Default',
  api: 'Stored here',
  captured: 'Captured at first start',
  flag: 'Command-line flag',
  environment: 'Environment',
  dotenv: '.env file',
  yaml: 'YAML file',
  file: 'Secret file',
}

/** A source and whether it pins the member: every configuration layer pins, the stored value, the default and the captured zone do not. */
export const isLayer = (s: SettingsSource | undefined) => s === 'flag' || s === 'environment' || s === 'dotenv' || s === 'yaml' || s === 'file'

/** Where a group's values stand after the last write: in force, not applied (with the stable code), or waiting for a restart. */
export function ApplyBadge({ state, detailed = false }: { state: ApplyState; detailed?: boolean }): ReactNode {
  if (state.state === 'failed') {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <StatusBadge status="error" label="Not applied" />
        {detailed && (
          <span>
            {state.code ? <Mono>{state.code}</Mono> : null}
            {state.at ? <> at {formatInstant(state.at)}</> : null}
          </span>
        )}
      </span>
    )
  }
  if (state.state === 'restart_required') return <StatusBadge status="stale" label="Restart required" />
  return <StatusBadge status="fresh" label="Applied" />
}
