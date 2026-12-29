// How a transaction is shown (ADR-0121), for the specs that stub transactions with the bank's own members only: the title
// is what the bank named, and the category is the assigned one, as the server answers before anything has sorted them.
interface BankPart { description?: string | null; counterparty?: string | null; bank_text_redacted?: boolean; category?: { id: string; name: string } | null; [other: string]: unknown }

export const presented = <T extends BankPart>(t: T) => ({
  category: null, category_redacted: false, transfer_mark: null, possible_own_transfer: false,
  ...t,
  presentation: {
    redacted: !!t.bank_text_redacted,
    title: t.bank_text_redacted ? null : { value: t.counterparty ?? t.description ?? '', origin: 'fallback', source: '', inherited: false },
    branch: null, kind: null, merchant: null,
    category: t.category ? { ...t.category, parent_name: null, color: 'slate', icon: null, origin: 'user', source: '', inherited: false } : null,
    labels: [], fee_of: null, fees: [], reading: 'off', question: null,
  },
})
