import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Landmark } from 'lucide-react'
import { Money, MoneyFitRow, MoneyScope } from '@/components/money'
import { ProgressSplit } from '@/components/progress-split'
import { RelativeTime, TimeLeft } from '@/components/relative-time'
import { StatTile } from '@/components/stat-tile'
import { Section } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { ShellSlotsContext } from '@/components/shell/header-slots'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Skeleton } from '@/components/skeleton'
import { capToasts, ToastProvider, useToast, type ToastInput } from '@/components/toast'
import { relativeTime, relativeTimeSpoken, timeLeft, timeLeftSpoken } from '@/lib/relative-time'
import { bankDateLagDays, isFresh, readFreshness } from '@/lib/freshness'
import { CorrectionChip, FreshnessChip, FreshnessLine, StatusPill, SuggestionChip } from '@/components/chips'
import { CAVEAT, Caveat } from '@/components/caveat'
import { cn } from '@/lib/utils'
import { waitClickable } from '@/test/clickable'
import { endsUndo } from '@/lib/undo-window'
import { ApiError, NetworkError } from '@/lib/api'

const NNBSP = String.fromCharCode(0x202f)

describe('Money', () => {
  // Spec v2 S0 done-when: tabular figures, and the decimal text is shown as sent, never parsed.
  it.each([
    ['-0.10', '−0.10'],
    ['1234567.891', '1' + NNBSP + '234' + NNBSP + '567.891'],
    ['0.00', '0.00'],
    ['12345678901234567890.12', '12' + NNBSP + '345' + NNBSP + '678' + NNBSP + '901' + NNBSP + '234' + NNBSP + '567' + NNBSP + '890.12'],
  ])('shows %s exactly as %s, in tabular figures', (amount, shown) => {
    const { container } = render(<Money amount={amount} currency="EUR" />)
    expect(container.querySelector('[data-amount]')!.textContent).toBe(shown + NNBSP + 'EUR')
    expect(container.firstElementChild).toHaveClass('tabular-nums')
  })
  it('groups the exact decimal text and keeps the code after it', () => {
    const { container } = render(<Money amount="17473.56" currency="EUR" size="hero" />)
    expect(container.querySelector('[data-amount="visual"]')).toHaveTextContent('17' + NNBSP + '473.56' + NNBSP + 'EUR', { normalizeWhitespace: false })
    expect(container.firstElementChild).toHaveClass('tabular-nums')
  })
  it('speaks the currency name, not the code', () => {
    render(<Money amount="12.50" currency="EUR" />)
    expect(screen.getByText(/12.50 Euro/)).toHaveClass('sr-only')
  })
  it('code={false} leaves the code out of the sighted text with no trailing separator, and still speaks the currency', () => {
    const { container } = render(<Money amount="1200.00" currency="EUR" code={false} />)
    const visual = container.querySelector('[data-amount="visual"]')!
    expect(visual.textContent).toBe('1' + NNBSP + '200.00')
    expect(visual.textContent).not.toMatch(/EUR|\u202f$/)
    expect(container.querySelector('.sr-only')!.textContent).toBe('1' + NNBSP + '200.00 Euro')
  })
  it('adds + only when signed, keeps the server minus, never adds a sign to zero', () => {
    const { container: a } = render(<Money amount="250.00" currency="EUR" signed />)
    expect(a.querySelector('[data-amount]')!.textContent).toMatch(/^\+250\.00/)
    const { container: b } = render(<Money amount="-23.40" currency="EUR" signed />)
    expect(b.querySelector('[data-amount]')!.textContent).toMatch(/^−23\.40/)
    const { container: c } = render(<Money amount="0.00" currency="EUR" signed />)
    expect(c.querySelector('[data-amount]')!.textContent).toMatch(/^0\.00/)
  })
  it('speaks a negative as "minus" and shows U+2212, never a hyphen', () => {
    const { container } = render(<Money amount="-23.40" currency="EUR" />)
    expect(container.querySelector('[data-amount]')!.textContent).toBe('−23.40' + NNBSP + 'EUR')
    expect(container.querySelector('.sr-only')!.textContent).toBe('minus 23.40 Euro')
    expect(container.textContent).not.toContain('-')
  })
  it('tints only incoming amounts when direction is on', () => {
    const { container: a } = render(<Money amount="250.00" currency="EUR" direction />)
    expect(a.firstElementChild).toHaveClass('text-status-paid')
    const { container: b } = render(<Money amount="-250.00" currency="EUR" direction />)
    expect(b.firstElementChild).not.toHaveClass('text-status-paid')
  })
  it('keeps the small code size next to a muted colour (named sizes survive class merging)', () => {
    const { container } = render(<Money amount="969.99" currency="EUR" size="stat" />)
    const code = container.querySelector('[data-amount] > span:last-child')!
    expect(code).toHaveClass('text-label')
    expect(code).toHaveClass('text-muted-foreground')
    expect(container.firstElementChild).toHaveClass('text-stat')
    expect(cn('text-label', 'text-muted-foreground')).toBe('text-label text-muted-foreground')
    expect(cn('text-small', 'text-label')).toBe('text-label')
  })
  it('sets each group separator in its own span with normal tracking and space before it, and keeps the characters', () => {
    const { container } = render(<Money amount="1234567.891" currency="EUR" size="tile" />)
    const seps = [...container.querySelectorAll('[data-amount] span')].filter((el) => el.textContent === NNBSP)
    // Two group separators and the one before the currency code.
    expect(seps).toHaveLength(3)
    for (const sep of seps) {
      expect(sep).toHaveClass('tracking-normal')
      expect(sep).toHaveClass('pl-[0.07em]')
    }
    // The visual text is the same string as before the split: groups, decimals and the code are all there.
    expect(container.querySelector('[data-amount]')!.textContent).toBe('1' + NNBSP + '234' + NNBSP + '567.891' + NNBSP + 'EUR')
  })
  it('gives an ungrouped figure no group separator span, only the one before the code', () => {
    const { container } = render(<Money amount="969.99" currency="EUR" size="tile" />)
    expect(container.querySelectorAll('[data-amount] > span:not([data-money-group])')).toHaveLength(2)
    expect(container.querySelector('[data-amount]')!.textContent).toBe('969.99' + NNBSP + 'EUR')
  })
  it('fits hero and tile figures to their container: a size token capped by the width, and the code may wrap under it', () => {
    for (const size of ['hero', 'tile'] as const) {
      const { container, unmount } = render(<Money amount="-1562.40" currency="EUR" size={size} />)
      const root = container.firstElementChild as HTMLElement
      expect(root).toHaveAttribute('data-money-fit')
      expect(root).not.toHaveClass('whitespace-nowrap')
      // "−1 562.40" is 9 characters at about 0.6 em each, plus 0.3 em for the separator; the code has its own room. When
      // that is smaller than the 100 % size, the figure keeps the 100 % size (or the width) and the code wraps.
      expect(root.style.fontSize).toBe('max(min(var(--money-size), (100cqi - var(--money-code)) / 5.7), min(var(--money-size), 100cqi / 5.4, max(var(--money-base), 1rem)))')
      expect(container.querySelectorAll('[data-amount] wbr')).toHaveLength(1)
      unmount()
    }
  })
  it('keeps stat amounts (and row or inline amounts given wrapCode) at the size token, the code free to move under the figure; other row and inline amounts never break', () => {
    for (const [size, wrapCode, breaks] of [['stat', false, true], ['row', true, true], ['row', false, false], ['inline', false, false], ['inline', true, true]] as const) {
      const { container, unmount } = render(<Money amount="3512.00" currency="EUR" size={size} wrapCode={wrapCode} />)
      const root = container.firstElementChild as HTMLElement
      expect(root).not.toHaveAttribute('data-money-fit')
      expect(root.style.fontSize).toBe('')
      if (!breaks) {
        expect(root).toHaveClass('whitespace-nowrap')
        expect(container.querySelectorAll('wbr')).toHaveLength(0)
      } else {
        // The figure breaks only after its group separators (a stat, as the last resort) and before the code: no break
        // inside a group of digits (each is a whitespace-nowrap run). A row given wrapCode breaks before its code only.
        expect(root).not.toHaveClass('whitespace-nowrap')
        expect(container.querySelectorAll('[data-money-group]')).toHaveLength(2)
        expect(container.querySelectorAll('[data-amount] wbr')).toHaveLength(size === 'stat' ? 2 : 1)
      }
      unmount()
    }
  })
  it('keeps a row amount given wrapCode whole: its figure is one no-break run, and only the code moves under it', () => {
    const { container } = render(<Money amount="345678.90" currency="EUR" size="row" wrapCode />)
    const figure = container.querySelector('[data-amount] > span.whitespace-nowrap')
    expect(figure).not.toBeNull()
    expect(figure!.textContent).toBe('345' + NNBSP + '678.90')
    expect(container.querySelectorAll('[data-amount] wbr')).toHaveLength(1)
  })
  it('fits the figures of a MoneyFitRow to its longest amount, so sibling tiles share one size', () => {
    const { container } = render(
      <MoneyFitRow amounts={['12.00', '-12345.00', undefined]}>
        <Money amount="12.00" currency="EUR" size="tile" />
        <Money amount="-12345.00" currency="EUR" size="tile" />
      </MoneyFitRow>,
    )
    const [a, b] = [...container.querySelectorAll<HTMLElement>('[data-money-fit]')]
    // "−12 345.00" is 10 characters: (10 × 0.6 + 0.3) em with the code, 6 em alone.
    const ten = 'max(min(var(--money-size), (100cqi - var(--money-code)) / 6.3), min(var(--money-size), 100cqi / 6, max(var(--money-base), 1rem)))'
    expect(a!.style.fontSize).toBe(ten)
    expect(b!.style.fontSize).toBe(ten)
  })
  it('caps a tile figure at the hero size at 100 % text, so a tile never outgrows the Balance', () => {
    const { container } = render(<Money amount="12.00" currency="EUR" size="tile" />)
    const root = container.firstElementChild as HTMLElement
    expect(root).toHaveClass('[--money-size:min(var(--text-tile-sm),40px)]')
    expect(root).toHaveClass('lg:[--money-size:min(var(--text-tile),44px)]')
  })
  it('caps tiles at the measured hero and stats at the smallest tile, never below the stat 100 % size (C-UI-TS-2)', () => {
    // jsdom has no layout: give the hero and the tile a rendered box and a computed size, as a browser at 200 % would.
    const sizes: Record<string, string> = { hero: '37.1px', tile: '27.15px' }
    const real = window.getComputedStyle
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, p?: string | null) => {
      const kind = el.getAttribute('data-money')
      const s = real(el, p)
      return kind && sizes[kind] ? ({ ...s, fontSize: sizes[kind] } as CSSStyleDeclaration) : s
    })
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(() => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList)
    try {
      const { container } = render(
        <MoneyScope>
          <Money amount="1562.40" currency="EUR" size="hero" />
          <Money amount="3512.00" currency="EUR" size="tile" />
          <Money amount="9590.55" currency="EUR" size="stat" />
        </MoneyScope>,
      )
      const tile = container.querySelector<HTMLElement>('[data-money="tile"]')!
      const stat = container.querySelector<HTMLElement>('[data-money="stat"]')!
      expect(tile.style.fontSize).toMatch(/^min\(max\(.*\), 37\.1px\)$/)
      expect(stat.style.fontSize).toBe('max(20px, min(var(--text-stat), 27.15px))')
    } finally {
      spy.mockRestore()
      rects.mockRestore()
    }
  })
  it('does not let a secondary-currency well lower the stat cap: only the hero and the primary tiles count (C-UI-TS-3)', () => {
    // A well's tile figure is smaller than the primary tile (27.15 px against 32 px); the stat must follow the primary one.
    const sizeOf = (el: Element) => (el.hasAttribute('data-money-secondary') ? '27.15px' : ({ hero: '37.1px', tile: '32px' } as Record<string, string>)[el.getAttribute('data-money') ?? ''])
    const real = window.getComputedStyle
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, p?: string | null) => {
      const s = real(el, p)
      const px = sizeOf(el)
      return px ? ({ ...s, fontSize: px } as CSSStyleDeclaration) : s
    })
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(() => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList)
    try {
      const { container } = render(
        <MoneyScope>
          <Money amount="1562.40" currency="EUR" size="hero" />
          <Money amount="3512.00" currency="EUR" size="tile" />
          <Money amount="1284.90" currency="GBP" size="tile" secondary />
          <Money amount="9590.55" currency="EUR" size="stat" />
        </MoneyScope>,
      )
      const well = container.querySelector<HTMLElement>('[data-money-secondary]')!
      const stat = container.querySelector<HTMLElement>('[data-money="stat"]')!
      expect(well).toHaveAttribute('data-money', 'tile')
      expect(stat.style.fontSize).toBe('max(20px, min(var(--text-stat), 32px))')
    } finally {
      spy.mockRestore()
      rects.mockRestore()
    }
  })
  it('leaves tiles and stats uncapped outside a MoneyScope, and keeps the stat figure on the stat line height', () => {
    const { container } = render(<Money amount="9590.55" currency="EUR" size="stat" />)
    const stat = container.querySelector<HTMLElement>('[data-money="stat"]')!
    expect(stat.style.fontSize).toBe('')
    expect(stat).toHaveClass('leading-none')
    expect(stat.querySelector('[data-amount] > span:first-child')).toHaveClass('leading-[1.4]')
  })
  it('resets the tight figure tracking on the currency code, at every size', () => {
    for (const size of ['hero', 'tile', 'stat', 'row', 'inline'] as const) {
      const { container, unmount } = render(<Money amount="3512.00" currency="EUR" size={size} />)
      expect(container.querySelector('[data-amount] > span:last-child')).toHaveClass('tracking-normal')
      unmount()
    }
  })
  it('puts the U+202F before the code in its own separator span, outside the code span, at every size', () => {
    for (const size of ['hero', 'tile', 'stat', 'row', 'inline'] as const) {
      const { container, unmount } = render(<Money amount="1562.40" currency="EUR" size={size} />)
      const code = container.querySelector('[data-amount] > span:last-child')!
      const sep = code.previousElementSibling as HTMLElement
      expect(sep.textContent).toBe(NNBSP)
      expect(sep).toHaveClass('tracking-normal')
      expect(sep).toHaveClass('pl-[0.07em]')
      // The code span holds only the currency, so its small size never sets the gap before the code.
      expect(code.textContent).toBe('EUR')
      unmount()
    }
  })
  it('speaks the grouped amount and the currency name, unchanged by the separator spans', () => {
    const { container } = render(<Money amount="1234567.891" currency="EUR" size="tile" />)
    expect(container.querySelector('.sr-only')!.textContent).toBe('1' + NNBSP + '234' + NNBSP + '567.891 Euro')
    expect(container.querySelector('[data-amount]')!.getAttribute('aria-hidden')).toBe('true')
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
    render(<StatTile label="Money in" caption="Nov so far" icon={Landmark} tone="overdue" value={<Money amount="1.00" currency="EUR" size="tile" />} sub="1-18 Oct: 3 342.00 EUR" />)
    const region = screen.getByRole('region', { name: 'Money in' })
    expect(region).toHaveTextContent('Nov so far')
    expect(region).toHaveTextContent('1-18 Oct: 3 342.00 EUR')
    expect(region).not.toHaveTextContent('%')
    expect(region.querySelector('[data-amount]')!.parentElement!.className).not.toMatch(/status-overdue/)
  })
  it('a status tone takes its icon from the status map; an explicit icon still wins', () => {
    const icon = (tone: 'overdue' | 'stale' | 'error') => {
      const { container } = render(<StatTile label={tone} tone={tone} value="x" />)
      return container.querySelector('svg')!.getAttribute('class')
    }
    expect(icon('overdue')).toMatch(/lucide-triangle-alert/)
    expect(icon('stale')).toMatch(/lucide-history/)
    expect(icon('error')).toMatch(/lucide-octagon-x/)
    const { container } = render(<StatTile label="Money in" tone="paid" icon={Landmark} value="x" />)
    expect(container.querySelector('svg')!.getAttribute('class')).toMatch(/lucide-landmark/)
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
  it('the page header actions sit in a row under the description (spec v2 3.1) and are at least 44 px tall below lg', () => {
    render(<PageHeader title="Accounts" description="d" actions={<button>Connect a bank</button>} />)
    const row = screen.getByRole('button', { name: 'Connect a bank' }).parentElement!
    expect(row.className).toMatch(/max-lg:\*:min-h-11/)
    // The row follows the title block: it is never on the title's line, where the shell's tools go.
    expect(screen.getByRole('heading', { level: 1, name: 'Accounts' }).closest('div')!.nextElementSibling).toBe(row)
  })
  it('buttons and inputs are 44 px below lg, even where a caller sets a compact height (S0 review)', () => {
    render(
      <>
        <Button className="h-auto min-h-8">Compact</Button>
        <Button size="sm">Small</Button>
        <Button size="icon" className="size-8" aria-label="Icon" />
        <Input aria-label="Field" className="h-8" />
        <Select aria-label="Choice" />
      </>,
    )
    for (const name of ['Compact', 'Small']) expect(screen.getByRole('button', { name }).className).toMatch(/(^|\s)max-lg:min-h-11(\s|$)/)
    expect(screen.getByRole('button', { name: 'Icon' }).className).toMatch(/(^|\s)max-lg:size-11(\s|$)/)
    expect(screen.getByRole('textbox', { name: 'Field' }).className).toMatch(/(^|\s)max-lg:h-11(\s|$)/)
    expect(screen.getByRole('combobox', { name: 'Choice' }).className).toMatch(/(^|\s)max-lg:h-11(\s|$)/)
  })
  it('holds the title, description and actions only, and leaves the shell a slot under them (C-UI-S2B-2)', () => {
    const slots: HTMLElement[] = []
    const { container } = render(
      <ShellSlotsContext.Provider value={{ register: (el) => (slots.push(el), () => {}) }}>
        <PageHeader title="Home" description="d" actions={<Button>Act</Button>} />
      </ShellSlotsContext.Provider>,
    )
    expect(slots).toHaveLength(1)
    expect(slots[0]).toHaveAttribute('data-shell-after-title')
    expect(container.querySelector('[data-shell-tools]')).toBeNull()
    // The slot comes after the description and before the actions: on a phone the h1 is read before the pill.
    const order = [screen.getByRole('heading', { level: 1 }), screen.getByText('d'), slots[0]!, screen.getByRole('button', { name: 'Act' })]
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // A sample header (level 2) never takes the slot.
    slots.length = 0
    render(
      <ShellSlotsContext.Provider value={{ register: (el) => (slots.push(el), () => {}) }}>
        <PageHeader title="Sample" level={2} />
      </ShellSlotsContext.Provider>,
    )
    expect(slots).toEqual([])
  })
  it('a skeleton is hidden from assistive technology and pulses only without reduced motion', () => {
    const { container } = render(<Skeleton className="h-4" />)
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true')
    expect(container.firstElementChild!.className).toMatch(/motion-safe:animate-pulse/)
    // Its own token: muted is nearly the colour of a sheet. contrast.test.ts checks the token on every surface.
    expect(container.firstElementChild).toHaveClass('bg-skeleton')
    const { container: card } = render(<Skeleton className="rounded-card" />)
    expect(card.firstElementChild).not.toHaveClass('rounded-md')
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
    const undoButton = screen.getByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await userEvent.click(undoButton)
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
  it('a failed Undo on the oldest of three toasts keeps that toast and its Undo, in place (S0 review)', async () => {
    let fail = true
    const undo = vi.fn(async () => {
      if (fail) throw new ApiError(409, {})
    })
    function Many() {
      const toast = useToast()
      return (
        <>
          <button onClick={() => toast({ title: 'First', undo })}>first</button>
          <button onClick={() => toast({ title: 'Second' })}>second</button>
          <button onClick={() => toast({ title: 'Third' })}>third</button>
          <button onClick={() => toast({ title: 'Fourth' })}>fourth</button>
        </>
      )
    }
    render(
      <ToastProvider>
        <Many />
      </ToastProvider>,
    )
    for (const n of ['first', 'second', 'third']) await userEvent.click(screen.getByRole('button', { name: n }))
    const undoButton = await screen.findByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await userEvent.click(undoButton)
    // The same toast now says the undo failed; no fourth toast was added, so nothing was evicted.
    expect(await screen.findByText('Could not undo.')).toBeInTheDocument()
    expect(screen.getByText('First')).toBeInTheDocument()
    expect(screen.getByText('Second')).toBeInTheDocument()
    expect(screen.getByText('Third')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1)
    // A new toast evicts the oldest evictable one (Second), never the failed Undo.
    await userEvent.click(screen.getByRole('button', { name: 'fourth' }))
    expect(await screen.findByText('Fourth')).toBeInTheDocument()
    expect(screen.getByText('Could not undo.')).toBeInTheDocument()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300))
    })
    expect(screen.queryByText('Second')).not.toBeInTheDocument()
    // Undo again works from the same toast.
    fail = false
    const undoAgain = screen.getByRole('button', { name: 'Undo' })
    await waitClickable(undoAgain)
    await userEvent.click(undoAgain)
    expect(undo).toHaveBeenCalledTimes(2)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300))
    })
    expect(screen.queryByText('Could not undo.')).not.toBeInTheDocument()
  })
  it('cancels a pending removal when the provider unmounts, so no timer is left to fire later', async () => {
    vi.useFakeTimers()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { unmount } = render(
        <ToastProvider>
          <Trigger />
        </ToastProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Do it' }))
      await act(async () => {})
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
      await act(async () => {})
      // Closed, and the 200 ms removal is now the only pending timer.
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      unmount()
      expect(vi.getTimerCount()).toBe(0)
      await act(async () => {
        vi.advanceTimersByTime(1000)
      })
      expect(errors).not.toHaveBeenCalled()
    } finally {
      errors.mockRestore()
      vi.useRealTimers()
    }
  })
  it('a toast whose Undo failed stays past its original 8 s timer (Radix ignores a switch to Infinity, S2b code review)', async () => {
    vi.useFakeTimers()
    try {
      const undo = vi.fn(async () => {
        throw new ApiError(409, {})
      })
      render(
        <ToastProvider>
          <Trigger undo={undo} />
        </ToastProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Do it' }))
      await act(async () => {})
      // A click that neither focuses nor hovers the toast (a touch tap): its 8 s timer is running, not paused.
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
      await act(async () => {})
      expect(screen.getByText('Could not undo.')).toBeInTheDocument()
      await act(async () => {
        vi.advanceTimersByTime(20_000)
      })
      expect(screen.getAllByText('Marked Rent as paid').length).toBeGreaterThan(0)
      expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
  it('capToasts never evicts a toast whose own Undo or Retry failed', () => {
    const t = (id: number, extra: { retry?: () => void; failed?: { title: string; description: string } } = {}) => ({ id, open: true, ...extra })
    const kept = capToasts([t(1, { failed: { title: 'Could not undo', description: '' } }), t(2), t(3)], t(4))
    expect(kept.map((x) => x.id)).toEqual([1, 3, 4])
  })
  it('does nothing outside a provider', async () => {
    render(<Trigger />)
    await userEvent.click(screen.getByRole('button', { name: 'Do it' }))
    expect(screen.queryByText('Marked Rent as paid')).not.toBeInTheDocument()
  })
})

describe('freshness: two clocks', () => {
  const now = Date.parse('2026-11-18T09:00:00Z')
  const fetched = (h: number) => new Date(now - h * 3_600_000).toISOString()
  it('counts the bank-date lag in whole UTC days and never below zero', () => {
    expect(bankDateLagDays('2026-11-18T09:00:00Z', '2026-11-17')).toBe(1)
    expect(bankDateLagDays('2026-11-18T00:30:00Z', '2026-11-18')).toBe(0)
    expect(bankDateLagDays('2026-11-18T09:00:00Z', '2026-11-20')).toBe(0)
    expect(bankDateLagDays('2026-11-18T09:00:00Z', '2026-10-19')).toBe(30)
  })
  it('counts the lag by calendar date in the reporting time zone (from /me), not UTC', () => {
    // 23:30 UTC on 17 Nov is already 18 Nov in Vilnius (UTC+2): a bank date of 14 Nov is 3 days behind in UTC, 4 there.
    expect(bankDateLagDays('2026-11-17T23:30:00Z', '2026-11-14')).toBe(3)
    expect(bankDateLagDays('2026-11-17T23:30:00Z', '2026-11-14', 'Europe/Vilnius')).toBe(4)
    expect(isFresh('fresh', '2026-11-17T23:30:00Z', '2026-11-14', 'UTC')).toBe(true)
    expect(isFresh('fresh', '2026-11-17T23:30:00Z', '2026-11-14', 'Europe/Vilnius')).toBe(false)
    // West of UTC the local date is earlier: 01:00 UTC on 18 Nov is still 17 Nov in New York.
    expect(bankDateLagDays('2026-11-18T01:00:00Z', '2026-11-14', 'America/New_York')).toBe(3)
    // An unknown zone falls back to UTC rather than throwing.
    expect(bankDateLagDays('2026-11-17T23:30:00Z', '2026-11-14', 'Not/AZone')).toBe(3)
    const line = render(<FreshnessLine state="fresh" fetchedAt="2026-11-17T23:30:00Z" bankDate="2026-11-14" now={Date.parse('2026-11-18T00:00:00Z')} timeZone="Europe/Vilnius" />)
    expect(line.container).not.toHaveTextContent('Fresh')
    expect(line.container).toHaveTextContent('4 days old')
  })
  it('says Fresh only when the fetch is fresh and the bank date is within 3 days', () => {
    // fetched(18) is 2026-11-17 15:00 UTC: three days after 2026-11-14 is still fresh, four is not.
    expect(isFresh('fresh', fetched(18), '2026-11-14')).toBe(true)
    expect(isFresh('fresh', fetched(18), '2026-11-13')).toBe(false)
    expect(isFresh('stale', fetched(18), '2026-11-17')).toBe(false)
  })
  it.each([
    ['not a time', '2026-11-17'],
    ['', '2026-11-17'],
    [undefined, '2026-11-17'],
    ['2026-11-18T09:00:00Z', 'yesterday'],
    ['2026-11-18T09:00:00Z', '2026-02-30'],
    ['2026-11-18T09:00:00Z', '2026-11-17T00:00:00Z'],
    ['2026-11-18T09:00:00Z', ''],
  ])('fails closed on invalid input (fetchedAt %j, bankDate %j): no crash, never fresh', (fetchedAt, bankDate) => {
    expect(() => bankDateLagDays(fetchedAt, bankDate)).not.toThrow()
    expect(bankDateLagDays(fetchedAt, bankDate)).toBeUndefined()
    expect(isFresh('fresh', fetchedAt, bankDate)).toBe(false)
    const { container } = render(<FreshnessLine state="fresh" fetchedAt={fetchedAt} bankDate={bankDate} now={now} />)
    expect(container).not.toHaveTextContent('Fresh')
    expect(container).toHaveTextContent(/fetch time unknown|bank date unknown/)
    const chip = render(<FreshnessChip state="fresh" fetchedAt={fetchedAt} bankDate={bankDate} now={now} />)
    expect(chip.container).not.toHaveTextContent('Fresh')
    expect(chip.container).not.toHaveTextContent('Old bank date')
  })
  it('names why a fresh fetch is not Fresh', () => {
    expect(readFreshness(undefined, '2026-11-17')).toBe('no-fetch-time')
    expect(readFreshness('2026-11-18T09:00:00Z', 'nope')).toBe('bad-bank-date')
    expect(readFreshness('2026-11-18T09:00:00Z', '2026-10-19')).toBe('old-bank-date')
    expect(readFreshness('2026-11-18T09:00:00Z', undefined)).toBe('fresh')
    render(<FreshnessChip state="fresh" bankDate="2026-11-17" now={now} />)
    expect(screen.getByText('Fetch time unknown')).toBeInTheDocument()
  })
  it('a stale chip with an invalid fetch time does not crash and leaves the time out', () => {
    const { container } = render(<FreshnessChip state="stale" fetchedAt="nope" now={now} />)
    expect(container).toHaveTextContent(/^Stale$/)
  })
  it('a fresh fetch of a 30-day-old bank date shows its age and no "Fresh"', () => {
    const { container } = render(<FreshnessLine state="fresh" fetchedAt={fetched(0.2)} bankDate="2026-10-19" now={now} />)
    expect(container).toHaveTextContent('bank date 2026-10-19')
    expect(container).toHaveTextContent('30 days old')
    expect(container).not.toHaveTextContent('Fresh')
    render(<FreshnessChip state="fresh" fetchedAt={fetched(0.2)} bankDate="2026-10-19" now={now} />)
    expect(screen.queryByText('Fresh')).not.toBeInTheDocument()
  })
  it('an old bank date beside unknown connections says its age, not the unknown reason', () => {
    const line = render(<FreshnessLine state="bank_unreadable" fetchedAt={fetched(0.2)} bankDate="2026-10-19" now={now} />)
    expect(line.container).toHaveTextContent('30 days old')
    expect(line.container).not.toHaveTextContent('Bank state not read')
    line.unmount()
    const chip = render(<FreshnessChip state="bank_loading" fetchedAt={fetched(0.2)} bankDate="2026-10-19" now={now} />)
    expect(chip.container).toHaveTextContent('Old bank date')
    expect(chip.container).not.toHaveTextContent('Bank state loading')
  })
  it('a stale or failed fetch of an old bank date says the age as well as its state', () => {
    const stale = render(<FreshnessLine state="stale" fetchedAt={fetched(0.2)} bankDate="2026-10-19" now={now} />)
    expect(stale.container.textContent).toMatch(/bank date 2026-10-19\s·\s30 days old\s·\sStale$/)
    const failed = render(<FreshnessLine state="failed" fetchedAt={fetched(0.2)} bankDate="2026-10-19" now={now} />)
    expect(failed.container.textContent).toMatch(/bank date 2026-10-19\s·\s30 days old\s·\sRefresh failed$/)
  })
  it('words both clocks separately when fresh', () => {
    const { container } = render(<FreshnessLine state="fresh" fetchedAt={fetched(18)} bankDate="2026-11-17" now={now} />)
    expect(container).toHaveTextContent(/fetched 18 h ago.*bank date 2026-11-17.*Fresh/)
  })
  it('can lead with the state icon and put the bank date on its own line (a narrow tile)', () => {
    const { container } = render(<FreshnessLine state="fresh" fetchedAt={fetched(18)} bankDate="2026-11-17" now={now} leadingState stackBankDate />)
    // "Fresh" is read out first but not shown; no separator follows the icon or precedes the stacked date.
    expect(container.textContent).toMatch(/^Fresh, fetched 18 h ago.*bank date 2026-11-17$/)
    expect(container.querySelector('.sr-only')).toHaveTextContent('Fresh')
    expect(container.querySelector('span.block')).toHaveTextContent(/^bank date 2026-11-17$/)
    expect(container.textContent).not.toMatch(/·/)
    const stale = render(<FreshnessLine state="stale" fetchedAt={fetched(72)} bankDate="2026-11-14" now={now} leadingState />)
    expect(stale.container.textContent).toMatch(/^Stale\s·\sfetched 3 days ago.*\s·\sbank date 2026-11-14$/)
  })
  it.each([
    ['stale', 'Stale'],
    ['failed', 'Refresh failed'],
    ['reconnect', 'Reconnect needed'],
    ['disconnected', 'Disconnected'],
    ['never', 'Not fetched yet'],
  ] as const)('a %s fetch says %s, never Fresh', (state, words) => {
    const { container } = render(<FreshnessChip state={state} fetchedAt={fetched(72)} now={now} />)
    expect(container).toHaveTextContent(words)
    expect(container).not.toHaveTextContent('Fresh')
  })
})

describe('chips', () => {
  it('a correction says it was set by you and keeps the bank value in the tooltip', () => {
    const { container } = render(<CorrectionChip bankValue="Software">Health</CorrectionChip>)
    expect(container).toHaveTextContent('Health (set by you)')
    expect(container.firstElementChild).toHaveAttribute('title', 'Set by you; the bank reported Software')
    expect(container.firstElementChild!.className).toMatch(/border-dashed/)
  })
  it('a suggestion is a question, dashed', () => {
    const { container } = render(<SuggestionChip>Server hosting</SuggestionChip>)
    expect(container).toHaveTextContent('Review: Server hosting?')
    expect(container.firstElementChild!.className).toMatch(/border-dashed/)
  })
  it('a status pill carries the status words, not colour alone', () => {
    render(<StatusPill timing={null} status="overdue" />)
    expect(screen.getByText('Overdue')).toBeInTheDocument()
  })
  it('the caveat is the exact sentence', () => {
    render(<Caveat />)
    expect(screen.getByText(CAVEAT)).toBeInTheDocument()
    expect(CAVEAT).toBe('Recorded commitments only. Not a forecast, and not money that is safe to spend.')
  })
})

describe('Toast failure', () => {
  beforeAll(() => {
    const p = Element.prototype as unknown as Record<string, unknown>
    p.hasPointerCapture ??= () => false
    p.setPointerCapture ??= () => {}
    p.releasePointerCapture ??= () => {}
  })
  function Fail({ retry }: { retry: () => void }) {
    const toast = useToast()
    return <button onClick={() => toast({ title: 'Could not save', tone: 'error', retry })}>Fail</button>
  }
  function Many() {
    const toast = useToast()
    const [n, setN] = useState(0)
    return (
      <>
        <button onClick={() => toast({ title: 'Could not save Rent', tone: 'error', retry: () => undefined })}>Fail</button>
        <button
          onClick={() => {
            setN(n + 1)
            toast({ title: 'Done ' + (n + 1) })
          }}
        >
          Done
        </button>
      </>
    )
  }
  it('the three-toast cap never evicts a failed save with Retry', async () => {
    render(
      <ToastProvider>
        <Many />
      </ToastProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Fail' }))
    for (let i = 0; i < 4; i++) await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.getByText('Could not save Rent')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByText('Done 1')).not.toBeInTheDocument()
    expect(screen.queryByText('Done 2')).not.toBeInTheDocument()
    expect(screen.getByText('Done 3')).toBeInTheDocument()
    expect(screen.getByText('Done 4')).toBeInTheDocument()
  })
  it('capToasts keeps every open Retry toast and drops the oldest others', () => {
    type I = ToastInput & { id: number; open: boolean }
    const mk = (id: number, retry = false): I => ({ id, open: true, title: String(id), ...(retry ? { retry: () => undefined } : {}) })
    const ids = (xs: I[]) => xs.map((x) => x.id)
    expect(ids(capToasts([mk(1), mk(2), mk(3)], mk(4)))).toEqual([2, 3, 4])
    expect(ids(capToasts([mk(1, true), mk(2), mk(3)], mk(4)))).toEqual([1, 3, 4])
    expect(ids(capToasts([mk(1, true), mk(2, true), mk(3, true)], mk(4)))).toEqual([1, 2, 3, 4])
    expect(ids(capToasts([mk(1), mk(2, true), mk(3, true)], mk(4, true)))).toEqual([2, 3, 4])
    expect(ids(capToasts([{ ...mk(1), open: false }, mk(2)], mk(3)))).toEqual([2, 3])
  })
  it('a rejected Retry keeps the failed save and says the retry failed', async () => {
    const retry = vi.fn().mockRejectedValue(new ApiError(400, {}))
    render(
      <ToastProvider>
        <Fail retry={retry} />
      </ToastProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Fail' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Retry failed.')).toBeInTheDocument()
    expect(screen.getByText('Could not save')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
  })
  it.each([
    ['retry', 'Retry', 'Retry not confirmed.', /Still not saved/],
    ['undo', 'Undo', 'Undo not confirmed.', /still stands/],
  ] as const)('a %s with no answer is not said to have changed nothing', async (kind, button, title, untrue) => {
    const lost = () => Promise.reject(new NetworkError())
    function U() {
      const toast = useToast()
      return <button onClick={() => toast(kind === 'retry' ? { title: 'Could not save', tone: 'error', retry: lost } : { title: 'Marked Rent as paid', undo: lost })}>Do it</button>
    }
    render(
      <ToastProvider>
        <U />
      </ToastProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Do it' }))
    const press = await screen.findByRole('button', { name: button })
    await waitClickable(press)
    await userEvent.click(press)
    expect(await screen.findByText(title)).toBeInTheDocument()
    expect(screen.queryByText(untrue)).not.toBeInTheDocument()
  })
  it('after an Undo with no answer, a refusal of the next press does not say the change still stands', async () => {
    let n = 0
    function U() {
      const toast = useToast()
      return <button onClick={() => toast({ title: 'Marked Rent as paid', undo: () => Promise.reject(++n === 1 ? new NetworkError() : new ApiError(429, { code: 'rate_limited' })) })}>Do it</button>
    }
    render(
      <ToastProvider>
        <U />
      </ToastProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Do it' }))
    const press = await screen.findByRole('button', { name: 'Undo' })
    await waitClickable(press)
    await userEvent.click(press)
    await screen.findByText('Undo not confirmed.')
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(n).toBe(2))
    expect(screen.getByText('Undo not confirmed.')).toBeInTheDocument()
    expect(screen.queryByText(/still stands/)).not.toBeInTheDocument()
  })
  it('a rejected Undo is reported, not swallowed', async () => {
    function U() {
      const toast = useToast()
      return <button onClick={() => toast({ title: 'Marked Rent as paid', undo: () => Promise.reject(new ApiError(403, {})) })}>Do it</button>
    }
    render(
      <ToastProvider>
        <U />
      </ToastProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Do it' }))
    const undoButton = await screen.findByRole('button', { name: 'Undo' })
    await waitClickable(undoButton)
    await userEvent.click(undoButton)
    expect(await screen.findByText('Could not undo.')).toBeInTheDocument()
    expect(screen.getByText('Marked Rent as paid')).toBeInTheDocument()
  })
  it('closes when something else ends its Undo, but not while its own Undo runs or for another subject', async () => {
    let finish!: () => void
    const undo = vi.fn(() => new Promise<void>((r) => (finish = r)))
    function Two() {
      const toast = useToast()
      return (
        <>
          <button onClick={() => toast({ title: 'Rejected: Rent', undo, undoEnds: ['decision', 'occurrence:1'] })}>one</button>
          <button onClick={() => toast({ title: 'Amount corrected', undo: () => undefined })}>two</button>
        </>
      )
    }
    render(
      <ToastProvider>
        <Two />
      </ToastProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'one' }))
    act(() => void endsUndo('occurrence:2')(null))
    expect(screen.getByText('Rejected: Rent')).toBeInTheDocument()
    const button = screen.getByRole('button', { name: 'Undo' })
    await waitClickable(button)
    await userEvent.click(button)
    // The server's answer to its own Undo is such an end too: the toast stays to say how it went.
    act(() => void endsUndo('decision')(null))
    expect(screen.getByText('Rejected: Rent')).toBeInTheDocument()
    await act(async () => finish())
    await userEvent.click(screen.getByRole('button', { name: 'one' }))
    await userEvent.click(screen.getByRole('button', { name: 'two' }))
    act(() => void endsUndo('decision')(null))
    expect(screen.queryByText('Rejected: Rent')).not.toBeInTheDocument()
    expect(screen.getByText('Amount corrected')).toBeInTheDocument()
  })
  it('the toast action and close targets are 44 px below lg', async () => {
    render(
      <ToastProvider>
        <Fail retry={() => undefined} />
      </ToastProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Fail' }))
    expect((await screen.findByRole('button', { name: 'Retry' })).className).toMatch(/(^| )min-h-\[44px\] .*lg:min-h-\[32px\]/)
    expect(screen.getByRole('button', { name: 'Dismiss notification' }).className).toMatch(/(^| )size-\[44px\] .*lg:size-\[32px\]/)
  })
  it('a failed save offers Retry and stays until it is dismissed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const retry = vi.fn()
    render(
      <ToastProvider>
        <Fail retry={retry} />
      </ToastProvider>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Fail' }))
    expect(await screen.findByText('Could not save')).toBeInTheDocument()
    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    expect(screen.getByText('Could not save')).toBeInTheDocument()
    vi.useRealTimers()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledOnce()
  })
})

describe('timeLeft', () => {
  const now = Date.parse('2026-11-30T12:00:00Z')
  const inMs = (ms: number) => new Date(now + ms).toISOString()
  it.each([
    [-5_000, 'passed just now'],
    [-3_600_000, 'passed 1 h ago'],
    [-2 * 86_400_000, 'passed 2 days ago'],
    [30_000, 'in under 1 min'],
    [60_000, 'in 1 min'],
    [9.5 * 60_000, 'in 9 min'],
    [3 * 3_600_000, 'in 3 h'],
    [86_400_000, 'in 1 day'],
    [3 * 86_400_000, 'in 3 days'],
  ])('%i ms ahead reads %s', (ms, text) => {
    expect(timeLeft(inMs(ms), now)).toBe(text)
  })
  it('spells units out for speech and flags an invalid instant', () => {
    expect(timeLeftSpoken(inMs(30_000), now)).toBe('in under 1 minute')
    expect(timeLeftSpoken(inMs(-5_000), now)).toBe('passed just now')
    expect(timeLeftSpoken(inMs(-3_600_000), now)).toBe('passed 1 hour ago')
    expect(timeLeftSpoken(inMs(-2 * 86_400_000), now)).toBe('passed 2 days ago')
    expect(timeLeftSpoken(inMs(-30 * 86_400_000), now)).toBe('passed on 2026-10-31')
    expect(timeLeftSpoken(inMs(60_000), now)).toBe('in 1 minute')
    expect(timeLeftSpoken(inMs(9 * 60_000), now)).toBe('in 9 minutes')
    expect(timeLeftSpoken(inMs(3 * 3_600_000), now)).toBe('in 3 hours')
    expect(timeLeft('nope', now)).toBe('—')
  })
  it('renders a time element with the UTC instant as tooltip and speech', () => {
    const { container } = render(<TimeLeft value="2026-11-30T12:09:30Z" now={now} />)
    const t = container.querySelector('time')!
    expect(t).toHaveAttribute('title', '2026-11-30 12:09 UTC')
    expect(t).toHaveTextContent('in 9 min')
    expect(screen.getByText('in 9 minutes, 2026-11-30 12:09 UTC')).toHaveClass('sr-only')
  })
})
