import type { ReactNode } from 'react'
import { ApiError } from '@/lib/api'
import { isNetworkError } from '@/lib/connection'
import { formatInstantUtc } from '@/lib/format'
import { Mono } from '@/components/mono'
import { plural } from './answer'
import type { BankConnection, BankError } from './types'

// The words the Bank connections page, its sheets and the return page share.

export const MODE: Record<BankConnection['mode'], string> = { app: 'App mode', developer: 'Developer mode' }

export const WHY: Record<BankError['kind'], string> = {
  reconnect_required: 'access ended or was withdrawn',
  rate_limited: 'the bank asked for a pause',
  retryable: 'the bank could not be reached',
  permanent: 'the provider refused the request',
  canceled: 'the request was cancelled',
}

/** The provider's error code after a sentence, when there is one. */
export const Code = ({ e }: { e: BankError | null | undefined }) =>
  e?.code ? (
    <>
      {' '}
      <Mono className="text-xs">{e.code}</Mono>
    </>
  ) : null

/** The provider's code from a server message such as "… not available right now (ASPSP_ERROR); …", with a space before it. */
export function providerCode(e: ApiError): string {
  const m = /\([^()\s]+\)/.exec(e.message)
  return m ? ' ' + m[0] : ''
}

/** Why the bank or the provider's list of banks could not be opened, after `doing` ("Your bank could not be opened"). */
export function bankProblem(e: unknown, doing: string): string {
  if (isNetworkError(e)) return doing + ': Ledger cannot be reached. Try again when the connection is back.'
  if (!(e instanceof ApiError)) return e instanceof Error ? e.message : doing + '.'
  if (e.code === 'bank_connect_unavailable') return 'Connecting a bank is not set up on this server: its administrator must set banking.redirect_url.'
  if (e.code === 'bank_unavailable' || e.code === 'bank_rate_limited') {
    const why = e.code === 'bank_unavailable' ? 'the provider is not available right now' : 'the bank asked for a pause'
    return `${doing}: ${why}${providerCode(e)}. Nothing was lost; try again ${e.retryAfter ? `in about ${plural(e.retryAfter, 'second')}` : 'later'}.`
  }
  return `${doing}: ${e.message.replace(/\.$/, '')}.`
}

/** An exact instant in UTC, or words when there is none. */
export const When = ({ v, none }: { v: string | null | undefined; none: ReactNode }) => (v ? <time dateTime={v}>{formatInstantUtc(v)}</time> : <span className="text-muted-foreground">{none}</span>)

/** What a refresh on request came to, for the live region. */
export function outcomeText(c: BankConnection): string {
  const run = c.last_refresh_run
  const name = c.institution.name
  if (c.refresh_running) return `${name}: the refresh is still running at the bank. This page updates when it ends.`
  if (!run) return `${name}: no refresh result.`
  if (run.outcome === 'succeeded') return `${name} refreshed.`
  if (run.outcome === 'partial') return `${name} refreshed, but ${run.accounts_failed === 1 ? '1 account' : run.accounts_failed + ' accounts'} could not be fetched. Earlier data is kept.`
  const e = run.error
  if (e?.kind === 'reconnect_required') return `${name}: access to this bank has ended. Reconnect the bank; trying again will not help.`
  if (e?.kind === 'permanent') return `${name}: the provider refused the request. Trying again will not help. Earlier data is kept.`
  if (e) return `${name}: could not refresh because ${WHY[e.kind]}. Earlier data is kept; try again later.`
  return `${name}: the refresh did not finish. Earlier data is kept.`
}

/** Why a refresh was not started. */
export function refreshProblem(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'refresh_cooldown') return 'This bank was refreshed a moment ago. Refreshing again on request is paused for a few minutes.'
    if (e.code === 'refresh_in_progress') return 'A refresh of this bank is already running. Wait a moment, then try again.'
    if (e.code === 'connection_not_active') return 'This bank can no longer be refreshed: it needs to be reconnected first.'
    return e.message
  }
  if (isNetworkError(e)) return 'Cannot reach Ledger, so it is not known whether the refresh started. Earlier data is unchanged.'
  return e instanceof Error ? e.message : 'The refresh failed.'
}
