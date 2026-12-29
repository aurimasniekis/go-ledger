import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useSearch } from '@tanstack/react-router'
import { ArrowLeft, Bell, Brush, CircleAlert, CircleCheck, CircleMinus, CircleX, Coins, Copy, Download, Image, Landmark, Link2, ListChecks, LoaderCircle, Play, Radio, Sparkles, Store, Wand2, type LucideIcon } from 'lucide-react'
import { Card, IconBox } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Button } from '@/components/ui/button'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { formatInstantUtc } from '@/lib/format'
import { actionProblem, useSave } from '@/lib/saves'
import { cn } from '@/lib/utils'
import { useConnections } from '@/features/banking/api'
import { SettingsGroupSection } from '@/features/settings/group-page'
import { jobsKey, startJob, useJobLines, useJobRuns, useJobs, type Job, type JobRun, type RunState } from './api'
import { lastRan, nextRun, outcome, startedBy, STATE_WORDS, took, whyNotRun } from './words'

const ICON: Record<string, LucideIcon> = {
  bank_refresh: Landmark,
  assistant: Sparkles,
  sorting_rules: Wand2,
  payment_matching: Link2,
  merchant_lookup: Store,
  logos: Image,
  exchange_rates: Coins,
  alerts: Bell,
  assistant_program: Download,
  event_publishing: Radio,
  clean_up: Brush,
}

const BADGE: Record<RunState, { Icon: LucideIcon; tone: string }> = {
  running: { Icon: LoaderCircle, tone: 'bg-muted text-foreground' },
  succeeded: { Icon: CircleCheck, tone: 'bg-status-paid-bg text-status-paid' },
  partial: { Icon: CircleAlert, tone: 'bg-status-stale-bg text-status-stale' },
  failed: { Icon: CircleX, tone: 'bg-status-overdue-bg text-status-overdue' },
  stopped: { Icon: CircleMinus, tone: 'bg-muted text-muted-foreground' },
  interrupted: { Icon: CircleX, tone: 'bg-status-overdue-bg text-status-overdue' },
}

function Badge({ state, words, Icon = BADGE[state].Icon }: { state: RunState; words?: string; Icon?: LucideIcon }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold', BADGE[state].tone)}>
      <Icon aria-hidden className={cn('size-3.5', state === 'running' && 'motion-safe:animate-spin')} />
      {words ?? STATE_WORDS[state]}
    </span>
  )
}

/** The last runs as bars, oldest first: a failed one is taller, so the colour is not the only sign. */
function Bars({ runs }: { runs: JobRun[] }) {
  if (runs.length === 0) return null
  const failed = runs.filter((r) => r.state === 'failed' || r.state === 'interrupted').length
  return (
    <span role="img" aria-label={`Last ${runs.length} runs, ${failed} failed`} className="flex h-5 items-end justify-end gap-0.5">
      {[...runs].reverse().map((r) => (
        <span key={r.id} className={cn('w-1 rounded-sm', r.state === 'failed' || r.state === 'interrupted' ? 'h-5 bg-status-overdue' : r.state === 'succeeded' ? 'h-3 bg-status-paid' : 'h-3 bg-status-stale')} />
      ))}
    </span>
  )
}

/** The bank a run was about. */
function useSubjectName() {
  const me = useMe()
  const connections = useConnections(holds(me.data?.grants, 'connections:read'))
  return (id: string) => connections.data?.find((c) => c.id === id)?.institution.name ?? 'one bank'
}

function RunNow({ job, primary }: { job: Job; primary?: boolean }) {
  const qc = useQueryClient()
  const me = useMe()
  const online = useOnline()
  const start = useSave({ what: `The start of ${job.title}`, mutationFn: () => startJob(job.name), onSettled: () => qc.invalidateQueries({ queryKey: jobsKey }) })
  if (!holds(me.data?.grants, 'jobs:write') || !job.startable) return null
  const why = whyNotRun(job, me.data?.grants)
  return (
    <div className="flex flex-col items-end gap-1">
      <Button variant={primary ? 'default' : 'outline'} size="sm" className="min-h-11 lg:min-h-9" disabled={!!why || !online || start.isPending} title={why || undefined} onClick={() => start.mutate()}>
        <Play aria-hidden className="size-4" />
        <span className="whitespace-nowrap">Run now</span><span className="sr-only">: {job.title}</span>
      </Button>
      {primary && why && <p className="text-right text-xs text-muted-foreground">{why}</p>}
      {start.error && (
        <p role="alert" className="max-w-60 text-right text-xs text-status-error">
          {actionProblem(start.error, 'Check the runs before you try again.')}
        </p>
      )}
    </div>
  )
}

