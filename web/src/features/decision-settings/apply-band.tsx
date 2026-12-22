import { History, KeyRound } from 'lucide-react'
import { InstantText } from '@/components/formatted'
import { Mono } from '@/components/mono'
import { Band } from '@/features/settings/shared'
import { providerName } from './shared'
import type { DecisionProviderSettings, SettingsMeta } from './types'

const REASON: Record<string, string> = {
  provider_unavailable: 'A task names a provider this build has no adapter for.',
  apply_failed: 'The decision service could not be rebuilt.',
}
const Reseal = () => <Mono>ledger settings reseal</Mono>

/**
 * Whether the saved values are in force, once above the card: the decision service is rebuilt as a whole, so a failure
 * is about every provider and task. A failed rebuild leaves the write stored but no task running, and that is said.
 */
export function ApplyBand({ providers, all }: { providers: { name: string; s: DecisionProviderSettings }[]; all: SettingsMeta[] }) {
  const failed = all.filter((s) => s.apply_state.state === 'failed')
  const codes = [...new Set(failed.map((s) => s.apply_state.code).filter((c) => c !== undefined))]
  const at = failed.map((s) => s.apply_state.at).filter((t) => t !== undefined).sort().pop()
  const unreadable = providers.filter((p) => p.s.api_key_state === 'unreadable').map((p) => providerName(p.name))
  const keys = unreadable.join(' and ')
  const aKey = codes.includes('secret_unreadable')
  return (
    <>
      {failed.length > 0 && (
        <Band title={'Decision settings: the last change is stored but not applied' + (codes.length ? ' (' + codes.join(', ') + ')' : '')}>
          No decision task runs until this is fixed.{' '}
          {aKey && (
            <>
              {keys ? 'Write the ' + keys + ' key again' : 'A stored key does not open with the key-encryption key: write it again'}, or run <Reseal /> on the host.{' '}
            </>
          )}
          {codes.filter((c) => c !== 'secret_unreadable').map((c) => (REASON[c] ?? 'See the server log.') + ' ')}
          {at && (
            <>
              Checked <InstantText value={at} wrap />.
            </>
          )}
        </Band>
      )}
      {!aKey && unreadable.length > 0 && (
        <Band icon={KeyRound} title={keys + ': the stored key can’t be opened'}>
          It does not open with the key-encryption key, so no task can use this provider. Write the key again, or run <Reseal /> on the host.
        </Band>
      )}
      {failed.length === 0 && all.some((s) => s.apply_state.state === 'restart_required') && (
        <Band tone="stale" icon={History} title="Decision settings: the last change is stored and applies at the next start" />
      )}
    </>
  )
}
