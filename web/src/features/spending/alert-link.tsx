import { useQuery } from '@tanstack/react-query'
import { Bell } from 'lucide-react'
import { apiFetch } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'

/**
 * A link to an alert's setting (budget_near, contract_ending): the alert itself belongs to the alerts, and the link is
 * shown only where the server has that alert and the person may read its setting.
 */
export function AlertSettingLink({ kind, children }: { kind: 'budget_near' | 'contract_ending'; children: string }) {
  const grants = useMe().data?.grants
  const found = useQuery({
    queryKey: ['alert-setting', kind],
    enabled: holds(grants, 'settings:read'),
    retry: false,
    queryFn: ({ signal }) => apiFetch(`/api/v1/settings/alert_kinds.${kind}`, { signal }),
  })
  if (!found.isSuccess) return null
  return (
    <a href="/settings/alerts" className="inline-flex min-h-6 items-center gap-1.5 text-small font-medium text-link underline">
      <Bell aria-hidden className="size-3.5" />
      {children}
    </a>
  )
}
