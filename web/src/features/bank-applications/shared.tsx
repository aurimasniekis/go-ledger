import { CircleOff, KeyRound, Lock } from 'lucide-react'
import { Settled, Sub } from '@/components/records'
import { Flag, SourceChip } from '@/features/settings/shared'
import type { SettingsSource } from '@/features/settings/types'
import { formatInstant } from '@/lib/format'
import type { ManagedApplication } from './types'

/** Ledger's own names for the two kinds of application. Neither says anything about the environment. */
export const MODE = { app: 'App mode', developer: 'Developer mode' } as const
export const ENVIRONMENT = { production: 'Production', sandbox: 'Sandbox' } as const

/** The list key of an application: stored ones have an id, and a stored one can share its name with a configured slot. */
export const keyOf = (a: ManagedApplication) => a.id ?? a.name
/** A stored application whose name a configured slot holds (C-S7c-shadow): it is not in force, and only its id reaches it. */
export const isShadowed = (list: ManagedApplication[] | undefined, a: ManagedApplication) => a.source === 'api' && !!list?.some((x) => x.source === 'config' && x.name === a.name)
/** What a write addresses: the id of a shadowed row, otherwise the name. */
export const refOf = (list: ManagedApplication[] | undefined, a: ManagedApplication) => (isShadowed(list, a) ? a.id! : a.name)

/** Whether it can be used, and only then whether it is on: an application that is not in use must not read as enabled. */
export function State({ a, shadowed }: { a: ManagedApplication; shadowed: boolean }) {
  if (shadowed) return <Flag tone="error">Not in use</Flag>
  if (a.private_key_state === 'unreadable') return <Flag tone="error">Cannot be used</Flag>
  if (a.source === 'api' && a.apply_state.state === 'failed') return <Flag tone="error">Not in use</Flag>
  return (
    <>
      {a.enabled ? <Settled>Enabled</Settled> : <Settled icon={CircleOff} off>Disabled</Settled>}
      {a.source === 'api' && a.apply_state.state === 'restart_required' && <Sub>In force after a restart</Sub>}
    </>
  )
}

export function KeyState({ a }: { a: ManagedApplication }) {
  const written = a.source === 'api' && a.private_key_set_at ? <Sub>Written {formatInstant(a.private_key_set_at)}</Sub> : null
  if (a.private_key_state === 'unreadable')
    return (
      <>
        <Flag tone="error">Unreadable</Flag>
        {written}
      </>
    )
  if (a.source === 'config') return <Settled icon={KeyRound}>Set outside Ledger</Settled>
  if (!a.private_key_set) return <Settled icon={CircleOff} off>Not set</Settled>
  return (
    <>
      <Settled icon={KeyRound}>Set</Settled>
      {written}
    </>
  )
}

/** Stored here, or the configuration layer that defines it; "configuration" while the deployment view has not named the layer. */
export const ComesFrom = ({ a, layer }: { a: ManagedApplication; layer: SettingsSource | undefined }) =>
  a.source === 'api' || layer ? (
    <SourceChip source={a.source === 'api' ? 'api' : layer} />
  ) : (
    <Flag tone="neutral" icon={Lock}>Pinned · configuration</Flag>
  )

/** How many connections use an application: a number is shown only once the whole list has been read. */
export interface Uses {
  complete: boolean
  failed: boolean
  count: (name: string) => number
}
export function UsedBy({ a, shadowed, uses }: { a: ManagedApplication; shadowed: boolean; uses: Uses }) {
  if (shadowed) return <span className="text-muted-foreground">Served by the configured one</span>
  const n = uses.count(a.name)
  if (uses.complete) return n === 0 ? <span className="text-muted-foreground">None</span> : <>{n === 1 ? '1 connection' : `${n} connections`}</>
  if (!uses.failed) return <span className="text-muted-foreground">Counting…</span>
  return n > 0 ? <>{n} or more: the list could not be read in full</> : <span className="text-muted-foreground">Could not be counted</span>
}
