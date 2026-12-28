import { describe, expect, it } from 'vitest'
import { barRoom } from './bar-room'

describe("the top bar's room for Ghost mode's button", () => {
  it.each([
    ['1440 px', 1128, 16, 'words'],
    ['1280 px at 200 % text', 976, 32, 'none'],
    ['1440 px at 200 % text', 1136, 32, 'icon'],
    ['1024 px at 150 % text', 796, 24, 'none'],
    ['not laid out', 0, 16, 'words'],
  ])('at %s', (_, width, fontSize, room) => expect(barRoom(width, fontSize)).toBe(room))
})
