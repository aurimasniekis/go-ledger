import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DateInput, parseDateEntry } from './date-input'

describe('parseDateEntry', () => {
  it('takes a whole, real ISO date or eight digits, nothing else', () => {
    expect(parseDateEntry('2026-11-17')).toBe('2026-11-17')
    expect(parseDateEntry(' 20261117 ')).toBe('2026-11-17')
    expect(parseDateEntry('2026-02-30')).toBeNull()
    expect(parseDateEntry('2026-11')).toBeNull()
    expect(parseDateEntry('11/17/2026')).toBeNull()
  })
})

describe('DateInput', () => {
  function Harness({ onChange, onEntry }: { onChange: (v: string) => void; onEntry: (ok: boolean) => void }) {
    const [v, setV] = useState('2026-11-01')
    return (
      <>
        <label htmlFor="d">From date</label>
        <DateInput
          id="d"
          value={v}
          pickerLabel="Choose the from date"
          onEntry={onEntry}
          onChange={(n) => {
            onChange(n)
            setV(n)
          }}
        />
        <button type="button" onClick={() => setV('')}>
          Clear
        </button>
      </>
    )
  }

  it('shows the date as YYYY-MM-DD, applies only whole dates and follows the value when it changes elsewhere', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onEntry = vi.fn()
    render(<Harness onChange={onChange} onEntry={onEntry} />)
    const input = screen.getByRole('textbox', { name: 'From date' })
    expect(input).toHaveValue('2026-11-01')
    expect(input).toHaveAttribute('placeholder', 'YYYY-MM-DD')
    expect(screen.getByRole('button', { name: 'Choose the from date' })).toBeInTheDocument()
    await user.clear(input)
    expect(onChange).toHaveBeenLastCalledWith('')
    await user.type(input, '2026111')
    expect(onEntry).toHaveBeenLastCalledWith(false)
    expect(onChange).toHaveBeenCalledTimes(1)
    await user.type(input, '7')
    expect(onChange).toHaveBeenLastCalledWith('2026-11-17')
    expect(onEntry).toHaveBeenLastCalledWith(true)
    await user.tab()
    expect(input).toHaveValue('2026-11-17')
    await user.click(screen.getByRole('button', { name: 'Clear' }))
    expect(input).toHaveValue('')
  })
})
