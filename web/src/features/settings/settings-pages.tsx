import { Link } from '@tanstack/react-router'
import { holds, useMe } from '@/lib/auth'
import { formatInstant } from '@/lib/format'
import { Mono } from '@/components/mono'
import { QueryState } from '@/components/query-state'
import { StatusBadge } from '@/components/status-badge'
import { useDeploymentSettings, useSettingsList } from './api'
import { GROUPS } from './registry'
import { ApplyBadge, SOURCE_LABEL } from './shared'
import { AfterTitle } from '@/components/shell/header-slots'

/** The settings areas the caller can read, each with whether it is in force and whether configuration pins anything in it. */
export function SettingsIndexPage() {
  const me = useMe()
  const q = useSettingsList()
  const canDeployment = holds(me.data?.grants, 'settings:read')
  return (
    <section className="space-y-4" aria-labelledby="settings-title">
      <h1 id="settings-title" className="text-2xl font-semibold">Settings</h1>
      <p className="text-sm text-muted-foreground">
        Runtime settings are stored in Ledger and apply without a restart. A value set by a flag, the environment, a .env file or the YAML file is
        <em> pinned</em>: it wins over a stored value and cannot be changed here.
      </p>
      <AfterTitle />
      <QueryState query={q} label="settings">
        {(items) => {
          const shown = GROUPS.filter((g) => items.some((i) => i.group === g.name))
          return (
            <>
              {shown.length === 0 && <p>You can read none of the settings groups in this screen.</p>}
              <ul className="grid gap-3 sm:grid-cols-2" aria-label="Settings groups">
                {shown.map((g) => {
                  const i = items.find((x) => x.group === g.name)!
                  return (
                    <li key={g.name} className="space-y-2 rounded-md border border-border bg-surface p-3">
                      <h2 className="text-lg font-semibold">
                        <Link to="/admin/settings/$group" params={{ group: g.name }} className="underline">
                          {g.title}
                        </Link>
                      </h2>
                      <p className="text-sm text-muted-foreground">{g.summary}</p>
                      <p className="flex flex-wrap items-center gap-2 text-xs">
                        <ApplyBadge state={i.apply_state} detailed />
                        {i.pinned && <StatusBadge status="stale" label="Some values pinned" />}
                        <span className="text-muted-foreground">{i.updated_at ? <>Last stored {formatInstant(i.updated_at)}</> : 'Nothing stored here'}</span>
                      </p>
                    </li>
                  )
                })}
              </ul>
            </>
          )
        }}
      </QueryState>
      <ul className="grid gap-3 sm:grid-cols-2" aria-label="More settings screens">
        {holds(me.data?.grants, 'connections:read') && (
          <li className="space-y-1 rounded-md border border-border bg-surface p-3">
            <h2 className="text-lg font-semibold">
              <Link to="/admin/settings/purposes" className="underline">Purposes</Link>
            </h2>
            <p className="text-sm text-muted-foreground">Which account purposes count toward Balance and the outlook.</p>
          </li>
        )}
        {holds(me.data?.grants, 'connections:read') && (
          <li className="space-y-1 rounded-md border border-border bg-surface p-3">
            <h2 className="text-lg font-semibold">
              <Link to="/admin/bank-applications" className="underline">Bank applications</Link>
            </h2>
            <p className="text-sm text-muted-foreground">The Enable Banking applications and their write-only private keys.</p>
          </li>
        )}
        {holds(me.data?.grants, 'integrations:read') && (
          <li className="space-y-1 rounded-md border border-border bg-surface p-3">
            <h2 className="text-lg font-semibold">
              <Link to="/settings/decisions" className="underline">Decision settings</Link>
            </h2>
            <p className="text-sm text-muted-foreground">Providers, tasks and consents for optional model suggestions.</p>
          </li>
        )}
      </ul>
      {canDeployment && (
        <p className="text-sm">
          <Link to="/admin/settings/deployment" className="underline">Deployment settings</Link> (read-only): the database path, listeners and other keys that only the configuration can change.
        </p>
      )}
    </section>
  )
}

/** The configuration-only keys, read-only (ADR-0066 point 2). Secrets, file paths and application identifiers are shown as set or unset only. */
export function DeploymentSettingsPage() {
  const q = useDeploymentSettings()
  return (
    <section className="space-y-4" aria-labelledby="settings-title">
      <nav aria-label="Breadcrumb" className="text-sm">
        <Link to="/admin/settings" className="underline">Settings</Link>
      </nav>
      <h1 id="settings-title" className="text-2xl font-semibold">Deployment settings</h1>
      <p className="text-sm text-muted-foreground">
        These keys are set only by flags, the environment, a .env file or the YAML file, and need a restart to change. They cannot be changed here or through the API.
        Secrets, secret-file paths and application identifiers show only whether they are set.
      </p>
      <AfterTitle />
      <QueryState query={q} label="deployment settings">
        {(items) => (
          <div role="region" aria-label="Deployment settings table" tabIndex={0} className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Deployment settings and where each value comes from</caption>
              <thead>
                <tr className="border-b border-border">
                  <th scope="col" className="py-1 pr-3 font-medium">Key</th>
                  <th scope="col" className="py-1 pr-3 font-medium">Value</th>
                  <th scope="col" className="py-1 font-medium">Source</th>
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.key} className="border-b border-border align-top">
                    <th scope="row" className="py-1 pr-3 font-normal"><Mono>{s.key}</Mono></th>
                    <td className="py-1 pr-3 break-all">{s.value === undefined ? (s.set ? 'Set (hidden)' : 'Not set') : <Mono>{Array.isArray(s.value) ? s.value.join(', ') || '(empty)' : String(s.value) || '(empty)'}</Mono>}</td>
                    <td className="py-1">{SOURCE_LABEL[s.source]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </QueryState>
    </section>
  )
}
