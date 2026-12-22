import { useEffect, useRef, useState } from 'react'
import { useAnnounce } from '@/components/announcer'
import { focusFirstInvalid } from '@/components/form-parts'
import { ApiError } from '@/lib/api'
import type { SettingsMeta } from './types'

/**
 * What the provider and task sheets share. The form is about the values it was opened with: a reload behind it changes
 * nothing, so a save over someone else's change is refused by the server instead of quietly winning. After such a
 * refusal the latest values are taken over and what the person typed stays. A refusal about a field focuses that field.
 */
export function useSheetForm<S extends SettingsMeta>({ latest, error }: { latest: S; error: unknown }) {
  const announce = useAnnounce()
  const [s, setS] = useState(latest)
  const formRef = useRef<HTMLFormElement>(null)
  const outdated = error instanceof ApiError && (error.code === 'version_conflict' || error.code === 'setting_pinned')
  if (outdated && latest !== s) setS(latest)
  useEffect(() => {
    if (error) focusFirstInvalid(formRef.current)
  }, [error])
  return {
    s,
    formRef,
    saved: (message: string, close: () => void) => {
      announce(message)
      close()
    },
  }
}
