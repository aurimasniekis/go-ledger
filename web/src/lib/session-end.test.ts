import { fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { freezePage } from '@/lib/freeze'
import { clearSecretFields, hasUnsaved, holdPage, markSessionOver, noteSave, resetSessionEnd, sessionEnd, withoutSecrets } from '@/lib/session-end'
import secrets from './openapi-secrets.json'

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

describe('what became of a save', () => {
  afterEach(resetSessionEnd)

  /** A form with a typed field and a switch, submitted as a press on its button does. */
  const submitted = () => {
    const $ = page('<form id="f"><input id="a"><button id="s" type="button" role="switch" aria-checked="false"></button></form><button id="again">Send again</button>')
    edit($('a'), 'typed')
    $('f').addEventListener('submit', (e) => e.preventDefault())
    fireEvent.submit($('f'))
    return $
  }
  const unsaved = () => {
    markSessionOver()
    holdPage(() => {})
    return sessionEnd().unsaved
  }

  it('is not confirmed when a second button sent a refused one again', () => {
    const $ = submitted()
    noteSave('POST /x')('refused')
    fireEvent.click($('again'))
    noteSave('POST /x')('lost')
    expect(unsaved()).toBe('sent')
  })

  it('does not lend the refused one’s form to a save somewhere else', () => {
    const $ = submitted()
    noteSave('POST /x')('refused')
    fireEvent.click($('again'))
    noteSave('POST /y')('lost')
    expect(unsaved()).toBe('both')
  })

  it.each([
    ['nothing', () => {}, 'sent'],
    ['a switch', ($: ReturnType<typeof page>) => $('s').setAttribute('aria-checked', 'true'), 'both'],
    ['the text', ($: ReturnType<typeof page>) => edit($('a'), 'typed more'), 'both'],
  ])('compares what is on the form with what was sent: %s changed', (_, change, kind) => {
    const $ = submitted()
    noteSave('POST /x')('lost')
    change($)
    expect(unsaved()).toBe(kind)
  })
})

describe('a refused save and another body to the same place', () => {
  const sent = (first: string, second: string) => {
    resetSessionEnd()
    document.body.innerHTML = '<form><input name="a" value="x"></form>'
    const form = document.querySelector('form')!
    form.dispatchEvent(new Event('submit', { bubbles: true }))
    noteSave('POST /x', undefined, first)('refused')
    return noteSave('POST /x', undefined, second).from
  }

  it('keeps no password, key or code of it: another one counts as the same save', () => {
    const was = { name: 'a', password: 'old', private_key: 'PEM', client_secret: 's', api_key: 'k', creds: 'c', current_code: '1', current_recovery_code: '2' }
    const now = Object.fromEntries(Object.keys(was).map((k) => [k, k === 'name' ? 'a' : 'other']))
    expect(sent(JSON.stringify(was), JSON.stringify(now)).form).toBeDefined()
  })

  // The list is written from the OpenAPI document by a Go test (internal/httpapi/openapi_secrets_test.go).
  it.each(secrets)('removes "%s", which the OpenAPI document marks as secret, also inside another object', (name) => {
    expect(secrets).toContain('private_key')
    const kept = withoutSecrets(JSON.stringify({ name: 'a', [name]: 'SECRET', nested: [{ [name]: 'SECRET' }] }))
    expect(kept).toContain('"name":"a"')
    expect(kept).not.toContain('SECRET')
  })

  it('takes the refused one’s form only for a save that says the same, or more', () => {
    expect(sent('{"name":"a"}', '{"name":"a"}').form).toBeDefined()
    expect(sent('{"name":"a"}', '{"name":"a","confirm":true}').form).toBeDefined()
    expect(sent('{"name":"a"}', '{"name":"b"}').form).toBeUndefined()
  })
})
