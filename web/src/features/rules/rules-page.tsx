import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { Link, useLocation } from '@tanstack/react-router'
import { ListFilter, Plus } from 'lucide-react'
import { holds, useMe } from '@/lib/auth'
import { Count } from '@/components/count'
import { DESKTOP, useMediaQuery } from '@/lib/media'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { AboutThis } from '@/components/about-this'
import { Card } from '@/components/card'
import { Chip } from '@/components/chips'
import { Field } from '@/components/field'
import { Mono } from '@/components/mono'
import { PageHeader } from '@/components/page-header'
import { NoAccess, PageState, type Back } from '@/components/page-state'
import { QueryState, UpdatedStamp, Unread } from '@/components/query-state'
import { SegmentedControl } from '@/components/segmented-control'
import { EmptyState } from '@/components/state-panels'
import { useLoadAll } from '@/features/organisation/api'
import { useRules, type ArchivedFilter } from './api'
import type { MatchingRule } from './types'
import { RuleLastRun } from './last-run'
import { RulesRunState } from '@/features/matches/rules-run-state'

/** The safeguard sentence every rules page keeps visible (spec v1 4.14). */
export const RULES_DESCRIPTION = 'A rule only suggests; it never relaxes a safeguard.'

/** The page for people without rules:read. An expression can hold bank-text fragments, so nothing about rules is shown. */
export function NoRulesAccess({ title = 'Matching rules', back }: { title?: string; back?: Back }) {
  return (
    <PageState title={title} back={back}>
      <NoAccess>You are not permitted to see this page: matching rules are for administrators, because an expression can hold bank text such as a payee name.</NoAccess>
    </PageState>
  )
}

const SHOWS = [
  { key: 'false', label: 'Active' },
  { key: 'true', label: 'Archived' },
  { key: 'all', label: 'All' },
] as const satisfies readonly { key: ArchivedFilter; label: string }[]
const TH = 'px-3 py-2.5 text-label font-semibold tracking-wider text-muted-foreground uppercase'

/**
 * /admin/rules (spec v2 6.9, v1 4.14, ADR-0104): the optional matching rules (D9, ADR-0072), in the order they are
 * evaluated, as one card with a table from lg and a feed below it.
 */
