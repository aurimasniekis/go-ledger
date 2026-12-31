import type { ComponentProps } from 'react'
import { Input } from '@/components/ui/input'

/** A share of a whole, such as "40". It is not an amount of money, so hidden amounts leave it readable. */
export function PercentInput(props: Omit<ComponentProps<typeof Input>, 'inputMode' | 'maxLength'>) {
  return <Input {...props} inputMode="decimal" autoComplete="off" maxLength={5} />
}
