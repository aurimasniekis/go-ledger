import { useEffect, useRef, useState } from 'react'
import { useAnnounce } from '@/components/announcer'
import { focusFirstInvalid } from '@/components/form-parts'
import { ApiError } from '@/lib/api'

/**
 * What the sheets that change a versioned object share. The form is about the object it was opened with (`s`): a reload
 * behind it changes nothing, so a save over someone else's change is refused by the server instead of quietly winning.
 * After such a refusal the latest object is taken over; the form keeps only what the person changed, so their edits stay
 * and everything else shows the newer value. A refusal about a field focuses that field (`refused` does it for a
 * problem the form itself found).
 */
export function useSheetForm<S extends object>({ latest, error }: { /** Undefined once the object is gone: the form keeps the last one. */ latest: S | undefined; error: unknown }) {
  const announce = useAnnounce()
  const [s, setS] = useState(latest)
  const [problems, setProblems] = useState(0)
  const formRef = useRef<HTMLFormElement>(null)
  const outdated = error instanceof ApiError && (error.code === 'version_conflict' || error.code === 'setting_pinned')
  if (outdated && latest && latest !== s) setS(latest)
  useEffect(() => {
    if (error || problems) focusFirstInvalid(formRef.current)
  }, [error, problems])
  return {
    s,
    formRef,
    refused: () => setProblems((n) => n + 1),
    saved: (message: string, close: () => void) => {
      announce(message)
      close()
    },
  }
}
