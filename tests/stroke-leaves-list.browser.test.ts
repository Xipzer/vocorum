// A short stroke of a trackpad on an iPad: the fingers are up again before the page has answered, and the system
// glides on by itself. Whatever the page changes about the list then is changed under that glide (Xipz, 23 Dec: "scrolling
// still isn't fixed on the iPad": 3 to 10 px a stroke in a chat). So neither the chat nor the channel list is touched.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startFold, type Fold } from './fold-kit.ts'

let f: Fold
let id: string
beforeAll(async () => {
  f = await startFold()
  const thread = await f.demo.kimaki.threads.create({ name: 'Long one' })
  id = thread.id
  for (let i = 0; i < 40; i++) await thread.send(`Row ${i}. ${'words '.repeat(60)}`)
  for (let i = 0; i < 30; i++) await f.demo.kimaki.threads.create({ name: `Thread ${i}` })
}, 120_000)
afterAll(() => f?.stop())

for (const list of ['.chat-history', '.channel-list']) for (const steps of [2, 4]) test(`${list}: a stroke of ${steps} events changes nothing about the list or what it stands in`, async () => {
  const p = await f.page('desktop')
  try {
    // An iPad's answers, on a page that takes a real wheel.
    await p.addInitScript(() => { const media = window.matchMedia.bind(window); window.matchMedia = (q) => media(/hover: hover/.test(q) ? 'not all' : q) })
    await p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })
    await p.reload()
    await f.go(p, `#/c/${id}`)
    const el = p.locator(list)
    await p.locator('.chat-history .message').nth(5).waitFor()
    await p.waitForTimeout(800)
    await el.hover({ position: { x: 120, y: 300 } })
    const up = list === '.chat-history' ? -1 : 1
    await p.waitForTimeout(300)
    await el.evaluate((el) => {
      const seen: string[] = []
      Object.assign(window, { seen })
      const watch = new MutationObserver((all) => { for (const m of all) seen.push(`${m.attributeName} of ${(m.target as Element).className || (m.target as Element).tagName}`) })
      for (let at: Element | null = el; at; at = at.parentElement) watch.observe(at, { attributes: true })
      const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
      Object.defineProperty(Element.prototype, 'scrollTop', { ...own, set(this: Element, v: number) { if (this === el) seen.push('a place written'); own.set!.call(this, v) } })
    })
    const from = await el.evaluate((el) => el.scrollTop)
    for (let i = 0; i < steps; i++) { await p.mouse.wheel(0, up * 20); await p.waitForTimeout(12) }
    // Past the 700 ms after which the bar's colour went back.
    await p.waitForTimeout(1100)
    expect(Math.abs(await el.evaluate((el) => el.scrollTop) - from)).toBe(steps * 20)
    expect(await p.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([])
  } finally { await p.context().close() }
})
