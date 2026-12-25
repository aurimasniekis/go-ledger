import { useEffect, useRef } from 'react'

/** Whether the component is still on screen, for what runs after a request: it must not move a person who has left. */
export function useOnPage() {
  const on = useRef(true)
  useEffect(() => {
    on.current = true
    return () => void (on.current = false)
  }, [])
  return on
}
