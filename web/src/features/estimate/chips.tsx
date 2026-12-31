import { ArrowLeftRight, ChartSpline, History, Landmark } from 'lucide-react'
import { Chip } from '@/components/chips'
import { cn } from '@/lib/utils'

// What kind of figure stands beside the word: what the bank reported, or what Ledger worked out. The two differ in
// border, icon and words, never in colour alone.
export const BankChip = () => (
  <Chip icon={Landmark} className="bg-secondary text-secondary-foreground">
    Bank
  </Chip>
)
export const OldBankChip = ({ children = 'Bank, old' }: { children?: string }) => (
  <Chip icon={History} className="bg-status-stale-bg text-status-stale">
    {children}
  </Chip>
)
export const EstimateChip = ({ converted = false }: { converted?: boolean }) => (
  <Chip icon={converted ? ArrowLeftRight : ChartSpline} className={cn('border border-dashed border-foreground bg-surface text-foreground', converted && 'h-auto min-h-6 whitespace-normal')}>
    {converted ? 'Converted estimate' : 'Estimate'}
  </Chip>
)
/** Before a figure that rests on an income whose amount is not exact. */
export const About = ({ wide = false }: { /** Not on a phone: the label over the figure says it there. */ wide?: boolean }) => <span className={cn('mr-1 text-label font-medium tracking-normal text-muted-foreground', wide && 'max-sm:hidden')}>about </span>
