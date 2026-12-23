import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { CompareBars, SameScaleBars, weekScale } from '@/components/charts'

/** The percentage in a style value ("max(3px, 49.1667%)", "14.2857%"), rounded as the DOM rounds it. */
const pct = (s: string) => Number(/([\d.]+)%/.exec(s)?.[1])
const near = (s: string, v: number) => expect(pct(s)).toBeCloseTo(v, 3)

const bars = (c: HTMLElement, group: 'current' | 'previous') => [...c.querySelectorAll<HTMLElement>('[data-weeks=' + group + '] [data-bar]')]

describe('weekScale', () => {
  it('is linear to the largest week unless one week is more than three times the next', () => {
    expect(weekScale([100, 300, 0])).toEqual({ top: 300, cut: false })
    expect(weekScale([101, 300.5, -50])).toEqual({ top: 300.5, cut: false })
    expect(weekScale([100, 300.5, -50])).toEqual({ top: 150, cut: true })
    expect(weekScale([100, 300, 900])).toEqual({ top: 900, cut: false })
    // 8 900 against 800: the scale tops at 1.5 x 800, so 800 stands at two thirds of the height.
    expect(weekScale([590, 8900, 800, 0])).toEqual({ top: 1200, cut: true })
    // Two large weeks are never cut.
    expect(weekScale([5000, 5000, 10])).toEqual({ top: 5000, cut: false })
    // A salary week beside a 12.40 refund: the top never falls below an eighth of the salary (439), so the refund and
    // last month's 8.00 stay small (3 px stubs) instead of standing at two thirds of the height.
    expect(weekScale([3512, 0, 12.4, 0, 8, 0, 0])).toEqual({ top: 439, cut: true })
    expect(weekScale([0, 0])).toEqual({ top: 1, cut: false })
    expect(weekScale([42])).toEqual({ top: 42, cut: false })
  })
})

describe('CompareBars weeks', () => {
  it('gives every week a slot of the same width in both groups and draws a short week narrower, where its days fall', () => {
    const { container } = render(
      <CompareBars
        labels={['Dec', 'Nov']}
        weeks={[
          [{ value: 10, days: 6, offset: 1 }, { value: 20, days: 7 }, { value: 5, days: 4 }],
          [{ value: 10, days: 1, offset: 6 }, { value: 0 }, { value: 30 }, { value: 30 }, { value: 30 }],
        ]}
      />,
    )
    for (const g of ['current', 'previous'] as const) {
      const grid = container.querySelector<HTMLElement>('[data-weeks=' + g + '] [data-slot]')!.parentElement!
      expect(grid.style.gridTemplateColumns).toMatch(/^repeat\(6, minmax\(0(px)?, 1fr\)\)$/)
    }
    const cur = bars(container, 'current')
    const expected = [
      [1, 6],
      [0, 7],
      [0, 4],
    ]
    cur.forEach((b, i) => {
      near(b.style.left, (expected[i]![0]! / 7) * 100)
      near(b.style.width, (expected[i]![1]! / 7) * 100)
    })
    const prev = bars(container, 'previous')
    // "1 Nov" is a Sunday: one seventh of the slot, at its end.
    near(prev[0]!.style.left, (6 / 7) * 100)
    near(prev[0]!.style.width, (1 / 7) * 100)
    expect(prev[1]!.style.height).toBe('1px')
    expect(container.querySelector('[data-chart=compare]')).toHaveAttribute('aria-hidden')
  })

  it('cuts a single outlier with a break mark and keeps every other bar proportional', () => {
    const { container } = render(<CompareBars weeks={[[590, 8900], [800, 400]]} />)
    const [small, outlier] = bars(container, 'current')
    const [big, half] = bars(container, 'previous')
    expect(outlier!.style.height).toBe('100%')
    expect(outlier).toHaveAttribute('data-cut')
    expect(outlier!.querySelector('[data-break]')).not.toBeNull()
    near(small!.style.height, (590 / 1200) * 100)
    near(big!.style.height, (800 / 1200) * 100)
    near(half!.style.height, (400 / 1200) * 100)
    expect(container.querySelectorAll('[data-cut]')).toHaveLength(1)
  })

  it('without a name or read-outs it is decorative and not focusable', () => {
    const { container } = render(<CompareBars weeks={[[1, 2], [3]]} labels={['Nov', 'Oct']} />)
    expect(container.querySelector('[tabindex]')).toBeNull()
    expect(container.querySelector('[data-readout]')).toBeNull()
  })

  it('shows a week read-out on focus, the arrow keys, Home, End and hover, and hides it on Escape and blur', async () => {
    const week = (label: string, value: number) => ({ value, readout: label })
    render(
      <>
        <CompareBars name="Money in by week, EUR, bars" labels={['Dec', 'Nov']} weeks={[[week('1–7 Dec', 10), week('8–14 Dec', 20)], [week('1–2 Nov', 100), week('3–9 Nov', 2)]]} />
        <button type="button">after</button>
      </>,
    )
    const chart = screen.getByRole('group', { name: 'Money in by week, EUR, bars' })
    const readout = chart.querySelector('[data-readout]')!
    expect(readout).toHaveAttribute('aria-live', 'polite')
    expect(chart).toHaveAttribute('aria-description', 'Use the arrow keys, Home and End to read each week')
    expect(readout).toHaveTextContent('')
    const user = userEvent.setup()
    await user.tab()
    expect(chart).toHaveFocus()
    // The latest week of the period first.
    expect(readout).toHaveTextContent(/^8–14 Dec$/)
    await user.keyboard('{ArrowRight}')
    expect(readout).toHaveTextContent('1–2 Nov')
    expect(readout).toHaveClass('right-0')
    await user.keyboard('{End}')
    expect(readout).toHaveTextContent('3–9 Nov')
    await user.keyboard('{Home}')
    expect(readout).toHaveTextContent('1–7 Dec')
    await user.keyboard('{ArrowLeft}')
    expect(readout).toHaveTextContent('1–7 Dec')
    await user.keyboard('{Escape}')
    expect(readout).toHaveTextContent('')
    // After Escape an arrow shows the latest week again, not the one after it.
    await user.keyboard('{ArrowRight}')
    expect(readout).toHaveTextContent(/^8–14 Dec$/)
    await user.keyboard('{Escape}')
    await user.keyboard('{ArrowLeft}')
    expect(readout).toHaveTextContent(/^8–14 Dec$/)
    await user.tab()
    expect(readout).toHaveTextContent('')
    // Hover picks a week, leaving the chart clears it.
    const slots = chart.querySelectorAll('[data-slot]')
    act(() => {
      fireEvent.pointerEnter(slots[2]!)
    })
    expect(readout).toHaveTextContent('1–2 Nov')
    act(() => {
      fireEvent.pointerLeave(chart)
    })
    expect(readout).toHaveTextContent('')
  })

  it('keeps the tapped week on touch, where the pointer leaves before the chart takes focus', () => {
    const week = (label: string, value: number) => ({ value, readout: label })
    render(<CompareBars name="w" weeks={[[week('1–7 Dec', 10), week('8–14 Dec', 20)], [week('1–2 Nov', 100)]]} />)
    const chart = screen.getByRole('group', { name: 'w' })
    const readout = chart.querySelector('[data-readout]')!
    const first = chart.querySelectorAll('[data-slot]')[0]!
    act(() => {
      fireEvent.pointerEnter(first, { pointerType: 'touch' })
      fireEvent.pointerDown(first, { pointerType: 'touch' })
      fireEvent.pointerLeave(chart, { pointerType: 'touch' })
      chart.focus()
    })
    expect(readout).toHaveTextContent(/^1–7 Dec$/)
  })

  it('says when the bar it reads out was cut', async () => {
    render(<CompareBars name="w" weeks={[[{ value: 590, readout: 'a' }, { value: 8900, readout: 'b' }], [{ value: 800, readout: 'c' }]]} />)
    const user = userEvent.setup()
    await user.tab()
    expect(screen.getByRole('group', { name: 'w' }).querySelector('[data-readout]')).toHaveTextContent('bBar shortened to fit')
  })
})

