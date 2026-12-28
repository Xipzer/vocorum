// A name in Polish, Turkish, Vietnamese, Russian or Greek is drawn in the app's own font from its first letter to its last. Its other
// letters are files of their own (01-tokens-base.css), and a page in English fetches none of them.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

const NAMES = { 'latin-ext': 'Zażółć gęślą jaźń, příliš žluťoučký, ağaç ışığı, Ștefan, Győr', vietnamese: 'Nguyễn Thị Thảo, Đặng Hữu Trường', cyrillic: 'Щедрый объём, їжак, Љубица', greek: 'Ξένη Ωμέγα, πρώτη φορά' }

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(() => f?.stop())

test.skipIf(!behaviour)(`each part of the font comes with the first letter that needs it, ${engine}`, async () => {
  const p = await f.page('desktop')
  const parts = () => p.evaluate(async () => {
    await document.fonts.ready
    const faces = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((rule) => rule instanceof CSSFontFaceRule).map((rule) => rule.cssText)
    const file = (range: string) => faces.find((text) => range === 'U+0-10FFFF' ? /inter-latin-wght/.test(text) : new RegExp(range.split(',')[0]!.replace('+', '\\+0*'), 'i').test(text))?.match(/inter-([\w-]+)-wght/)?.[1]
    return [...document.fonts].filter((face) => /Inter Variable/.test(face.family) && face.status !== 'unloaded').map((face) => file(face.unicodeRange) ?? face.unicodeRange).sort()
  })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.message').first().waitFor()
    expect(await parts()).toEqual(['latin'])
    const had = ['latin']
    for (const [part, name] of Object.entries(NAMES)) {
      const { id } = await f.demo.website.send(name)
      await p.locator(`#m-${id} .paragraph`, { hasText: name }).waitFor()
      had.push(part)
      await expect.poll(parts, { message: name }).toEqual([...had].sort())
      if (engine !== 'chromium') continue
      const cdp = await p.context().newCDPSession(p)
      await cdp.send('DOM.enable')
      await cdp.send('CSS.enable')
      const { root } = await cdp.send('DOM.getDocument'), { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `#m-${id} .paragraph` })
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
      expect(fonts.filter((font) => !font.isCustomFont).map((font) => `${font.familyName}: ${font.glyphCount}`), name).toEqual([])
      await cdp.detach()
    }
  } finally { await p.context().close() }
}, 60_000)

// Safari's engine on a Mac measured the space of equal digits, which was narrower, and drew the usual one: twenty words on, the last
// letter stood half outside its box.
test.skipIf(!behaviour)('equal digits are of one width and leave the space between two words as it is', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const wide = await p.evaluate(async () => {
      await document.fonts.ready
      const probe = document.createElement('span')
      document.body.append(probe)
      const of = (text: string, digits: string) => {
        probe.style.cssText = `position: absolute; white-space: pre; font: 400 12px var(--font); font-variant-numeric: ${digits}`
        probe.textContent = text
        return probe.getBoundingClientRect().width
      }
      const space = (digits: string) => (of('a a a a a a a a a', digits) - of('aaaaaaaaa', digits)) / 8
      return { equal: space('tabular-nums'), usual: space('normal'), one: of('1111', 'tabular-nums'), zero: of('0000', 'tabular-nums') }
    })
    expect(wide.equal).toBeCloseTo(wide.usual, 2)
    expect(wide.one).toBeCloseTo(wide.zero, 2)
  } finally { await p.context().close() }
}, 60_000)