function JobRow({ job, selected }: { job: Job; selected: boolean }) {
  const runs = useJobRuns(job.name, job.running).data ?? []
  const last = job.last_run
  const next = nextRun(job)
  return (
    <li className={cn('flex flex-wrap items-start gap-x-3 gap-y-2 border-t border-border px-4 py-3 first:border-t-0 sm:flex-nowrap sm:items-center', selected && 'bg-secondary')}>
      <IconBox icon={ICON[job.name] ?? ListChecks} />
      <div className="min-w-0 flex-1">
        <h2 className="flex flex-wrap items-center gap-2">
          <Link to="/settings/jobs" search={{ job: job.name }} aria-current={selected ? 'true' : undefined} activeOptions={{ exact: true, includeSearch: true }} className="flex min-h-11 items-center font-semibold underline-offset-4 hover:underline lg:min-h-6">
            {job.title}
          </Link>
          {job.running ? <Badge state="running" /> : job.on === false && !job.can_start ? <Badge state="stopped" words="Off" /> : last && <Badge state={last.state} />}
        </h2>
        <p className="text-small text-muted-foreground">{last ? outcome(last) : job.description}</p>
        <p className="text-xs text-muted-foreground">
          {lastRan(job)}
          {next && (
            <>
              {' · '}
              <span className="font-semibold text-foreground">{job.on === false ? next : `next: ${job.next_run_at ? next : next.toLowerCase()}`}</span>
            </>
          )}
        </p>
      </div>
      {/* On a phone under the words, which keep the row's width. */}
      <div className="flex w-full shrink-0 flex-row-reverse items-center justify-between gap-2 sm:w-auto sm:flex-col sm:items-end sm:gap-1">
        <Bars runs={runs} />
        <RunNow job={job} />
      </div>
    </li>
  )
}

function Fact({ label, children }: { label: string; children: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-small font-semibold">{children}</dd>
    </div>
  )
}

/** The line's values; identifiers are left out, as they say nothing to a reader. */
const attrText = (attrs: Record<string, unknown>) =>
  Object.entries(attrs)
    .filter(([k]) => k !== 'id' && !k.endsWith('_id'))
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' ')

function Log({ run }: { run: JobRun }) {
  const q = useJobLines(run)
  const [problems, setProblems] = useState(false)
  const [copied, setCopied] = useState('')
  const lines = (q.data ?? []).filter((l) => !problems || l.level === 'warn' || l.level === 'error')
  const text = () => lines.map((l) => `${l.at} ${l.level} ${l.message} ${attrText(l.attrs)}`.trim()).join('\n')
  return (
    <section aria-label="Log" className="border-t border-border">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
        <h3 className="font-semibold">Log</h3>
        <div className="flex items-center gap-2">
          <select aria-label="Which lines" className="h-11 rounded-full border border-border bg-surface px-3 text-small lg:h-9" value={problems ? 'problems' : 'all'} onChange={(e) => setProblems(e.target.value === 'problems')}>
            <option value="all">All lines</option>
            <option value="problems">Warnings and errors</option>
          </select>
          <Button variant="outline" size="sm" className="min-h-11 lg:min-h-9" disabled={lines.length === 0} onClick={() => void navigator.clipboard.writeText(text()).then(() => setCopied('Copied'), () => setCopied('Could not copy'))}>
            <Copy aria-hidden className="size-4" />
            Copy
          </Button>
        </div>
      </div>
      <p role="status" className="sr-only">
        {copied}
      </p>
      <QueryState query={q} label="log" stamp="none">
        {() =>
          lines.length === 0 ? (
            <p className="px-4 pb-3 text-small text-muted-foreground">{problems ? 'No warnings or errors in this run.' : 'This run wrote no lines.'}</p>
          ) : (
            <ol className="space-y-2 bg-muted px-4 py-3 font-mono text-xs">
              {lines.map((l) => (
                <li key={l.seq} className="grid grid-cols-[4.5rem_3.5rem_minmax(0,1fr)] gap-2">
                  <time dateTime={l.at} className="text-muted-foreground">
                    {new Date(l.at).toISOString().slice(11, 19)}
                  </time>
                  <span className={l.level === 'error' ? 'text-status-overdue' : l.level === 'warn' ? 'text-status-stale' : 'text-muted-foreground'}>{l.level}</span>
                  <span className="break-words">
                    {l.message} <span className="text-muted-foreground">{attrText(l.attrs)}</span>
                  </span>
                </li>
              ))}
            </ol>
          )
        }
      </QueryState>
    </section>
  )
}

