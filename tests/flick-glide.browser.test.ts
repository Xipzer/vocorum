// A short flick on the iPad's trackpad near the newest message runs on to its end (his film, 21 Dec: the
// glide after it was missing). On an iPad a position the page writes ends the system's glide there, so while
// the list moves the page writes none. A test browser has no glide of its own: the flick is 100 px in 0.15 s
// and then the wheel events the system goes on sending, about 700 px in 1.1 s.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })
for (const live of [false, true]) for (const [where, above] of [['the newest message', 0], ['a little above it', 60]] as const)
test.skipIf(!behaviour)(`a short flick from ${where} runs on${live ? ' as an answer streams in' : ''}`, async () => {
  const room = await f.demo.kimaki.threads.create({ name: `Flick ${live} ${above}` })
  for (let i = 0; i < 160; i++) await room.send(i % 5 !== 4 ? `-# ┣ shell _check ${i}_` : `Now ${i}\nSecond line of it.`)
  const answer = await room.send('Starting')
  const p = await f.page({ width: 1376, height: 1032 }, {}, { ios: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    // The page takes itself for an iPad's.
    await p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })
    await f.go(p, `#/c/${room.id}`)
    const pane = p.locator('.app > .chat .chat-history')
    await pane.locator('[id^="m-"]').last().waitFor()
    await p.waitForTimeout(1500)
    if (above) {
      await pane.evaluate((el, by) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -by, bubbles: true })); el.scrollTop -= by }, above)
      await p.waitForTimeout(700)
    }
    let on = live, text = ''
    const edits = (async () => {
      for (let i = 0; on; i++) {
        if (i % 6 === 5) await room.send(`-# ┣ shell _live ${i}_`)
        else await answer.edit(text += `Section ${i} passed. `)
        await new Promise((r) => setTimeout(r, 70))
      }
    })()
    const got = await pane.evaluate(async (el) => {
      const prop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!, writes: number[] = []
      const t0 = performance.now(), at = () => Math.round(performance.now() - t0)
      let system = false
      Object.defineProperty(el, 'scrollTop', { configurable: true, get() { return prop.get!.call(this) }, set(v) { if (!system) writes.push(at()); prop.set!.call(this, v) } })
      const start = el.scrollTop
      const go = (dy: number) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, bubbles: true, cancelable: true })); system = true; el.scrollTop += dy; system = false }
      const run = async (far: number, ms: number, ease: (t: number) => number) => {
        const from = at()
        for (let done = 0, t = 0; t < 1;) { await new Promise(requestAnimationFrame); t = Math.min(1, (at() - from) / ms); const want = far * ease(t); go(done - want); done = want }
      }
      await run(100, 150, (t) => t)
      await run(700, 1100, (t) => 1 - (1 - t) ** 3)
      return { start: Math.round(start), moved: Math.round(start - el.scrollTop), writes: [...writes] }
    })
    on = false
    await edits
    expect(got.writes, 'ms into the flick at which the page wrote a position').toEqual([])
    // All of the way, or to the top of what is loaded: the page older than that joins once the list rests.
    expect(got.moved).toBeGreaterThanOrEqual(Math.min(got.start, 760))
  } finally { await p.context().close() }
}, 120_000)
