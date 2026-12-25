import { cn } from '@/lib/utils'

/**
 * A placeholder block while data loads (spec 2.9: skeletons, not spinners). It is decorative: pair it with a status
 * text for screen readers (LoadingState, or an sr-only "Loading …" in a role="status" region). The pulse runs only
 * when the user has not asked for reduced motion.
 */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden data-skeleton className={cn('block max-w-full rounded-md bg-skeleton motion-safe:animate-pulse', className)} />
}
