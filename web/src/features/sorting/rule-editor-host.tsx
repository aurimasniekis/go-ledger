import { lazy, Suspense } from 'react'
import { openRule, useOpenRule } from './rule-store'

const RuleEditor = lazy(() => import('./rule-editor').then((m) => ({ default: m.RuleEditor })))

/** Draws the rule editor over whatever page is open. Mounted once, by the shell. */
export function RuleEditorHost() {
  const start = useOpenRule()
  return (
    start && (
      <Suspense fallback={null}>
        <RuleEditor start={start} onClose={() => openRule(null)} />
      </Suspense>
    )
  )
}
