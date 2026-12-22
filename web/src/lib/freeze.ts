// Makes a kept page read-only (lib/session-end): text can be read, selected and copied, links can be followed, and
// nothing else does anything. Done on the document, so it holds for every page and dialog without each one saying so.

/** What keeps working: the notice itself, and links. */
const NOTICE = '[data-session-ended]'
const allowed = (t: EventTarget | null) => t instanceof Element && !!t.closest(NOTICE + ', a[href]')
const inNotice = (t: EventTarget | null) => t instanceof Element && !!t.closest(NOTICE)
const MOVES = new Set(['Tab', 'Shift', 'Control', 'Meta', 'Alt', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'])

const DISABLE = 'button, select, input[type="checkbox"], input[type="radio"], input[type="file"]'
const READONLY = 'input, textarea'

function block(e: Event) {
  e.preventDefault()
  e.stopImmediatePropagation()
}

export function freezePage(): () => void {
  const undo = new Map<Element, 'disabled' | 'readonly'>()
  const lock = () => {
    for (const el of document.querySelectorAll<HTMLButtonElement>(DISABLE)) {
      if (el.disabled || el.closest(NOTICE)) continue
      el.disabled = true
      undo.set(el, 'disabled')
    }
    for (const el of document.querySelectorAll<HTMLInputElement>(READONLY)) {
      if (el.readOnly || el.disabled) continue
      el.readOnly = true
      undo.set(el, 'readonly')
    }
    // Every control that now holds a value to copy looks the same (index.css).
    undo.forEach((_, el) => !el.matches('button') && el.setAttribute('data-frozen', ''))
  }
  const handlers: [string, (e: Event) => void][] = [
    ['click', (e) => !allowed(e.target) && block(e)],
    ['dblclick', (e) => !allowed(e.target) && e.stopImmediatePropagation()],
    // Not prevented, so text can still be selected; stopped, so no menu opens and no dialog takes it as a click outside.
    ['pointerdown', (e) => !allowed(e.target) && e.stopImmediatePropagation()],
    ['submit', block],
    [
      'keydown',
      (e) => {
        const k = e as KeyboardEvent
        // Escape is not the notice's: let through, it would reach the dialog the notice is in, and close it with the text.
        if (MOVES.has(k.key) || (k.key !== 'Escape' && inNotice(k.target)) || (k.key === 'Enter' && allowed(k.target))) return
        // The browser's own shortcuts (copy, select all, reload) work; the app's do not see them.
        if (k.ctrlKey || k.metaKey || k.altKey || /^F\d+$/.test(k.key)) return e.stopImmediatePropagation()
        block(e)
      },
    ],
  ]
  handlers.forEach(([type, h]) => window.addEventListener(type, h, true))
  document.documentElement.setAttribute('data-session-held', '')
  lock()
  // A render may add a control, or take a lock off one.
  const obs = new MutationObserver(lock)
  obs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'readonly'] })
  return () => {
    obs.disconnect()
    handlers.forEach(([type, h]) => window.removeEventListener(type, h, true))
    undo.forEach((attr, el) => {
      el.removeAttribute(attr)
      el.removeAttribute('data-frozen')
    })
    document.documentElement.removeAttribute('data-session-held')
  }
}
