import { PageHeader } from '@/components/page-header'
import { holds, useMe } from '@/lib/auth'
import { SettingsGroupSection } from './group-page'

/** Settings › Merchants and logos (ADR-0125): where names and logos of merchants come from, and the switch for icons. */
export function MerchantSettingsPage() {
  const grants = useMe().data?.grants
  const integrations = holds(grants, 'integrations:read')
  return (
    <div>
      <PageHeader title="Merchants and logos" description="Where the names and logos of merchants come from, and how categories look." />
      {integrations && <SettingsGroupSection name="merchant_enrichment" legend />}
      {integrations && <SettingsGroupSection name="logos" />}
      {holds(grants, 'settings:read') && <SettingsGroupSection name="appearance" />}
    </div>
  )
}
