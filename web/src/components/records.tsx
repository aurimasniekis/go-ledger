import type { ComponentType, ReactNode } from 'react'
import { CircleCheck } from 'lucide-react'
import { DESKTOP, useMediaQuery } from '@/lib/media'
import { cn } from '@/lib/utils'

const TH = 'px-3 py-2 text-left text-label font-semibold text-muted-foreground first:pl-5 last:pr-5'
const TD = 'px-3 py-3 align-middle first:pl-5 last:pr-5'

export interface Column<T> {
  head: string
  /** The column's width class ("w-[24%]"); a column without one takes what is left. */
  width?: string
  right?: boolean
  /** A column of buttons: its heading is for screen readers and its cells line up on the right. */
  actions?: boolean
  cell: (row: T) => ReactNode
}

// The side padding of a block stops growing with the text at 5 % of the screen, so "Categorisation" fits a 320 px phone at 200 %.
/**
 * The records of a settings card (ADR-0109): a table from lg, one block per record below it, so nothing ever scrolls
 * sideways. The first column names the record and is the row's heading. `block` is the record on a phone: its name and
 * actions, then the rest as Pairs. `top` draws the line under a card header above the records.
 */
export function Records<T>({ caption, columns, rows, keyOf, block, top = true }: { caption: string; columns: Column<T>[]; rows: readonly T[]; keyOf: (row: T) => string; block: (row: T) => ReactNode; top?: boolean }) {
  const desktop = useMediaQuery(DESKTOP)
  if (!desktop)
    return (
      <ul aria-label={caption} className={cn('divide-y divide-border', top && 'border-t border-border')}>
        {rows.map((r) => (
          <li key={keyOf(r)} data-record={keyOf(r)} className="@container px-[min(1rem,5vw)] py-3.5 text-sm sm:px-5">
            {block(r)}
          </li>
        ))}
      </ul>
    )
  return (
    <table className={cn('w-full table-fixed text-sm', top && 'border-t border-border')}>
      <caption className="sr-only">{caption}</caption>
      <colgroup>
        {columns.map((c) => (
          <col key={c.head} className={c.width} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c.head} scope="col" className={cn(TH, c.right && 'text-right')}>
              {c.actions ? <span className="sr-only">{c.head}</span> : c.head}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={keyOf(r)} data-record={keyOf(r)} className="border-t border-border">
            {columns.map((c, i) =>
              i === 0 ? (
                <th key={c.head} scope="row" className={cn(TD, 'text-left font-normal')}>
                  {c.cell(r)}
                </th>
              ) : (
                <td key={c.head} className={cn(TD, c.right && 'text-right')}>
                  {c.actions ? <div className="flex items-center justify-end gap-1">{c.cell(r)}</div> : c.cell(r)}
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** The first line of a record's block on a phone: what names it, and its actions, which wrap under the name when both do not fit. */
export const RecordHead = ({ children, actions }: { children: ReactNode; actions?: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-2">
    <div className="min-w-[min(8rem,100%)] flex-1">{children}</div>
    {actions}
  </div>
)

/** Label and value pairs inside a record's block: side by side from 18rem of width, stacked below that (200 % text). */
export const Pairs = ({ items }: { items: [string, ReactNode][] }) => (
  <dl className="mt-2.5 grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1.5 @min-[18rem]:grid-cols-[7.5rem_minmax(0,1fr)]">
    {items.map(([k, v]) => (
      <div key={k} className="contents">
        <dt className="text-xs text-muted-foreground @min-[18rem]:pt-0.5">{k}</dt>
        <dd className="min-w-0 text-small [overflow-wrap:anywhere] @max-[18rem]:mb-1">{v}</dd>
      </div>
    ))}
  </dl>
)

/** The quiet second line of a cell. */
export const Sub = ({ children, className }: { children: ReactNode; className?: string }) => <span className={cn('block text-xs text-muted-foreground', className)}>{children}</span>

/** A state that needs nothing from the person: a neutral icon and words, no colour. `off` is the quieter one (Off, No key, Revoked). */
export const Settled = ({ icon: Icon = CircleCheck, off = false, children }: { icon?: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>; off?: boolean; children: ReactNode }) => (
  <span className={cn('inline-flex max-w-full items-start gap-1.5', off && 'text-muted-foreground')}>
    <Icon aria-hidden className="mt-[0.2em] size-[1em] shrink-0 text-muted-foreground" />
    <span className="min-w-0">{children}</span>
  </span>
)
