import { useContext, type ComponentType, type ReactNode } from 'react'
import { Inbox, OctagonX, RefreshCw } from 'lucide-react'
import { useSessionEnd } from '@/lib/session-end'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/status-badge'
import { Skeleton } from '@/components/skeleton'
import { ApiError } from '@/lib/api'
import { formatInstant } from '@/lib/format'
import { OfflineSaid, isNetworkError } from '@/lib/connection'

/**
 * The shared states of any screen that shows server data: loading, empty, stale, disconnected and failed.
 * Each says what happened and what to do next.
 * Status is a badge (icon plus words), never colour alone. Roles: loading and stale are "status" (polite),
 * failed and disconnected are "alert". None of them moves focus.
 *
 * A panel with a box of its own starts below the shell's floated top bar (`clear-both`), so the bar never lies on it,
 * however tall the bar is (large text). A page that shows one in place of itself puts its heading over it (PageState).
 */

export function LoadingState({ label, className = '' }: { label: string; className?: string }) {
  return (
    <div data-state-panel role="status" aria-busy="true" className={`clear-both space-y-2 rounded-md border border-border bg-surface p-4 ${className}`}>
      <p className="text-muted-foreground">Loading {label}…</p>
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-4 w-1/2" />
    </div>
  )
}

/**
 * Nothing to show yet, with the next step (B, spec 2.4): centred, a muted icon in a round well, a short title, one
 * line of explanation and one primary action. The heading level fits the page (h2 under the page title, h3 inside a
 * section). `bare` drops the card chrome when it already sits inside a Section.
 */
export function EmptyState({
  title,
  children,
  action,
  level = 3,
  id,
  icon: Icon = Inbox,
  bare = false,
}: {
  title: ReactNode
  children?: ReactNode
  action?: ReactNode
  level?: 2 | 3
  id: string
  icon?: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
  bare?: boolean
}) {
  const H = level === 2 ? 'h2' : 'h3'
  return (
    <section
      data-state-panel={bare ? undefined : true}
      aria-labelledby={id}
      className={cn(
        'flex flex-col items-center px-4 py-8 text-center',
        !bare && 'clear-both rounded-card border border-border bg-surface shadow-card',
      )}
    >
      <span aria-hidden className="mb-3 grid size-12 place-items-center rounded-full bg-muted text-muted-foreground">
        <Icon aria-hidden className="size-6" />
      </span>
      <H id={id} className="text-sm font-semibold">
        {title}
      </H>
      {children && <div className="mt-1 max-w-prose text-small text-muted-foreground">{children}</div>}
      {action && <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div>}
    </section>
  )
}

function Retry({ onRetry, label = 'Try again' }: { onRetry: () => void; label?: string }) {
  return (
    <Button type="button" variant="outline" size="sm" onClick={onRetry}>
      <RefreshCw aria-hidden className="size-4" />
      {label}
    </Button>
  )
}

/** A server's message with its full stop, so what follows it (the reference) does not run into it. */
const asSentence = (s: string) => (/[.!?…]$/.test(s) ? s : s + '.')

/** What stands in a part's place while the shell's one box says why nothing loads, with its "Try again" (OfflineSaid). */
function NotLoaded({ children }: { children: ReactNode }) {
  return <p className="py-2 text-small text-muted-foreground">{children}</p>
}

/**
 * Something that could not be read. It never says that nothing was changed: the read changed nothing, but the panel can stand
 * under "X was added." or after a save whose answer was lost (C-UI-FAILED-2). Quiet (spec v2 2.4): the
 * human title ("Balance not loaded") with the error icon leads at body size; the technical detail (the server's
 * message, the reference) is small and muted under it. `bare` drops the box when it already sits inside a card.
 */
export function FailedState({
  title,
  error,
  onRetry,
  children,
  bare = false,
  polite = false,
}: {
  title: string
  error?: Error | null
  onRetry?: () => void
  children?: ReactNode
  bare?: boolean
  /** For something loaded beside what the person is doing: it is said, but never over an answer to what they did. */
  polite?: boolean
}) {
  const api = error instanceof ApiError ? error : null
  if (useContext(OfflineSaid) && isNetworkError(error)) return <NotLoaded>{asSentence(title)} {children}</NotLoaded>
  return (
    <div data-state-panel={bare ? undefined : true} role={polite ? 'status' : 'alert'} className={cn('space-y-2', !bare && 'clear-both rounded-xl border border-border bg-surface p-4')}>
      {/* Never narrower than its longest word, so no word is broken: where the word does not fit beside the icon (320 px at
          200 % text) the title goes under it. */}
      <p className="flex min-w-min flex-wrap items-center gap-2 text-sm font-semibold">
        <OctagonX aria-hidden className="size-4 shrink-0 text-status-error" />
        <span className="flex-1 basis-[min-content] font-semibold">{title}</span>
      </p>
      {children && <p className="text-small text-muted-foreground">{children}</p>}
      <p className="text-xs break-words text-muted-foreground">
        {asSentence(error?.message || 'The request failed.')}
        {api?.requestId ? (
          <>
            {' '}
            Reference <code className="break-all">{api.requestId}</code>.
          </>
        ) : null}
      </p>
      {onRetry && <Retry onRetry={onRetry} />}
    </div>
  )
}

/** The server or a provider cannot be reached. What is already on screen is the last data that loaded. */
export function DisconnectedState({
  what = 'the server',
  children,
  brief,
  onRetry,
}: {
  what?: string
  children?: ReactNode
  /** What is missing, without the reason: said instead of `children` while the shell's offline box gives it. */
  brief?: ReactNode
  onRetry?: () => void
}) {
  if (useContext(OfflineSaid)) return <NotLoaded>{brief ?? children ?? 'Not loaded.'}</NotLoaded>
  return (
    <div data-state-panel role="alert" className="clear-both space-y-2 rounded-md border border-border-control bg-surface p-4">
      <StatusBadge status="disconnected" />
      <p className="text-sm font-medium">Cannot reach {what}.</p>
      <p className="text-sm">
        {children ?? 'Data already on screen is the last that loaded and may be out of date. Changes cannot be saved until the connection is back.'}
      </p>
      {onRetry && <Retry onRetry={onRetry} />}
    </div>
  )
}

/** Earlier data is still shown because a refresh failed: say how old it is. */
export function StaleNotice({
  label,
  updatedAt,
  onRetry,
  offline = false,
}: {
  label: string
  updatedAt: number
  onRetry: () => void
  offline?: boolean
}) {
  // On a page kept after its session ended the notice says why nothing loads, and there is nothing to try again.
  if (useSessionEnd().over) return null
  return (
    <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <StatusBadge status={offline ? 'disconnected' : 'stale'} />
      <span>
        Could not refresh {label}; showing data from <time dateTime={new Date(updatedAt).toISOString()}>{formatInstant(updatedAt)}</time>.
      </span>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </p>
  )
}
