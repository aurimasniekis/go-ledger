// The words of a run over stored transactions (ADR-0120): why a task cannot run, what was left out and what came of it.
import type { RunRefusal, RunSkipped, RunStopReason, RunTask, SuggestionTask } from './types'

export const TASK_WORD: Record<SuggestionTask, string> = { categorisation: 'Categories', label_suggestion: 'Labels' }

export const count = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many)

/** Where a person fixes what keeps a task from running. */
export interface Fix {
  to: '/settings/model-providers' | '/organisation'
  /** The section of the page. */
  hash?: 'tasks' | 'consents'
  grant: string
  label: string
}
const settings = (label: string, tab?: 'tasks' | 'consents'): Fix => ({ to: '/settings/model-providers', hash: tab, grant: 'integrations:read', label })
const organisation: Fix = { to: '/organisation', grant: 'organisation:read', label: 'Categories & labels' }

export function reason(task: SuggestionTask, why: RunStopReason): { text: string; fix?: Fix } {
  const things = task === 'categorisation' ? 'categories' : 'labels'
  switch (why) {
    case 'task_off':
      return { text: 'Switched off.', fix: settings('Task settings', 'tasks') }
    case 'paused':
      return { text: 'Paused: the assistant sorts transactions now.' }
    case 'unavailable':
      return { text: 'The provider cannot be used as it is set up.', fix: settings('Provider settings') }
    case 'no_consent':
      return { text: 'No consent covers what would be sent to the provider.', fix: settings('Consents', 'consents') }
    case 'no_candidates':
      return { text: 'There are no ' + things + ' to choose from.', fix: organisation }
    case 'too_many_candidates':
      return { text: 'There are more ' + things + ' than a question can offer.', fix: organisation }
    case 'monthly_limit':
      return { text: 'This month’s request limit is reached.', fix: settings('Task settings', 'tasks') }
    case 'settings_changed':
      return { text: 'Its settings changed while it ran. Start again to use the new ones.' }
    case 'provider_failing':
      return { text: 'Stopped: the provider failed several questions in a row.', fix: settings('Provider settings') }
    case 'stopped':
      return { text: 'Stopped on request.' }
    case 'interrupted':
      return { text: 'Stopped: Ledger was shutting down.' }
    case 'error':
      return { text: 'Stopped: Ledger failed. The server log says why.' }
    case 'completed':
      return { text: '' }
  }
}

const SKIPPED: [string, string][] = [
  ['assigned', 'already categorised by you or a rule'],
  ['pending', 'waiting for your review'],
  ['declined', 'turned down before'],
  ['answered', 'already answered'],
  ['superseded', 'replaced by the booked entry'],
  ['withdrawn', 'no longer reported by the bank'],
  ['gone', 'deleted meanwhile'],
  ['no_candidates', 'with nothing to choose from'],
  ['too_many', 'with too many choices'],
]

/** Where a refusal is put right; its words come from the server. */
export function refusalFix(f: RunRefusal): Fix {
  return f.reason === 'key_refused' || f.reason === 'spend_limit' ? settings('Provider settings') : settings('Task settings', 'tasks')
}

/** "3 already categorised by you or a rule, 1 waiting for your review"; empty when nothing was left out. */
export function skippedWords(s: RunSkipped): string {
  return SKIPPED.flatMap(([k, words]) => (s[k] ? [s[k] + ' ' + words] : [])).join(', ')
}

/** Said when fewer transactions were left than the person confirmed; empty otherwise, and when a stop reason says it. */
export function fewerWords(t: RunTask, going: boolean): string {
  if (t.confirmed === null) return ''
  if (going) return !t.stopped && t.planned < t.confirmed ? 'Only ' + t.planned + ' of the ' + t.confirmed + ' you confirmed are left to ask about.' : ''
  return t.stopped === 'completed' && t.asked < t.confirmed ? 'You confirmed ' + t.confirmed + ', and fewer were left to ask about.' : ''
}

/** What a task of a run came to. */
export function outcomeWords(t: RunTask): string {
  const none = t.asked - t.suggested - t.applied - t.failed
  const parts = [
    t.suggested && count(t.suggested, 'suggestion') + ' to review',
    t.applied && t.applied + ' applied automatically',
    none > 0 && none + ' with no fitting answer',
    t.failed && t.failed + ' failed',
  ].filter(Boolean)
  const left = skippedWords(t.skipped)
  return (
    TASK_WORD[t.task] + ': asked about ' + count(t.asked, 'transaction') + (parts.length ? ' (' + parts.join(', ') + ')' : '') + '.' + (left ? ' Left out: ' + left + '.' : '')
  )
}
