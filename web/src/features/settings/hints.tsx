import type { ComponentType, ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { api } from '@/lib/auth'
import { RelativeTime } from '@/components/relative-time'
import { useAlertKinds } from '@/features/alerts/api'
import { useManagedApplications } from '@/features/bank-applications/api'
import { useDecisionObjects } from '@/features/decision-settings/api'
import { PROVIDER_NAME } from '@/features/decision-settings/shared'
import { PROVIDERS } from '@/features/decision-settings/types'
import { useJobs } from '@/features/jobs/api'
import { useRatesStatus } from '@/features/rates/api'
import { useSettingsGroup } from './api'
import type { SettingsGroup } from './types'

// The present value of a settings page, for the phone's list (mock 5). Each row reads only its own, and says what the
// page is about while that is not there: loading, refused or failed.

type Hint = ComponentType<{ text: string }>

/** A value from one settings group. */
const fromGroup = (group: string, say: (g: SettingsGroup) => ReactNode): Hint =>
  function GroupHint({ text }) {
    const g = useSettingsGroup(group).data
    return <>{(g && say(g)) || text}</>
  }

/** How many there are of a list, "50 or more" being said as "50+". */
const counted = (path: string, one: string, many = one + 's'): Hint =>
  function CountHint({ text }) {
    const q = useQuery({ queryKey: ['settings-hint', path], queryFn: ({ signal }) => apiFetch<{ items: unknown[]; next_cursor?: string | null }>(api(path), { signal }) })
    if (!q.data) return <>{text}</>
    const n = q.data.items.length
    return <>{n + (q.data.next_cursor ? '+' : '') + ' ' + (n === 1 ? one : many)}</>
  }

const onOff = (v: unknown) => (v ? 'On' : 'Off')

const currencyName = (code: string) => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'currency' }).of(code) ?? code
  } catch {
    return code
  }
}

/** "6h0m0s" as "6 hours", "90m" as "90 minutes"; anything else as it is written. */
export function every(duration: string): string {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(duration)
  if (!m || !duration) return duration
  const [h, min, s] = [m[1], m[2], m[3]].map((v) => Number(v ?? 0)) as [number, number, number]
  const unit = (n: number, one: string) => (n === 1 ? one : n + ' ' + one + 's')
  if (h && !min && !s) return unit(h, 'hour')
  if (!s && (h || min)) return unit(h * 60 + min, 'minute')
  return duration
}

function JobsHint({ text }: { text: string }) {
  const jobs = useJobs().data
  if (!jobs) return <>{text}</>
  const failed = jobs.filter((j) => j.last_run?.state === 'failed').length
  return <>{jobs.length + ' jobs' + (failed ? ', ' + failed + ' failed' : '')}</>
}

function AlertsHint({ text }: { text: string }) {
  const kinds = useAlertKinds().data
  return <>{kinds ? kinds.filter((k) => k.enabled).length + ' of ' + kinds.length + ' kinds on' : text}</>
}

function ApplicationsHint({ text }: { text: string }) {
  const count = useManagedApplications().data?.length
  return <>{count === undefined ? text : count + (count === 1 ? ' application' : ' applications')}</>
}

function RatesHint({ text }: { text: string }) {
  const at = useRatesStatus().data?.last_success_at
  return at ? (
    <>
      Refreshed <RelativeTime value={at} />
    </>
  ) : (
    <>{text}</>
  )
}

function ProvidersHint({ text }: { text: string }) {
  const rows = useDecisionObjects('decision-providers', PROVIDERS)
  if (rows.some((r) => !r.query.data)) return <>{text}</>
  const keyed = rows.filter((r) => r.query.data!.api_key_set).map((r) => PROVIDER_NAME[r.name])
  return <>{keyed.length ? keyed.join(', ') : 'None'}</>
}

export const HINTS: Partial<Record<string, Hint>> = {
  '/settings/currency': fromGroup('reporting', (g) => [g.currency ? currencyName(String(g.currency)) : 'No currency', g.timezone].filter(Boolean).join(', ')),
  '/settings/bank-refresh': fromGroup('banking', (g) => (g['refresh.enabled'] ? 'Every ' + every(String(g['refresh.interval'])) : 'Automatic refresh off')),
  '/settings/bank-applications': ApplicationsHint,
  '/settings/exchange-rates': RatesHint,
  '/settings/merchants': fromGroup('merchant_enrichment', (g) => 'Remote service ' + onOff(g.enabled).toLowerCase()),
  '/settings/model-providers': ProvidersHint,
  '/settings/jobs': JobsHint,
  '/settings/alerts': AlertsHint,
  '/settings/events': fromGroup('pulse', (g) => (g.enabled ? 'On, to Pulse' : 'Off')),
  '/settings/users': counted('/users', 'user'),
  '/settings/sign-in': fromGroup('auth', (g) => (g['password.enabled'] ? (g.require_2fa ? 'Password and code' : 'Password') : 'Single sign-on only')),
  '/settings/sso': fromGroup('oidc', (g) => onOff(g.enabled)),
  '/settings/api-tokens': counted('/tokens', 'token'),
  '/settings/mcp': fromGroup('mcp', (g) => onOff(g.enabled)),
  '/settings/logging': fromGroup('logging', (g) => ({ debug: 'Everything', info: 'Normal', warn: 'Warnings and errors', error: 'Errors only' })[String(g.level)]),
}
