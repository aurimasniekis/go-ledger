import { PageHeader } from '@/components/page-header'
import { AssistantSettingsCard } from '@/features/assistant/settings-card'
import { holds, useMe } from '@/lib/auth'
import { SettingsGroupSection } from './group-page'

/** Settings › Assistant (ADR-0125, mock 5b): its state and consent, what it may do, and what Ledger learns from your choices. */
export function AssistantSettingsPage() {
  const grants = useMe().data?.grants
  const integrations = holds(grants, 'integrations:read')
  return (
    <div>
      <PageHeader title="Assistant" description="Who names and sorts your transactions, and what Ledger learns from your choices." />
      {integrations && <AssistantSettingsCard />}
      {integrations && <SettingsGroupSection name="assistant" title="Connection and limits" legend />}
      {holds(grants, 'settings:read') && <SettingsGroupSection name="learning" />}
    </div>
  )
}
