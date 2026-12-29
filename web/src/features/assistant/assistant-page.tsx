import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight, CircleAlert, CircleCheck, ChevronRight, PenLine, Play, Sparkles, Workflow } from 'lucide-react'
import { Card, cardLinkClass, Section } from '@/components/card'
import { Chip } from '@/components/chips'
import { DateText, TextWithAmounts } from '@/components/formatted'
import { CategoryChip, LabelChip, MerchantMark } from '@/components/marks'
import { Money } from '@/components/money'
import { NoAccess, PageState } from '@/components/page-state'
import { PageHeader } from '@/components/page-header'
import { QueryState, Unread } from '@/components/query-state'
import { RelativeTime } from '@/components/relative-time'
import { SegmentedControl } from '@/components/segmented-control'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { MONTH_NAMES } from '@/lib/format'
import { useSave } from '@/lib/saves'
import { toneOf } from '@/lib/tones'
import { cn } from '@/lib/utils'
import { useLoadAll } from '@/features/organisation/api'
import { refreshSorted, undoRun, useRules, useRuns } from '@/features/sorting/api'
import { useLooks, type Looks } from '@/features/sorting/looks'
import { openRule, startOf } from '@/features/sorting/rule-store'
import { RuleWhen, ruleName } from '@/features/sorting/rule-words'
import type { SortingRule, UndoResult } from '@/features/sorting/types'
import { useAssistant, useQuestions, useResults } from './api'
import { QuestionAnswers } from './question'
import { RunList } from './run-list'
import { SortDialog } from './sort-dialog'
import type { Assistant, Question, SortedBy, SortingResult, SortingResults } from './types'
import { plural, reasonWords } from './words'

const TITLE = 'Assistant'
const DESCRIPTION = 'It names and sorts every new transaction. The bank’s own text and amount never change.'

/** /assistant (mock 4a, ADR-0122): its questions, what it and the rules did this month, and what it learned. */
export function AssistantPage() {
  const me = useMe()
  const grants = me.data?.grants
  const canRead = holds(grants, 'sorting:read') && holds(grants, 'banking:read')
  const canWrite = holds(grants, 'sorting:write')
  const state = useAssistant(canRead)
  const questions = useQuestions(canRead)
  const runs = useRuns(canRead)
  const rules = useRules(canRead)
  useLoadAll(rules)
  const looks = useLooks(canRead && holds(grants, 'organisation:read'))
  const [sorting, setSorting] = useState(false)
  if (!me.data)
    return (
      <PageState title={TITLE} loading={me.isPending}>
        <Unread query={me} label="your permissions" />
      </PageState>
    )
  if (!canRead)
    return (
      <PageState title={TITLE}>
        <NoAccess>You are not permitted to see this page: it shows the bank’s text of transactions, so it needs sorting:read and banking:read.</NoAccess>
      </PageState>
    )
  return (
    <section aria-labelledby="assistant-title">
      <PageHeader title={TITLE} titleId="assistant-title" description={DESCRIPTION} />
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_23rem] 2xl:grid-cols-[minmax(0,1fr)_27rem]">
        <div className="grid min-w-0 gap-4">
          {/* Nothing open and nothing to say takes no room: the page starts with what was done. */}
          {(questions.isError || (questions.data?.length ?? 0) > 0) && (
            <Card>
              <QueryState bare query={questions} label="questions" stamp="none">
                {(all) => <Questions all={all} looks={looks} canWrite={canWrite} />}
              </QueryState>
            </Card>
          )}
          <Done looks={looks} rules={rules.data ?? []} canWrite={canWrite} />
        </div>
        <div className="grid min-w-0 gap-4">
          <QueryState query={state} label="the assistant" stamp="none">
            {(a) => <Month a={a} canSettings={holds(grants, 'integrations:read')} canWrite={canWrite} onSort={() => setSorting(true)} />}
          </QueryState>
          {runs.data && <RunList runs={runs.data.slice(0, 5)} canWrite={canWrite} />}
          <QueryState query={rules} label="rules" stamp="none">
            {(all) => <Learned rules={all} looks={looks} canWrite={canWrite} />}
          </QueryState>
        </div>
      </div>
      {sorting && state.data && me.data.reporting && <SortDialog assistant={state.data} today={me.data.reporting.today} onClose={() => setSorting(false)} />}
    </section>
  )
}

