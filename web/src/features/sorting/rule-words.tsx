import { Amount } from '@/components/formatted'
import { formatAmount } from '@/lib/format'
import type { Money } from '@/features/month/types'
import type { RuleFields } from './types'

/** Amounts of a rule have no sign; "15" and "15.00" read alike. */
export const withCents = (value: string) => (/^\d+$/.test(value) ? value + '.00' : value)

const Sum = ({ m }: { m: Money }) => <Amount amount={withCents(m.amount)} currency={m.currency} />

/** When a rule applies: "Voltra, under 15.00 EUR". */
export function RuleWhen({ rule, merchant }: { rule: RuleFields; merchant?: string | null }) {
  const { words, direction, amount_from: from, amount_below: below } = rule.match
  return (
    <>
      <b className="font-semibold">{merchant ?? (words ? '“' + words + '”' : 'A merchant')}</b>
      {direction && (direction === 'in' ? ', money in' : ', money out')}
      {from && below ? (
        <>
          , <Sum m={from} /> up to <Sum m={below} />
        </>
      ) : from ? (
        <>
          , <Sum m={from} /> or more
        </>
      ) : below ? (
        <>
          , under <Sum m={below} />
        </>
      ) : null}
    </>
  )
}

/** The same in plain text, for the name of a button. */
export function ruleName(rule: RuleFields, merchant?: string | null): string {
  const { words, amount_from: from, amount_below: below } = rule.match
  return [merchant ?? (words ? '“' + words + '”' : 'a merchant'), from && 'from ' + formatAmount(withCents(from.amount)) + ' ' + from.currency, below && 'under ' + formatAmount(withCents(below.amount)) + ' ' + below.currency].filter(Boolean).join(', ')
}