export function RulesPage() {
  const me = useMe()
  const desktop = useMediaQuery(DESKTOP)
  const canWrite = holds(me.data?.grants, 'rules:write')
  const [archived, setArchived] = useState<ArchivedFilter>('false')
  const [prefix, setPrefix] = useState('')
  const deferred = useDeferredValue(prefix.trim())
  // A deleted rule's page is gone: it navigates here with this one-shot state so focus lands on the heading.
  const focusTitle = useLocation({ select: (l) => (l.state as { focusTitle?: boolean }).focusTitle === true })
  const titleRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focusTitle) titleRef.current?.focus()
  }, [focusTitle])
  const list = useRules(archived, deferred, holds(me.data?.grants, 'rules:read'))
  useLoadAll(list)
  if (!me.data)
    return (
      <PageState title="Matching rules" loading={me.isPending}>
        <Unread query={me} label="your permissions" />
      </PageState>
    )
  if (!holds(me.data?.grants, 'rules:read')) return <NoRulesAccess />
  // Rules run in ascending priority, then by identifier (docs/rules.md): the list shows that order for what has loaded.
  const items = [...(list.data ?? [])].sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1))
  const show = SHOWS.find((s) => s.key === archived)!
  return (
    <section aria-labelledby="rules-title">
      <PageHeader
        titleId="rules-title"
        titleRef={titleRef}
        title="Matching rules"
        description={RULES_DESCRIPTION}
        actions={
          canWrite ? (
            <Button asChild>
              <Link to="/admin/rules/new">
                <Plus aria-hidden className="size-4" />
                New rule
              </Link>
            </Button>
          ) : undefined
        }
      />
      <div className="space-y-3">
        <AboutThis>
          <p>
            A rule tells Ledger which bank transactions probably pay which commitment. It <strong>only suggests</strong>: it never relaxes a safeguard. An automatic confirmation still needs the same currency, the exact amount, a
            booked transaction, a date within 3 days and exactly one candidate on each side. A description is never proof of a payment, and ambiguous matches stay in the review queue.
          </p>
          <p data-testid="rules-run-state">
            Rules run in ascending priority, then by identifier. One matching run makes at most <Count value={100000} /> rule evaluations and spends at most 10 seconds on rules. A pair a rule could not judge (it failed, it no longer compiles, or the
            run stopped first) is only suggested, with the reason <Mono>rules_incomplete</Mono> on the payment matches, and is never confirmed automatically. The state of the last run is shown below.
          </p>
          <p>
            Each rule's last run is its outcome in the latest run that evaluated it: when, how many candidate pairs it matched out of those it was asked about (a candidate, never a payment), and why it was incomplete or
            failed. A disabled or archived rule is not evaluated and keeps its earlier outcome; "Never run" means no run has evaluated it yet.
          </p>
        </AboutThis>
        <RulesRunState showUnknown />
        {!canWrite && <p className="text-small text-muted-foreground">You can read these rules but not change them: your token or role does not hold rules:write.</p>}
        <Card>
          <section aria-labelledby="rules-list-title">
            <div className="flex flex-wrap items-end gap-x-4 gap-y-2 px-4 pt-4 sm:px-5 sm:pt-5">
              <h2 id="rules-list-title" className="mb-1 basis-full text-heading font-semibold">
                Rules, in the order they run
              </h2>
              <SegmentedControl label="Show" segments={SHOWS} value={archived} onChange={setArchived} />
              <Field label="Name starts with" name="rules-prefix" className="min-w-[min(12rem,100%)] grow sm:max-w-xs">
                {(p) => <Input {...p} type="search" value={prefix} onChange={(e) => setPrefix(e.target.value)} />}
              </Field>
              <UpdatedStamp query={list} label="rules" className="ml-auto flex min-h-11 items-center max-md:hidden lg:min-h-9" />
            </div>
            <div className="px-4 pt-3 pb-1 has-[[role=alert]]:pb-4 sm:px-5">
              <QueryState bare query={list} label="rules" stamp="none">
                {() =>
                  items.length === 0 ? (
                    <div className="pb-4">
                      <EmptyState
                        id="rules-empty"
                        level={3}
                        bare
                        icon={ListFilter}
                        title={deferred ? 'No rule has a name starting with that' : archived === 'true' ? 'No archived rules' : 'No rules yet'}
                        action={
                          canWrite && !deferred && archived === 'false' ? (
                            <Button asChild variant="outline">
                              <Link to="/admin/rules/new">New rule</Link>
                            </Button>
                          ) : undefined
                        }
                      >
                        {deferred || archived !== 'false' ? 'Change the filters to see other rules.' : 'Matching works without rules. Add one when you know a payment that Ledger does not pair by itself.'}
                      </EmptyState>
                    </div>
                  ) : (
                    <>
                      <div className="-mx-4 sm:-mx-5">{desktop ? <RuleTable items={items} show={show.label} /> : <RuleFeed items={items} />}</div>
                      {list.hasNextPage && (
                        <p role="status" className="py-3 text-small text-muted-foreground">
                          {list.isFetchNextPageError ? 'Could not load every rule.' : 'Loading more rules…'}
                        </p>
                      )}
                      {list.isFetchNextPageError && (
                        <div className="pb-3">
                          <Button variant="outline" onClick={() => void list.fetchNextPage()}>
                            Try again
                          </Button>
                        </div>
                      )}
                    </>
                  )
                }
              </QueryState>
              <UpdatedStamp query={list} label="rules" className="block pt-2 pb-3 md:hidden" />
            </div>
          </section>
        </Card>
      </div>
    </section>
  )
}

/**
 * Whether the engine evaluates the rule, in words: Disabled or Archived as a chip (never colour alone). The default,
 * Enabled, is read out but not shown, so the rows that are not evaluated stand out.
 */
