import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { installApi, ok, renderApp, signedIn } from '@/test/fake-api'
import type { Job, JobRun } from './api'
import { lastRan, nextRun, outcome, startedBy, whyNotRun } from './words'

const run = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  job: 'alerts',
  subject: null,
  trigger: 'schedule',
  state: 'succeeded',
  counts: { raised: 2 },
  error_code: null,
  started_by: { kind: 'system', user_id: null, via: 'system' },
  started_at: '2026-03-01T10:00:00Z',
  ended_at: '2026-03-01T10:00:01Z',
  ...over,
})
const job = (name: string, title: string, over: Record<string, unknown> = {}) => ({
  name,
  title,
  description: title + ' does its work.',
  when: 'On the schedule',
  running: false,
  startable: true,
  can_start: true,
  needs_count: false,
  needs_grants: [],
  on: null,
  last_run: null,
  last_looked_at: null,
  next_run_at: null,
  ...over,
})

describe('Background jobs', () => {
  it('shows what each job did, its log, and why one cannot be started', async () => {
    const user = userEvent.setup()
    let started = 0
    installApi({
      ...signedIn(),
      'GET /api/v1/jobs': ok({ items: [job('alerts', 'Alerts', { last_run: run('r1') }), job('logos', 'Logos', { can_start: false })] }),
      'GET /api/v1/jobs/alerts/runs': ok({ items: [run('r1'), run('r0', { state: 'failed', counts: {}, error_code: 'timeout' })] }),
      'GET /api/v1/jobs/logos/runs': ok({ items: [] }),
      'GET /api/v1/job-runs/r1/lines': ok({ items: [{ seq: 1, level: 'info', message: 'alerts checked', attrs: { raised: 2 }, at: '2026-03-01T10:00:01Z' }] }),
      'POST /api/v1/jobs/alerts/runs': () => {
        started++
        return ok({})
      },
    })
    renderApp('/settings/jobs')
    const list = await screen.findByRole('list', { name: 'Jobs' })
    expect(within(list).getByText('2 alerts raised')).toBeInTheDocument()
    expect(await screen.findByText('alerts checked')).toBeInTheDocument()
    expect(screen.getByText('timeout')).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: 'Run now: Logos' })).toBeDisabled()
    await user.click(within(list).getByRole('button', { name: 'Run now: Alerts' }))
    await waitFor(() => expect(started).toBe(1))
  })
})

describe('What a job says of itself', () => {
  const words = (over: Record<string, unknown>) => {
    const j = job('x', 'X', over) as Job
    return [lastRan(j), nextRun(j)]
  }
  it('says when it looked, and that it is off, instead of a run or a time it does not have', () => {
    expect(words({ last_looked_at: '2026-03-01T10:00:00Z' })[0]).toMatch(/^Last looked .*10:00.*, nothing to do$/)
    expect(words({})).toEqual(['Not run yet', 'On the schedule'])
    expect(words({ startable: false, can_start: false, on: true })).toEqual(['On', ''])
    expect(words({ startable: false, can_start: false, on: false })).toEqual(['Off', ''])
    expect(words({ on: false })[1]).toBe('Off, only when you start it')
    expect(words({ on: false, can_start: false })[1]).toBe('Off')
  })
  it('names the grant that a start needs besides jobs:write', () => {
    const j = job('x', 'X', { needs_grants: ['sorting:write', 'integrations:write'] }) as Job
    expect(whyNotRun(j, ['jobs:write'])).toBe('Starting it also needs sorting:write and integrations:write.')
    expect(whyNotRun(j, ['jobs:write', 'sorting:write'])).toBe('Starting it also needs integrations:write.')
    expect(whyNotRun(j, ['sorting:write', 'integrations:write'])).toBe('')
    expect(whyNotRun(job('x', 'X', { on: false }) as Job, [])).toBe('')
  })
  it('words the trigger the server sends and why a bank was not asked', () => {
    expect(startedBy(run('r', { trigger: 'startup' }) as JobRun)).toBe('Ledger starting')
    expect(outcome(run('r', { state: 'failed', counts: {}, error_code: 'refresh_in_progress' }) as JobRun)).toContain('the bank was not asked')
    expect(outcome(run('r', { state: 'failed', counts: {}, error_code: 'not_refreshable' }) as JobRun)).toContain('not connected')
  })
})

describe('Settings, Alerts', () => {
  it('saves the amount of a low balance with its currency, when both are left', async () => {
    const user = userEvent.setup()
    const patches: unknown[] = []
    installApi({
      ...signedIn(undefined, ['settings:read', 'settings:write', 'decisions:read']),
      'GET /api/v1/alert-kinds': ok({
        items: [
          {
            kind: 'low_balance',
            group: 'money',
            title: 'Low balance',
            raised: 'When an everyday account falls below 200.00 EUR.',
            template: 'When an everyday account falls below {value}.',
            cleared: 'Goes away when it is above.',
            unit: 'amount',
            value: null,
            amount: '200.00',
            currency: 'EUR',
            enabled: true,
            pulse: false,
            available: true,
            last_checked_at: null,
            next_check_at: null,
            open: 0,
          },
        ],
      }),
      'GET /api/v1/alerts': ok({ items: [], next_cursor: null }),
      'GET /api/v1/settings/alert_kinds.low_balance': ok({ version: 3, updated_at: null, pinned: [], sources: {}, apply_state: { state: 'applied' } }),
      'PATCH /api/v1/settings/alert_kinds.low_balance': (req) => {
        patches.push(req.body)
        return ok({ version: 4 })
      },
    })
    renderApp('/settings/alerts')
    const amount = await screen.findByRole('textbox', { name: 'Low balance: amount' })
    await user.clear(amount)
    await user.type(amount, '150')
    await user.tab()
    const currency = screen.getByRole('textbox', { name: 'Low balance: currency' })
    expect(currency).toHaveFocus()
    expect(patches).toEqual([])
    await user.clear(currency)
    await user.type(currency, 'gbp')
    await user.tab()
    await waitFor(() => expect(patches).toEqual([{ amount: '150', currency: 'GBP' }]))
  })

  it('shows each kind as a sentence and changes one setting at a time', async () => {
    const user = userEvent.setup()
    const patches: unknown[] = []
    const group = { version: 3, updated_at: null, pinned: [], sources: {}, apply_state: { state: 'applied' }, enabled: true, pulse: 'default', days: 3 }
    installApi({
      ...signedIn(undefined, ['settings:read', 'settings:write', 'decisions:read']),
      'GET /api/v1/alert-kinds': ok({
        items: [
          {
            kind: 'commitment_due_soon',
            group: 'commitments',
            title: 'Due soon',
            raised: 'When a commitment is due within 3 days and not paid.',
            template: 'When a commitment is due within {value} and not paid.',
            cleared: 'Goes away when it is paid.',
            unit: 'days',
            value: 3,
            amount: null,
            currency: null,
            enabled: true,
            pulse: false,
            available: true,
            last_checked_at: null,
            next_check_at: null,
            open: 0,
          },
        ],
      }),
      'GET /api/v1/alerts': ok({ items: [], next_cursor: null }),
      'GET /api/v1/settings/alert_kinds.commitment_due_soon': ok(group),
      'PATCH /api/v1/settings/alert_kinds.commitment_due_soon': (req) => {
        patches.push(req.body)
        return ok(group)
      },
    })
    renderApp('/settings/alerts')
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Due soon: days' }), '7')
    await waitFor(() => expect(patches).toEqual([{ days: 7 }]))
  })
})
