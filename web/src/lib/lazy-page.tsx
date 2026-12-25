import { useEffect, useState, type ComponentType } from 'react'
import { LoadingState, FailedState } from '@/components/state-panels'
import { PageState, type Back } from '@/components/page-state'

/**
 * A route's page in a chunk of its own (ADR-0108). The router calls `preload` when a link is pointed at and again before
 * it shows the route, so the page is normally there on the first render and nothing flashes.
 *
 * Unlike the router's lazyRouteComponent, a chunk that cannot be fetched (offline, or a server that was upgraded) never
 * reloads the document by itself: that would throw away the data the app still holds. The page says what happened and
 * offers to try again.
 */
export function lazyPage(load: () => Promise<ComponentType>, { title, back }: { title?: string; back?: Back } = {}) {
  let page: ComponentType | undefined
  let pending: Promise<void> | undefined
  const preload = () =>
    (pending ??= load()
      .then(
        (c) => {
          page = c
        },
        () => {}, // told on the page, when it is shown
      )
      .finally(() => {
        pending = undefined
      }))

  function LazyPage() {
    const [state, setState] = useState<'loading' | 'failed' | 'ready'>(page ? 'ready' : 'loading')
    // An earlier preload may have failed (a link pointed at while offline): showing the page always tries once more.
    useEffect(() => {
      if (state !== 'loading') return
      let shown = true
      void preload().then(() => shown && setState(page ? 'ready' : 'failed'))
      return () => {
        shown = false
      }
    }, [state])
    if (page) {
      const Page = page
      return <Page />
    }
    return (
      <PageState back={back} title={title ?? (state === 'failed' ? 'Page not loaded' : 'Loading')} loading={state !== 'failed'}>
        {state === 'failed' ? (
          <FailedState title="This page could not be loaded" onRetry={() => setState('loading')} error={new Error('Check the connection. If Ledger was just upgraded, reload the page.')} />
        ) : (
          <LoadingState label="the page" />
        )}
      </PageState>
    )
  }
  return Object.assign(LazyPage, { preload })
}
