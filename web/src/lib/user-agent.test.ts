import { describe, expect, it } from 'vitest'
import { describeAgent } from './user-agent'

const KIT = 'AppleWebKit/537.36 (KHTML, like Gecko)'
const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)'

describe('describeAgent', () => {
  it.each([
    ['Firefox 146 on Linux', false, 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0'],
    ['Firefox 146 on Windows', false, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0'],
    ['Firefox 146 on Android', true, 'Mozilla/5.0 (Android 16; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0'],
    ['Firefox 146 on iPhone', true, IOS + ' FxiOS/146.0 Mobile/15E148 Safari/605.1.15'],
    ['Safari 26 on iPhone', true, IOS + ' Version/26.1 Mobile/15E148 Safari/604.1'],
    ['Safari 26 on Mac', false, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15'],
    ['Chrome 143 on Windows', false, `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${KIT} Chrome/143.0.0.0 Safari/537.36`],
    ['Chrome 143 on Android', true, `Mozilla/5.0 (Linux; Android 10; K) ${KIT} Chrome/143.0.0.0 Mobile Safari/537.36`],
    ['Chrome 143 on ChromeOS', false, `Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${KIT} Chrome/143.0.0.0 Safari/537.36`],
    ['Chrome 143 on Linux', false, `Mozilla/5.0 (X11; Linux x86_64) ${KIT} HeadlessChrome/143.0.0.0 Safari/537.36`],
    ['Edge 143 on Windows', false, `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${KIT} Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0`],
    ['Opera 125 on Mac', false, `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${KIT} Chrome/141.0.0.0 Safari/537.36 OPR/125.0.0.0`],
    ['Samsung Internet 29 on Android', true, `Mozilla/5.0 (Linux; Android 10; K) ${KIT} SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`],
  ])('%s', (label, phone, ua) => {
    expect(describeAgent(ua)).toEqual({ label, phone })
  })

  it('shows the part that can be told, and never names a browser it does not know after one it does', () => {
    expect(describeAgent(`Mozilla/5.0 (X11; Linux x86_64) ${KIT} Chrome/143.0.0.0 Safari/537.36 Vivaldi/7.7`).label).toBe('Linux')
    expect(describeAgent('Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0 SeaMonkey/2.53').label).toBe('Linux')
    expect(describeAgent(`Mozilla/5.0 (Linux; Android 16; Pixel 9; wv) ${KIT} Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36`).label).toBe('Android')
    expect(describeAgent('Mozilla/5.0 (Unlisted) Gecko/20100101 Firefox/146.0').label).toBe('Firefox 146')
  })

  it('says Unknown browser when neither can be told', () => {
    for (const ua of ['', 'curl/8.17.0', 'TestBrowser/1.0', 'Mozilla/5.0']) expect(describeAgent(ua)).toEqual({ label: 'Unknown browser', phone: false })
  })
})
