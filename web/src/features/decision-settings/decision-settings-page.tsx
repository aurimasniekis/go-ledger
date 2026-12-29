import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Unread } from '@/components/query-state'
import { useRouterState } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { Card } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { NoAccess } from '@/components/page-state'
import { LoadingState } from '@/components/state-panels'
import { Button } from '@/components/ui/button'
import { useLoadAll } from '@/features/organisation/api'
import { ReadOnlyBand } from '@/components/band'
import { holds, useMe } from '@/lib/auth'
import { useConsents, useDecisionObjects } from './api'
import { ApplyBand } from './apply-band'
import { ConsentSheet, Consents } from './consents'
import { Providers } from './providers'
import { LoadedRecords, Problems, PROVIDER_NAME, TASK_NAME, type Source } from './shared'
import { Tasks } from './tasks'
import { PROVIDERS, TASKS } from './types'

type Section = 'providers' | 'tasks' | 'consents'
const SECTIONS: Record<Section, { label: string; note: string }> = {
  providers: { label: 'Providers', note: 'A provider needs a key before a task can use it. Keys are never shown.' },
  tasks: { label: 'Tasks', note: 'A task that is off sends nothing.' },
  consents: { label: 'Consents', note: 'Nothing is sent without an active consent. The list keeps its history.' },
}

const Header = () => (
  <PageHeader title="Other model providers" titleId="decision-settings-title" description="Optional model suggestions never change a bank fact, a match or a payment." />
)

/**
 * Settings › Other model providers (L7b, ADR-0066 points 8 and 23, ADR-0125): providers and their keys, tasks, and
 * consents, one card each. Administrators only (integrations:read; writes need integrations:write and a recent sign-in).
 * A section has its own anchor (#tasks, #consents), so a link can open one.
 */
export function DecisionSettingsPage() {
  const me = useMe()
  if (!me.data)
    return (
      <section aria-labelledby="decision-settings-title">
        <Header />
        <Unread query={me} label="your permissions" />
      </section>
    )
  return (
    <section aria-labelledby="decision-settings-title">
      <Header />
      {holds(me.data.grants, 'integrations:read') ? (
        <Content canWrite={holds(me.data.grants, 'integrations:write')} />
      ) : (
        <NoAccess>You are not permitted to see this page: decision provider, task and consent settings are for administrators.</NoAccess>
      )}
    </section>
  )
}

/** One card of the page, with its heading, what it says about itself and, for consents, its button. */
function Part({ id, source, action, children }: { id: Section; source: Source[]; action?: ReactNode; children: ReactNode }) {
  return (
    <Card role="region" aria-labelledby={`${id}-title`} id={id} className="mt-4 first:mt-0">
      <div className="flex flex-wrap items-center gap-3 px-[min(1rem,5vw)] py-3 sm:px-5">
        <h2 id={`${id}-title`} className="text-heading font-semibold">
          {SECTIONS[id].label}
        </h2>
        <p className="min-w-[min(14rem,100%)] flex-1 text-small text-muted-foreground">{SECTIONS[id].note}</p>
        {action}
      </div>
      <Problems sources={source} />
      {children}
    </Card>
  )
}

function Content({ canWrite }: { canWrite: boolean }) {
  const providers = useDecisionObjects('decision-providers', PROVIDERS)
  const tasks = useDecisionObjects('decision-tasks', TASKS)
  // Every page of consents: whether one covers a task cannot be said from a part of the list.
  const consents = useConsents()
  useLoadAll(consents)
  const [granting, setGranting] = useState(false)
  const [revoked, setRevoked] = useState(false)
  const revokedRef = useRef<HTMLParagraphElement>(null)
  const loadedProviders = providers.flatMap((p) => (p.query.data ? [{ name: p.name, s: p.query.data }] : []))
  const loadedTasks = tasks.flatMap((t) => (t.query.data ? [t.query.data] : []))
  const sources: Record<Section, Source> = {
    providers: { label: 'provider settings', items: providers.map((p) => ({ label: PROVIDER_NAME[p.name] + ' settings', query: p.query })) },
    tasks: { label: 'task settings', items: tasks.map((t) => ({ label: TASK_NAME[t.name] + ' settings', query: t.query })) },
    consents: { label: 'consents', items: [{ label: 'consents', query: consents }] },
  }
  // A link to one section brings it into view once the cards are there.
  const hash = useRouterState({ select: (s) => s.location.hash })
  useEffect(() => {
    if (hash) document.getElementById(hash)?.scrollIntoView?.({ block: 'start' })
  }, [hash])
  return (
    <>
      {!canWrite && <ReadOnlyBand grant="integrations:write" />}
      <ApplyBand providers={loadedProviders} all={[...loadedProviders.map((p) => p.s), ...loadedTasks]} />
      <Part id="providers" source={[sources.providers]}>
        <LoadedRecords items={providers} label="provider settings">
          {(rows) => <Providers rows={rows} tasks={tasks} canWrite={canWrite} />}
        </LoadedRecords>
      </Part>
      <Part id="tasks" source={[sources.tasks]}>
        <LoadedRecords items={tasks} label="task settings">
          {(rows) => (
            <Tasks rows={rows} canWrite={canWrite} consents={{ items: consents.data ?? [], complete: consents.data !== undefined && !consents.hasNextPage, failed: consents.isError }} />
          )}
        </LoadedRecords>
      </Part>
      <Part
        id="consents"
        source={[sources.consents]}
        action={
          canWrite && (
            <Button
              size="sm"
              onClick={() => {
                setRevoked(false)
                setGranting(true)
              }}
            >
              <Plus aria-hidden className="size-4 shrink-0" />
              Record a consent
            </Button>
          )
        }
      >
        {/* Always on the page, so the words are announced when they come; focus lands here too. */}
        <p ref={revokedRef} role="status" tabIndex={-1} data-testid="revoke-status" className={revoked ? 'border-t border-border px-4 py-3 text-small focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5' : 'sr-only'}>
          {revoked && 'Consent revoked. It is kept in the list as revoked. Revoking stops future sends only; data already sent cannot be recalled.'}
        </p>
        <ConsentRecords query={consents}>
          {(rows) => <Consents rows={rows} canWrite={canWrite} revokedRef={revokedRef} onStart={() => setRevoked(false)} onRevoked={() => setRevoked(true)} />}
        </ConsentRecords>
      </Part>
      {granting && <ConsentSheet onClose={() => setGranting(false)} />}
    </>
  )
}

type ConsentsQuery = ReturnType<typeof useConsents>

function ConsentRecords({ query, children }: { query: ConsentsQuery; children: (rows: NonNullable<ConsentsQuery['data']>) => ReactNode }) {
  const rows = query.data
  return (
    <>
      {query.isPending && (
        <div className="border-t border-border px-4 py-4 sm:px-5">
          <LoadingState label="consents" />
        </div>
      )}
      {rows?.length === 0 && (
        <p data-testid="consents-empty" className="border-t border-border px-4 py-6 text-sm sm:px-5">
          No consent has ever been recorded, so nothing is sent to any provider.
        </p>
      )}
      {rows !== undefined && rows.length > 0 && children(rows)}
      {query.hasNextPage && (
        <div className="border-t border-border px-4 py-3 sm:px-5">
          <Button variant="outline" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {query.isFetchingNextPage ? 'Loading…' : 'Load more consents'}
          </Button>
        </div>
      )}
    </>
  )
}
