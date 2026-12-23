/** What a session's browser says about itself, in words. Only what the text states: a part that cannot be told is left out. */
export interface Agent {
  /** "Firefox 146 on Linux", or the part that can be told, or "Unknown browser". */
  label: string
  phone: boolean
}

// The product each browser adds to its text. One that Chromium browsers share (Chrome, Safari) counts only when no other product is named.
const OWN: [RegExp, string][] = [
  [/\b(?:Edg|EdgA|EdgiOS)\/(\d+)/, 'Edge'],
  [/\bOPR\/(\d+)/, 'Opera'],
  [/\bSamsungBrowser\/(\d+)/, 'Samsung Internet'],
  [/\bFxiOS\/(\d+)/, 'Firefox'],
  [/\bCriOS\/(\d+)/, 'Chrome'],
]
const SHARED = new Set(['Mozilla', 'AppleWebKit', 'Chrome', 'HeadlessChrome', 'Safari', 'Version', 'Mobile', 'Gecko', 'Firefox'])

function browserOf(ua: string): string | undefined {
  for (const [re, name] of OWN) {
    const m = re.exec(ua)
    if (m) return name + ' ' + m[1]
  }
  // Another product is a browser or an app this list does not know: calling it Chrome or Safari would be a guess. So is "wv", a page inside an app.
  if ([...ua.matchAll(/([A-Za-z][\w.-]*)\/[\w.]+/g)].some((m) => !SHARED.has(m[1]!)) || /; wv\)/.test(ua)) return undefined
  const firefox = /\bFirefox\/(\d+)/.exec(ua)
  if (firefox) return 'Firefox ' + firefox[1]
  const chrome = /\b(?:Headless)?Chrome\/(\d+)/.exec(ua)
  if (chrome) return 'Chrome ' + chrome[1]
  const safari = /\(.*(?:Macintosh|iPhone|iPad).*\bVersion\/(\d+).*\bSafari\//.exec(ua)
  return safari ? 'Safari ' + safari[1] : undefined
}

function systemOf(ua: string): string | undefined {
  // The narrower name first: an iPhone also says "like Mac OS X", and Android says Linux.
  const known: [RegExp, string][] = [
    [/\biPhone\b/, 'iPhone'],
    [/\biPad\b/, 'iPad'],
    [/\bAndroid\b/, 'Android'],
    [/\bCrOS\b/, 'ChromeOS'],
    [/\bWindows NT\b/, 'Windows'],
    [/\bMacintosh\b/, 'Mac'],
    [/\bLinux\b/, 'Linux'],
  ]
  return known.find(([re]) => re.test(ua))?.[1]
}

export function describeAgent(ua: string): Agent {
  const browser = browserOf(ua)
  const system = systemOf(ua)
  return {
    label: browser && system ? browser + ' on ' + system : (browser ?? system ?? 'Unknown browser'),
    phone: system === 'iPhone' || system === 'iPad' || system === 'Android',
  }
}
