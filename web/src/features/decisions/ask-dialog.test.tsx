import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { ALL_GRANTS, installApi, ok, fail, renderApp, signedIn, type Handler, type Req } from '@/test/fake-api'
import { spanStart } from './ask-dialog'
import { def, suggestion } from './fixtures'
import type { RunPreview, RunTask, RunTaskPreview, SuggestionRun } from './types'

let calls: Req[]
let extra: Record<string, Handler>
let grants: string[]
let pending: ReturnType<typeof suggestion>[]
let run: SuggestionRun | null

const task = (over: Partial<RunTaskPreview> = {}): RunTaskPreview => ({
  task: 'categorisation', state: 'ready', eligible: 120, will_ask: 120, skipped: {}, requests_used: 0, requests_limit: 500, requests_left: 500, auto_apply: false,
  routes: [{ provider: 'openai', model: 'm1', label: 'openai/m1', fields: ['description', 'amount', 'currency', 'booking_date', 'candidate_names'] }],
  ...over,
})
const off = task({ task: 'label_suggestion', state: 'task_off', eligible: 0, will_ask: 0, routes: [] })
const preview = (tasks: RunTaskPreview[], transactions: number): RunPreview => ({ from: null, tasks, transactions })
const runTask = (over: Partial<RunTask> = {}): RunTask => ({ task: 'categorisation', planned: 120, confirmed: null, total: 120, done: 0, asked: 0, suggested: 0, applied: 0, failed: 0, skipped: {}, stopped: null, refusal: null, ...over })
const running = (t: Partial<RunTask> = {}, state: SuggestionRun['state'] = 'running'): SuggestionRun => ({ id: 'run-1', state, from: null, started_at: '2026-11-30T09:00:00Z', finished_at: state === 'finished' ? '2026-11-30T09:01:00Z' : null, tasks: [runTask(t)] })

/** The count depends on how far back: the last 30 days hold fewer. */
let counts: (from: string | null) => RunPreview

const routes = (): Record<string, Handler> => ({
  ...signedIn(undefined, grants),
  'GET /api/v1/suggestions': (r) => ok({ items: r.query.getAll('state').includes('pending') ? pending : [], next_cursor: null }),
  'GET /api/v1/categories': ok({ items: [def('cat-groc', 'Groceries', 'category')], next_cursor: null }),
  'GET /api/v1/labels': ok({ items: [], next_cursor: null }),
  'GET /api/v1/commitments/c-a': ok({ id: 'c-a', name: 'Rent' }),
  'GET /api/v1/suggestion-runs/latest': () => ok({ ran: !!run, run }),
  'GET /api/v1/suggestion-runs/preview': (r) => ok(counts(r.query.get('from'))),
  ...extra,
})
const start = () => {
  calls = installApi(routes())
  return renderApp('/suggestions', makeQueryClient())
}
const posts = () => calls.filter((c) => c.method === 'POST')
const open = async (user: ReturnType<typeof userEvent.setup>) => {
  const button = await screen.findByRole('button', { name: 'Ask for suggestions' })
  await waitFor(() => expect(button).toBeEnabled())
  await user.click(button)
  return screen.findByRole('dialog', { name: 'Ask for suggestions' })
}

beforeEach(() => {
  grants = [...ALL_GRANTS, 'decisions:read', 'decisions:write']
  pending = []
  run = null
  extra = {}
  counts = (from) => (from === '2026-11-01' ? preview([task({ eligible: 7, will_ask: 7 }), off], 7) : preview([task(), off], 120))
  sessionStorage.clear()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setCsrfToken(null)
})

describe('how far back', () => {
  it('starts 30 days, 3 and 12 months before today, to the last day of a shorter month', () => {
    expect(spanStart('month', '2026-11-30')).toBe('2026-11-01')
    expect(spanStart('quarter', '2026-05-31')).toBe('2026-02-28')
    expect(spanStart('year', '2028-02-29')).toBe('2027-02-28')
    expect(spanStart('quarter', '2027-01-15')).toBe('2026-10-15')
  })
})

