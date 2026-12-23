import { useId, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** A multi-line input in monospace: a PEM key, one route per line. */
export const areaClass =
  'min-h-24 w-full rounded-xl border border-border-control bg-surface px-3 py-2 font-mono text-xs text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 aria-[invalid=true]:border-status-error'

/** A named group of fields in a sheet, with a line above every group but the first. An error belongs to the whole group and is read with it. */
export function FieldGroup({ title, error, children }: { title: string; error?: string; children: ReactNode }) {
  const id = useId()
  return (
    <fieldset data-invalid={error ? '' : undefined} aria-describedby={error ? id : undefined} className="min-w-0 border-t border-border pt-4 first:border-0 first:pt-0">
      {/* Floated, so the legend takes part in the layout under the line instead of sitting on it. */}
      <legend className="float-left mb-3 w-full text-sm font-semibold">{title}</legend>
      <div className="clear-both space-y-3">
        {error && <p id={id} className="text-xs font-medium text-status-error [overflow-wrap:anywhere]">{error}</p>}
        {children}
      </div>
    </fieldset>
  )
}

/** Short fields side by side where the sheet has room, one under the other where it has not. */
export const FieldPair = ({ children }: { children: ReactNode }) => (
  <div className="@container">
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3 @min-[22rem]:grid-cols-2">{children}</div>
  </div>
)

/** A checkbox with its label and an optional hint; the whole row is the target (44 px below lg). */
export function CheckRow({ label, hint, error, checked, disabled, onChange, describedBy }: { label: ReactNode; hint?: ReactNode; error?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; describedBy?: string }) {
  const id = useId()
  return (
    <div>
      <label className="flex min-h-9 items-start gap-2.5 py-1.5 text-sm max-lg:min-h-11">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-labelledby={id + '-label'}
          aria-describedby={[hint && id + '-hint', error && id + '-error', describedBy].filter(Boolean).join(' ') || undefined}
          onChange={(e) => onChange(e.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
        <span className={cn('min-w-0 [overflow-wrap:anywhere]', disabled && 'opacity-60')}>
          <span id={id + '-label'}>{label}</span>
          {hint && (
            <span id={id + '-hint'} className="block text-xs text-muted-foreground">
              {hint}
            </span>
          )}
        </span>
      </label>
      {error && (
        <p id={id + '-error'} className="text-xs font-medium text-status-error [overflow-wrap:anywhere]">
          {error}
        </p>
      )}
    </div>
  )
}

/**
 * Focus for a refused save: the first field the refusal is about (an invalid control, or the first box of a refused
 * group). False when no field on the form is, so the form's own message keeps the focus it takes.
 */
export function focusFirstInvalid(root: ParentNode | null | undefined): boolean {
  const el = root?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid] :is(input, textarea, select, button)')
  el?.focus()
  // A group's message stands above its first box, and focus alone may leave it just off the screen.
  el?.closest('[data-invalid]')?.querySelector('[data-group-error]')?.scrollIntoView?.({ block: 'nearest' })
  return !!el
}
