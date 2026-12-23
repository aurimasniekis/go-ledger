/** The sign-in page itself, however its address is written: routes match case-insensitively and ignore a trailing slash. */
export const isSignInPath = (pathname: string) => /^\/sign-in\/*$/i.test(pathname)

// Browsers read a backslash as a slash and drop control characters, so `/\` and `/<tab>/` lead to another host.
const hostile = (s: string) => [...s].some((c) => c === '\\' || c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)

/**
 * Where to go after signing in: only an address inside Ledger, else Home. The path is judged as a browser resolves it and
 * with every encoding undone, because the router decodes it too.
 */
export function safeRedirect(r: string | undefined): string {
  if (!r?.startsWith('/') || hostile(r)) return '/'
  const here = 'http://ledger.invalid'
  try {
    const url = new URL(r, here)
    let path = url.pathname
    for (let before = ''; before !== path; ) {
      before = path
      path = decodeURIComponent(path)
    }
    if (url.origin !== here || path.startsWith('//') || hostile(path) || isSignInPath(path)) return '/'
    return url.pathname + url.search + url.hash
  } catch {
    return '/'
  }
}
