import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { TONES, toneOf } from '@/lib/tones'
import { CategoryChip, CategoryMark, LabelChip, letterOf, MerchantMark } from './marks'

const mark = (c: HTMLElement) => c.firstElementChild as HTMLElement

it('shows a letter while there is no icon, and a known colour for an unknown name', () => {
  const { container } = render(<CategoryMark category={{ name: '„Ąžuolas“', color: 'mauve', icon: 'mdi:tree' }} />)
  expect(mark(container)).toHaveTextContent('Ą')
  expect(mark(container)).toHaveClass('bg-tone-slate-bg')
  expect(letterOf('  7-Eleven')).toBe('7')
  expect(letterOf('…')).toBe('?')
})

it('has classes for every colour', () => {
  for (const t of TONES) expect(toneOf(t)).toEqual({ chip: `bg-tone-${t}-bg text-tone-${t}`, ink: `text-tone-${t}`, fill: `bg-tone-${t}-fill` })
})

it('takes a label off with its button', async () => {
  const onRemove = vi.fn()
  render(<LabelChip label={{ name: 'Weekly', color: 'blue', icon: null }} onRemove={onRemove} />)
  await userEvent.click(screen.getByRole('button', { name: 'Remove label Weekly' }))
  expect(onRemove).toHaveBeenCalledOnce()
})

it('names a category in its chip', () => {
  render(<CategoryChip category={{ name: 'Groceries', color: 'green' }} />)
  expect(screen.getByText('Groceries')).toBeVisible()
})

it('falls back to the category when a logo does not load', () => {
  const { container } = render(<MerchantMark merchant={{ name: 'Fresh Market', logo_url: '/api/v1/merchants/x/logo?v=1' }} category={{ name: 'Groceries', color: 'green' }} />)
  const img = container.querySelector('img')!
  expect(img).toHaveAttribute('src', '/api/v1/merchants/x/logo?v=1')
  fireEvent.error(img)
  expect(container.querySelector('img')).toBeNull()
  expect(mark(container)).toHaveTextContent('F')
  expect(mark(container)).toHaveClass('bg-tone-green-bg')
})
