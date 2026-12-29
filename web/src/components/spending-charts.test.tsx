import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { axisScale, ColumnChart, LineChart, Meter } from '@/components/charts'
import { setGhost } from '@/lib/ghost'

const columns = [
  { key: '2026-11', label: 'Nov', short: 'N', readout: 'November 2026: 1 200.00 EUR', segments: [{ key: 'a', value: 1200, color: 'red' }] },
  { key: '2026-12', label: 'Dec', short: 'D', readout: 'December 2026: 2 100.00 EUR', segments: [{ key: 'a', value: 2100, color: 'red' }] },
]
const axis = (c: HTMLElement) => c.querySelector('[data-axis]')!.textContent

afterEach(() => setGhost(false))

describe('axisScale', () => {
  it('has round steps under the top', () => {
    expect(axisScale([2376.11, 2600]).ticks).toEqual([0, 1000, 2000])
    expect(axisScale([421, 400]).ticks).toEqual([0, 200, 400])
    expect(axisScale([0])).toEqual({ top: 1, ticks: [0] })
  })
})

describe('spending charts', () => {
  it('list their figures as text and read them out with the keyboard', async () => {
    const { container } = render(<ColumnChart name="Twelve months" columns={columns} />)
    expect(screen.getAllByText('November 2026: 1 200.00 EUR')).toHaveLength(1)
    await userEvent.tab()
    expect(screen.getByRole('group', { name: 'Twelve months' })).toHaveFocus()
    const out = () => container.querySelector('[data-readout]')!.textContent
    expect(out()).toBe('December 2026: 2 100.00 EUR')
    await userEvent.keyboard('{ArrowLeft}')
    expect(out()).toBe('November 2026: 1 200.00 EUR')
    await userEvent.keyboard('{Escape}')
    expect(out()).toBe('')
  })

  it('draws no axis figures in Ghost mode', () => {
    setGhost(true)
    const { container } = render(<ColumnChart name="x" columns={columns} />)
    expect(axis(container)).toBe('')
    const lines = render(<LineChart name="y" days={2} series={[{ key: 'c', label: 'December', values: [1000, 2000], readouts: ['1 December', '2 December'] }]} />)
    expect(axis(lines.container)).toBe('')
  })

  it('marks the part over a limit', () => {
    const { container } = render(<Meter value={120} max={100} color="red" marker={0.5} />)
    expect(container.querySelector('[data-over-part]')).not.toBeNull()
  })
})
