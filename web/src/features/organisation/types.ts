import type { Remembered } from '@/features/sorting/types'

// The organisation API (task O1/O2, ADR-0053): categories (two levels), labels and buckets, and what is assigned to an
// object. internal/httpapi/openapi.yaml is the contract.

export type Kind = 'category' | 'label' | 'bucket'
export const KINDS: readonly Kind[] = ['category', 'label', 'bucket']
export const KIND_PATH: Record<Kind, string> = { category: 'categories', label: 'labels', bucket: 'buckets' }
export const KIND_NAME: Record<Kind, { one: string; many: string }> = {
  category: { one: 'category', many: 'categories' },
  label: { one: 'label', many: 'labels' },
  bucket: { one: 'bucket', many: 'buckets' },
}

/** What an assignment can be made on. A merchant is named by its record id (ADR-0058) and needs the administrator-only merchants grants too. */
export type ObjectType = 'transaction' | 'commitment' | 'account' | 'merchant'

export interface Definition {
  id: string
  kind: Kind
  name: string
  parent_id: string | null
  /** One of the twelve colours; a bucket has none that shows. */
  color: string
  /** An Iconify name such as "mdi:basket", or null: the first letter stands in. */
  icon: string | null
  archived: boolean
  archived_at: string | null
  version: number
  created_at: string
  updated_at: string
}

/**
 * A definition as the list and the read give it (ADR-0105): with used_by, its number of assignments, counted as a delete
 * counts them (a category's own items, not its children's; a label's items; a bucket's members). Writes answer without it.
 */
export interface ListedDefinition extends Definition {
  used_by: number
}

export type Origin = 'user' | 'rule' | 'model'
export interface Actor {
  kind: 'user' | 'token' | 'system'
  user_id: string | null
  via: 'session' | 'token' | 'mcp' | 'system' | null
}
export interface CategoryAssignment {
  /** null: the person explicitly chose no category. */
  category: Definition | null
  origin: Origin
  source: string | null
  by: Actor
  at: string
  inherited: boolean
}
export interface LabelAssignment {
  label: Definition
  origin: Origin
  source: string | null
  by: Actor
  at: string
  inherited: boolean
}
export interface ObjectAssignments {
  object_type: ObjectType
  object_id: string
  category: CategoryAssignment | null
  labels: LabelAssignment[]
  removed_labels: LabelAssignment[]
  buckets: Definition[]
  /** What Ledger made of a category that a person set on a transaction (ADR-0123); only in the answer to that write. */
  remembered?: Remembered | null
}
export interface BucketMember {
  object_type: 'commitment' | 'account'
  object_id: string
  added_by: Actor
  added_at: string
}
