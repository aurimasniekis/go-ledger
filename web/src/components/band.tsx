import type { ComponentType, ReactNode } from 'react'
import { Eye, EyeOff, OctagonX } from 'lucide-react'
import { cn } from '@/lib/utils'

type IconType = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>

const BAND = {
  neutral: 'border-border bg-surface text-foreground',
  error: 'border-status-error bg-status-error-bg text-status-error',
  stale: 'border-status-stale bg-status-stale-bg text-status-stale',
}
/** A band above the content it is about: a failed apply, a pending restart, or that the page is read-only. */
export function Band({ tone = 'error', icon: Icon = OctagonX, title, children, action, className }: { tone?: keyof typeof BAND; icon?: IconType; title: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div role={tone === 'error' ? 'alert' : 'note'} className={cn('mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-[min(1rem,5vw)] py-3', BAND[tone], className)}>
      <div className="flex min-w-[min(14rem,100%)] flex-1 items-start gap-[min(0.625rem,2.6vw)]">
        {/* The icon stops growing with the text on a narrow screen: the words need the room. */}
        <Icon aria-hidden className="mt-0.5 size-[min(1rem,6vw)] shrink-0" />
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="text-sm font-semibold">{title}</p>
          {children && <div className="mt-0.5 text-small text-foreground">{children}</div>}
        </div>
      </div>
      {action}
    </div>
  )
}

/** Shown in place of every control when the caller may read a page but not change it. */
export function ReadOnlyBand({ grant, what = 'these settings' }: { grant: string; what?: string }) {
  return (
    <Band tone="neutral" icon={Eye} title={'You can read ' + what + ' but not change them.'}>
      Changing needs the <span className="font-mono text-xs">{grant}</span> grant.
    </Band>
  )
}

/** Shown in place of the data the caller may not read: a whole page's, or the part named by the words passed in. */
export function NoReadBand({ grant, what, children }: { grant: string; what: string; children?: ReactNode }) {
  return (
    <Band tone="neutral" icon={EyeOff} title={'You cannot read ' + what + '.'}>
      Reading needs the <span className="font-mono text-xs">{grant}</span> grant.{children && <> {children}</>}
    </Band>
  )
}
