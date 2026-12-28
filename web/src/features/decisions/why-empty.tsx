import { RUN_TASKS, useRunPreview } from './api'
import { FixLink } from './fix-link'
import { count, reason, TASK_WORD } from './run-words'

/** Why nothing waits for review, as far as the server can say (ADR-0120). */
export function WhyEmpty({ grants, onAsk }: { grants: readonly string[] | undefined; onAsk?: () => void }) {
  const preview = useRunPreview(null, true)
  const tasks = preview.data?.tasks
  if (!tasks) return <span className="block">Suggestions appear here when a model proposes a category or labels.</span>
  const blocked = RUN_TASKS.flatMap((name) => tasks.filter((t) => t.task === name && t.state !== 'ready'))
  const open = preview.data!.transactions
  return (
    <>
      {blocked.map((t) => {
        const why = reason(t.task, t.state as Exclude<typeof t.state, 'ready'>)
        return (
          <span key={t.task} className="block">
            {TASK_WORD[t.task]}: {why.text} <FixLink fix={why.fix} grants={grants} />
          </span>
        )
      })}
      {blocked.length < tasks.length && (
        <span className="block">
          Nothing new since the last bank refresh. New transactions are asked about by themselves
          {open > 0 ? '; ' + count(open, 'older one') + ' can still be asked about.' : ', and none of the stored ones is left to ask about.'}
        </span>
      )}
      {open > 0 && onAsk && (
        <button type="button" onClick={onAsk} className="mt-1 rounded-sm font-medium text-link underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11">
          Choose which to ask about
        </button>
      )}
    </>
  )
}
