import type { SortingRun } from '@/features/sorting/types'

export interface ReasonWords {
  /** The state in a word or two, for a chip. */
  chip: string
  text: string
  /** What the person can do about it is on the settings page. */
  fix?: boolean
}

const REASONS: Record<string, ReasonWords> = {
  ready: { chip: 'Ready', text: 'It reads new transactions after each bank refresh.' },
  off: { chip: 'Off', text: 'The assistant is switched off. Your rules still sort, and other rows show a shortened bank text.', fix: true },
  no_credential: { chip: 'No credential', text: 'It has no API key and no token, so it reads nothing. Your rules still sort.', fix: true },
  key_unreadable: { chip: 'Key unreadable', text: 'The stored API key does not open with this installation’s encryption key. Write it again.', fix: true },
  no_consent: { chip: 'Not agreed', text: 'Nobody has agreed to what it sends, so it sends nothing.', fix: true },
  consent_changed: { chip: 'Agree again', text: 'What it sends has changed since you agreed. It sends nothing until you agree again.', fix: true },
  credential_refused: { chip: 'Refused', text: 'Anthropic refused the credential. The assistant has stopped until you change it.', fix: true },
  billing: { chip: 'Billing', text: 'Anthropic refused for a billing reason, such as no credit. The assistant has stopped.', fix: true },
  rate_limited: { chip: 'Waiting', text: 'Anthropic’s rate limit is reached. It goes on by itself.' },
  service_unavailable: { chip: 'Waiting', text: 'Anthropic’s service did not answer. It tries again by itself.' },
  program_missing: { chip: 'No program', text: 'Claude Code could not be fetched or did not pass its check. Everything else works.' },
  program_failed: { chip: 'Failed', text: 'Claude Code ended with an error.' },
  unexpected_tools: { chip: 'Stopped', text: 'Claude Code offered tools that Ledger did not give it, so Ledger ended it before anything was read.' },
  limit_daily: { chip: 'Daily limit', text: 'Today’s limit of transactions is reached. It goes on tomorrow.', fix: true },
  limit_monthly_cost: { chip: 'Monthly limit', text: 'This month’s cost limit is reached.', fix: true },
  limit_session_cost: { chip: 'Cost limit', text: 'The cost limit of one session was reached.', fix: true },
  limit_turns: { chip: 'Turn limit', text: 'The limit of turns in one session was reached.', fix: true },
  limit_time: { chip: 'Time limit', text: 'The time limit of one session was reached.', fix: true },
  person: { chip: 'Stopped', text: 'You stopped it.' },
  consent_revoked: { chip: 'Stopped', text: 'The consent was taken back.' },
  settings_changed: { chip: 'Stopped', text: 'The assistant’s settings changed while it ran.' },
}
export const reasonWords = (code: string): ReasonWords => REASONS[code] ?? { chip: 'Not reading', text: 'It does not read now (' + code + ').' }

/** How a run ended, in a word. */
export function runWords(r: SortingRun): string {
  if (r.undone_at) return 'Undone'
  if (r.state === 'running') return 'Running'
  if (r.state === 'finished') return 'Finished'
  if (r.state === 'interrupted') return 'Ended when Ledger stopped'
  return r.reason ? reasonWords(r.reason).text.replace(/\.$/, '') : 'Stopped'
}
export const plural = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many)

/** What is sent, for the consent (ADR-0122, points 21 and 22). The text version goes up when these change their meaning. */
export const SENT: Record<string, string> = {
  bank_text: 'The bank’s text of a transaction, with account and card numbers taken out',
  amount: 'Its amount and currency',
  date: 'Its date',
  current_values: 'What it is sorted as now, also by your rules',
  category_names: 'The names of your categories',
  label_names: 'The names of your labels',
  merchant_names: 'The names of merchants it looks up',
  earlier_transactions: 'Earlier transactions like it, with their text, date and amount',
  corrections: 'Your corrections, as examples',
  commitments: 'The names, amounts and dates of commitments it could belong to',
  counterparty: 'The other party’s name',
  account_email: 'The e-mail address of your Anthropic account, when it uses a token',
  system_info: 'The operating system and its version, the shell and today’s date',
  directory_name: 'The full path of the folder it runs in on your server',
}
