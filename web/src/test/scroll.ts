import { act } from '@testing-library/react'

// jsdom lays nothing out, so it has no IntersectionObserver. This one says what a test says: nothing is near the screen
// until it calls scrollToEnd(). As in a browser, a new observer is told at once (in a task of its own) where its target is.
let near = false
const watching = new Set<TestObserver>()

class TestObserver {
  private targets = new Set<Element>()
  constructor(private callback: IntersectionObserverCallback) {}
  private tell(targets: Element[]) {
    setTimeout(() => {
      const seen = targets.filter((t) => this.targets.has(t) && t.isConnected)
      if (seen.length) act(() => this.callback(seen.map((target) => ({ target, isIntersecting: near }) as IntersectionObserverEntry), this as unknown as IntersectionObserver))
    }, 0)
  }
  observe(target: Element) {
    this.targets.add(target)
    watching.add(this)
    this.tell([target])
  }
  unobserve(target: Element) {
    this.targets.delete(target)
  }
  disconnect() {
    this.targets.clear()
    watching.delete(this)
  }
  takeRecords() {
    return []
  }
  again() {
    this.tell([...this.targets])
  }
}

export function installScroll() {
  near = false
  watching.clear()
  window.IntersectionObserver = TestObserver as unknown as typeof IntersectionObserver
}

/** The end of every list comes near the screen, and stays there until scrollAway(). */
export function scrollToEnd() {
  near = true
  for (const w of watching) w.again()
}

export function scrollAway() {
  near = false
}
