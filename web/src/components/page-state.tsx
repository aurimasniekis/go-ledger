import { useId, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Breadcrumb } from '@/components/breadcrumb'
import { Notice } from '@/components/notice'
import { PageHeader } from '@/components/page-header'

/** The list a record or a sub-page belongs to: its back link. */
export interface Back {
  to: string
  label: string
}

/** The trail of every page under Settings. */
export const SETTINGS_BACK: Back = { to: '/admin/settings', label: 'Settings' }

/**
 * What a page shows in place of itself while it is loading, was not found or could not be loaded: the back link and the
 * heading where the loaded page has them, then the panel (one of state-panels, which starts below the shell's top bar).
 * A page never shows such a panel on its own.
 *
 * A page whose heading comes with its data passes the loaded page through here too, so the back link and the h1 stay
 * the same elements from loading to loaded, and focus on them is kept.
 */
export function PageState({
  title,
  titleId,
  back,
  description,
  loading = false,
  children,
}: {
  title: ReactNode
  titleId?: string
  back?: Back
  description?: ReactNode
  /** The page is still loading, so this heading is not yet the settled one (PageHeader's `pending`). */
  loading?: boolean
  children?: ReactNode
}) {
  const own = useId()
  const id = titleId ?? own
  return (
    <section aria-labelledby={id}>
      {back && (
        <Breadcrumb>
          <Link to={back.to}>{back.label}</Link>
        </Breadcrumb>
      )}
      <PageHeader titleId={id} title={title} description={description} pending={loading} />
      {children}
    </section>
  )
}

/** Why a page is not shown to this person, in the place of its content and below the shell's top bar. */
export function NoAccess({ children }: { children: ReactNode }) {
  return (
    <div data-state-panel className="clear-both">
      <Notice role="alert">{children}</Notice>
    </div>
  )
}
