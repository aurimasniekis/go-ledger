import type { EmptyTotal } from './home-model'

/** An empty total's title over its sentence, inside a tile's or card's own paragraph. */
export function EmptyTotalWords({ empty }: { empty: EmptyTotal }) {
  return (
    <>
      <span className="block font-semibold text-foreground">{empty.title}</span>
      {empty.text}
    </>
  )
}
