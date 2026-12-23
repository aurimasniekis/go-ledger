// Whose page this is (ADR-0117). Somebody else can sign in from another tab of the same browser: the session cookie is
// theirs from then on, and nothing answers 401. A page holds one person's data and typed text, so it must show and send
// nothing once another person is signed in. It is not emptied piece by piece: it is replaced by a new one.

/** The id of the person signed in last, as the browser's tabs tell each other. Only the id: no name, nothing typed. */
export const PERSON_KEY = 'ledger.person'

/** Loads a new page at Home; the old address may hold what the earlier person typed. A function so tests can replace it. */
export const newPage = {
  load() {
    window.location.replace('/')
  },
}

let person: string | null = null
let gone = false

/** This page is being replaced: it sends nothing and asks nothing. */
export const pageGone = () => gone

/** The id in the browser's storage, or null when there is none or storage is refused. */
export function markedPerson(): string | null {
  try {
    return localStorage.getItem(PERSON_KEY)
  } catch {
    return null
  }
}

function mark(id: string) {
  try {
    if (markedPerson() !== id) localStorage.setItem(PERSON_KEY, id)
  } catch {
    // Storage refused: another person is still noticed from the session check.
  }
}

function replacePage() {
  gone = true
  // At once: the new page takes a moment to arrive, and this one is not for the person now signed in.
  document.body.style.display = 'none'
  document.title = 'Ledger'
  newPage.load()
}

/** False once this page is not for whoever is signed in. Read before each request and after its answer. */
export function stillThisPersons(): boolean {
  const marked = markedPerson()
  if (!gone && person !== null && marked !== null && marked !== person) replacePage()
  return !gone
}

/**
 * The server says `id` is signed in: from the session check, or a sign-in on this page. False when the page holds
 * another person's session, and is then replaced. `markedBefore` is what markedPerson() said when the request went out:
 * when somebody signed in meanwhile, the answer is about the earlier session.
 */
export function adoptPerson(id: string, markedBefore?: string | null): boolean {
  if (gone) return false
  if (person !== null && person !== id) {
    mark(id)
    replacePage()
    return false
  }
  const marked = markedPerson()
  if (markedBefore !== undefined && marked !== markedBefore && marked !== id) {
    replacePage()
    return false
  }
  person = id
  mark(id)
  return true
}

/** The person's data has been dropped from this page (sign-out, an ended session): the next one may be anybody. */
export function releasePerson() {
  person = null
}

/** For tests, which share one module between pages. */
export function resetPagePerson() {
  person = null
  gone = false
  document.body.style.display = ''
}

// Told at once, so an idle tab does not keep showing the earlier person; a page brought back by Back is checked too.
window.addEventListener('storage', (e) => {
  if (e.key === PERSON_KEY) stillThisPersons()
})
window.addEventListener('pageshow', () => void stillThisPersons())
