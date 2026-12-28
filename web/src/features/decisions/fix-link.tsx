import { Link } from '@tanstack/react-router'
import { holds } from '@/lib/auth'
import type { Fix } from './run-words'

/** A link to where the reason can be fixed, only for someone who may open it. */
export function FixLink({ fix, grants }: { fix?: Fix; grants: readonly string[] | undefined }) {
  if (!fix || !holds(grants, fix.grant)) return null
  return (
    <Link to={fix.to} search={fix.search ?? {}} className="rounded-sm font-medium text-link underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      {fix.label}
    </Link>
  )
}
