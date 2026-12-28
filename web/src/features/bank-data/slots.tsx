import type { BankTransaction } from './types'

// Places in the transaction panel that other work fills: what Ledger may remember from a correction, and the contract a
// payment belongs to. Empty until then.

/** Under what sorted the payment: "Always do this" (ADR-0122). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function RememberSlot(_: { t: BankTransaction }) {
  return null
}

/** Beside the commitment: the contract this payment is part of (ADR-0124). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function ContractSlot(_: { t: BankTransaction }) {
  return null
}
