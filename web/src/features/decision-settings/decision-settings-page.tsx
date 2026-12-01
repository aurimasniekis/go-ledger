import { Link } from '@tanstack/react-router'
import { Notice } from '@/components/notice'
import { LoadingState } from '@/components/state-panels'
import { holds, useMe } from '@/lib/auth'
import { useConsents } from './api'
import { ConsentsSection } from './consents'
import { ProviderCard } from './provider-card'
import { TaskCard } from './task-card'
import { PROVIDERS, TASKS } from './types'
import { AfterTitle } from '@/components/shell/header-slots'

/**
 * Decision settings (L7b, ADR-0066 points 8 and 23): providers and their keys, tasks, and consent. Administrators only
 * (integrations:read; writes need integrations:write and a recent sign-in). Every value shows where it comes from.
 */
export function DecisionSettingsPage() {
  const me = useMe()
  if (me.isPending) return <LoadingState label="your permissions" />
  if (!holds(me.data?.grants, 'integrations:read')) {
    return (
      <section className="space-y-3" aria-labelledby="decision-settings-title">
        <h1 id="decision-settings-title" className="text-xl font-semibold">
          Decision settings
        </h1>
        <AfterTitle />
        <Notice role="alert">You are not permitted to see this page: decision provider, task and consent settings are for administrators.</Notice>
      </section>
    )
  }
  return <Content canWrite={holds(me.data?.grants, 'integrations:write')} />
}

function Content({ canWrite }: { canWrite: boolean }) {
  const consents = useConsents()
  return (
    <section className="space-y-6" aria-labelledby="decision-settings-title">
      <div className="space-y-2">
        <nav aria-label="Breadcrumb" className="text-sm">
          <Link to="/admin/settings" className="underline">Settings</Link>
        </nav>
        <h1 id="decision-settings-title" className="text-xl font-semibold">
          Decision settings
        </h1>
        <AfterTitle />
        <p className="rounded-md border border-border bg-surface p-3 text-sm">
          Optional model suggestions never change a bank fact, a match or a payment. Each value below says where it comes from; a value set by configuration (file, environment or flag) is pinned and cannot be changed here. Every change here asks for a recent sign-in and is applied without a restart.
        </p>
        {!canWrite && <Notice>You can read these settings but not change them: that needs the integrations:write grant.</Notice>}
      </div>
      <section aria-labelledby="providers-title" className="space-y-3">
        <h2 id="providers-title" className="text-lg font-semibold">
          Providers
        </h2>
        {PROVIDERS.map((p) => (
          <ProviderCard key={p} name={p} canWrite={canWrite} />
        ))}
      </section>
      <section aria-labelledby="tasks-title" className="space-y-3">
        <h2 id="tasks-title" className="text-lg font-semibold">
          Tasks
        </h2>
        {TASKS.map((t) => (
          <TaskCard key={t} task={t} canWrite={canWrite} consents={consents.data} />
        ))}
      </section>
      <ConsentsSection query={consents} canWrite={canWrite} />
    </section>
  )
}