describe('SameScaleBars', () => {
  it('draws each amount against the largest on one scale, as an image named by the caller', () => {
    render(<SameScaleBars label="Bank balance 400.00 and still due 100.00 EUR" bars={[{ key: 'a', label: 'Bank balance', amount: '400.00', fill: 'chart-1' }, { key: 'b', label: 'Still due', amount: '100.00', fill: 'chart-2' }]} />)
    const img = screen.getByRole('img', { name: 'Bank balance 400.00 and still due 100.00 EUR' })
    const bars = [...img.querySelectorAll<HTMLElement>('[data-bar]')]
    expect(bars.map((b) => b.style.width)).toEqual(['100%', '25%'])
  })

  it('draws no fill for zero or a value below zero, and says which in words', () => {
    render(<SameScaleBars label="x" bars={[{ key: 'a', label: 'Bank balance', amount: '-5.00', fill: 'chart-1' }, { key: 'b', label: 'Still due', amount: '0.00', fill: 'chart-2' }]} />)
    expect(document.querySelectorAll('[data-bar]')).toHaveLength(0)
    expect(screen.getByRole('img', { name: 'x' })).toHaveTextContent('Bank balancebelow zeroStill duezero')
  })

  it('draws no track behind a fill, so the space beside the shorter bar is not a quantity', () => {
    render(<SameScaleBars label="x" bars={[{ key: 'a', label: 'Bank balance', amount: '400.00', fill: 'chart-1' }, { key: 'b', label: 'Still due', amount: '100.00', fill: 'neutral' }]} />)
    for (const lane of document.querySelectorAll<HTMLElement>('[data-lane]')) expect(lane.className).not.toMatch(/bg-/)
  })

  it.each(['', 'abc', '1e3', 'NaN', '12,50', ' 5.00', '--1'])('fails closed on an amount it cannot read (%j): no bars, no "zero", a short note', (bad) => {
    render(<SameScaleBars label="x" bars={[{ key: 'a', label: 'Bank balance', amount: bad, fill: 'chart-1' }, { key: 'b', label: 'Still due', amount: '100.00', fill: 'neutral' }]} />)
    expect(screen.queryByRole('img')).toBeNull()
    expect(document.querySelectorAll('[data-bar], [data-empty]')).toHaveLength(0)
    expect(document.body).not.toHaveTextContent(/zero/)
    expect(document.querySelector('[data-chart="same-scale-unavailable"]')).toHaveTextContent('No bars are drawn: an amount could not be read.')
  })
})
