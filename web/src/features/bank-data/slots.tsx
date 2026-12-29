import { Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { ContractNote } from '@/features/spending/contract-note'
import { openRule } from '@/features/sorting/rule-store'
import type { BankTransaction } from './types'

// Places in the transaction panel that other work fills: what Ledger may remember from a correction, and the contract a
// payment belongs to.

/** Under what sorted the payment: a rule from the category the person chose, "Always do this" (ADR-0123). */
export function RememberSlot({ t }: { t: BankTransaction }) {
  const grants = useMe().data?.grants
  const online = useOnline()
  const { category, merchant } = t.presentation
  if (category?.origin !== 'user' || !merchant?.id || !holds(grants, 'sorting:write') || !holds(grants, 'banking:read')) return null
  const start = { merchant: { id: merchant.id, name: merchant.name }, rules: [{ match: { merchant_id: merchant.id }, set: { category_id: category.id } }], replaces: [] }
  return (
    <Button variant="outline" size="sm" disabled={!online} onClick={() => openRule(start)}>
      <Workflow aria-hidden className="size-4" />
      Always do this…
    </Button>
  )
}

/** Beside the commitment: the contract this payment is part of (ADR-0124). */
export function ContractSlot({ t }: { t: BankTransaction }) {
  if (t.matches_redacted) return null
  return (t.matches ?? []).map((m) =>
    m.state === 'confirmed' && m.commitment_id ? <ContractNote key={m.id} link={{ ...m, commitment_id: m.commitment_id }} /> : null,
  )
}