function RunPanel({ job, runId }: { job: Job; runId: string | undefined }) {
  const q = useJobRuns(job.name, job.running)
  const subject = useSubjectName()
  return (
    <QueryState query={q} label="runs" stamp="none">
      {(runs) => {
        const run = runs.find((r) => r.id === runId) ?? runs[0]
        const earlier = runs.filter((r) => r.id !== run?.id)
        return (
          <div className="space-y-4">
            <Card className="overflow-hidden">
              <div className="flex items-start justify-between gap-3 p-4">
                <div className="min-w-0">
                  <h2 className="font-semibold">
                    {job.title}
                    {run?.subject && `: ${subject(run.subject)}`}
                    {run && `, ${formatInstantUtc(run.started_at)}`}
                  </h2>
                  <p className="text-small text-muted-foreground">{job.description}</p>
                </div>
                <RunNow job={job} primary />
              </div>
              {!run ? (
                <p className="border-t border-border p-4 text-small text-muted-foreground">{[lastRan(job), nextRun(job)].filter(Boolean).join('. ')}.</p>
              ) : (
                <>
                  <dl className="grid grid-cols-2 gap-3 px-4 pb-3 sm:grid-cols-4">
                    <Fact label="Started">{formatInstantUtc(run.started_at)}</Fact>
                    <Fact label="Took">{took(run)}</Fact>
                    <Fact label="Started by">{startedBy(run)}</Fact>
                    <Fact label="Next">{nextRun(job)}</Fact>
                  </dl>
                  <p className="flex flex-wrap items-center gap-2 px-4 pb-3 text-small">
                    <Badge state={run.state} />
                    {outcome(run)}
                  </p>
                  <Log run={run} />
                </>
              )}
            </Card>
            {earlier.length > 0 && (
              <Card className="p-4">
                <h2 className="mb-1 font-semibold">Earlier runs</h2>
                <ul>
                  {earlier.map((r) => (
                    <li key={r.id} className="border-t border-border">
                      <Link to="/settings/jobs" search={{ job: job.name, run: r.id }} activeOptions={{ exact: true, includeSearch: true }} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-small hover:underline">
                        <span className="font-semibold">{formatInstantUtc(r.started_at)}</span>
                        <span className="min-w-0 flex-1 text-muted-foreground">
                          {r.subject && subject(r.subject) + ': '}
                          {outcome(r)}
                        </span>
                        <span className="text-muted-foreground">{took(r)}</span>
                        <Badge state={r.state} />
                      </Link>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
        )
      }}
    </QueryState>
  )
}

/** Settings › Background jobs (ADR-0125): what Ledger does on its own, what came of it and when it runs next. */
export function JobsPage() {
  const me = useMe()
  const { job: chosen, run } = useSearch({ strict: false }) as { job?: string; run?: string }
  const q = useJobs()
  return (
    <div>
      <PageHeader title="Background jobs" titleId="settings-title" description="What Ledger does on its own, what came of it, and when it runs next." />
      {chosen && (
        <Link to="/settings/jobs" className="mb-3 flex min-h-11 items-center gap-1 text-small font-semibold text-link xl:hidden">
          <ArrowLeft aria-hidden className="size-4" />
          All jobs
        </Link>
      )}
      <QueryState query={q} label="background jobs" stamp="none">
        {(jobs) => {
          const selected = jobs.find((j) => j.name === chosen) ?? jobs[0]
          return (
            <div className="grid items-start gap-4 xl:grid-cols-2">
              <Card className={cn('overflow-hidden', chosen && 'max-xl:hidden')}>
                <ul aria-label="Jobs">
                  {jobs.map((j) => (
                    <JobRow key={j.name} job={j} selected={j.name === selected?.name} />
                  ))}
                </ul>
              </Card>
              {selected && (
                <div className={cn('min-w-0', !chosen && 'max-xl:hidden')}>
                  <RunPanel key={selected.name} job={selected} runId={run} />
                </div>
              )}
            </div>
          )
        }}
      </QueryState>
      {holds(me.data?.grants, 'settings:read') && <SettingsGroupSection name="jobs" />}
    </div>
  )
}
