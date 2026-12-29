import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { ALL_GRANTS, fail, installApi, ok, renderApp, signedIn, type Handler, type Req } from '@/test/fake-api'
import { ACC1, account, mine, shown, tx } from '@/features/bank-data/fixtures'
import type { BankTransaction } from '@/features/bank-data/types'
import { def } from '@/features/organisation/fixtures'

// The assistant in the list of transactions (ADR-0122): its question is answered in the row, what waits says why, and a
// category a person chooses in the row or the panel can become a rule (ADR-0123).

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
  Element.prototype.scrollIntoView ??= () => {}
})
afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const SNACKS = def('category', 'C01', 'Snacks', { color: 'amber' })
const shop = { id: '01JD3Y4C8V9M2Q7W5R6T0XZM01', name: 'Kiosk 9', logo_url: null, origin: 'model' as const, source: '', inherited: false }
const asked = () => tx('t1', { presentation: shown({ merchant: shop, reading: 'asked', question: { text: 'Drinks, or a ticket?', options: [{ category_id: SNACKS.id, name: 'Snacks' }, { kind: 'refund' }, { text: 'Neither' }] } }) })
const page = (items: unknown[]) => ok({ items, next_cursor: null })
const assistant = (over = {}) => ({ enabled: true, reason: 'ready', until: null, model: 'm', credential: 'api_key', key_set: true, token_set: false, after_refresh: true, program: { version: null, state: 'ready' }, waiting: { new: 0, old: 0, tried: 0 }, usage: { today: 0, daily_limit: 1, month: 0, monthly_cost: '0', monthly_cost_limit: '1' }, run: null, ...over })

const GRANTS = [...ALL_GRANTS, 'sorting:read', 'sorting:write']

let calls: Req[]
let store: BankTransaction[]
function start(items: BankTransaction[], extra: Record<string, Handler> = {}, grants = GRANTS, path = '/transactions') {
  store = items
  calls = installApi({
    ...signedIn(undefined, grants),
    'GET /api/v1/bank-accounts': page([account(ACC1)]),
    'GET /api/v1/transactions': () => page(store),
    'GET /api/v1/transactions/t1': () => ok(store[0]),
    'GET /api/v1/categories': page([SNACKS]),
    'GET /api/v1/labels': page([]),
    'GET /api/v1/assistant': ok(assistant()),
    'GET /api/v1/sorting-results': () => ok({ month: '2026-11', counts: { transactions: 9, rules: 2, assistant: 5, person: 1, asked: store.filter((t) => t.presentation.question).length }, items: [], next_cursor: null }),
    ...extra,
  })
  return renderApp(path, makeQueryClient())
}
const row = async () => {
  await screen.findByRole('table', { name: /Bank transactions/ })
  return document.querySelector<HTMLElement>('tr[data-transaction-id="t1"]')!
}

it('answers the question in the row with one press, by its place in the list, and does not open the row', async () => {
  start([asked()], {
    'POST /api/v1/transactions/t1/question/answer': () => {
      store = [tx('t1', { presentation: shown({ merchant: shop, reading: 'read' }) })]
      return ok({ option: { type: 'text', id: null, name: 'Neither' }, remembered: null })
    },
  })
  const r = await row()
  expect(r).toHaveTextContent('Drinks, or a ticket?')
  expect(within(r).getByRole('group', { name: 'Answers' })).toHaveTextContent('SnacksRefundNeither')
  expect(await screen.findByTestId('sorted-notice')).toHaveTextContent('7 of 9 sorted without you this month. 1 needs your answer.')
  await userEvent.click(within(r).getByRole('button', { name: 'Neither' }))
  await screen.findByText('Answered: Neither')
  expect(calls.find((c) => c.path.endsWith('/question/answer'))!.body).toEqual({ option: 2 })
  await waitFor(() => expect(screen.queryByTestId('row-answers')).toBeNull())
  expect(screen.queryByTestId('transaction-panel')).toBeNull()
  await waitFor(() => expect(screen.queryByTestId('sorted-notice')).toBeNull())
})

it('says that an answer was not saved, and keeps the question', async () => {
  start([asked()], { 'POST /api/v1/transactions/t1/question/answer': fail(422, 'invalid', 'The category is archived.') })
  await userEvent.click(within(await row()).getByRole('button', { name: 'Snacks' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Not saved: The category is archived.')
  expect(screen.getByTestId('row-answers')).toBeInTheDocument()
})

it('shows the question without answers to a person who may not sort', async () => {
  start([asked()], {}, GRANTS.filter((g) => g !== 'sorting:write'))
  expect(await row()).toHaveTextContent('Drinks, or a ticket?')
  expect(screen.queryByTestId('row-answers')).toBeNull()
})

it('says why transactions wait, and is silent while the assistant is off', async () => {
  const waits = [tx('t1', { presentation: shown({ reading: 'waiting' }) })]
  const { unmount } = start(waits, { 'GET /api/v1/assistant': ok(assistant({ reason: 'limit_daily', waiting: { new: 3, old: 0 } })) })
  expect(await screen.findByTestId('sorted-notice')).toHaveTextContent('3 wait: Today’s limit of transactions is reached. It goes on tomorrow.')
  unmount()
  start(waits, { 'GET /api/v1/assistant': ok(assistant({ reason: 'off', waiting: { new: 3, old: 0 } })) })
  await row()
  await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/sorting-results')).toBe(true))
  expect(screen.queryByTestId('sorted-notice')).toBeNull()
})

it('offers a rule from a category the person chose, for a known merchant only', async () => {
  const own = { ...mine, id: SNACKS.id, name: 'Snacks', parent_name: null, color: 'amber', icon: null }
  const { unmount } = start([tx('t1', { presentation: shown({ merchant: shop, category: own }) })], {}, undefined, '/transactions/t1')
  await userEvent.click(await screen.findByRole('button', { name: 'Always do this…' }))
  expect(await screen.findByRole('dialog', { name: 'Always do this for Kiosk 9' })).toBeInTheDocument()
  unmount()
  start([tx('t1', { presentation: shown({ category: own }) })], {}, undefined, '/transactions/t1')
  await screen.findByTestId('how-sorted')
  expect(screen.queryByRole('button', { name: 'Always do this…' })).toBeNull()
})
