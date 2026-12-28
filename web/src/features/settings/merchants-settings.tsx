import { PageHeader } from '@/components/page-header'
import { SettingsGroupSection } from './group-page'

/** Settings › Merchants and logos (ADR-0125): where names and logos of merchants come from. */
export function MerchantSettingsPage() {
  return (
    <div>
      <PageHeader title="Merchants and logos" description="Where the names and logos of merchants come from." />
      <SettingsGroupSection name="merchant_enrichment" />
    </div>
  )
}
