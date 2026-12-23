import { fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { freezePage } from '@/lib/freeze'
import { clearSecretFields, hasUnsaved } from '@/lib/session-end'

afterEach(() => void (document.body.innerHTML = ''))

const page = (html: string) => {
  document.body.innerHTML = html
  return (id: string) => document.getElementById(id) as HTMLInputElement
}
const edit = (el: HTMLInputElement, value: string) => {
  el.focus()
  el.value = value
}

describe('what counts as typed and unsaved', () => {
  it('counts an edited field of a form, and not one only entered or emptied', () => {
    const $ = page('<form><input id="a" value="old"><textarea id="b"></textarea><select id="c"><option>x</option><option>y</option></select></form>')
    $('a').focus()
    $('b').focus()
    expect(hasUnsaved()).toBe(false)
    edit($('a'), '')
    expect(hasUnsaved()).toBe(false)
    edit($('b'), 'typed')
    expect(hasUnsaved()).toBe(true)
  })

  it('leaves out search boxes, filters and page controls, and secrets', () => {
    const $ = page(
      '<form role="search"><input id="a"></form><form><input id="b" type="search"><input id="c" type="password"><input id="d" autocomplete="one-time-code"><textarea id="e" data-secret></textarea></form><input id="f">',
    )
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) edit($(id), 'typed')
    expect(hasUnsaved()).toBe(false)
  })

  it('empties password, code and key fields through an input event', () => {
    const $ = page('<input id="a" type="password" value="p"><input id="b" autocomplete="one-time-code" value="123456"><input id="c" name="current_recovery_code" value="r"><textarea id="d" data-secret>key</textarea><input id="e" value="kept">')
    const heard = vi.fn()
    document.body.addEventListener('input', heard)
    clearSecretFields()
    expect(['a', 'b', 'c', 'd', 'e'].map((id) => $(id).value)).toEqual(['', '', '', '', 'kept'])
    expect(heard).toHaveBeenCalledTimes(4)
  })
})

describe('a kept page', () => {
  it('lets links and the notice work and nothing else, and is as before once left', () => {
    const $ = page('<button id="b">Save</button><input id="i"><select id="s"></select><a id="a" href="#x">Link</a><div data-session-ended><button id="n">Sign in again</button></div><form id="f"></form>')
    const clicked: string[] = []
    for (const id of ['b', 'a', 'n']) $(id).addEventListener('click', () => clicked.push(id))
    const thaw = freezePage()
    for (const id of ['b', 'a', 'n']) fireEvent.click($(id))
    expect(clicked).toEqual(['a', 'n'])
    expect($('b').disabled).toBe(true)
    expect($('s').disabled).toBe(true)
    expect($('i').readOnly).toBe(true)
    expect($('n').disabled).toBe(false)
    expect(fireEvent.submit($('f'))).toBe(false)
    expect(fireEvent.keyDown($('i'), { key: 'Enter' })).toBe(false)
    expect(fireEvent.keyDown($('i'), { key: 'c', ctrlKey: true })).toBe(true)
    expect(fireEvent.keyDown($('i'), { key: 'Tab' })).toBe(true)
    thaw()
    expect($('b').disabled).toBe(false)
    expect($('i').readOnly).toBe(false)
    fireEvent.click($('b'))
    expect(clicked).toEqual(['a', 'n', 'b'])
  })
})
