import { getMerchant } from './api'
import type { MerchantRecord } from './types'

/**
 * What became of a merchant since it was shown, in words; nothing when it is at the same version. `now` is null for one
 * that is gone. Never says who: it may have been the person's own earlier try (`ours`, for a merge into `into`).
 */
export async function changesSince(was: MerchantRecord, now: MerchantRecord | null, into: MerchantRecord, ours = false): Promise<string[]> {
  if (!now) return [`${was.display_name} was deleted.`]
  if (now.version === was.version) return []
  if (now.merged_into) {
    const here = now.merged_into === into.id
    const target = here ? into : await getMerchant(now.merged_into).catch(() => undefined)
    if (here && !ours) return [`${was.display_name} is merged into ${into.display_name} already.`]
    return [`${was.display_name} was merged into ${target?.display_name ?? 'another merchant'}${here ? ', perhaps by your earlier try' : ''}.`]
  }
  const said: string[] = []
  const name = now.display_name
  if (name !== was.display_name) said.push(`${was.display_name} was renamed to ${name}.`)
  if (now.archived !== was.archived) said.push(`${name} was ${now.archived ? 'archived' : 'unarchived'}.`)
  for (const a of now.aliases) if (!was.aliases.some((b) => b.id === a.id) && a.name !== name) said.push(`The alias ${a.name} was added to ${name}.`)
  for (const a of was.aliases) if (!now.aliases.some((b) => b.id === a.id)) said.push(`The alias ${a.name} was removed from ${name}.`)
  return said.length ? said : [`${name} was changed.`]
}
