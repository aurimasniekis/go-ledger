import { describe, expect, it } from 'vitest'
import { isULID, ULID } from '@/lib/ulid'

// resource.ValidID (internal/domain/resource/resource.go): 26 upper-case Crockford base32 characters, first 0-7.
describe('isULID', () => {
  it('accepts a canonical ULID whose first character is 0-7', () => {
    for (const id of ['01HZX3K8M2N4P6Q8R0S2T4V6W8', '00000000000000000000000000', '7ZZZZZZZZZZZZZZZZZZZZZZZZZ', '7' + '0'.repeat(25), '1ABCDEFGHJKMNPQRSTVWXYZ234']) {
      expect(isULID(id), id).toBe(true)
    }
  })

  it('refuses a first character above 7, which the server refuses too (8-9, A-Z)', () => {
    for (const first of ['8', '9', 'A', 'B', 'H', 'Z']) {
      const id = first + '0'.repeat(25)
      expect(isULID(id), id).toBe(false)
    }
  })

  it('refuses lower case, the ambiguous I, L, O and U, and any other shape', () => {
    const base = '01HZX3K8M2N4P6Q8R0S2T4V6W8'
    for (const bad of [
      base.toLowerCase(),
      base.slice(0, 25) + 'I',
      base.slice(0, 25) + 'L',
      base.slice(0, 25) + 'O',
      base.slice(0, 25) + 'U',
      base.slice(0, 25),
      base + 'A',
      '',
      ' ' + base.slice(1),
      'not-a-merchant',
      '01HZX3K8M2N4P6Q8R0S2T4V6W8\n',
    ]) {
      expect(isULID(bad), JSON.stringify(bad)).toBe(false)
    }
  })

  it('refuses values that are not strings', () => {
    for (const v of [undefined, null, 1, ['01HZX3K8M2N4P6Q8R0S2T4V6W8'], { id: '01HZX3K8M2N4P6Q8R0S2T4V6W8' }]) {
      expect(isULID(v)).toBe(false)
    }
  })

  it('is the one pattern the address params and the merchant filter share', () => {
    expect(ULID.source).toBe('^[0-7][0-9A-HJKMNP-TV-Z]{25}$')
  })
})
