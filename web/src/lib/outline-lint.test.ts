import { ESLint } from 'eslint'
import { expect, it } from 'vitest'

// The lint rule of eslint.config.js against outline-none beside a focus-visible outline (no ring is drawn then).
const eslint = new ESLint()
const flagged = async (code: string) => {
  const [result] = await eslint.lintText(code, { filePath: 'src/lib/probe.tsx' })
  return result!.messages.some((m) => m.message.startsWith('outline-none cancels'))
}

it.each([
  "const c = 'focus:outline-none focus-visible:outline-2'",
  "const c = 'outline-none focus-visible:outline-2 focus-visible:outline-ring'",
  "const c = 'focus-visible:outline-hidden focus-visible:-outline-2'",
  'const c = `outline-none ${x} focus-visible:outline-2`',
  "const c = cn('rounded-md outline-none', on && 'focus-visible:outline-2')",
])('refuses %s', async (code) => expect(await flagged(code)).toBe(true), 30_000)

it.each([
  "const c = 'focus:outline-none'",
  "const c = 'outline-none focus-visible:ring-2'",
  "const c = 'focus-visible:outline-2 focus-visible:outline-ring'",
  "const c = cn('outline-none', 'data-[highlighted]:bg-muted')",
])('allows %s', async (code) => expect(await flagged(code)).toBe(false), 30_000)
