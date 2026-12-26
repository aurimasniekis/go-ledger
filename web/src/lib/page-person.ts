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

/** The id of the person this tab held last, in the tab's own storage: it outlasts a reload and a trip to the identity provider. */
export const TAB_KEY = 'ledger.tab-person'

/** The owner of an address that is nobody's. */
const NOBODY = 'nobody'

let person: string | null = null
let tabPerson: string | null = null
let gone = false
// The stored id could not be written: what it says is old, and acting on it would replace every new page again.
let unreliable = false

/** This page is being replaced: it sends nothing and asks nothing. */
export const pageGone = () => gone

/** The id in the browser's storage, or null when there is none or storage is refused. */
export function markedPerson(): string | null {
  if (unreliable) return null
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
    unreliable = true
    try {
      localStorage.removeItem(PERSON_KEY)
    } catch {
      // Left as it is; this page no longer reads it.
    }
  }
}

function heldByTab(): string | null {
  try {
    return tabPerson ?? sessionStorage.getItem(TAB_KEY)
  } catch {
    return tabPerson
  }
}

function remember(id: string) {
  tabPerson = id
  try {
    sessionStorage.setItem(TAB_KEY, id)
  } catch {
    // Storage refused: the tab remembers until it is reloaded.
  }
}

function hold(id: string) {
  person = id
  remember(id)
}

/**
 * Whose an address kept for after sign-in is: the person the tab held last and the one the browser did, when they are the
 * same or only one is known. When they differ it may be either's, so it is nobody's: no user id matches, all get Home.
 */
export function wayBackOwner(): string | null {
  const tab = heldByTab()
  const browser = markedPerson()
  return tab !== null && browser !== null && tab !== browser ? NOBODY : (tab ?? browser)
}

/**
 * The tab takes the owner of its way back for the one it held, also over a later one, so that the address single sign-on
 * returns to, which is a new document, is checked against it.
 */
export function keepForWayBack(owner: string) {
  remember(owner)
}

function replacePage() {
  gone = true
  // At once: the new page takes a moment to arrive, and this one is not for the person now signed in.
  document.body.style.display = 'none'
  document.title = 'Ledger'
  newPage.load()
}

/** The id of the user this page holds, which its requests name to the server; null before and after it holds one. */
export const heldPerson = () => person

/** The server refused a request as made for another user than is signed in: what the browser's storage did not tell. */
export function anotherPersonSignedIn() {
  if (!gone) replacePage()
}

/** False once this page is not for whoever is signed in. Read before each request and after its answer. */
export function stillThisPersons(): boolean {
  const marked = markedPerson()
  if (!gone && person !== null && marked !== null && marked !== person) replacePage()
  return !gone
}

/**
 * The server says `id` is signed in: from the session check, or a sign-in on this page. False when the page holds
 * another person's session, or an address other than Home that the tab kept from somebody else (a sign-in's way back may
 * hold what they searched for), and is then replaced. `markedBefore` is what markedPerson() said when the request went out:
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
  if (markedBefore !== undefined && marked !== null && marked !== markedBefore && marked !== id) {
    replacePage()
    return false
  }
  const before = heldByTab()
  hold(id)
  mark(id)
  // Home holds nothing of anybody's, and leaving it be ends the matter also when the tab's storage cannot be written.
  if (before !== null && before !== id && window.location.pathname !== '/') {
    replacePage()
    return false
  }
  return true
}

/** The person's data has been dropped from this page (sign-out, an ended session): the next one may be anybody. */
export function releasePerson() {
  person = null
}

/** For tests, which share one module between pages. */
export function resetPagePerson() {
  person = null
  tabPerson = null
  gone = false
  unreliable = false
  document.body.style.display = ''
}

// Told at once, so an idle tab does not keep showing the earlier person; a page brought back by Back is checked too.
window.addEventListener('storage', (e) => {
  if (e.key === PERSON_KEY) stillThisPersons()
})
window.addEventListener('pageshow', () => void stillThisPersons())
