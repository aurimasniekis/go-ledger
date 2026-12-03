import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { COMMITMENT_STATUSES, DATA_STATES, STATUSES, StatusBadge, paymentView, type Status } from '@/components/status-badge'
import { StatusPill } from '@/components/chips'

describe('paymentView', () => {
  it('gives a partly paid occurrence whose remainder is overdue the overdue status and the cue label', () => {
    expect(paymentView('partially_paid', 'overdue')).toEqual({ status: 'overdue', label: 'Partly paid, overdue' })
  })
  it('keeps the partly paid status and the default label otherwise', () => {
    for (const timing of ['due', 'upcoming', null, undefined]) {
      expect(paymentView('partially_paid', timing)).toEqual({ status: 'partially_paid' })
    }
    expect(paymentView('overdue', 'overdue')).toEqual({ status: 'overdue' })
    expect(paymentView('paid', 'overdue')).toEqual({ status: 'paid' })
  })
})

// The shared pill draws the overdue rule itself, so every view that passes timing agrees (C-UI-ST-1).
describe('StatusPill and StatusBadge with a partly paid overdue remainder', () => {
  it('draw the overdue tone, the triangle icon and the cue label on the pill', () => {
    const { container } = render(<StatusPill status="partially_paid" timing="overdue" />)
    const pill = container.querySelector('[data-chip]') as HTMLElement
    expect(pill.textContent).toBe('Partly paid, overdue')
    expect(pill.className).toContain('text-status-overdue')
    expect(pill.className).not.toContain('text-status-upcoming')
    // Same icon as an overdue pill, and not the partly paid dashed circle.
    const overdue = render(<StatusPill timing={null} status="overdue" />).container.querySelector('svg')
    const partly = render(<StatusPill timing={null} status="partially_paid" />).container.querySelector('svg')
    expect(pill.querySelector('svg')?.innerHTML).toBe(overdue?.innerHTML)
    expect(pill.querySelector('svg')?.innerHTML).not.toBe(partly?.innerHTML)
  })
  it('keep the partly paid look when the remainder is not overdue', () => {
    const { container } = render(<StatusPill status="partially_paid" timing="due" />)
    const pill = container.querySelector('[data-chip]') as HTMLElement
    expect(pill.textContent).toBe('Partly paid')
    expect(pill.className).toContain('text-status-upcoming')
  })
  it('draw the same overdue look on the bordered badge', () => {
    const { container } = render(<StatusBadge status="partially_paid" timing="overdue" />)
    expect(screen.getByText('Partly paid, overdue')).toBeInTheDocument()
    expect(container.querySelector('[data-tier="strong"]')?.className).toContain('bg-status-overdue')
  })
})

describe('StatusBadge', () => {
  for (const s of Object.keys(STATUSES) as Status[]) {
    it(`${s} shows a text label and a decorative icon, never colour alone`, () => {
      const { container } = render(<StatusBadge timing={null} status={s} />)
      expect(screen.getByText(STATUSES[s].label)).toBeInTheDocument()
      expect(container.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
    })
  }
  it('uses a distinct icon per status', () => {
    const icons = new Set(Object.values(STATUSES).map((x) => x.Icon))
    expect(icons.size).toBe(Object.keys(STATUSES).length)
  })
  it('orders emphasis strong > default > quiet as documented', () => {
    const tier = (s: Status) => STATUSES[s].tier
    expect(['overdue', 'error'].map((s) => tier(s as Status))).toEqual(['strong', 'strong'])
    expect(['upcoming', 'stale'].map((s) => tier(s as Status))).toEqual(['default', 'default'])
    expect(['paid', 'deferred'].map((s) => tier(s as Status))).toEqual(['quiet', 'quiet'])
    const { container } = render(<StatusBadge timing={null} status="overdue" />)
    expect(container.querySelector('[data-tier="strong"]')?.className).toContain('bg-status-overdue')
  })
  it('keeps commitment status and data state as separate axes', () => {
    for (const k of Object.keys(DATA_STATES)) expect(k in COMMITMENT_STATUSES).toBe(false)
    expect(Object.keys(STATUSES).length).toBe(Object.keys(COMMITMENT_STATUSES).length + Object.keys(DATA_STATES).length)
  })
})

// Timing is part of a payment status's props (C-UI-ST-1): a view that leaves it out does not compile, so the overdue rule
// cannot be dropped by accident. `tsc` (pnpm typecheck) fails if either @ts-expect-error below stops being an error.
describe('timing is required for a payment status', () => {
  it('rejects a payment status without timing, and a data state with timing', () => {
    // @ts-expect-error a payment status needs its timing (a string or null); a view cannot leave the overdue rule out
    const missing = <StatusPill status="partially_paid" />
    // @ts-expect-error a data state takes no timing
    const extra = <StatusBadge status="stale" timing="overdue" />
    expect(missing.props.status).toBe('partially_paid')
    expect(extra.props.status).toBe('stale')
  })
})
