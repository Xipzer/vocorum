// A trackpad on an iPad (Xipz, 21 Dec 20:23: "basically unusable ... just the trackpad is chopped"). There a
// position written by script ends the system's own glide, so while a wheel moves a list the app writes none:
// not to follow an answer that grows, nor to hold its place as rows come and go above it.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

// The iPad app's window. Playwright's WebKit has no wheel with touch on.
const open = () => f.page({ width: 1376, height: 1032 }, {}, { ios: true, touch: engine === 'chromium' })
// `during`: written within a fifth of a second of his last step, the time a wheel's own glide is given.
type Seen = { writes: number[]; during: number[]; scrolls: number }
const watch = (pane: Locator) => pane.evaluateHandle((el) => {
  const seen: Seen = { writes: [], during: [], scrolls: 0 }
  let step = -1e9
  el.addEventListener('wheel', () => { step = performance.now() }, { passive: true })
  const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => own.get!.call(el),
    set: (y: number) => {
      const was = own.get!.call(el)
      own.set!.call(el, y)
      const by = Math.round((own.get!.call(el) - was) * 10) / 10
      if (!by) return
      seen.writes.push(by)
      if (performance.now() - step < 200) seen.during.push(by)
    },
  })
  el.addEventListener('scroll', () => { seen.scrolls++ })
  return seen
})
const top = (pane: Locator) => pane.evaluate((el) => el.scrollTop)
// Two fingers drawn slowly: a few px at a time, on and on.
async function draw(p: Page, steps: number[]) {
  for (const dy of steps) { await p.mouse.wheel(0, dy); await p.waitForTimeout(16) }
}

for (const [name, size] of [['1 to 3 px at a time', [-1, -2, -3, -1, -2]], ['in long strokes', [-18, -30, -24]]] as const)
  test.skipIf(!behaviour)(`a chat whose last answer grows: drawn up ${name}, it goes exactly as far as he draws it`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Growing answer ${name}` })
    for (let i = 0; i < 40; i++) await thread.send(`Note ${i}\nSecond line\nThird line`)
    const last = await thread.send('An answer')
    const p = await open()
    try {
      await f.go(p, `#/c/${thread.id}`)
      const pane = p.locator('.app > .chat .chat-history')
      await pane.locator(`#m-${last.id}`).waitFor()
      const gap = () => pane.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
      await expect.poll(gap).toBeLessThanOrEqual(1)
      await p.waitForTimeout(400)
      await pane.hover()
      // The answer grows by a line every few frames, as a streamed one does.
      await pane.evaluate((el, id) => {
        const row = document.getElementById(`m-${id}`)!
        let height = row.getBoundingClientRect().height
        const grow = window.setInterval(() => { row.style.minHeight = `${height += 22}px` }, 50)
        Object.assign(window, { stopGrowing: () => window.clearInterval(grow) })
      }, last.id)
      await p.waitForTimeout(300)
      const from = await top(pane), seen = await watch(pane)
      const steps = Array.from({ length: 60 }, (_, i) => size[i % size.length]!)
      await draw(p, steps)
      await p.waitForTimeout(500)
      const moved = await top(pane) - from
      await p.evaluate(() => (window as unknown as { stopGrowing: () => void }).stopGrowing())
      const { writes, during, scrolls } = await seen.jsonValue()
      const wanted = steps.reduce((a, b) => a + b, 0)
      console.log('STEPS', JSON.stringify({ engine, name, wanted, moved, writes, during, scrolls }))
      expect(during).toEqual([])
      // The line that grew before his first step reached the page can still be followed.
      expect(writes.length).toBeLessThanOrEqual(1)
      expect(Math.abs(moved - wanted)).toBeLessThanOrEqual(25)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('the channel list: rows that come above him while he draws it do not stop it, and at rest his place is held', async () => {
  const guildId = f.demo.kimaki.guildId
  for (let i = 0; i < 50; i++) await f.hub.twin.simulateChannelCreate({ guildId, type: 0, name: `garden-${i}` })
  const p = await open()
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const pane = p.locator('.channel-list').locator('visible=true').first()
    await pane.locator('.channel', { hasText: 'garden-49' }).waitFor({ state: 'attached' })
    await pane.evaluate((el) => { el.scrollTop = 600 })
    await p.waitForTimeout(400)
    await pane.hover()
    const from = await top(pane), seen = await watch(pane)
    let n = 0
    const add = async () => {
      const name = `head-${n++}`
      await f.hub.twin.simulateChannelCreate({ guildId, type: 0, name, position: -100 + n })
      await pane.locator('.channel', { hasText: name }).waitFor({ state: 'attached' })
    }
    let done = false
    const rows = (async () => { while (!done) { await add(); await p.waitForTimeout(90) } })()
    const steps = Array.from({ length: 80 }, () => 4)
    await draw(p, steps)
    done = true
    await rows
    await p.waitForTimeout(500)
    const moved = await top(pane) - from
    const { writes, during } = await seen.jsonValue()
    console.log('LIST', JSON.stringify({ engine, wanted: 320, moved, writes, during, rows: n }))
    expect(n).toBeGreaterThan(2)
    expect(during).toEqual([])
    // A row that comes before he starts or after he stops is made up for, at rest.
    expect(Math.abs(moved - 320 - writes.reduce((a, b) => a + b, 0))).toBeLessThanOrEqual(1)
    // At rest a row above him moves nothing he looks at.
    const at = () => pane.locator('.channel', { hasText: 'garden-30' }).evaluate((el) => Math.round(el.getBoundingClientRect().top))
    const before = await at()
    await add()
    await p.waitForTimeout(200)
    expect(await at()).toBe(before)
  } finally { await p.context().close() }
}, 90_000)
