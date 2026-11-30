import { useId, type ComponentProps, type ComponentType, type ReactNode } from 'react'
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

/** A small rounded square holding a 16 px icon, as in front of B's card and tile titles. Decorative. */
export function IconTile({ icon: Icon, className }: { icon: IconType; className?: string }) {
  return (
    <span aria-hidden className={cn('grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-secondary-foreground', className)}>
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
  className?: string
  bodyClassName?: string
  children?: ReactNode
}) {
  const id = useId()
  const H = level === 2 ? 'h2' : 'h3'
  return (
    <section aria-labelledby={id} className={cn('min-w-0 rounded-card border border-border bg-surface shadow-card', !flush && 'p-4 sm:p-5', className)}>
      <div className={cn('mb-3 flex items-center gap-2', flush && 'px-4 pt-4 sm:px-5 sm:pt-5')}>
        {icon && <IconTile icon={icon} />}
        <H id={id} className="text-heading font-semibold">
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

/** The quiet text link in a card header ("View all", "Accounts"); for a router Link, use `cardLinkClass`. */
export const cardLinkClass =
  'rounded-sm font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
export function CardLink({ className, ...rest }: ComponentProps<'a'>) {
  return <a className={cn(cardLinkClass, className)} {...rest} />
}
