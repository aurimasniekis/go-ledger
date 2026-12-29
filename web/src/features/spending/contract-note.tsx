import { Link } from '@tanstack/react-router'
import type { TransactionMatchLink } from '@/features/bank-data/types'
import { formatAmount } from '@/lib/format'
import { useContract } from './api'
import type { ContractKind } from './types'

export const CONTRACT_KINDS: Record<ContractKind, string> = { lease: 'Lease', loan: 'Loan', installments: 'Instalments', fixed_term: 'Fixed term' }

/** The contract a payment is part of (ADR-0124): which of its payments this is and what is left. Nothing without one. */
export function ContractNote({ link }: { link: TransactionMatchLink & { commitment_id: string } }) {
  const contract = useContract(link.commitment_id).data
  if (!contract) return null
  const f = contract.figures
  const payment = f?.payments.find((p) => p.occurrence_id === link.occurrence_id)
  return (
    <p className="rounded-xl border border-border p-3 text-small" data-testid="contract-note">
      <span className="font-semibold">
        {CONTRACT_KINDS[contract.kind]}
        {link.commitment_name ? ` · ${link.commitment_name}` : ''}
      </span>
      <span className="block text-muted-foreground">
        {payment && f ? `Payment ${payment.number} of ${f.count}. ` : ''}
        {f ? `${formatAmount(f.left.amount)} ${f.left.currency} left to pay.` : ''}
      </span>
      <Link to="/commitments/$id/contract" params={{ id: link.commitment_id }} className="inline-flex min-h-6 items-center font-medium text-link underline">
        See the contract
      </Link>
    </p>
  )
}
