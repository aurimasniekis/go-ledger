import { Link } from '@tanstack/react-router'
import { Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { holds, useMe } from '@/lib/auth'
import { useAssistant, useResults } from './api'
import { reasonWords } from './words'

/** Above the transactions: how many were sorted without the person this month, and what waits for whom. Silent while nothing waits. */
export function SortedNotice() {
  const grants = useMe().data?.grants
  const can = holds(grants, 'sorting:read') && holds(grants, 'banking:read')
  const a = useAssistant(can).data
  const c = useResults(undefined, can).data?.pages[0]?.counts
  if (!a || !c) return null
  const waiting = a.reason === 'off' ? 0 : a.waiting.new
  if (c.asked === 0 && waiting === 0) return null
  const wait = waiting === 1 ? '1 waits' : waiting + ' wait'
  const why = a.reason !== 'ready' ? `${wait}: ${reasonWords(a.reason).text}` : a.run?.state === 'running' ? `${wait} for the run that is going on.` : a.after_refresh ? `${wait} for the next bank refresh.` : `${wait} until you start a run.`
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-dashed border-status-upcoming bg-surface px-4 py-2.5 text-small" data-testid="sorted-notice">
      <Sparkles aria-hidden className="size-4.5 shrink-0 text-status-upcoming" />
      <p className="min-w-0 flex-1 basis-56">
        <span className="font-semibold">
          {c.rules + c.assistant} of {c.transactions} sorted without you this month.
        </span>{' '}
        <span className="text-muted-foreground">
          {c.asked > 0 && (c.asked === 1 ? '1 needs your answer. ' : c.asked + ' need your answer. ')}
          {waiting > 0 && why}
        </span>
      </p>
      <Button asChild variant="secondary" size="sm">
        <Link to="/assistant">{c.asked > 0 ? 'Answer ' + c.asked : 'Open the assistant'}</Link>
      </Button>
    </div>
  )
}
