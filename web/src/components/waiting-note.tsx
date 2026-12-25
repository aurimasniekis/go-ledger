/** Under a form in a dialog while its save has not left the browser, so that "Deleting…" is not read as under way. */
export function WaitingNote({ show }: { show: boolean }) {
  return show ? (
    <p role="status" className="text-sm text-muted-foreground">
      Waiting for the network: this try has not been sent yet.
    </p>
  ) : null
}
