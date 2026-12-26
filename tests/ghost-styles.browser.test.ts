// Phones: the copy of a chat that lies beneath the one sliding in, or slides off over it, has the app's looks from its
// first frame, in the engine of an iPhone too. There a style sheet given to it before it stood on the page counted for
// nothing at first, and as a chat slid in from a link he saw bare words and buttons beneath it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!ready)('the copy of a chat has its looks in every frame, as another slides in and as Back slides it off', async () => {
  const ids: string[] = []
  for (const name of ['Garden plan', 'Harvest notes']) {
    const c = await f.demo.kimaki.threads.create({ name })
    for (let i = 0; i < 25; i++) await c.send(`Tray ${i}`)
    ids.push(c.id)
  }
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    // The copy's own tree is closed: here it is open, to be looked into.
    await p.addInitScript(() => {
      const w = window as unknown as { roots: ShadowRoot[]; seen: string[] }, attach = Element.prototype.attachShadow
      w.roots = []
      w.seen = []
      Element.prototype.attachShadow = function (how) {
        const root = attach.call(this, { ...how, mode: 'open' })
        w.roots.push(root)
        return root
      }
      const look = () => {
        for (const root of w.roots) {
          const app = root.host.isConnected && root.host.matches('.chat-ghost') && root.querySelector('.app')
          if (app) w.seen.push(getComputedStyle(app).display)
        }
        requestAnimationFrame(look)
      }
      look()
    })
    await f.go(p, `#/c/${ids[0]}`)
    const row = p.locator('.app > .chat .message', { hasText: 'Tray 24' })
    await row.waitFor()
    const real = await p.locator('body > * .app, .app').first().evaluate((el) => getComputedStyle(el).display)
    const seen = async () => {
      await p.waitForFunction(() => (window as unknown as { seen: string[] }).seen.length > 0 && !document.querySelector('.chat-ghost'))
      return [...new Set(await p.evaluate(() => (window as unknown as { seen: string[] }).seen.splice(0)))]
    }
    await p.evaluate((h) => { location.hash = h }, `#/c/${ids[1]}`)
    expect(await seen(), 'beneath the one that slides in').toEqual([real])
    await p.locator('.app > .chat .chat-header button').first().click()
    expect(await seen(), 'on its way off').toEqual([real])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('the copy of a page going off its chat is the page itself, also where a rule stands in another', async () => {
  const c = await f.demo.kimaki.threads.create({ name: 'Cellar' })
  await (await c.send('Pears: turn them on 12 July')).pin()
  const p = await f.page({ width: 820, height: 1180 }, {}, { touch: true, ios: true })
  try {
    await p.addInitScript(() => {
      const w = window as unknown as { roots: ShadowRoot[] }, attach = Element.prototype.attachShadow
      w.roots = []
      Element.prototype.attachShadow = function (how) {
        const root = attach.call(this, { ...how, mode: 'open' })
        w.roots.push(root)
        return root
      }
    })
    await f.go(p, `#/c/${c.id}`)
    await p.reload()
    await p.locator('.app > .chat .chat-header button.chat-title').first().tap()
    await p.locator('.channel-panel').getByRole('tab', { name: 'Pins' }).tap()
    const pin = p.locator('.pin-text:not(.outlines *)')
    await pin.waitFor()
    await p.waitForTimeout(500)
    await p.evaluate(() => {
      const w = window as unknown as { roots: ShadowRoot[]; differs?: string[] }
      const all = (page: Element) => [...page.querySelectorAll('.pin, .pin *')].map((el) => {
        const { width, height } = el.getBoundingClientRect(), { display, fontSize, fontWeight, color, gap } = getComputedStyle(el)
        return `${el.className} ${Math.round(width)} ${Math.round(height)} ${display} ${fontSize} ${fontWeight} ${color} ${gap}`
      })
      const was = all(document.querySelector('.channel-panel')!)
      const look = () => {
        const page = w.roots.find((r) => r.host.isConnected && r.querySelector('.pin'))
        if (!page) return requestAnimationFrame(look)
        const now = all(page.querySelector('.app')!)
        w.differs = was.length === now.length ? was.flatMap((x, i) => (x === now[i] ? [] : [`${x} -> ${now[i]}`])) : ['another page']
      }
      look()
    })
    await pin.tap()
    await p.waitForFunction(() => (window as unknown as { differs?: string[] }).differs)
    expect(await p.evaluate(() => (window as unknown as { differs?: string[] }).differs)).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
