import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { CalendarDays } from 'lucide-react'
import { isIsoDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Input } from './input'

/** "20261117" (typed on a number pad) or "2026-11-17": the ISO date, else null. */
export function parseDateEntry(text: string): string | null {
  const t = text.trim()
  const iso = /^\d{8}$/.test(t) ? t.slice(0, 4) + '-' + t.slice(4, 6) + '-' + t.slice(6) : t
  return isIsoDate(iso) ? iso : null
}

/**
 * A calendar date as the rest of Ledger writes it, YYYY-MM-DD, whatever the browser's locale (a native date input shows
 * mm/dd/yyyy in en-US beside ISO dates everywhere else). Typed text is kept until it is a whole, real date; only then,
 * or when it is emptied, does `onChange` get it. The calendar button opens the browser's own date picker, so choosing a
 * date by pointer or touch still works. `onEntry` says whether the text is usable (empty or a real date) on each change,
 * and that a value replaced from outside (a Clear, a back step) is usable.
 */
export function DateInput({
  value,
  resetKey,
  onChange,
  onEntry,
  pickerLabel,
  className,
  ...props
}: Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'type'> & {
  value: string
  /** Changing it discards what is typed and shows the value again, also when the value itself stays the same (a Clear of an empty field). */
  resetKey?: number | string
  onChange: (iso: string) => void
  onEntry?: (usable: boolean) => void
  /** The calendar button's accessible name ("Choose the From date"). */
  pickerLabel: string
}) {
  const [text, setText] = useState(value)
  // The value is the truth: a Clear or a back step replaces what is typed.
  const [seen, setSeen] = useState({ value, resetKey })
  if (seen.value !== value || seen.resetKey !== resetKey) {
    setSeen({ value, resetKey })
    setText(value)
  }
  // A value replaced from outside is a usable one, so an error left by a half-typed edit goes away with it. Typed dates
  // reach here too, and they are usable as well. onEntry is read through a ref so a new callback identity does not re-fire.
  const entered = useRef(onEntry)
  useEffect(() => {
    entered.current = onEntry
  })
  useEffect(() => {
    entered.current?.(true)
  }, [value, resetKey])
  const picker = useRef<HTMLInputElement>(null)
  const enter = (next: string) => {
    setText(next)
    const iso = parseDateEntry(next)
    const usable = next.trim() === '' || iso !== null
    onEntry?.(usable)
    if (next.trim() === '') onChange('')
    else if (iso) onChange(iso)
  }
  return (
    <div className={cn('relative', className)}>
      <Input
        {...props}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        placeholder="YYYY-MM-DD"
        maxLength={10}
        value={text}
        onChange={(e) => enter(e.target.value)}
        // A date typed as eight digits is shown the way it is stored once the field is left.
        onBlur={(e) => {
          const iso = parseDateEntry(text)
          if (iso && iso !== text) setText(iso)
          props.onBlur?.(e)
        }}
        className="pr-11 tabular-nums lg:pr-10"
      />
      <button
        type="button"
        aria-label={pickerLabel}
        disabled={props.disabled}
        onClick={() => {
          const p = picker.current
          if (!p) return
          p.value = parseDateEntry(text) ?? ''
          try {
            p.showPicker()
          } catch {
            // No picker in this browser (or not now): typing the date still works.
          }
        }}
        className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-r-xl text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 lg:w-9"
      >
        <CalendarDays aria-hidden className="size-4" />
      </button>
      {/* The browser's picker only: never focused or read out; it sits under the button so the picker opens there. */}
      <input
        ref={picker}
        type="date"
        tabIndex={-1}
        aria-hidden
        className="pointer-events-none absolute right-0 bottom-0 size-px opacity-0"
        onChange={(e) => {
          if (e.target.value) enter(e.target.value)
        }}
      />
    </div>
  )
}
