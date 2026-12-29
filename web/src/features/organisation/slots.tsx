import { SpendingNote } from '@/features/spending/spending-note'
import type { Definition } from './types'

/** What a category or label cost lately, at the end of its row on the organisation page. */
export const SpendingSlot = ({ d }: { d: Definition }) => <SpendingNote d={d} />
