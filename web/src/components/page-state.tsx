import { useId, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Breadcrumb } from '@/components/breadcrumb'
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
 */
export function PageState({
  title,
  titleId,
  back,
  description,
  children,
}: {
  title: string
  titleId?: string
  back?: Back
  description?: ReactNode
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
      <PageHeader titleId={id} title={title} description={description} />
      {children}
    </section>
  )
}
