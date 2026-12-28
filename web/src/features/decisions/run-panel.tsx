import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Section } from '@/components/card'
import { useOptimisticSave } from '@/lib/optimistic-save'
import { holds } from '@/lib/auth'
import { runKey, stopRun } from './api'
import { FixLink } from './fix-link'
import { fewerWords, outcomeWords, reason, refusalFix, TASK_WORD } from './run-words'
import type { SuggestionRun } from './types'

const DISMISSED = 'ledger.suggestion-run.dismissed'
const dismissed = () => {
  try {
    return sessionStorage.getItem(DISMISSED)
  } catch {
    return null
  }
}

/** A run's progress with Stop, then its result in words. It is the server's run, so a reload shows it again. */
export function RunPanel({ run, grants, offline }: { run: SuggestionRun; grants: readonly string[] | undefined; offline: boolean }) {
  const [hidden, setHidden] = useState(dismissed)
  const stop = useOptimisticSave<string, SuggestionRun>({
    what: 'The stop of asking for suggestions',
    queryKey: [...runKey, 'latest'],
    mutationFn: stopRun,
    messages: { saved: 'Stopping after the question in hand.' },
  })
  const going = run.state !== 'finished'
  if (!going && hidden === run.id) return null
  const planned = run.tasks.reduce((n, t) => n + (t.stopped && t.done === 0 ? 0 : t.planned), 0)
  const done = Math.min(planned, run.tasks.reduce((n, t) => n + t.done, 0))
  const whole = run.tasks.every((t) => t.stopped === 'completed')
  return (
    <Section title={going ? 'Asking for suggestions' : whole ? 'Finished asking' : 'Asking ended early'}>
      <div className="mt-2 space-y-2 text-small" data-testid="run-panel">
        {going && (
          <>
            <p>
              {done} of {planned} questions dealt with.
            </p>
            <div role="progressbar" aria-label="Asking for suggestions" aria-valuemin={0} aria-valuemax={planned} aria-valuenow={done} className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-primary" style={{ width: (planned > 0 ? (100 * done) / planned : 0) + '%' }} />
            </div>
          </>
        )}
        <ul className="space-y-1.5">
          {run.tasks.map((t) => {
            const why = t.stopped && t.stopped !== 'completed' ? reason(t.task, t.stopped) : undefined
            const fewer = fewerWords(t, going)
            return (
              <li key={t.task} className="[overflow-wrap:anywhere]">
                {/* A task that never started says only why. */}
                {why && t.done === 0 && t.asked === 0 ? TASK_WORD[t.task] + ': nothing was asked.' : outcomeWords(t)}
                {why && (
                  <>
                    {' '}
                    {why.text} {/* A refusal below links to where it is put right. */}
                    {!(t.stopped === 'provider_failing' && t.refusal) && <FixLink fix={why.fix} grants={grants} />}
                  </>
                )}
                {fewer && ' ' + fewer}
                {t.refusal && (
                  <span className="mt-1 block">
                    {t.refusal.message} <FixLink fix={refusalFix(t.refusal)} grants={grants} />
                  </span>
                )}
              </li>
            )
          })}
        </ul>
        {stop.phase === 'failed' && (
          <p role="alert" className="text-status-error">
            The stop is not confirmed: {stop.error?.message}
          </p>
        )}
        {going ? (
          holds(grants, 'decisions:write') && (
            <Button variant="outline" size="sm" disabled={offline || run.state === 'stopping' || stop.phase === 'pending'} onClick={() => stop.save(run.id)}>
              {run.state === 'stopping' ? 'Stopping…' : 'Stop'}
            </Button>
          )
        ) : (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              try {
                sessionStorage.setItem(DISMISSED, run.id)
              } catch {
                // Without storage it is hidden until the next load.
              }
              setHidden(run.id)
            }}
          >
            Dismiss
          </Button>
        )}
      </div>
      {/* Said once when it changes, not at every step. */}
      <p role="status" className="sr-only">
        {going ? '' : 'Asking for suggestions ended. ' + run.tasks.map((t) => outcomeWords(t) + (t.refusal ? ' ' + t.refusal.message : '')).join(' ')}
      </p>
    </Section>
  )
}
