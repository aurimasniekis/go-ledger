import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, expect, it, vi } from 'vitest'
import { ChoiceList, type ChoiceGroup } from './choice-list'

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {}
})

const GROUPS: ChoiceGroup[] = [
  { name: 'Likely here', choices: [{ id: 'fuel', name: 'Fuel', note: '9 times here' }] },
  { name: 'Every day', choices: [{ id: 'cafe', name: 'Café' }, { id: 'food', name: 'Groceries' }] },
  { name: 'Getting around', choices: [{ id: 'fuel', name: 'Fuel' }, { id: 'train', name: 'Trains' }] },
]
const show = (over: Partial<Parameters<typeof ChoiceList>[0]> = {}) => {
  const onChoose = vi.fn()
  const onCreate = vi.fn()
  render(<ChoiceList label="Category" placeholder="" groups={GROUPS} chosen={[]} onChoose={onChoose} onCreate={onCreate} {...over} />)
  return { onChoose, onCreate, box: screen.getByRole('combobox'), names: () => screen.queryAllByRole('option').map((o) => o.textContent) }
}
const active = (box: HTMLElement) => document.getElementById(box.getAttribute('aria-activedescendant') ?? '')?.textContent

it('finds without accents, by the group too, and lists what two groups have once while searching', async () => {
  const user = userEvent.setup()
  const { box, names } = show()
  expect(names()).toHaveLength(5)
  await user.type(box, 'cafe')
  expect(names()).toEqual(['Café'])
  await user.clear(box)
  await user.type(box, 'fuel')
  expect(names()).toEqual(['Fuel9 times here'])
  await user.clear(box)
  await user.type(box, 'around tr')
  expect(names()[0]).toBe('Trains')
})

it('moves with the arrows, round the ends, and chooses with Enter; the focus stays in the field', async () => {
  const user = userEvent.setup()
  const { box, onChoose } = show()
  await user.click(box)
  expect(active(box)).toBe('Fuel9 times here')
  await user.keyboard('{ArrowUp}')
  expect(active(box)).toBe('Trains')
  await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
  expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ id: 'cafe' }))
  expect(box).toHaveFocus()
})

it('offers to create only what is not there, by the exact name', async () => {
  const user = userEvent.setup()
  const { box, names, onCreate } = show()
  await user.type(box, 'groceries')
  expect(names()).toEqual(['Groceries'])
  await user.clear(box)
  await user.type(box, '  Pet   food{Enter}')
  expect(onCreate).toHaveBeenCalledWith('Pet food')
})

it('starts at the chosen one, and says when nothing fits', async () => {
  const user = userEvent.setup()
  const { box } = show({ chosen: ['train'], onCreate: undefined })
  expect(active(box)).toBe('Trains')
  expect(screen.getByRole('option', { name: 'Trains' })).toHaveAttribute('aria-selected', 'true')
  await user.type(box, 'zzz')
  expect(screen.getByRole('status')).toHaveTextContent('Nothing found.')
})

it('keeps what was typed when Enter comes before the list has loaded', async () => {
  const user = userEvent.setup()
  const props = { label: 'Category', placeholder: '', chosen: [], multiple: true, onChoose: vi.fn(), onCreate: vi.fn() }
  const { rerender } = render(<ChoiceList {...props} groups={[]} state={<p>Loading…</p>} />)
  await user.type(screen.getByRole('combobox'), 'trai{Enter}')
  expect(screen.getByRole('combobox')).toHaveValue('trai')
  expect(props.onCreate).not.toHaveBeenCalled()
  rerender(<ChoiceList {...props} groups={GROUPS} />)
  await user.keyboard('{Enter}')
  expect(props.onChoose).toHaveBeenCalledWith(expect.objectContaining({ id: 'train' }))
})
