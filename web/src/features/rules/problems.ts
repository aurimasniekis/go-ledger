import { ApiError, NetworkError } from '@/lib/api'
import { mayBeSaved, notConfirmedText } from '@/lib/saves'
import type { MatchingRule } from './types'

// The same instruction as the confirmation dialog's: the page reads the rule again by itself.
const UNKNOWN = 'It may be saved: check the rule before you try again.'

/** Why a rule change was not saved, in words: nothing is shown as saved until the server accepted it. */
export function ruleProblem(e: unknown): string {
  if (e instanceof NetworkError || (e instanceof ApiError && mayBeSaved(e))) return notConfirmedText(e, UNKNOWN)
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'version_conflict':
        return 'This rule was changed elsewhere, so nothing was changed.'
      case 'duplicate_name':
        return 'Another rule already has this name, so nothing was changed.'
      case 'root_token_required':
        return 'This change is sensitive and needs the root token; a session or an ordinary token is not enough. Nothing was changed.'
      case 'reauthentication_required':
        return 'This change is sensitive: confirm your password and try again. Nothing was changed.'
      case 'forbidden':
        return 'Not saved: your token or role does not hold rules:write. Nothing was changed.'
    }
    return `${e.message.replace(/[.\s]+$/, '')}. Nothing was changed.`
  }
  return e instanceof Error ? `${e.message.replace(/[.\s]+$/, '')}. ${UNKNOWN}` : `Something went wrong. ${UNKNOWN}`
}

/** A compile check or a dry run that got no result. It saves nothing, so it says nothing about a change. */
export const checkProblem = (e: unknown) => `Not checked: ${e instanceof Error ? e.message.replace(/[.\s]+$/, '') : 'something went wrong'}.`

export const isConflict = (e: unknown) => e instanceof ApiError && e.code === 'version_conflict'

/** The position the server names in a compile error: "... (line 2, column 14)". */
export function compilePosition(message: string): { line: number; column: number } | null {
  const m = /\(line (\d+), column (\d+)\)\s*$/.exec(message)
  return m ? { line: Number(m[1]), column: Number(m[2]) } : null
}

/** The offset in text of a 1-based line and column (columns count characters of the line, as the server does for ASCII). */
export function offsetOf(text: string, line: number, column: number): number {
  const lines = text.split('\n')
  let off = 0
  for (let i = 0; i < Math.min(line - 1, lines.length); i++) off += lines[i]!.length + 1
  const l = lines[Math.min(line, lines.length) - 1] ?? ''
  return Math.min(off + Math.max(column - 1, 0), off + l.length)
}

/**
 * Whether saving 'next' over 'cur' is a sensitive write (mirrors internal/httpapi/rules.go): the rule becomes confirming,
 * or a confirming rule's expression or priority changes, or it is enabled. The server decides; this only warns in advance.
 */
export function isSensitive(cur: Pick<MatchingRule, 'confirming' | 'expression' | 'priority' | 'enabled'> | null, next: Pick<MatchingRule, 'confirming' | 'expression' | 'priority' | 'enabled'>): boolean {
  if (!cur) return next.confirming
  if (next.confirming && !cur.confirming) return true
  if (!cur.confirming) return false
  return next.expression !== cur.expression || next.priority !== cur.priority || (next.enabled && !cur.enabled)
}
