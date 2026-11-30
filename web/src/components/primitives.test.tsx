import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Landmark } from 'lucide-react'
import { Money } from '@/components/money'
import { ProgressSplit } from '@/components/progress-split'
import { RelativeTime } from '@/components/relative-time'
import { StatTile } from '@/components/stat-tile'
import { Section } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { Skeleton } from '@/components/skeleton'
import { ToastProvider, useToast } from '@/components/toast'
import { relativeTime, relativeTimeSpoken } from '@/lib/relative-time'
import { cn } from '@/lib/utils'

const NNBSP = String.fromCharCode(0x202f)

describe('Money', () => {
  it('groups the exact decimal text and keeps the code after it', () => {
    const { container } = render(<Money amount="17473.56" currency="EUR" size="hero" />)
    expect(container.querySelector('[data-amount="visual"]')).toHaveTextContent('17' + NNBSP + '473.56' + NNBSP + 'EUR', { normalizeWhitespace: false })
    expect(container.firstElementChild).toHaveClass('tabular-nums')
  })
  it('speaks the currency name, not the code', () => {
    render(<Money amount="12.50" currency="EUR" />)
    expect(screen.getByText(/12.50 Euro/)).toHaveClass('sr-only')
  })
  it('adds + only when signed, keeps the server minus, never adds a sign to zero', () => {
    const { container: a } = render(<Money amount="250.00" currency="EUR" signed />)
    expect(a.querySelector('[data-amount]')!.textContent).toMatch(/^\+250\.00/)
    const { container: b } = render(<Money amount="-23.40" currency="EUR" signed />)
    expect(b.querySelector('[data-amount]')!.textContent).toMatch(/^-23\.40/)
    const { container: c } = render(<Money amount="0.00" currency="EUR" signed />)
    expect(c.querySelector('[data-amount]')!.textContent).toMatch(/^0\.00/)
  })
  it('tints only incoming amounts when direction is on', () => {
    const { container: a } = render(<Money amount="250.00" currency="EUR" direction />)
    expect(a.firstElementChild).toHaveClass('text-status-paid')
    const { container: b } = render(<Money amount="-250.00" currency="EUR" direction />)
    expect(b.firstElementChild).not.toHaveClass('text-status-paid')
  })
  it('keeps the small code size next to a muted colour (named sizes survive class merging)', () => {
    const { container } = render(<Money amount="3412.00" currency="EUR" size="figure" />)
    const code = container.querySelector('[data-amount] > span')!
    expect(code).toHaveClass('text-small')
    expect(code).toHaveClass('text-muted-foreground')
    expect(cn('text-label', 'text-muted-foreground')).toBe('text-label text-muted-foreground')
    expect(cn('text-small', 'text-label')).toBe('text-label')
  })
})

describe('relativeTime', () => {
  const now = Date.parse('2026-11-30T12:00:00Z')
  const at = (ms: number) => new Date(now - ms).toISOString()
  it.each([
    [10_000, 'just now'],
    [-30_000, 'just now'],
    [60_000, '1 min ago'],
    [12 * 60_000, '12 min ago'],
    [3 * 3_600_000, '3 h ago'],
    [30 * 3_600_000, 'yesterday'],
    [4 * 86_400_000, '4 days ago'],
    [20 * 86_400_000, '2026-11-10'],
  ])('%i ms ago reads %s', (ms, text) => {
    expect(relativeTime(at(ms), now)).toBe(text)
  })
  it('spells units out for speech', () => {
    expect(relativeTimeSpoken(at(60_000), now)).toBe('1 minute ago')
    expect(relativeTimeSpoken(at(12 * 60_000), now)).toBe('12 minutes ago')
    expect(relativeTimeSpoken(at(3_600_000), now)).toBe('1 hour ago')
    expect(relativeTimeSpoken(at(5 * 3_600_000), now)).toBe('5 hours ago')
  })
  it('says so when the instant is not valid', () => {
    expect(relativeTime('nope', now)).toBe('—')
  })
  it('renders a time element with the exact UTC instant as tooltip and speech', () => {
    const { container } = render(<RelativeTime value="2026-11-30T11:48:00Z" now={now} />)
    const t = container.querySelector('time')!
    expect(t).toHaveAttribute('dateTime', '2026-11-30T11:48:00Z')
    expect(t).toHaveAttribute('title', '2026-11-30 11:48 UTC')
    expect(t).toHaveTextContent('12 min ago')
    expect(screen.getByText('12 minutes ago, 2026-11-30 11:48 UTC')).toHaveClass('sr-only')
  })
})

