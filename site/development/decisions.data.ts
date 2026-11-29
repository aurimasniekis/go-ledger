import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

// Reads every ADR under docs/decisions at build time (the site's own copy of the index never goes stale).
const dir = fileURLToPath(new URL('../../docs/decisions/', import.meta.url))
const blob = 'https://github.com/aurimasniekis/go-ledger/blob/main/docs/decisions/'

export interface Adr {
  number: string
  title: string
  status: string
  url: string
}

declare const data: Adr[]
export { data }

export default {
  watch: [dir + '*.md'],
  load(): Adr[] {
    const out: Adr[] = []
    for (const file of readdirSync(dir).sort()) {
      const m = /^(\d{4})-.+\.md$/.exec(file)
      if (!m || m[1] === '0000') continue
      const text = readFileSync(join(dir, file), 'utf8')
      const title = /^# ADR-\d{4}: (.+)$/m.exec(text)?.[1] ?? file
      const status = /^Status:\s*(\w[\w -]*)/m.exec(text)?.[1]?.trim() ?? ''
      out.push({ number: 'ADR-' + m[1], title, status, url: blob + file })
    }
    return out
  },
}
