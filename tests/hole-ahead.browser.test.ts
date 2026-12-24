// Away for more than a page of messages, a chat has a hole between what the device kept and the newest page. It was
// read only once he was three panes from it: his first flick up from the newest message ran into it, and the V
// turned in the middle of the chat with words above and below (R166). It is read while he reads
// the newest, as older messages are.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { coasted, fling } from './fling-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('phone: back in a chat after more than a page, the flick up from the newest message meets no hole', { timeout: 120_000 }, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Harbour book' })
  const say = async (n: number, from: number) => { const ids: string[] = []; for (let i = from; i < from + n; i++) ids.push((await thread.send(`Reading ${i}: ${(i * 7) % 60} cm over the sill\nWind from the west, the outer gate is open.\nThe tide turns at six.`)).id); return ids }
  const old = await say(60, 0)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    const list = p.locator('.app > .chat .chat-history')
    await list.locator(`#m-${old.at(-1)}`).waitFor()
    await p.waitForTimeout(1500)
    const url = p.url()
    await p.goto('about:blank')
    const news = await say(130, 60)
    // Read on his computer meanwhile: the phone opens at the newest.
    const other = await f.page('desktop')
    await f.go(other, `#/c/${thread.id}`)
    await other.bringToFront()
    const his = other.locator('.app > .chat .chat-history')
    await other.locator(`#m-${news.at(-1)}`).waitFor({ state: 'attached' })
    for (let i = 0; i < 4; i++) { await his.hover(); await other.mouse.wheel(0, 20_000); await other.waitForTimeout(400) }
    await other.context().close()
    let asked = 0
    await p.route(/\/messages\?.*(before|after)=/, async (r) => { asked++; await new Promise((d) => setTimeout(d, 150)); await r.continue().catch(() => {}) })
    await p.goto(url)
    await list.locator(`#m-${news.at(-1)}`).waitFor()
    await expect.poll(() => list.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))).toBeLessThanOrEqual(3)
    // He reads the newest for a moment.
    await p.waitForTimeout(2500)
    await list.evaluate((el) => {
      const w = window as unknown as { hole: number[] }
      w.hole = []
      const look = () => {
        const view = el.getBoundingClientRect()
        for (const gap of el.querySelectorAll('.history-gap')) { const r = gap.getBoundingClientRect(); if (r.bottom > view.top && r.top < view.bottom) w.hole.push(Math.round(r.top - view.top)) }
        requestAnimationFrame(look)
      }
      look()
    })
    for (let i = 0; i < 3; i++) { await fling(list, -2600, 700); await coasted(list); await p.waitForTimeout(80) }
    console.log(`asked ${asked}, rows ${await list.locator('[id^="m-"]').count()}`)
    expect(await p.evaluate(() => (window as unknown as { hole: number[] }).hole), 'frames with the hole in view').toEqual([])
    // Nothing is missing on the way.
    const there = await list.locator('[id^="m-"]').evaluateAll((all) => all.map((el) => el.id.slice(2)))
    expect(there.slice(-130)).toEqual(news)
  } finally { await p.context().close() }
})