describe('ProgressSplit', () => {
  it('names the image with every amount and repeats them in the legend', () => {
    render(<ProgressSplit currency="EUR" paid="969.99" overdue="65.00" upcoming="92.29" />)
    expect(screen.getByRole('img', { name: 'Paid 969.99, Overdue 65.00, Upcoming 92.29 EUR' })).toBeInTheDocument()
    expect(screen.getByText('Paid').closest('div')).toHaveTextContent('969.99')
  })
  it('draws only non-zero parts, each at least 2 px, weighted by amount', () => {
    render(<ProgressSplit currency="EUR" paid="1200.00" overdue="0.00" upcoming="1.00" legend={false} />)
    const parts = [...screen.getByRole('img').children] as HTMLElement[]
    expect(parts).toHaveLength(2)
    expect(parts[0]!.style.flexGrow).toBe('1200')
    expect(parts[1]!.style.minWidth).toBe('2px')
  })
})

describe('StatTile, Section and PageHeader', () => {
  it('a tile is a region named by its label, and the tone never colours the figure', () => {
    render(<StatTile label="Bank balances" icon={Landmark} tone="overdue" value={<Money amount="1.00" currency="EUR" size="figure" />} delta={{ direction: 'down', value: '8.4%', detail: 'vs same point last month' }} />)
    const region = screen.getByRole('region', { name: 'Bank balances' })
    expect(region).toHaveTextContent('down 8.4%')
    expect(region.querySelector('[data-amount]')!.parentElement!.className).not.toMatch(/status-overdue/)
  })
  it('a section is named by its heading at the requested level', () => {
    render(<Section title="Needs your attention" count={5} level={3}>x</Section>)
    expect(screen.getByRole('heading', { level: 3, name: 'Needs your attention 5' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Needs your attention 5' })).toBeInTheDocument()
  })
  it('the page header is the h1 with its description', () => {
    render(<PageHeader title="Accounts" description="What the bank reported." />)
    expect(screen.getByRole('heading', { level: 1, name: 'Accounts' })).toBeInTheDocument()
    expect(screen.getByText('What the bank reported.')).toBeInTheDocument()
  })
  it('a skeleton is hidden from assistive technology and pulses only without reduced motion', () => {
    const { container } = render(<Skeleton className="h-4" />)
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true')
    expect(container.firstElementChild!.className).toMatch(/motion-safe:animate-pulse/)
  })
})

describe('Toast', () => {
  // jsdom has no pointer capture; Radix Toast's swipe handling calls it on pointer events.
  beforeAll(() => {
    const p = Element.prototype as unknown as Record<string, unknown>
    p.hasPointerCapture ??= () => false
    p.setPointerCapture ??= () => {}
    p.releasePointerCapture ??= () => {}
  })
  function Trigger({ undo }: { undo?: () => void }) {
    const toast = useToast()
    return <button onClick={() => toast({ title: 'Marked Rent as paid', undo })}>Do it</button>
  }
  it('shows the outcome with Undo, runs the undo and closes', async () => {
    const undo = vi.fn()
    render(
      <ToastProvider>
        <Trigger undo={undo} />
      </ToastProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Do it' }))
    expect(await screen.findByText('Marked Rent as paid')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(undo).toHaveBeenCalledOnce()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300))
    })
    expect(screen.queryByText('Marked Rent as paid')).not.toBeInTheDocument()
  })
  it('has no Undo when the action cannot be reversed, and can be dismissed', async () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Do it' }))
    expect(await screen.findByText('Marked Rent as paid')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300))
    })
    expect(screen.queryByText('Marked Rent as paid')).not.toBeInTheDocument()
  })
  it('does nothing outside a provider', async () => {
    render(<Trigger />)
    await userEvent.click(screen.getByRole('button', { name: 'Do it' }))
    expect(screen.queryByText('Marked Rent as paid')).not.toBeInTheDocument()
  })
})
