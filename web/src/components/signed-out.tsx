import { useEffect, useRef, type ReactNode } from 'react'
import { CalendarCheck, Info, OctagonX } from 'lucide-react'
import { Card } from '@/components/card'
import { GhostToggle, ThemeToggle } from '@/components/shell/top-bar'
import { cn } from '@/lib/utils'

/** The signed-out top row: the Ghost mode and theme toggles in the corner where the signed-in top bar has it; below lg the brand beside it. */
export function SignedOutHeader() {
  return (
    <header className="@container flex flex-wrap items-center justify-between gap-[min(0.75rem,3vw)]">
      <Brand className="lg:invisible" />
      <div className="ml-auto flex gap-2">
        <GhostToggle />
        <ThemeToggle />
      </div>
    </header>
  )
}

/** Mark and name: over the card from lg, in the top row below it. Not a link: signed out there is nowhere else to go. */
function Brand({ className }: { className?: string }) {
  return (
    <p className={cn('flex items-center justify-center gap-[min(0.75rem,3vw)] text-page-sm font-semibold tracking-tight', className)}>
      {/* Large text on a 320 px phone leaves room for the name and the toggle only. */}
      <span aria-hidden className="grid size-[min(2.75rem,14vw)] shrink-0 place-items-center @max-[10rem]:hidden rounded-xl bg-primary text-primary-foreground shadow-card">
        <CalendarCheck className="size-[55%]" />
      </span>
      Ledger
    </p>
  )
}

/**
 * The one layout of every page without a session: brand, then one card. The column starts at a fixed place, so the
 * heading does not move between steps or when a message appears.
 */
export function SignedOutPage({ title, lead, children }: { title: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[25rem] space-y-6 pt-[min(1.5rem,3vh)] pb-8 lg:pt-[clamp(1rem,8vh,5rem)]">
      <Brand className="max-lg:hidden" />
      <Card className="space-y-5 px-[min(1.5rem,6vw)] py-6 sm:px-8 sm:py-8">
        <div>
          <h1 className="text-page-sm font-semibold tracking-tight focus:outline-none lg:text-page">{title}</h1>
          {lead && <p className="mt-1 text-sm text-muted-foreground">{lead}</p>}
        </div>
        {children}
      </Card>
    </div>
  )
}

/** While Ledger asks who is signed in: no card, so a signed-in person does not see a sign-in page flash by. */
export function SignedOutWait({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[25rem] space-y-6 pt-[min(1.5rem,3vh)] lg:pt-[clamp(1rem,8vh,5rem)]">
      <Brand className="max-lg:hidden" />
      <p role="status" className="text-sm lg:text-center text-muted-foreground">
        {children}
      </p>
    </div>
  )
}

/** The page's message about the attempt. An error is an alert and may take the focus; a note is quiet. */
export function Message({ tone, takeFocus = false, id, children }: { tone: 'note' | 'error'; takeFocus?: boolean; id?: string; children: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (takeFocus) ref.current?.focus()
  }, [takeFocus, children])
  const Icon = tone === 'error' ? OctagonX : Info
  return (
    <div
      ref={ref}
      id={id}
      role={tone === 'error' ? 'alert' : 'status'}
      tabIndex={takeFocus ? -1 : undefined}
      className={cn(
        'flex flex-wrap items-start gap-x-2.5 gap-y-1 rounded-xl border px-[min(0.75rem,3vw)] py-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        tone === 'error' ? 'border-status-error bg-status-error-bg text-status-error' : 'border-border bg-muted text-foreground',
      )}
    >
      <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', tone === 'note' && 'text-muted-foreground')} />
      <span className="min-w-[min(9rem,100%)] flex-1 [overflow-wrap:anywhere]">{children}</span>
    </div>
  )
}