/** What a transaction is called: its title, its merchant, else the bank's text. */
const Name = ({ t }: { t: SortingResult | Question['transaction'] }) => <TextWithAmounts text={t.title ?? t.merchant_name ?? t.text} every={!t.title && !t.merchant_name} />

function Questions({ all, looks, canWrite }: { all: Question[]; looks: Looks; canWrite: boolean }) {
  return (
    <section aria-labelledby="questions-title">
      <div className="px-4 pt-4 pb-3 sm:px-5">
        <h2 id="questions-title" className="text-heading font-semibold">
          {plural(all.length, 'question')} for you
        </h2>
        <p className="text-small text-muted-foreground">One press answers. A category at a known shop can become a rule.</p>
      </div>
      <ul>
        {all.map((q) => (
          <li key={q.transaction.id} data-question className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-border px-4 py-3.5 sm:px-5">
            <MerchantMark merchant={{ name: q.transaction.merchant_name ?? q.transaction.title ?? q.transaction.text }} category={looks.category(q.transaction.category_id)} />
            <div className="min-w-0 flex-1 basis-56">
              <p className="text-sm font-semibold [overflow-wrap:anywhere]">
                <Name t={q.transaction} /> <Money amount={q.transaction.amount.amount} currency={q.transaction.amount.currency} size="inline" signed className="ml-1 font-normal text-muted-foreground" />
              </p>
              <p className="text-small text-muted-foreground [overflow-wrap:anywhere]">
                <TextWithAmounts text={q.question} every />
              </p>
            </div>
            <div className="min-w-0 max-lg:w-full">
              <QuestionAnswers q={q} looks={looks} canWrite={canWrite} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

const FILTERS: { key: SortedBy | 'all'; label: string; count: (c: SortingResults['counts']) => number }[] = [
  { key: 'all', label: 'All', count: (c) => c.rules + c.assistant + c.person },
  { key: 'rule', label: 'Rules', count: (c) => c.rules },
  { key: 'assistant', label: 'Assistant', count: (c) => c.assistant },
  { key: 'person', label: 'You', count: (c) => c.person },
]

function Done({ looks, rules, canWrite }: { looks: Looks; rules: SortingRule[]; canWrite: boolean }) {
  const [by, setBy] = useState<SortedBy | 'all'>('all')
  const q = useResults(by === 'all' ? undefined : by)
  const counts = q.data?.pages[0]?.counts
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  const total = counts ? FILTERS.find((f) => f.key === by)!.count(counts) : undefined
  return (
    <Card>
      <section aria-labelledby="done-title">
        <div className="flex flex-wrap items-center gap-3 px-4 pt-4 pb-3 sm:px-5">
          <h2 id="done-title" className="mr-auto text-heading font-semibold">
            What it did
          </h2>
          <SegmentedControl label="Sorted by" value={by} onChange={setBy} busy={q.isPending} segments={FILTERS.map((f) => ({ key: f.key, label: f.label, count: counts && f.count(counts) }))} />
        </div>
        <QueryState bare query={q} label="what it did" stamp="none">
          {() =>
            items.length === 0 ? (
              <p className="border-t border-border px-4 py-6 text-small text-muted-foreground sm:px-5">Nothing was sorted this month{by === 'all' ? '' : ' this way'} yet.</p>
            ) : (
              <>
                <ul>
                  {items.map((t) => (
                    <Result key={t.id} t={t} looks={looks} rule={rules.find((r) => r.id === t.rule_id)} canWrite={canWrite} />
                  ))}
                </ul>
                {q.hasNextPage && (
                  <div className="flex justify-center border-t border-border p-3">
                    <Button variant="ghost" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                      {q.isFetchingNextPage ? 'Loading…' : total ? 'Show more (' + (total - items.length) + ' left)' : 'Show more'}
                    </Button>
                  </div>
                )}
              </>
            )
          }
        </QueryState>
      </section>
    </Card>
  )
}

const SAID = { rule: 'Your rule said ', assistant: 'The assistant said ' } as const
const BY = { rule: { icon: Workflow, words: 'Your rule.' }, assistant: { icon: Sparkles, words: 'Assistant.' }, person: { icon: PenLine, words: 'Changed by you.' } } as const

function Result({ t, looks, rule, canWrite }: { t: SortingResult; looks: Looks; rule?: SortingRule; canWrite: boolean }) {
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const undo = useSave<UndoResult, void>({
    what: 'The undo',
    mutationFn: () => undoRun(t.run_id!, t.id),
    onSuccess: async (u) => {
      toast({ title: u.restored > 0 ? 'Undone' : 'Nothing to undo', description: u.left > 0 ? 'What was changed since stays.' : 'Later runs leave it as it is now.', tone: u.restored > 0 ? 'success' : 'info' })
      await refreshSorted(qc)
    },
  })
  const category = looks.category(t.category_id)
  const { icon: Icon, words } = BY[t.by]
  const said = looks.category(t.said_category_id)
  const news = t.new_label_ids.map((id) => looks.label(id)?.name).filter(Boolean)
  return (
    <li data-result={t.by} className="relative grid gap-x-5 gap-y-2 border-t border-border px-4 py-3.5 sm:px-5 lg:grid-cols-[minmax(0,1fr)_1rem_minmax(0,1.35fr)_4.5rem] lg:items-center">
      <div className="min-w-0">
        <p className="text-label font-semibold text-muted-foreground lg:sr-only">The bank wrote</p>
        <p className="font-mono text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere] max-lg:pr-16">
          <TextWithAmounts text={t.text} every />
        </p>
      </div>
      <ArrowRight aria-hidden className="size-4 text-muted-foreground max-lg:hidden" />
      <div className="flex min-w-0 gap-3">
        <MerchantMark merchant={{ name: t.merchant_name ?? t.title ?? t.text }} category={category} />
        <div className="min-w-0">
          <p className="text-sm font-semibold [overflow-wrap:anywhere]">
            <Link to="/transactions/$id" params={{ id: t.id }} className="rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              <Name t={t} />
            </Link>{' '}
            <Money amount={t.amount.amount} currency={t.amount.currency} size="inline" signed className="ml-1 font-normal text-muted-foreground" />
          </p>
          <p className="text-xs text-muted-foreground">
            <DateText value={t.date} />
          </p>
          {(category || t.label_ids.length > 0) && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {category && <CategoryChip category={category} size="sm" />}
              {t.label_ids.map((id) => {
                const l = looks.label(id)
                return l && <LabelChip key={id} label={l} />
              })}
            </div>
          )}
          <p className="mt-1.5 flex items-start gap-1.5 text-xs text-muted-foreground">
            <Icon aria-hidden className="mt-px size-3.5 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <b className="font-semibold text-foreground">{words}</b>{' '}
              {t.by === 'rule' && rule && <RuleWhen rule={rule} merchant={rule.merchant_name} />}
              {t.by !== 'rule' && t.new_merchant && t.merchant_name && 'New merchant ' + t.merchant_name + '. '}
              {t.by !== 'rule' && news.length > 0 && (news.length === 1 ? 'New label: ' : 'New labels: ') + news.join(', ') + '. '}
              {t.by === 'person' && said && said.id !== t.category_id && (t.said_by ? SAID[t.said_by] : 'Before it was ') + said.name + '.'}
            </span>
          </p>
          {undo.error && (
            <p role="alert" className="mt-1 text-small text-status-error">
              Not undone, or not confirmed: {undo.error.message}
            </p>
          )}
        </div>
      </div>
      <div className="max-lg:absolute max-lg:top-0 max-lg:right-1">
        {canWrite && t.run_id && t.by !== 'person' && (
          <Button variant="ghost" size="sm" disabled={!online || undo.isPending} onClick={() => undo.mutate()} aria-label={'Undo what was sorted for ' + (t.title ?? t.merchant_name ?? 'this transaction')}>
            {undo.isPending ? 'Undoing…' : 'Undo'}
          </Button>
        )}
      </div>
    </li>
  )
}

const SHARE = [
  { key: 'rules', icon: Workflow, label: 'By your rules', tone: 'blue' },
  { key: 'assistant', icon: Sparkles, label: 'By the assistant', tone: 'cyan' },
  { key: 'person', icon: PenLine, label: 'By you', tone: 'violet' },
] as const

function Month({ a, canSettings, canWrite, onSort }: { a: Assistant; canSettings: boolean; canWrite: boolean; onSort: () => void }) {
  const q = useResults(undefined)
  const first = q.data?.pages[0]
  const c = first?.counts
  const sorted = c ? c.rules + c.assistant + c.person : 0
  const ready = a.reason === 'ready'
  const words = reasonWords(a.reason)
  const tried = a.waiting.tried ?? 0
  const waiting = a.waiting.new + a.waiting.old + tried
  return (
    <Section
      title={first ? 'This ' + MONTH_NAMES[Number(first.month.slice(5, 7)) - 1] : 'This month'}
      action={<Chip icon={ready ? CircleCheck : CircleAlert} className={ready ? 'bg-status-paid-bg text-status-paid' : 'bg-status-stale-bg text-status-stale'}>{words.chip}</Chip>}
    >
      {c && (
        <>
          <p className="text-tile font-semibold tracking-tight">
            {sorted} of {c.transactions}
          </p>
          <p className="text-small text-muted-foreground">sorted{c.asked > 0 ? ', ' + c.asked + ' with a question for you' : ''}</p>
          {sorted > 0 && (
            <div aria-hidden className="mt-4 flex h-3 gap-0.5 overflow-hidden rounded-full">
              {SHARE.filter((s) => c[s.key] > 0).map((s) => (
                <span key={s.key} className={toneOf(s.tone).fill} style={{ flexGrow: c[s.key], flexBasis: 0 }} />
              ))}
            </div>
          )}
          <ul className="mt-3">
            {SHARE.map(({ key, icon: Icon, label, tone }) => (
              <li key={key} className="flex items-center gap-2.5 py-1 text-small">
                <span aria-hidden className={cn('size-2.5 shrink-0 rounded-sm', toneOf(tone).fill)} />
                <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0">{label}</span>
                <b className="ml-auto font-semibold tabular-nums">{c[key]}</b>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-4 space-y-2 border-t border-border pt-4 text-small">
        {!ready && (
          <p role="status">
            {words.text}{' '}
            {a.until && (
              <>
                It waits until <RelativeTime value={a.until} />.
              </>
            )}{' '}
            {words.fix && canSettings && (
              <Link to="/settings/assistant" className="font-medium text-link underline underline-offset-4">
                Open its settings
              </Link>
            )}
          </p>
        )}
        {a.enabled && (
          <p className="text-muted-foreground">
            {a.usage.today} of {a.usage.daily_limit} transactions sent today, {a.usage.month} this month; repeats count
            {a.credential === 'api_key' && <>. Cost: {a.usage.monthly_cost} of at most {a.usage.monthly_cost_limit} US dollars; sessions without a report count as their maximum</>}. Model: <span className="inline-block max-w-full [overflow-wrap:anywhere]">{a.model}</span>.
          </p>
        )}
        {waiting > 0 && (
          <p className="text-muted-foreground">
            {plural(waiting, 'transaction')} not sorted yet.
            {tried > 0 && ' ' + (tried === waiting ? (tried === 1 ? 'It read it and was' : 'It read them and was') : tried + ' of them it read and was') + ' not sure: a later run tries again.'}
            {a.waiting.old > 0 && ' ' + (a.waiting.old === waiting ? (waiting === 1 ? 'It' : 'They') : a.waiting.old + ' of them') + ' came before you agreed: ' + (a.waiting.old === 1 ? 'it waits' : 'they wait') + ' until you start a run.'}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <p className="min-w-0 flex-1 basis-36">
            {a.run ? (
              <>
                <span className="font-medium">Last run</span> <RelativeTime value={a.run.started_at} />.
              </>
            ) : (
              'It has not run yet.'
            )}{' '}
            {ready && <span className="text-muted-foreground">{a.after_refresh ? 'Next after a bank refresh.' : 'It runs only when you start it.'}</span>}
          </p>
          {canWrite && (
            <Button variant="outline" size="sm" onClick={onSort}>
              <Play aria-hidden className="size-4" />
              Sort now…
            </Button>
          )}
        </div>
      </div>
    </Section>
  )
}

function Learned({ rules, looks, canWrite }: { rules: SortingRule[]; looks: Looks; canWrite: boolean }) {
  const top = [...rules].sort((a, b) => b.used - a.used).slice(0, 5)
  return (
    <Section
      title="What it learned from you"
      action={
        <Link to="/assistant/rules" className={cardLinkClass}>
          All {rules.length} rules
          <ChevronRight aria-hidden className="size-3.5" />
        </Link>
      }
    >
      {top.length === 0 ? (
        <p className="text-small text-muted-foreground">Nothing yet. Set a category on a payment, and Ledger offers to do the same for later ones.</p>
      ) : (
        <ul className="-mb-2">
          {top.map((r) => (
            <RuleRow key={r.id} rule={r} all={rules} looks={looks} canWrite={canWrite} />
          ))}
        </ul>
      )}
    </Section>
  )
}

/** One rule: when it applies, what it gives and how many transactions hold that. */
export function RuleRow({ rule: r, all, looks, canWrite, children }: { rule: SortingRule; all: SortingRule[]; looks: Looks; canWrite: boolean; children?: React.ReactNode }) {
  const category = looks.category(r.set.category_id)
  const name = ruleName(r, r.merchant_name)
  return (
    <li data-rule={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border py-2.5">
      <MerchantMark merchant={{ name: r.merchant_name ?? r.match.words ?? '?' }} category={category} className="size-8" />
      <div className="min-w-0 flex-1 basis-40">
        <p className="text-sm [overflow-wrap:anywhere]">
          <RuleWhen rule={r} merchant={r.merchant_name} />
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {category && <CategoryChip category={category} size="sm" />}
          {(r.set.label_ids ?? []).map((id) => {
            const l = looks.label(id)
            return l && <LabelChip key={id} label={l} />
          })}
          {r.set.title && <span>title “{r.set.title}”</span>}
          {r.set_merchant_name && <span>merchant {r.set_merchant_name}</span>}
          <span>{r.enabled ? 'used ' + plural(r.used, 'time') : 'Switched off'}</span>
        </p>
      </div>
      {/* One group, so that on a phone the controls go under the rule together. */}
      <div className={cn('flex flex-wrap items-center justify-end gap-x-3', children && 'max-sm:basis-full')}>
        {children}
        {canWrite && (
          <Button variant="ghost" size="icon" aria-label={'Change the rule for ' + name} onClick={() => openRule(startOf(r, all))}>
            <PenLine aria-hidden className="size-4" />
          </Button>
        )}
      </div>
    </li>
  )
}
