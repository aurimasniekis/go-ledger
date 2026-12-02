import { useId, type ComponentProps, type ComponentType, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

/** The B card: a white (navy in dark) surface with a 16 px radius, a hairline border and a soft shadow. */
export function Card({ className, children, ...rest }: ComponentProps<'div'>) {
  return (
    <div className={cn('min-w-0 rounded-card border border-border bg-surface shadow-card', className)} {...rest}>
      {children}
    </div>
  )
}

type IconType = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>

/** A rounded box (32 or 36 px, radius 12) holding a 16 px icon, in front of card and tile titles and list rows. Decorative. */
export function IconBox({ icon: Icon, size = 'sm', className }: { icon: IconType; size?: 'sm' | 'md'; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('grid shrink-0 place-items-center rounded-xl bg-secondary text-secondary-foreground', size === 'sm' ? 'size-8' : 'size-9', className)}
    >
      <Icon aria-hidden className="size-4" />
    </span>
  )
}

/**
 * A card with a heading: a landmark region named by its title (h2 by default, h3 inside another section),
 * an optional icon and count, and a right-hand slot for a "View all" link or a control. The body is padded
 * unless `flush` (for tables and lists that run to the edge).
 */
export function Section({
  title,
  icon,
  count,
  action,
  level = 2,
  flush = false,
  keepAction = false,
  className,
  bodyClassName,
  children,
}: {
  title: ReactNode
  icon?: IconType
  count?: number
  action?: ReactNode
  level?: 2 | 3
  flush?: boolean
  /** Keep the action beside the title while the title has 8rem, letting the title wrap instead (a phone chart's Chart/Table toggle). */
  keepAction?: boolean
  className?: string
  bodyClassName?: string
  children?: ReactNode
}) {
  const id = useId()
  const H = level === 2 ? 'h2' : 'h3'
  return (
    <section aria-labelledby={id} className={cn('min-w-0 rounded-card border border-border bg-surface shadow-card', !flush && 'p-4 sm:p-5', className)}>
      {/* The action wraps under the title when both do not fit (320 px at 200 % text); otherwise it sits on the right. With
          keepAction the title wraps first and the action moves under it only when the title would have less than 8rem
          (rem grows with the text size, so this also holds at 200 % text). */}
      <div className={cn('@container mb-3 flex flex-wrap items-center gap-2', flush && 'px-4 pt-4 sm:px-5 sm:pt-5')}>
        {icon && <IconBox icon={icon} />}
        <H id={id} className={cn('text-heading font-semibold', keepAction && 'min-w-[min(8rem,100%)] flex-1')}>
          {title}
          {count !== undefined && (
            <>
              {' '}
              <span className="ml-1 font-medium text-muted-foreground">{count}</span>
            </>
          )}
        </H>
        {action && <div className="ml-auto flex items-center gap-2 text-xs">{action}</div>}
      </div>
      <div className={bodyClassName}>{children}</div>
    </section>
  )
}

/** The quiet text link in a card header ("View all ›", "Accounts ›"); for a router Link, use `cardLinkClass` and add the chevron. */
export const cardLinkClass =
  'inline-flex items-center gap-0.5 rounded-sm font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
export function CardLink({ className, children, ...rest }: ComponentProps<'a'>) {
  return (
    <a className={cn(cardLinkClass, className)} {...rest}>
      {children}
      <ChevronRight aria-hidden className="size-3.5" />
    </a>
  )
}
