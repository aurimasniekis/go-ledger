import { CircleDashed, CreditCard, HandCoins, LifeBuoy, PiggyBank, TrendingUp, WalletCards, type LucideIcon } from 'lucide-react'
import type { AccountPurpose } from '@/features/outlook/types'

/** The icon of each built-in account purpose (spec v2 4.1). */
export const PURPOSE_ICON: Record<AccountPurpose, LucideIcon> = {
  day_to_day: WalletCards,
  savings: PiggyBank,
  emergency_fund: LifeBuoy,
  credit_card: CreditCard,
  loan: HandCoins,
  investment: TrendingUp,
  other: CircleDashed,
}
