import { ArrowDown, ArrowUp, Sparkles } from 'lucide-react'
import { Chip, StatusPill } from '@/components/chips'
import { OldBankChip } from '@/features/estimate/chips'
import { plural } from '@/features/estimate/model'
import { differs, isPartial } from './model'
import type { IncomeDay } from './types'

/** What became of one income day, in words and with an icon: the server's state, never worked out here. */
export function DayState({ day: d, size }: { day: IncomeDay; size?: 'xs' | 'sm' }) {
  if (d.questions.length > 0) 
    return (
      <Chip icon={Sparkles} className="border border-dashed border-status-upcoming bg-transparent text-status-upcoming">
        Which payment?
      </Chip>
    )
  if (d.state === 'arrived') return <StatusPill status="paid" timing={null} label="Arrived" size={size} />
  if (d.state === 'skipped') return <Chip>Not this time</Chip>
  if (d.state === 'late') return <StatusPill status="overdue" timing={null} label={plural(d.days_late, 'day') + ' late'} size={size} />
  if (d.state === 'not_checked') return <OldBankChip>Not checked</OldBankChip>
  if (isPartial(d)) return <StatusPill status="partially_paid" timing={null} label="Partly arrived" size={size} />
  return <StatusPill status="upcoming" timing={null} label="Expected" size={size} />
}

/** That an arrived income was not the usual amount. */
export function DifferentChip({ day }: { day: IncomeDay }) {
  const way = differs(day)
  if (!way) return null
  return (
    <Chip icon={way === 'less' ? ArrowDown : ArrowUp} className="bg-status-stale-bg text-status-stale">
      {way === 'less' ? 'Less than usual' : 'More than usual'}
    </Chip>
  )
}
