import { useId } from 'react'
import { Switch } from '@/components/switch'
import { useAlertKinds } from '@/features/alerts/api'
import { AlertSettingLink } from '@/features/spending/alert-link'
import { holds, useMe } from '@/lib/auth'

/**
 * Whether the two budget alerts speak of this budget (ADR-0125, mock 2c). The words follow the alert settings: the
 * share that is really set, and that nothing is told while both kinds are switched off.
 */
export function NotifySwitch({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  const id = useId()
  const grants = useMe().data?.grants
  const kinds = useAlertKinds(holds(grants, 'settings:read')).data
  const near = kinds?.find((k) => k.kind === 'budget_near')
  const over = kinds?.find((k) => k.kind === 'budget_over')
  const off = near?.enabled === false && over?.enabled === false
  const share = near?.value != null ? `at ${near.value} %` : 'when it is nearly used'
  const words = near?.enabled === false && !off ? 'when it is over' : over?.enabled === false && !off ? share : `${share} and when it is over`
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <span id={id} className="min-w-0 text-small">
          Tell me {words}
        </span>
        <Switch checked={checked} onChange={onChange} labelledBy={id} describedBy={off ? id + '-off' : undefined} />
      </div>
      {off && (
        <p id={id + '-off'} className="text-xs text-status-stale">
          The budget alerts are switched off for every budget, so nothing is told now.
        </p>
      )}
      <AlertSettingLink kind="budget_near">Change when you are told</AlertSettingLink>
    </div>
  )
}