export function RuleState({ r, className }: { r: Pick<MatchingRule, 'archived' | 'enabled'>; className?: string }) {
  if (r.archived)
    return (
      <Chip className={cn('h-5 px-1.5', className)}>
        Archived<span className="sr-only">, not evaluated</span>
      </Chip>
    )
  if (!r.enabled)
    return (
      <Chip className={cn('h-5 px-1.5', className)}>
        Disabled<span className="sr-only">, not evaluated</span>
      </Chip>
    )
  return <span className={cn('sr-only', className)}>Enabled</span>
}

/** What the rule may do: suggest only, or confirm (through every safeguard). */
export function RuleBehaviour({ r, className }: { r: Pick<MatchingRule, 'confirming'>; className?: string }) {
  return r.confirming ? (
    <Chip className={cn('h-5 bg-status-upcoming-bg px-1.5 text-status-upcoming', className)}>Confirming</Chip>
  ) : (
    <span className={cn('text-muted-foreground', className)}>Suggests only</span>
  )
}

function NameLink({ r, className }: { r: MatchingRule; className?: string }) {
  return (
    <Link
      to="/admin/rules/$id"
      params={{ id: r.id }}
      className={cn('rounded-sm font-semibold text-link underline decoration-link/40 underline-offset-4 [overflow-wrap:anywhere] hover:decoration-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', className)}
    >
      {r.name}
    </Link>
  )
}

/** Desktop: priority (the run order), name, whether it is evaluated, what it may do, its last run, version. */
function RuleTable({ items, show }: { items: MatchingRule[]; show: string }) {
  return (
    <table className="w-full table-fixed border-t border-border text-left text-small" data-testid="rules-table">
      <caption className="sr-only">Matching rules, {show.toLowerCase()}, in the order they run: ascending priority, then identifier</caption>
      <thead className="border-b border-border">
        <tr>
          <th scope="col" className={cn(TH, 'w-24 pl-5 text-right')}>
            Priority
          </th>
          <th scope="col" className={TH}>
            Name
          </th>
          <th scope="col" className={cn(TH, 'w-32')}>
            State
          </th>
          <th scope="col" className={cn(TH, 'w-36')}>
            Behaviour
          </th>
          <th scope="col" className={cn(TH, 'w-[30%]')}>
            Last run
          </th>
          <th scope="col" className={cn(TH, 'w-24 pr-5 text-right')}>
            Version
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        {items.map((r) => (
          <tr key={r.id} data-testid={`rule-${r.id}`} className="h-13 align-middle hover:bg-muted/40">
            <td className="py-2 pr-3 pl-5 text-right tabular-nums">{r.priority}</td>
            <td className="px-3 py-2">
              <NameLink r={r} />
            </td>
            <td className="px-3 py-2">
              <RuleState r={r} />
            </td>
            <td className="px-3 py-2">
              <RuleBehaviour r={r} />
            </td>
            <td className="px-3 py-2">
              <RuleLastRun r={r} compact />
            </td>
            <td className="py-2 pr-5 pl-3 text-right text-muted-foreground tabular-nums">{r.version}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Phone: the name with its chips, then the priority and what it may do, then its last run. */
function RuleFeed({ items }: { items: MatchingRule[] }) {
  return (
    <ul aria-label="rules" className="divide-y divide-border border-t border-border" data-testid="rules-feed">
      {items.map((r) => (
        <li key={r.id} data-testid={`rule-${r.id}`} className="px-4 py-2.5">
          <p className="text-small">
            <NameLink r={r} />
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-muted-foreground">
            <span className="tabular-nums">Priority {r.priority}</span>
            {r.archived || !r.enabled ? (
              <>
                <span aria-hidden>·</span>
                <RuleState r={r} />
              </>
            ) : (
              <RuleState r={r} />
            )}
            <span aria-hidden>·</span>
            <RuleBehaviour r={r} />
          </p>
          <RuleLastRun r={r} compact labelled className="mt-1 text-label" />
        </li>
      ))}
    </ul>
  )
}
