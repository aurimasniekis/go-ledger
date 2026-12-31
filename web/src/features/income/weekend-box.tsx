import { useId, useState } from 'react'
import { cn } from '@/lib/utils'
import type { Weekend } from './types'

/**
 * Whether a day that is not a working day moves to the last working day before it. The box has no word for "the Monday
 * after": an income that has it (from the API) keeps it until somebody chooses otherwise, also after ticking and unticking.
 */
export function WeekendBox({ value, error, disabled, onChange, className }: { value: Weekend; error?: string; disabled: boolean; onChange: (w: Weekend) => void; className?: string }) {
  const id = useId()
  const [after] = useState(value === 'after')
  return (
    <div className={cn('text-sm', className)}>
      <label className="flex min-h-9 items-start gap-2.5 py-1.5 max-lg:min-h-11 max-lg:py-2.5">
        <input
          type="checkbox"
          name="weekend"
          checked={value === 'before'}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || value === 'after' ? id : undefined}
          onChange={(e) => onChange(e.target.checked ? 'before' : after ? 'after' : 'same')}
          className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
        <span className="min-w-0">If that is not a working day, the last working day before</span>
      </label>
      {(error || value === 'after') && (
        <div id={id} className="ml-6.5 text-xs">
          {error && <p className="font-medium text-status-error">{error}</p>}
          {value === 'after' && (
            <p className="text-muted-foreground">
              Now it moves to the Monday after.{' '}
              <button type="button" disabled={disabled} onClick={() => onChange('same')} className="rounded-sm font-medium text-link underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                Keep the day itself
              </button>
            </p>
          )}
        </div>
      )}
    </div>
  )
}
