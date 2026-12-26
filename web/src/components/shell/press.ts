// An action of the command palette is a button that a page already has, marked with data-command. The palette goes to that
// page and presses it, so the action asks, opens and saves exactly as the button does, and is off where the button is off.

const OVER = '[role="dialog"], [role="alertdialog"], [role="menu"]'
/** How long a page may take to show its button. */
const WAIT_MS = 15_000

let stop = () => {}

/** Gives up a press that is still waiting for its button. */
export const forgetPress = () => stop()

/**
 * Presses the button for `command` once `here` says its page is shown and the button is there and on. It gives up when
 * the person does something else meanwhile, so that no form opens later by surprise. A question about unsaved changes on
 * the way there is not something else. A page that leaves its button out says why in `data-command-off` and `data-why`:
 * `off` is given those words.
 */
export function pressWhenShown(command: string, here: () => boolean, off: (why: string) => void) {
  stop()
  const look = () => {
    if (!here()) return
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-command="' + command + '"]')]
    // It is already at it (Refresh all): pressing again afterwards would do it twice.
    if (document.querySelector(OVER) || buttons.some((b) => b.getAttribute('aria-busy') === 'true')) return stop()
    const why = buttons.length === 0 && document.querySelector('[data-command-off="' + command + '"]')?.getAttribute('data-why')
    if (why) {
      stop()
      return off(why)
    }
    const button = buttons.find((b) => !b.disabled)
    if (!button) return
    stop()
    // The focus comes back here when what it opens is closed.
    button.focus({ preventScroll: true })
    button.click()
  }
  const input = (e: Event) => {
    if (e instanceof KeyboardEvent && e.repeat) return
    if (here() || !document.querySelector('[role="alertdialog"]')) stop()
  }
  const watch = new MutationObserver(look)
  const timer = setTimeout(() => stop(), WAIT_MS)
  stop = () => {
    watch.disconnect()
    clearTimeout(timer)
    document.removeEventListener('keydown', input, true)
    document.removeEventListener('pointerdown', input, true)
    stop = () => {}
  }
  watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'data-command'] })
  document.addEventListener('keydown', input, true)
  document.addEventListener('pointerdown', input, true)
  look()
}
