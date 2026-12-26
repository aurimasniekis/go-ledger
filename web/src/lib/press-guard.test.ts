import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRESS_GUARD_MS, guardSpot } from './press-guard'

const spot = { left: 10, right: 110, top: 20, bottom: 60 }
let button: HTMLButtonElement
let pressed: ReturnType<typeof vi.fn<() => void>>

/** A press as the browser sends it; `detail` 0 is a click from the keyboard or a screen reader. */
function press(x: number, y: number, on: Element = button) {
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) on.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 }))
}

beforeEach(() => {
  vi.useFakeTimers()
  button = document.body.appendChild(document.createElement('button'))
  pressed = vi.fn<() => void>()
  button.addEventListener('click', pressed)
})
afterEach(() => {
  vi.runAllTimers()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('guardSpot', () => {
  it('swallows a press on the spot for a moment, and no longer', () => {
    guardSpot(spot)
    press(50, 40)
    vi.advanceTimersByTime(PRESS_GUARD_MS - 1)
    press(50, 40)
    expect(pressed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    press(50, 40)
    expect(pressed).toHaveBeenCalledTimes(1)
  })

  it('leaves a press anywhere else, the keyboard and a screen reader alone', () => {
    guardSpot(spot)
    press(200, 40)
    press(50, 100)
    button.click()
    expect(pressed).toHaveBeenCalledTimes(3)
  })

  it('swallows the whole of a press that began in time, however late its click comes', () => {
    guardSpot(spot)
    const at = { bubbles: true, cancelable: true, clientX: 50, clientY: 40, detail: 1 }
    button.dispatchEvent(new MouseEvent('pointerdown', at))
    vi.advanceTimersByTime(PRESS_GUARD_MS * 2)
    button.dispatchEvent(new MouseEvent('click', at))
    expect(pressed).not.toHaveBeenCalled()
    press(50, 40)
    expect(pressed).toHaveBeenCalledTimes(1)
  })

  it('swallows a press that was already down on the spot, and not one that was over or elsewhere', () => {
    const at = (x: number) => ({ bubbles: true, cancelable: true, clientX: x, clientY: 40, detail: 1 })
    button.dispatchEvent(new MouseEvent('pointerdown', at(50)))
    guardSpot(spot)
    button.dispatchEvent(new MouseEvent('pointerup', at(50)))
    button.dispatchEvent(new MouseEvent('click', at(50)))
    expect(pressed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(PRESS_GUARD_MS)
    // Down elsewhere, and a press already lifted: neither is on its way to the spot.
    button.dispatchEvent(new MouseEvent('pointerdown', at(200)))
    guardSpot(spot)
    button.dispatchEvent(new MouseEvent('pointerup', at(200)))
    button.dispatchEvent(new MouseEvent('click', at(200)))
    press(200, 40)
    vi.advanceTimersByTime(PRESS_GUARD_MS)
    guardSpot(spot)
    button.dispatchEvent(new MouseEvent('click', at(50)))
    expect(pressed).toHaveBeenCalledTimes(3)
  })

  it('lets a notification that came since be pressed, not one that was already there and moved into the spot', () => {
    const toast = () => {
      const li = document.body.appendChild(document.createElement('li'))
      li.setAttribute('data-toast', '')
      const b = li.appendChild(document.createElement('button'))
      b.addEventListener('click', pressed)
      return b
    }
    const older = toast()
    guardSpot(spot)
    press(50, 40, older)
    expect(pressed).not.toHaveBeenCalled()
    press(50, 40, toast())
    expect(pressed).toHaveBeenCalledTimes(1)
  })

  it("lets a notification's Dismiss be pressed, and guards nothing for a box without a size", () => {
    document.body.innerHTML = '<ol><li data-toast=""><button data-dismiss="">x</button></li></ol>'
    const dismiss = document.querySelector('button')!
    dismiss.addEventListener('click', pressed)
    guardSpot(spot)
    press(50, 40, dismiss)
    guardSpot({ left: 0, right: 0, top: 0, bottom: 0 })
    press(0, 0, dismiss)
    expect(pressed).toHaveBeenCalledTimes(2)
  })
})
