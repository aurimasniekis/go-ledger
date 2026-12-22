import { render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Pairs, RecordHead, Records, type Column } from './records'

afterEach(() => vi.unstubAllGlobals())

interface Row {
  id: string
  name: string
  n: string
}
const rows: Row[] = [
  { id: 'a', name: 'First', n: '1.0712' },
  { id: 'b', name: 'Second', n: '0.2341' },
]
const columns: Column<Row>[] = [
  { head: 'Name', width: 'w-1/2', cell: (r) => r.name },
  { head: 'Rate', right: true, cell: (r) => r.n },
  { head: 'Actions', actions: true, cell: (r) => <button type="button">Edit {r.name}</button> },
]
const show = () =>
  render(
    <Records
      caption="Rates"
      columns={columns}
      rows={rows}
      keyOf={(r) => r.id}
      block={(r) => (
        <>
          <RecordHead actions={<button type="button">Edit {r.name}</button>}>{r.name}</RecordHead>
          <Pairs items={[['Rate', r.n]]} />
        </>
      )}
    />,
  )

describe('Records', () => {
  it('is a captioned table on a wide screen, each row named by its first cell and the actions column still named', () => {
    show()
    const table = screen.getByRole('table', { name: 'Rates' })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Name', 'Rate', 'Actions'])
    expect(within(table).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['First', 'Second'])
    expect(within(screen.getByRole('row', { name: /Second/ })).getByRole('button', { name: 'Edit Second' })).toBeInTheDocument()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('is one block per record on a phone, with the values as terms and no second copy of the actions', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    show()
    expect(screen.queryByRole('table')).toBeNull()
    const items = within(screen.getByRole('list', { name: 'Rates' })).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(within(items[0]!).getByRole('term')).toHaveTextContent('Rate')
    expect(within(items[0]!).getByRole('definition')).toHaveTextContent('1.0712')
    expect(screen.getAllByRole('button')).toHaveLength(2)
  })
})
