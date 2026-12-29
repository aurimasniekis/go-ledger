import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { ALL_GRANTS, installApi, ok, renderApp, signedIn } from '@/test/fake-api'
import { def } from '@/features/organisation/fixtures'
import { LimitHint } from '@/features/sorting/rule-editor'
import type { TriedTransaction } from '@/features/sorting/types'
import { SENT } from './words'

// What the assistant's page says (ADR-0122, ADR-0123): who had sorted a payment before the person did, what is counted,
// and an answer by its name.

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

const page = (items: unknown[]) => ok({ items, next_cursor: null })
const GIFTS = def('category', 'C01', 'Gifts')
const FOOD = def('category', 'C02', 'Food')
const payment = (id: string) => ({ id, date: '2026-12-01', text: 'SHOP ' + id, amount: { amount: '-5.00', currency: 'EUR' }, title: 'Payment ' + id, branch: null, kind: null, merchant_id: null, merchant_name: null, category_id: FOOD.id, category_origin: 'user', label_ids: [] })
const changed = (id: string, said_by: string | null) => ({ ...payment(id), by: 'person', rule_id: null, run_id: null, said_category_id: GIFTS.id, said_by, new_merchant: false, new_label_ids: [] })

it('says whether a rule or the assistant had sorted it, what counts, and an answer by its name', async () => {
  let open = [{ transaction: payment('q'), question: 'Paid back?', options: [{ type: 'kind', id: 'refund', name: 'refund' }, { type: 'text', id: null, name: 'Neither' }], asked_at: '2026-12-01T09:00:00Z' }]
  installApi({
    ...signedIn(undefined, [...ALL_GRANTS, 'sorting:read', 'sorting:write']),
    'GET /api/v1/categories': page([GIFTS, FOOD]),
    'GET /api/v1/labels': page([]),
    'GET /api/v1/assistant': ok({ enabled: true, reason: 'ready', until: null, model: 'm', credential: 'api_key', key_set: true, token_set: false, after_refresh: true, program: { version: null, state: 'ready' }, waiting: { new: 0, old: 0, tried: 0 }, usage: { today: 40, daily_limit: 400, month: 275, monthly_cost: '1.50', monthly_cost_limit: '10' }, run: null }),
    'GET /api/v1/assistant/questions': () => page(open),
    'GET /api/v1/sorting-results': ok({ month: '2026-12', counts: { transactions: 52, rules: 0, assistant: 0, person: 3, asked: 1 }, items: [changed('a', 'rule'), changed('b', 'assistant'), changed('c', null)], next_cursor: null }),
    'GET /api/v1/sorting-rules': page([]),
    'GET /api/v1/sorting-rules/proposals': page([]),
    'GET /api/v1/sorting-runs': page([]),
    'POST /api/v1/transactions/q/question/answer': () => {
      open = []
      return ok({ option: { type: 'kind', id: 'refund', name: 'refund' }, remembered: null })
    },
  })
  renderApp('/assistant', makeQueryClient())
  expect(await screen.findByText(/Your rule said Gifts\./)).toBeInTheDocument()
  expect(screen.getByText(/The assistant said Gifts\./)).toBeInTheDocument()
  expect(screen.getByText(/Before it was Gifts\./)).toBeInTheDocument()
  expect(await screen.findByText(/40 of 400 transactions sent today, 275 this month; repeats count.*sessions without a report count as their maximum/)).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
  expect(await screen.findByText('Answered: Refund')).toBeInTheDocument()
})

it('says that a limit fits the person’s choices only when there are some', () => {
  const tried = (category_origin: string): TriedTransaction => ({ transaction: { ...payment('p'), category_origin }, verdict: 'fits', rule: 0, category_id: FOOD.id, differs: false })
  const hint = (items: TriedTransaction[]) => <LimitHint items={items} limit="15.00" currency="EUR" suggestion={null} onUse={() => {}} />
  const { rerender } = render(hint([tried('rule'), tried('model')]))
  expect(screen.queryByRole('status')).toBeNull()
  rerender(hint([tried('rule'), tried('user')]))
  expect(screen.getByRole('status')).toHaveTextContent('This limit fits what you chose at every payment.')
})

it('names what Claude Code adds by itself', () => {
  expect(SENT.system_info).toBe('The operating system and its version, the shell and today’s date')
  expect(SENT.directory_name).toBe('The full path of the folder it runs in on your server')
})
