import { rangeStart, shortDay } from './model'

/** The days of a stretch: "1 to 14 Jan", and "31 Jan" alone when it is one day. */
export function StretchDays({ from, to, asOf }: { from: string; to: string; asOf: string }) {
  return (
    <>
      {from !== to && (
        <>
          <time dateTime={from}>{rangeStart(from, to, asOf)}</time> to{' '}
        </>
      )}
      <time dateTime={to}>{shortDay(to, asOf)}</time>
    </>
  )
}
