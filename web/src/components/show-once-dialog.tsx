import { useEffect, useState } from 'react'
import { noteSecretRemoved, useSessionEnd, type Removed } from '@/lib/session-end'
import { Download, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Mono } from '@/components/mono'
import { Notice } from '@/components/notice'

/**
 * Shows a secret exactly once: an API token or a set of recovery codes. The parent holds the secret
 * only in its own state while this dialog is open and drops it in onDone, so it cannot be reopened;
 * nothing here writes it to a cache, storage or the URL. Escape and clicks outside do not close it,
 * because a stray key would lose a secret that cannot be shown again; the Done button does.
 */
export function ShowOnceDialog({
  title,
  description,
  lines,
  warning,
  filename,
  kind,
  listLabel,
  returnFocusId,
  onDone,
}: {
  title: string
  description: string
  lines: string[]
  warning?: string | null
  filename: string
  /** What the lines are: it decides what a session that ends says about them. */
  kind: Exclude<Removed, 'setup-key'>
  listLabel: string
  /** The element that gets focus after Done. The control that opened the dialog is usually gone by then; without this, focus falls to the page heading. */
  returnFocusId?: string
  onDone: () => void
}) {
  const [note, setNote] = useState('')
  const text = lines.join('\n')
  // A session that ends takes the secret off the screen (ADR-0036).
  const { over } = useSessionEnd()
  useEffect(() => {
    if (!over) return
    noteSecretRemoved(kind)
    onDone()
  }, [over, onDone, kind])

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setNote('Copied to the clipboard.')
    } catch {
      setNote('Copying failed. Select the text and copy it yourself.')
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    // Revoked on a later tick: some browsers cancel the download if the URL dies during the click.
    setTimeout(() => URL.revokeObjectURL(url), 0)
    setNote('Download started.')
  }

  if (over) return null
  return (
    <Dialog open>
      <DialogContent
        title={title}
        description={description}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          const el = (returnFocusId && document.getElementById(returnFocusId)) || document.querySelector<HTMLElement>('h1')
          if (el) {
            if (!el.matches('a[href],button,input,select,textarea,[tabindex]')) el.setAttribute('tabindex', '-1')
            el.focus()
          }
        }}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <p className="text-sm font-medium">
          This is the only time it is shown. Ledger keeps no copy that can show it again. Close this dialog with the
          Done button once you have stored it.
        </p>
        {warning && (
          <Notice>{warning}</Notice>
        )}
        <ul aria-label={listLabel} className="grid gap-1 rounded-md border border-border bg-muted p-3 sm:grid-cols-2">
          {lines.map((l) => (
            <li key={l}>
              <Mono className="break-all select-all bg-transparent">{l}</Mono>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => void copy()}>
            <Copy aria-hidden className="size-4" />
            Copy
          </Button>
          <Button variant="outline" onClick={download}>
            <Download aria-hidden className="size-4" />
            Download
          </Button>
          <span role="status" className="text-xs text-muted-foreground">
            {note}
          </span>
        </div>
        <div className="flex justify-end">
          <Button onClick={onDone}>
            Done
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
