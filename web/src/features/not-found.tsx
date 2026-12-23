import { Link, useCanGoBack, useRouter } from '@tanstack/react-router'
import { SearchX } from 'lucide-react'
import { PageHeader } from '@/components/page-header'
import { EmptyState } from '@/components/state-panels'
import { Button } from '@/components/ui/button'

/** Any address without a page, behind the session gate like every other page: signed out it asks for the sign-in first. */
export function NotFoundPage() {
  const router = useRouter()
  const back = useCanGoBack()
  return (
    <>
      <PageHeader title="Page not found" />
      <EmptyState
        id="no-page"
        level={2}
        icon={SearchX}
        title="This address does not match any page in Ledger"
        action={
          <>
            <Button asChild>
              <Link to="/">Go to Home</Link>
            </Button>
            {back && (
              <Button type="button" variant="outline" onClick={() => router.history.back()}>
                Go back
              </Button>
            )}
          </>
        }
      >
        Check the address for a typing mistake, or use the navigation to find the page.
      </EmptyState>
    </>
  )
}
