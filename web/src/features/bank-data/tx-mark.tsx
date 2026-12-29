import { ArrowLeftRight, HandCoins, Hourglass, Receipt, type LucideIcon } from 'lucide-react'
import { CategoryMark, MerchantMark, type MarkSize } from '@/components/marks'
import { cn } from '@/lib/utils'
import { payee, payeeInitials } from './transactions-model'
import type { BankTransaction } from './types'

const TILE: Record<MarkSize, string> = { sm: 'size-6 rounded-lg text-label', md: 'size-9 rounded-xl text-small', lg: 'size-12 rounded-xl text-heading' }
const KIND_ICON: Record<string, LucideIcon> = { own_transfer: ArrowLeftRight, transfer: ArrowLeftRight, fee: Receipt, cash: HandCoins }

/** A transaction's tile: the merchant's logo, else the category's icon and colour, else a sign for what it is, else its letters. Decorative. */
export function TxMark({ t, size = 'md', className }: { t: BankTransaction; size?: MarkSize; className?: string }) {
  const { merchant, category, kind, reading } = t.presentation
  if (merchant) return <MerchantMark merchant={merchant} category={category} size={size} className={className} />
  if (category?.icon) return <CategoryMark category={{ name: payee(t), color: category.color, icon: category.icon }} size={size} className={className} />
  const Icon = t.transfer_mark?.mark === 'own_transfer' || t.own_transfer_left_out ? ArrowLeftRight : kind ? KIND_ICON[kind.value] : reading === 'waiting' && !category ? Hourglass : undefined
  return (
    <span aria-hidden data-mark="letters" className={cn('grid shrink-0 place-items-center bg-secondary font-semibold text-secondary-foreground', TILE[size], className)}>
      {Icon ? <Icon className="size-1/2" /> : payeeInitials(t)}
    </span>
  )
}
