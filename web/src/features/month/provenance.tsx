import type { ComponentType } from 'react'
import { Hand, History, Landmark, PenLine } from 'lucide-react'
import type { MonthItem } from './types'

export type Provenance = 'bank' | 'manual' | 'both' | 'override'

const MARKERS: Record<Provenance, { label: string; Icon: ComponentType<{ className?: string }>; hint: string }> = {
  bank: { label: 'Bank match', Icon: Landmark, hint: 'Settled by a matched bank transaction' },
  both: { label: 'Bank match and manual payment', Icon: Landmark, hint: 'Settled by a matched bank transaction together with a payment you recorded by hand' },
  manual: { label: 'Manual payment', Icon: Hand, hint: 'Settled by a payment you recorded by hand' },
  override: { label: 'Set by hand', Icon: PenLine, hint: 'The status was set by hand, with a reason, over what the payments show' },
}

/**
 * Where a row's settled state came from: bank evidence, a payment recorded by hand, or a hand-set status.
 * It is a separate axis from the status badge (neutral, no status hue), so a bank fact, a user correction and
 * a manual payment never look alike. The label is text; the icon only reinforces it.
 */
export function ProvenanceMarker({ kind }: { kind: Provenance }) {
  const { label, Icon, hint } = MARKERS[kind]
  return (
    <span
      data-provenance={kind}
      title={hint}
      className="inline-flex items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-xs font-normal text-muted-foreground"
    >
      <Icon aria-hidden className="size-3.5" />
      {label}
    </span>
  )
}

/**
 * The provenance chip of a Monthly view row (spec v2 6.4): a bank fact is a neutral chip with the Landmark ("Bank
 * match"); what you did is the dashed violet correction chip, a Hand for a payment you recorded ("Recorded by you") or a
 * pen for a status you set ("Set by you"). A row settled by both shows both. `compact` keeps only the icon visible below
 * lg (the words stay for screen readers and in the title), so a phone row stays one line.
 */
export function ProvenanceChips({ kind, compact = false }: { kind: Provenance; compact?: boolean }) {
  const words = compact ? 'max-lg:sr-only' : undefined
  const small = compact ? ' max-lg:h-4 max-lg:px-1' : ''
  const bank = (
    <span
      key="bank"
      data-chip data-provenance="bank"
      title={MARKERS.bank.hint}
      className={'inline-flex h-5 shrink-0 items-center gap-1 rounded-chip border border-border px-1.5 align-middle text-label font-medium whitespace-nowrap text-muted-foreground' + small}
    >
      <Landmark aria-hidden className="size-3" />
      <span className={words}>Bank match</span>
    </span>
  )
  const mine = (set: boolean) => (
    <span
      key={set ? 'override' : 'manual'}
      data-chip data-provenance={set ? 'override' : 'manual'}
      title={set ? MARKERS.override.hint : MARKERS.manual.hint}
      className={'inline-flex h-5 shrink-0 items-center gap-1 rounded-chip border border-dashed border-manual px-1.5 align-middle text-label font-medium whitespace-nowrap text-manual' + small}
    >
      {set ? <PenLine aria-hidden className="size-3" /> : <Hand aria-hidden className="size-3" />}
      <span className={words}>{set ? 'Set by you' : 'Recorded by you'}</span>
    </span>
  )
  if (kind === 'bank') return bank
  if (kind === 'manual') return mine(false)
  if (kind === 'override') return mine(true)
  return (
    <>
      {bank}
      {mine(false)}
    </>
  )
}

/** Rows settled by what you did (a payment recorded by hand, a status set by hand) carry the dashed manual left border. */
export const isManual = (k: Provenance | null) => k === 'manual' || k === 'both' || k === 'override'

/**
 * A bank match still settles the row, but the bank transaction behind it was purged ("ledger purge connection",
 * ADR-0082): the match keeps a snapshot of the evidence. Shown next to the provenance so a paid row never hides
 * that its bank evidence is gone.
 */
export function PurgedEvidenceNote({ at }: { at: string }) {
  const day = at.slice(0, 10)
  return (
    <span
      data-provenance="purged"
      title="The bank transaction was deleted by an explicit purge; the payment match keeps its amount, booking date and provider and still counts"
      className="inline-flex items-center gap-1 rounded-sm border border-dashed border-border px-1.5 py-0.5 text-xs font-normal text-muted-foreground"
    >
      <History aria-hidden className="size-3.5" />
      Bank evidence purged on {day}
    </span>
  )
}

/** A manual record that a bank match replaced (D45): dashed, so it never reads as a payment that counts. */
export function ReplacedMarker() {
  return (
    <span
      data-provenance="replaced"
      title="A payment you recorded by hand, replaced by the matched bank payment: kept in history, not counted"
      className="inline-flex items-center gap-1 rounded-sm border border-dashed border-border px-1.5 py-0.5 text-xs font-normal text-muted-foreground"
    >
      <History aria-hidden className="size-3.5" />
      Manual record replaced
    </span>
  )
}

/**
 * What a row shows. An applied override wins (it is the user's correction over the payments). Otherwise the
 * kinds of evidence decide, from the server's per-kind counts: bank matches, manual payments, or both. Evidence
 * of an unknown kind (counted but in neither count) shows no marker rather than a wrong one.
 */
export function provenanceOf(i: MonthItem): Provenance | null {
  const p = i.payment
  if (p.override?.applied) return 'override'
  const bank = p.bank_evidence_count > 0
  const manual = p.manual_evidence_count > 0
  if (bank && manual) return 'both'
  if (bank) return 'bank'
  if (manual) return 'manual'
  return null
}
