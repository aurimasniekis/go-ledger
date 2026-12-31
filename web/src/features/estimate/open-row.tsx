import { useId, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

const HEAD = 'flex w-full items-center gap-3 py-3 text-left'

/**
 * One line of a sum: its sign, what it is, the figure, and, where there is one, the list behind it. The whole line is the
 * button that opens the list, so it opens by keyboard and by touch at every width.
 */
export function SumRow({ sign, title, words, figure, tag, tone, testId, children }: { sign: ReactNode; title: string; words?: ReactNode; figure: ReactNode; tag?: ReactNode; tone?: string; testId?: string; /** The list behind the figure; without one the line does not open. */ children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const head = (
    <>
      <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-sm font-semibold text-muted-foreground @max-[16rem]:hidden">
        {sign}
      </span>
      {/* A container of its own: a long figure fits the room beside the sign, not the whole card. */}
      <span className="@container flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-[min(8rem,100%)] flex-1">
          <span className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold', tone)}>
            {title} {tag}
          </span>
          {words && <span className="block text-xs text-muted-foreground">{words}</span>}
        </span>
        <span className={cn('ml-auto max-w-full text-right', tone)}>{figure}</span>
      </span>
    </>
  )
  return (
    <div data-testid={testId} className="border-t border-border first:border-t-0">
      {children ? (
        <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)} className={cn(HEAD, 'rounded-lg hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring')}>
          {head}
          {open ? <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
        </button>
      ) : (
        <div className={HEAD}>
          {head}
          <span aria-hidden className="w-4 shrink-0 @max-[16rem]:hidden" />
        </div>
      )}
      {children && open && (
        <div id={id} data-open-list className="mb-3 rounded-xl bg-muted px-3 @min-[34rem]:ml-10">
          {children}
        </div>
      )}
    </div>
  )
}

/** The foot of an open list: how many there are and the server's own total, so that the items can be checked against it. */
export function Together({ words, children }: { words: string; children: ReactNode }) {
  return (
    <p data-testid="together" className="@container flex flex-wrap justify-between gap-2 border-t border-border-control py-2.5 text-small font-semibold">
      <span>{words}</span>
      {children}
    </p>
  )
}

/** The day and month in front of a row. */
export function DayBlock({ date }: { date: string }) {
  return (
    <time dateTime={date} className="block w-9 shrink-0 text-center leading-tight">
      <span className="block text-base font-semibold tabular-nums">{Number(date.slice(8))}</span>
      <span className="block text-label font-medium tracking-wide text-muted-foreground uppercase">{MONTHS[Number(date.slice(5, 7)) - 1]}</span>
    </time>
  )
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
