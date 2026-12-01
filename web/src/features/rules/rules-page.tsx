import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { Link, useLocation } from '@tanstack/react-router'
import { holds, useMe } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Field } from '@/components/field'
import { Mono } from '@/components/mono'
import { Notice } from '@/components/notice'
import { QueryState } from '@/components/query-state'
import { EmptyState, LoadingState } from '@/components/state-panels'
import { Badge } from '@/features/merchants/merchants-page'
import { useLoadAll } from '@/features/organisation/api'
import { useRules, type ArchivedFilter } from './api'
import type { MatchingRule } from './types'
import { RulesRunState } from '@/features/matches/rules-run-state'
import { AfterTitle } from '@/components/shell/header-slots'

/** The page for people without rules:read. An expression can hold bank-text fragments, so nothing about rules is shown. */
export function NoRulesAccess() {
  return (
    <section className="space-y-3" aria-labelledby="rules-title">
      <h1 id="rules-title" className="text-2xl font-semibold">Matching rules</h1>
      <AfterTitle />
      <Notice role="alert">You are not permitted to see this page: matching rules are for administrators, because an expression can hold bank text such as a payee name.</Notice>
    </section>
  )
}

/** /admin/rules: the optional matching rules (D9, ADR-0072), in the order they are evaluated. */
export function RulesPage() {
  const me = useMe()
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
  if (me.isPending) return <LoadingState label="your permissions" />
  if (!holds(me.data?.grants, 'rules:read')) return <NoRulesAccess />
  // Rules run in ascending priority, then by identifier (docs/rules.md): the list shows that order for what has loaded.
  const items = [...(list.data ?? [])].sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1))
  return (
    <section className="space-y-6" aria-labelledby="rules-title">
      <header className="space-y-2">
        <h1 id="rules-title" ref={titleRef} tabIndex={-1} className="text-2xl font-semibold focus:outline-none">Matching rules</h1>
        <p className="text-sm text-muted-foreground">
          A rule tells Ledger which bank transactions probably pay which commitment. It <strong>only suggests</strong>: it never relaxes a safeguard. An automatic confirmation still needs the same currency, the exact amount, a booked
          transaction, a date within 3 days and exactly one candidate on each side. A description is never proof of a payment, and ambiguous matches stay in the review queue.
        </p>
        <AfterTitle />
        <p data-testid="rules-run-state" className="rounded-md border border-border bg-surface p-3 text-sm">
          Rules run in ascending priority, then by identifier. One matching run makes at most 100 000 rule evaluations and spends at most 10 seconds on rules. A pair a rule could not judge (it failed, it no longer compiles, or the
          run stopped first) is only suggested, with the reason <Mono>rules_incomplete</Mono> on the payment matches, and is never confirmed automatically. The state of the last run is shown below.
        </p>
        <RulesRunState showUnknown />
        {!canWrite && <p className="text-sm text-muted-foreground">You can read these rules but not change them: your token or role does not hold rules:write.</p>}
      </header>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex max-w-full flex-wrap items-end gap-3">
          <Field label="Show" name="rules-archived" className="w-48 max-w-full">
            {(p) => (
              <Select {...p} value={archived} onChange={(e) => setArchived(e.target.value as ArchivedFilter)}>
                <option value="false">Active rules</option>
                <option value="true">Archived rules</option>
                <option value="all">All rules</option>
              </Select>
            )}
          </Field>
          <Field label="Name starts with" name="rules-prefix" className="min-w-[min(12rem,100%)] grow sm:max-w-xs">
            {(p) => <Input {...p} type="search" value={prefix} onChange={(e) => setPrefix(e.target.value)} />}
          </Field>
        </div>
        {canWrite && (
          <Button asChild>
            <Link to="/admin/rules/new">New rule</Link>
          </Button>
        )}
      </div>
      <QueryState query={list} label="rules">
        {() =>
          items.length === 0 ? (
            <EmptyState id="rules-empty" level={2} title={deferred ? 'No rule has a name starting with that' : archived === 'true' ? 'No archived rules' : 'No rules yet'}>
              {deferred || archived !== 'false' ? 'Change the filters to see other rules.' : 'Matching works without rules. Add one when you know a payment that Ledger does not pair by itself.'}
            </EmptyState>
          ) : (
            <>
              <ul className="space-y-2" aria-label="rules">
                {items.map((r) => (
                  <RuleRow key={r.id} r={r} />
                ))}
              </ul>
              {list.hasNextPage && <p role="status" className="text-xs text-muted-foreground">Loading more rules…</p>}
            </>
          )
        }
      </QueryState>
    </section>
  )
}

function RuleRow({ r }: { r: MatchingRule }) {
  const idle = r.archived ? 'Archived: not evaluated.' : !r.enabled ? 'Disabled: not evaluated.' : null
  return (
    <li className="rounded-md border border-border bg-surface p-3 text-sm" data-testid={`rule-${r.id}`}>
      <p className="font-medium break-words">
        <Link to="/admin/rules/$id" params={{ id: r.id }} className="underline underline-offset-4">
          {r.name}
        </Link>
        {r.archived ? <Badge>Archived</Badge> : !r.enabled ? <Badge>Disabled</Badge> : null}
        {r.confirming && <Badge>Confirming</Badge>}
      </p>
      <p className="text-xs text-muted-foreground">
        Priority {r.priority} · purpose: matching · version {r.version}
        {idle ? ` · ${idle}` : ''}
      </p>
    </li>
  )
}
