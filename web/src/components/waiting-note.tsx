/**
 * Under a form in a dialog while its save has not left the browser, so that "Deleting…" is not read as under way. With `room`
 * its line is kept free before the press, so that nothing under it moves when the note appears.
 */
export function WaitingNote({ show, room = false }: { show: boolean; room?: boolean }) {
  if (!show && !room) return null
  return (
    <p role={show ? 'status' : undefined} aria-hidden={!show || undefined} className={show ? 'text-sm text-muted-foreground' : 'invisible text-sm'}>
      Waiting for the network: this try has not been sent yet.
    </p>
  )
}
