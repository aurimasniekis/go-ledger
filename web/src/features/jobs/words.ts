import type { Job, JobRun, RunState } from './api'

const COUNT: Record<string, [string, string]> = {
  accounts: ['account refreshed', 'accounts refreshed'],
  accounts_failed: ['account failed', 'accounts failed'],
  balances: ['balance read', 'balances read'],
  new: ['new transaction', 'new transactions'],
  updated: ['transaction updated', 'transactions updated'],
  confirmed: ['payment matched', 'payments matched'],
  suggested: ['match suggested', 'matches suggested'],
  rates: ['rate fetched', 'rates fetched'],
  raised: ['alert raised', 'alerts raised'],
  resolved: ['alert cleared', 'alerts cleared'],
  transactions: ['transaction sorted', 'transactions sorted'],
  asked: ['transaction asked about', 'transactions asked about'],
  read: ['read', 'read'],
  unsure: ['unsure', 'unsure'],
  stored: ['logo stored', 'logos stored'],
  none: ['without a logo', 'without a logo'],
  later: ['to try later', 'to try later'],
  looked_up: ['looked up', 'looked up'],
  identified: ['identified', 'identified'],
  failed: ['failed', 'failed'],
  events_expired: ['old event given up', 'old events given up'],
  events_removed: ['old event removed', 'old events removed'],
  runs_removed: ['old run removed', 'old runs removed'],
}

export const STATE_WORDS: Record<RunState, string> = {
  running: 'Running',
  succeeded: 'Done',
  partial: 'Done in part',
  failed: 'Failed',
  stopped: 'Stopped',
  interrupted: 'Interrupted',
}

/** What a run came to, from its counts and its error code. It never names a shop or an amount. */
export function outcome(r: JobRun): string {
  const parts = Object.entries(r.counts)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${(COUNT[k] ?? [k.replace(/_/g, ' '), k.replace(/_/g, ' ')])[n === 1 ? 0 : 1]}`)
  if (r.state === 'interrupted') parts.unshift('Ledger stopped while this ran')
  else if (r.error_code) parts.push(r.error_code.replace(/_/g, ' '))
  if (parts.length > 0) return parts.join(', ')
  return r.state === 'running' ? 'Still running' : 'Nothing new'
}

export function took(r: JobRun): string {
  if (!r.ended_at) return '—'
  const s = Math.max(0, Math.round((Date.parse(r.ended_at) - Date.parse(r.started_at)) / 1000))
  return s < 120 ? s + ' s' : Math.round(s / 60) + ' min'
}

export const startedBy = (r: JobRun): string =>
  r.trigger === 'person' ? (r.started_by.via === 'mcp' ? 'An assistant over MCP' : r.started_by.kind === 'token' ? 'An API token' : 'A person') : r.trigger === 'refresh' ? 'A bank refresh' : r.trigger === 'start' ? 'Ledger starting' : 'The schedule'

/** Why Run now is not offered; empty when it is. */
export function whyNotRun(j: Job): string {
  if (j.running) return 'It is running now.'
  if (j.on === false) return 'It is switched off.'
  if (!j.startable) return 'It runs by itself and is not started by hand.'
  if (j.needs_count) return 'It is started from the page where you can say how many items it may take.'
  if (!j.can_start) return 'It cannot run now: what it needs is off or not set up.'
  return ''
}
