import { render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { AttentionChip } from '@/features/home/home-model'
import { GROUP_SEPARATOR } from '@/lib/format'
import { AttentionStrip } from './attention-strip'

// The strip only needs Link to render an anchor; the router itself is not under test here.
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children?: unknown }) => createElement('a', { href: to }, children as never),
}))

const overdue = (amount: string): AttentionChip => ({
  key: 'overdue-EUR', kind: 'overdue', tone: 'overdue', to: '/month', text: '1 overdue', amount: { amount, currency: 'EUR' },
})

describe('AttentionStrip', () => {
  it('groups a chip amount with the shared Money formatting, as its text and as its spoken name', () => {
    render(<AttentionStrip chips={[overdue('1178.45')]} />)
    const link = screen.getByRole('link', { name: new RegExp('1 overdue · 1' + GROUP_SEPARATOR + '178.45 Euro') })
    const visual = link.querySelector('[data-amount="visual"]')
    expect(visual).not.toBeNull()
    // Grouped with a narrow no-break space, the figure and the code as Money draws them; never "1178.45".
    expect(visual!.textContent).toBe('1' + GROUP_SEPARATOR + '178.45' + GROUP_SEPARATOR + 'EUR')
    expect(link.textContent).not.toContain('1178.45')
  })

  it('keeps each digit group of a six-digit chip amount whole, as Money draws it', () => {
    const { container } = render(<AttentionStrip chips={[overdue('345678.90')]} />)
    const groups = [...container.querySelectorAll('[data-money-group]')]
    expect(groups.map((g) => g.textContent)).toEqual(['345', '678.90'])
    for (const g of groups) expect(g).toHaveClass('whitespace-nowrap')
  })

  it('shows a chip without an amount as its text alone', () => {
    render(<AttentionStrip chips={[{ key: 'x', kind: 'suggested', tone: 'upcoming', to: '/matches', text: '2 payment matches to review' }]} />)
    const link = screen.getByRole('link', { name: '2 payment matches to review' })
    expect(link.querySelector('[data-amount="visual"]')).toBeNull()
  })
})
