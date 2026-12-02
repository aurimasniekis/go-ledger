import { Fragment, type ReactNode } from 'react'
import { formatCount, GROUP_SEPARATOR } from '@/lib/format'

// U+202F is 2 px wide at text sizes, so in running prose "1287" reads as one number. In its own span it keeps a visible gap;
// tabular figures keep the digits of a count lined up in a table. The characters are unchanged.
const SEPARATOR_CLASS = 'px-[0.08em]'

/** A whole count, grouped as amounts are ("1 287"), in running text or a table cell. */
export function Count({ value }: { value: number }) {
  return (
    <span className="tabular-nums">
      {formatCount(value)
        .split(GROUP_SEPARATOR)
        .map((part, i) => (
          <Fragment key={i}>
            {i > 0 && <span className={SEPARATOR_CLASS}>{GROUP_SEPARATOR}</span>}
            {part}
          </Fragment>
        ))}
    </span>
  )
}

/** A count and its noun in the right form: "1 287 transactions", "1 transaction". */
export function CountWord({ value, one, many = one + 's' }: { value: number; one: string; many?: string }): ReactNode {
  return (
    <>
      <Count value={value} /> {value === 1 ? one : many}
    </>
  )
}
