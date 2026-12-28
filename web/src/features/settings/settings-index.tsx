import { useEffect, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { useMe } from '@/lib/auth'
import { cn } from '@/lib/utils'
import { Band } from '@/components/band'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Button } from '@/components/ui/button'
import { useSettingsList } from './api'
import { HINTS } from './hints'
import { visibleSettings, SETTINGS_PAGES, type SettingsPage } from './nav'
import { useSettingsProblems } from './settings-layout'

const WIDE = '(min-width: 64rem)'

const LINK = 'flex min-h-14 items-center gap-3 px-4 py-2 hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5'

function Row({ page, problems }: { page: SettingsPage; problems: { label: string; tone: 'error' | 'stale' }[] }) {
  const [first] = problems
  const Hint = HINTS[page.to]
  return (
    <li>
      <Link to={page.to} className={LINK}>
        <page.icon aria-hidden className="size-5 shrink-0 text-muted-foreground @max-[15rem]:hidden" />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <span className="block text-sm font-medium">{page.label}</span>
          <span className={cn('block text-xs', first?.tone === 'error' ? 'font-medium text-status-error' : first ? 'font-medium text-status-stale' : 'text-muted-foreground')}>
            {problems.length ? problems.map((p) => p.label).join(', ') : Hint ? <Hint text={page.text} /> : page.text}
          </span>
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground @max-[10rem]:hidden" />
      </Link>
    </li>
  )
}

function Lists() {
  const grants = useMe().data?.grants
  const problems = useSettingsProblems()
  return (
    <div className="grid gap-4">
      {visibleSettings(grants).map((g) => (
        <section key={g.title} aria-label={g.title}>
          <h2 className="px-1 pb-1.5 text-label font-semibold tracking-wider text-muted-foreground uppercase">{g.title}</h2>
          <ul className="@container divide-y divide-border rounded-card border border-border bg-surface shadow-card [&>li:first-child>a]:rounded-t-card [&>li:last-child>a]:rounded-b-card">
            {g.pages.map((p) => (
              <Row key={p.to} page={p} problems={problems(p)} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

/**
 * `/settings`: on a phone, the list itself. On a wide screen the list is beside every page, so the first page the person
 * may see opens.
 */
export function SettingsIndexPage() {
  const me = useMe()
  const navigate = useNavigate()
  const visible = visibleSettings(me.data?.grants)
  const first = visible[0]?.pages[0]?.to
  useEffect(() => {
    if (first && window.matchMedia?.(WIDE).matches) void navigate({ to: first, replace: true })
  }, [first, navigate])
  const list = useSettingsList(visible.some((g) => g.pages.some((p) => p.groups)))
  const failed = list.data?.filter((g) => g.apply_state.state === 'failed') ?? []
  const none: ReactNode = me.data && visible.length === 0 ? <p className="text-sm text-muted-foreground">You can read none of the settings.</p> : null
  return (
    <div>
      <PageHeader title="Settings" description="Changes apply when you save them. Pinned values are set by your configuration and change only there." />
      <div className="lg:hidden">
        {failed.map((g) => {
          const page = SETTINGS_PAGES.find((p) => p.groups?.includes(g.group))
          if (!page) return null
          return (
            <Band
              key={g.group}
              title={`${page.label}: the last change is stored but not applied`}
              action={
                <Button asChild variant="outline" size="sm" className="h-auto min-h-8 max-w-full bg-surface py-1 whitespace-normal text-foreground">
                  <Link to={page.to}>Open {page.label}</Link>
                </Button>
              }
            >
              What these settings control may be off until this is repaired.
            </Band>
          )
        })}
        {none ?? <Lists />}
        {list.isError && <div className="mt-4"><QueryState query={list} label="settings" stamp="none">{() => null}</QueryState></div>}
      </div>
    </div>
  )
}