describe('Ask for suggestions', () => {
  it('counts the choice before anything is sent, says who gets what, and starts with that choice', async () => {
    const user = userEvent.setup()
    extra['POST /api/v1/suggestion-runs'] = () => {
      run = running()
      return ok(run)
    }
    start()
    const dialog = await open(user)
    // The default is the last 3 months; the confirm button carries the number.
    await within(dialog).findByRole('button', { name: 'Ask about 120 transactions' })
    expect(within(dialog).getByRole('radio', { name: 'Last 3 months' })).toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: 'Categories' })).toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: 'Labels' })).toBeDisabled()
    expect(within(dialog).getByRole('link', { name: 'Task settings' })).toHaveAttribute('href', '/settings/model-providers#tasks')
    expect(within(dialog).getByTestId('ask-sends')).toHaveTextContent('the description, the amount, the currency, the booking date and the names of your categories go to openai/m1.')
    expect(dialog).toHaveTextContent('The provider may charge for each request.')
    await user.click(within(dialog).getByRole('radio', { name: 'Last 30 days' }))
    const confirm = await within(dialog).findByRole('button', { name: 'Ask about 7 transactions' })
    expect(posts()).toHaveLength(0)
    await user.click(confirm)
    expect(await screen.findByRole('heading', { name: 'Asking for suggestions' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(posts()).toHaveLength(1)
    // The number the button showed goes with the start: the run never asks about more.
    expect(posts()[0]!.body).toEqual({ tasks: ['categorisation'], confirmed: { categorisation: 7 }, from: '2026-11-01' })
  })

  it('says that only the newest are asked when there are more than requests left, and that auto-apply is on', async () => {
    const user = userEvent.setup()
    counts = () => preview([task({ eligible: 120, will_ask: 20, requests_left: 20, auto_apply: true }), off], 20)
    start()
    const dialog = await open(user)
    await within(dialog).findByRole('button', { name: 'Ask about 20 transactions' })
    expect(within(dialog).getByTestId('ask-count')).toHaveTextContent('there are 120 to ask about and 20 requests left, so the newest 20 are asked and the rest are not.')
    expect(dialog).toHaveTextContent('applied without your review')
  })

  it('cannot be confirmed when nothing can run, and says why with a link', async () => {
    const user = userEvent.setup()
    counts = () => preview([task({ state: 'no_consent', will_ask: 0 }), off], 0)
    start()
    const dialog = await open(user)
    expect(await within(dialog).findByRole('button', { name: 'Ask' })).toBeDisabled()
    expect(dialog).toHaveTextContent('No consent covers what would be sent to the provider.')
    expect(dialog).toHaveTextContent('Nothing can be asked')
    expect(within(dialog).getByRole('link', { name: 'Consents' })).toHaveAttribute('href', '/settings/model-providers#consents')
  })

  it('says a refused second start and starts nothing', async () => {
    const user = userEvent.setup()
    extra['POST /api/v1/suggestion-runs'] = () => fail(409, 'suggestion_run_active', 'a run for suggestions is already going')
    start()
    const dialog = await open(user)
    await user.click(await within(dialog).findByRole('button', { name: 'Ask about 120 transactions' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('already asking')
  })

  it('shows progress after a reload, stops, and says the result in words', async () => {
    const user = userEvent.setup()
    run = running({ done: 12, asked: 12, suggested: 8 })
    extra['POST /api/v1/suggestion-runs/run-1/stop'] = () => {
      run = running({ done: 13, asked: 13, suggested: 9, failed: 1, stopped: 'stopped', skipped: { declined: 2 } }, 'finished')
      return ok(run)
    }
    start()
    const panel = await screen.findByTestId('run-panel')
    expect(panel).toHaveTextContent('12 of 120 questions dealt with.')
    expect(screen.getByRole('button', { name: 'Asking…' })).toHaveAttribute('aria-disabled', 'true')
    await user.click(within(panel).getByRole('button', { name: 'Stop' }))
    expect(await screen.findByRole('heading', { name: 'Asking ended early' })).toBeInTheDocument()
    expect(screen.getByTestId('run-panel')).toHaveTextContent('Categories: asked about 13 transactions (9 suggestions to review, 3 with no fitting answer, 1 failed). Left out: 2 turned down before. Stopped on request.')
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByTestId('run-panel')).not.toBeInTheDocument()
  })

  it('brings new suggestions into the list while the run goes', async () => {
    run = running()
    start()
    await screen.findByTestId('run-panel')
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
    pending = [suggestion('a')]
    run = running({ done: 1, asked: 1, suggested: 1 })
    expect(await screen.findByRole('article', {}, { timeout: 3000 })).toBeInTheDocument()
  })

  it('says after a restart that the run it watched is gone', async () => {
    run = running()
    start()
    await screen.findByTestId('run-panel')
    run = null
    expect(await screen.findByText(/Ledger restarted, so how it ended is not known/, {}, { timeout: 3000 })).toBeInTheDocument()
  })

  it.each([
    ['a restart after it was seen finished', null],
    ['another run that finished unseen', { ...running({ done: 120, asked: 120, stopped: 'completed' }, 'finished'), id: 'run-2' }],
  ])('claims no unfinished run after %s', async (_, after) => {
    run = running()
    calls = installApi(routes())
    const client = makeQueryClient()
    renderApp('/suggestions', client)
    await screen.findByTestId('run-panel')
    if (after === null) {
      run = running({ done: 120, asked: 120, stopped: 'completed' }, 'finished')
      expect(await screen.findByRole('heading', { name: 'Finished asking' }, { timeout: 3000 })).toBeInTheDocument()
    }
    run = after
    const reads = () => calls.filter((c) => c.path === '/api/v1/suggestion-runs/latest').length
    const before = reads()
    await client.invalidateQueries({ queryKey: ['suggestion-run', 'latest'] })
    await waitFor(() => expect(reads()).toBeGreaterThan(before))
    await waitFor(() => (after ? expect(screen.getByRole('heading', { name: 'Finished asking' })).toBeInTheDocument() : expect(screen.queryByTestId('run-panel')).not.toBeInTheDocument()))
    expect(screen.queryByText(/Ledger restarted/)).not.toBeInTheDocument()
  })

  it('says when fewer were left than the number confirmed', async () => {
    run = running({ planned: 4, total: 4, confirmed: 9, done: 4, asked: 4, stopped: 'completed' }, 'finished')
    start()
    expect(await screen.findByTestId('run-panel')).toHaveTextContent('You confirmed 9, and fewer were left to ask about.')
  })

  it('says why the provider refused, with a link to fix it', async () => {
    run = running(
      {
        done: 3, asked: 3, failed: 3, stopped: 'provider_failing',
        refusal: { reason: 'model_not_found', http_status: 404, provider: 'anthropic', model: 'haiku-5-5', message: 'Anthropic refused a question (HTTP 404): check the model name "haiku-5-5".' },
      },
      'finished',
    )
    start()
    const panel = await screen.findByTestId('run-panel')
    expect(panel).toHaveTextContent('the provider failed several questions in a row. Anthropic refused a question (HTTP 404): check the model name "haiku-5-5". Task settings')
    expect(within(panel).getAllByRole('link')).toHaveLength(1)
    expect(within(panel).getByRole('link', { name: 'Task settings' })).toHaveAttribute('href', '/settings/model-providers#tasks')
  })

  it('says why the list is empty, with a link to fix each reason', async () => {
    counts = () => preview([task({ state: 'no_candidates', eligible: 0, will_ask: 0 }), off], 0)
    start()
    const empty = await screen.findByRole('region', { name: 'Nothing to review' })
    await waitFor(() => expect(empty).toHaveTextContent('Categories: There are no categories to choose from.'))
    expect(empty).toHaveTextContent('Labels: Switched off.')
    expect(within(empty).getByRole('link', { name: 'Categories & labels' })).toHaveAttribute('href', '/organisation')
    expect(empty).not.toHaveTextContent('Nothing waits for review.')
  })

  it('says only what is known of an empty list, and offers what can be asked', async () => {
    const user = userEvent.setup()
    start()
    const empty = await screen.findByRole('region', { name: 'Nothing to review' })
    await waitFor(() => expect(empty).toHaveTextContent('Nothing waits for review.'))
    expect(empty).toHaveTextContent('Categories: 120 stored transactions can still be asked about.')
    // Whether the last refresh brought anything is not known here.
    expect(empty).not.toHaveTextContent('Nothing new')
    expect(empty).not.toHaveTextContent('older')
    await user.click(within(empty).getByRole('button', { name: 'Choose which to ask about' }))
    expect(await screen.findByRole('dialog', { name: 'Ask for suggestions' })).toBeInTheDocument()
  })

  it('offers no start without decisions:write', async () => {
    grants = [...ALL_GRANTS, 'decisions:read']
    start()
    await screen.findByRole('region', { name: 'Nothing to review' })
    expect(screen.queryByRole('button', { name: 'Ask for suggestions' })).not.toBeInTheDocument()
  })
})
