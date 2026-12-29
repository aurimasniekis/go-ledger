import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { api } from '@/lib/auth'

export type RunState = 'running' | 'succeeded' | 'partial' | 'failed' | 'stopped' | 'interrupted'

export interface JobRun {
  id: string
  job: string
  /** What the run was about, such as a bank connection; null for a job as a whole. */
  subject: string | null
  trigger: 'schedule' | 'refresh' | 'person' | 'startup'
  state: RunState
  counts: Record<string, number>
  error_code: string | null
  started_by: { kind: string; user_id: string | null; via: string }
  started_at: string
  ended_at: string | null
}

export interface Job {
  name: string
  title: string
  description: string
  when: string
  running: boolean
  startable: boolean
  can_start: boolean
  needs_count: boolean
  /** What starting it needs besides jobs:write. */
  needs_grants: string[]
  /** Whether it is switched on; null for a job that cannot be switched off. */
  on: boolean | null
  last_run: JobRun | null
  last_looked_at: string | null
  next_run_at: string | null
}

export interface JobLine {
  seq: number
  level: string
  message: string
  attrs: Record<string, unknown>
  at: string
}

export const jobsKey = ['jobs'] as const
const POLL_MS = 2000

const items = <T,>(path: string, signal: AbortSignal) => apiFetch<{ items: T[] }>(api(path), { signal }).then((p) => p.items)

/** Every job, read again while one is running. */
export function useJobs() {
  return useQuery({
    queryKey: [...jobsKey, 'list'],
    queryFn: ({ signal }) => items<Job>('/jobs', signal),
    refetchInterval: (q) => (q.state.data?.some((j) => j.running) ? POLL_MS : false),
  })
}

/** The newest runs of one job. */
export function useJobRuns(job: string, running: boolean) {
  return useQuery({
    queryKey: [...jobsKey, 'runs', job, running],
    queryFn: ({ signal }) => items<JobRun>(`/jobs/${encodeURIComponent(job)}/runs?limit=12`, signal),
    placeholderData: (last) => last,
  })
}

export function useJobLines(run: JobRun | undefined) {
  return useQuery({
    enabled: !!run,
    queryKey: [...jobsKey, 'lines', run?.id, run?.state],
    queryFn: ({ signal }) => items<JobLine>(`/job-runs/${encodeURIComponent(run!.id)}/lines?limit=200`, signal),
  })
}

export const startJob = (job: string) => apiFetch<unknown>(api(`/jobs/${encodeURIComponent(job)}/runs`), { method: 'POST', json: {} })
