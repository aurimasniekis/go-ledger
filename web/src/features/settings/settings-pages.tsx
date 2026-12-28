import { useState } from 'react'
import { ListTree, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { AboutThis } from '@/components/about-this'
import { Card } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Input } from '@/components/ui/input'
import { useDeploymentSettings } from './api'
import { SourceChip } from './shared'
import type { DeploymentSetting } from './types'

const SECTIONS: [string, (key: string) => boolean][] = [
  ['HTTP server', (k) => k.startsWith('http.')],
  ['Database and logging', (k) => k.startsWith('database.') || k.startsWith('log.')],
  ['Encryption key', (k) => k.startsWith('kek.')],
  // Everything else: the keys that name a secret file and the configured bank applications.
  ['Secret files and applications', () => true],
]
function deploymentSections(items: DeploymentSetting[]): [string, DeploymentSetting[]][] {
  const bySection = new Map<string, DeploymentSetting[]>(SECTIONS.map(([name]) => [name, []]))
  for (const s of items) bySection.get(SECTIONS.find(([, has]) => has(s.key))![0])!.push(s)
  return [...bySection].filter(([, keys]) => keys.length > 0)
}

const TH = 'px-3 py-2 text-left text-label font-semibold text-muted-foreground first:pl-5 last:pr-5'
const TD = 'px-3 py-2 align-middle first:pl-5 last:pr-5'

function DeploymentValue({ s }: { s: DeploymentSetting }) {
  if (s.value === undefined) return <span className="text-muted-foreground">{s.set ? 'Set, not shown' : 'Not set'}</span>
  const text = Array.isArray(s.value) ? s.value.join(', ') : String(s.value ?? '')
  return text === '' ? <span className="text-muted-foreground">Empty</span> : <span className="font-mono text-xs [overflow-wrap:anywhere]">{text}</span>
}

function DeploymentKeys({ items }: { items: DeploymentSetting[] }) {
  const [find, setFind] = useState('')
  const wanted = find.trim().toLowerCase()
  const sections = deploymentSections(items.filter((s) => s.key.toLowerCase().includes(wanted)))
  const count = sections.reduce((n, [, keys]) => n + keys.length, 0)
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-x-4 px-4 py-3 sm:px-5">
        <label className="relative block w-full max-w-sm">
          <span className="sr-only">Find a key</span>
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" placeholder="Find a key" className="pl-9" autoCapitalize="none" autoComplete="off" spellCheck={false} value={find} onChange={(e) => setFind(e.target.value)} />
        </label>
        <p role="status" className="text-xs text-muted-foreground max-sm:not-empty:pt-2">{wanted ? `${count} of ${items.length} keys` : ''}</p>
      </div>
      {count === 0 ? (
        <p className="border-t border-border px-4 py-6 text-center text-sm text-muted-foreground [overflow-wrap:anywhere] sm:px-5">{wanted ? <>No key contains “{find.trim()}”.</> : 'No deployment settings.'}</p>
      ) : (
        <>
          <table className="w-full table-fixed border-t border-border text-sm max-lg:hidden">
            <caption className="sr-only">Deployment settings and where each value comes from</caption>
            <colgroup>
              <col className="w-[42%]" />
              <col />
              <col className="w-44" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className={TH}>Key</th>
                <th scope="col" className={TH}>Value</th>
                <th scope="col" className={TH}>Source</th>
              </tr>
            </thead>
            {sections.map(([name, keys]) => (
              <tbody key={name}>
                <tr className="border-t border-border bg-muted">
                  <th scope="rowgroup" colSpan={3} className="px-5 py-1.5 text-left text-label font-semibold">{name}</th>
                </tr>
                {keys.map((s) => (
                  <tr key={s.key} className="border-t border-border">
                    <th scope="row" className={cn(TD, 'text-left font-mono text-xs font-normal [overflow-wrap:anywhere]')}>{s.key}</th>
                    <td className={TD}><DeploymentValue s={s} /></td>
                    <td className={TD}><SourceChip source={s.source} plain /></td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
          <div className="lg:hidden" data-testid="deployment-list">
            {sections.map(([name, keys]) => (
              <section key={name} aria-label={name}>
                <h2 className="flex items-center gap-2 border-t border-border bg-muted px-4 py-2 text-label font-semibold sm:px-5">
                  <ListTree aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  {name}
                </h2>
                <ul className="divide-y divide-border border-t border-border">
                  {keys.map((s) => (
                    <li key={s.key} className="px-4 py-2.5 sm:px-5">
                      <p className="font-mono text-xs [overflow-wrap:anywhere]">{s.key}</p>
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span className="min-w-0"><DeploymentValue s={s} /></span>
                        <SourceChip source={s.source} plain />
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}
    </Card>
  )
}

/** The configuration-only keys, read-only (ADR-0066 point 2). Secrets, file paths and application identifiers are shown as set or unset only. */
export function DeploymentSettingsPage() {
  const q = useDeploymentSettings()
  return (
    <div>
      <PageHeader title="Deployment" description="Read-only. These keys are set by flags, the environment, a .env file or the YAML file, and need a restart to change." />
      <QueryState query={q} label="deployment settings" stamp="none">{(items) => <DeploymentKeys items={items} />}</QueryState>
      <AboutThis summary="Why some values are not shown" className="mt-4">
        <p>Secrets, the paths of secret files and application identifiers say only whether they are set.</p>
      </AboutThis>
    </div>
  )
}
