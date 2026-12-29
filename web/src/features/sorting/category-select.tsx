import type { ComponentProps } from 'react'
import { CategoryMark } from '@/components/marks'
import { Select } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { categoryOptions } from '@/features/organisation/organise-panel'
import type { Looks } from './looks'

/** A category picker that shows the mark of what is chosen. */
export function CategorySelect({ value, onPick, looks, none = 'Choose…', className, ...props }: { value: string; onPick: (id: string) => void; looks: Looks; none?: string } & Omit<ComponentProps<'select'>, 'value' | 'onChange'>) {
  const chosen = looks.category(value)
  return (
    <span className={cn('relative block', className)}>
      {chosen && <CategoryMark category={chosen} size="sm" className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2" />}
      <Select {...props} value={value} onChange={(e) => onPick(e.target.value)} className={chosen && 'pl-10 font-medium'}>
        <option value="">{none}</option>
        {/* An archived one stays only where it is chosen already. */}
        {categoryOptions(looks.categories.filter((c) => !c.archived || c.id === value)).map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </Select>
    </span>
  )
}
