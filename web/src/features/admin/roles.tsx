import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { api, holds } from '@/lib/auth'
import type { GrantVocabulary } from '@/lib/types'
import { Breadcrumb } from '@/components/breadcrumb'
import { Card } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Pairs, Records, Sub } from '@/components/records'
import { Tag } from '@/features/settings/shared'
import { areasOf, roleName, type Area } from './areas'

const Title = ({ a }: { a: Area }) => (
  <>
    {a.known && <span className="font-medium">{a.title} </span>}
    {/* The API name stays, because tokens and error messages use it. */}
    <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{a.name}</span>
    <Sub>{a.text}</Sub>
  </>
)

function May({ grants, area }: { grants: string[]; area: string }) {
  if (holds(grants, area + ':write')) return <Tag>Read and change</Tag>
  if (holds(grants, area + ':read')) return <Tag>Read</Tag>
  return <span className="text-small text-muted-foreground">No access</span>
}

/**
 * What each role may read and change (ADR-0110): one row per area of GET /grants and one column per role it returns.
 * Roles are fixed by the server (ADR-0021), so this screen only explains them.
 */
export function RolesPage() {
  const q = useQuery({ queryKey: ['grants'], queryFn: () => apiFetch<GrantVocabulary>(api('/grants')) })
  return (
    <section>
      <Breadcrumb>
        <Link to="/admin/settings">Settings</Link>
      </Breadcrumb>
      <PageHeader title="Roles" description="Roles are built in and can’t be edited. A user has one. An API token never holds more than its owner’s role." />
      <QueryState query={q} label="roles" stamp="none">
        {(v) => (
          <Card>
            <Records
              top={false}
              caption="What each role may read and change"
              rows={areasOf(v)}
              keyOf={(a) => a.name}
              columns={[
                { head: 'Area', cell: (a) => <Title a={a} /> },
                ...v.roles.map((r) => ({ head: roleName(r.name), width: 'w-[20%]', cell: (a: Area) => <May grants={r.grants} area={a.name} /> })),
              ]}
              block={(a) => (
                <>
                  <Title a={a} />
                  <Pairs items={v.roles.map((r) => [roleName(r.name), <May key={r.name} grants={r.grants} area={a.name} />])} />
                </>
              )}
            />
            <p className="border-t border-border px-[min(1rem,5vw)] py-3 text-xs text-muted-foreground sm:px-5">
              Every signed-in user also manages their own password, two-factor, sessions and API tokens, whatever their role.
            </p>
          </Card>
        )}
      </QueryState>
    </section>
  )
}
