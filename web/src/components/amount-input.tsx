import { useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentProps, type ComponentType } from 'react'
import { HIDDEN } from '@/lib/format'
import { holdValue, useGhost } from '@/lib/ghost'

/** The note every hidden field is described by; the shell renders it once (HiddenFieldNote). */
const NOTE = 'amount-field-hidden'
export const HiddenFieldNote = () => (
  <p id={NOTE} hidden>
    Amount hidden. It shows while you edit this field.
  </p>
)

/**
 * The text field for an amount: every field that holds one is this. In Ghost mode it shows dots until it has the focus, and
 * what the person edits is always the amount itself: the dots never reach `onChange`. `as` takes the design system's Input.
 */
export function AmountInput({ as: Control = 'input', value, onChange, onFocus, onBlur, onPointerDown, ref, ...props }: Omit<ComponentProps<'input'>, 'value'> & { value: string; as?: 'input' | ComponentType<ComponentProps<'input'>> }) {
  const ghost = useGhost()
  const [editing, setEditing] = useState(false)
  // A field that is disabled loses the focus without a blur event.
  if (editing && props.disabled) setEditing(false)
  const hidden = ghost && !editing && value !== ''
  const el = useRef<HTMLInputElement>(null)
  useImperativeHandle(ref, () => el.current!, [])
  useLayoutEffect(() => {
    if (el.current) holdValue(el.current, hidden ? value : undefined)
  }, [hidden, value])
  // Reached with Tab, a field has all its text selected. The amount that takes the place of the dots keeps that.
  const pointer = useRef(false)
  const selectAll = useRef(false)
  useLayoutEffect(() => {
    if (hidden || !selectAll.current) return
    selectAll.current = false
    el.current?.select()
  }, [hidden])
  return (
    <Control
      inputMode="decimal"
      autoComplete="off"
      {...props}
      ref={el}
      value={hidden ? HIDDEN : value}
      aria-describedby={[props['aria-describedby'], hidden && NOTE].filter(Boolean).join(' ') || undefined}
      onChange={(e) => {
        // Text dropped on a field without the focus lands among the dots.
        if (!e.target.value.includes(HIDDEN[0]!)) onChange?.(e)
      }}
      onPointerDown={(e) => {
        pointer.current = true
        onPointerDown?.(e)
      }}
      onFocus={(e) => {
        selectAll.current = hidden && !pointer.current
        pointer.current = false
        setEditing(true)
        onFocus?.(e)
      }}
      onBlur={(e) => {
        pointer.current = false
        setEditing(false)
        onBlur?.(e)
      }}
    />
  )
}
