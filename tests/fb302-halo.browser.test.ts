// A working row's pink gutter pip wears a breathing ring while the row is in view. Unread alone
// keeps the plain pip; reduced motion keeps the ring still. FRAMES_TO and SHOTS_TO save evidence.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let busy = '', fresh = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const b = await f.demo.kimaki.threads.create({ name: 'Halo busy' })
  await b.send('Started.')
  busy = b.id
  const u = await f.demo.kimaki.threads.create({ name: 'Halo unread' })
  await u.send('Something new.')
  fresh = u.id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const row = (p: Page, id: string) => p.locator(`.channel-list [data-nav="${id}"]`)
// The test kit's WebKit windows get no live events (the session cookie rides on routed requests,
// not the socket): there the working state is read from the hub on load.
const work = async (p: Page) => {
  const t = (await f.demo.kimaki.threads.fetch(busy))!
  await t.sendTyping()
  await t.send('-# ┣ shell _pnpm test_')
  if (engine === 'webkit' && await row(p, busy).getAttribute('data-thread-activity') !== 'busy') {
    await p.reload()
    await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
    if (await p.getByRole('button', { name: 'Channels' }).count()) await p.getByRole('button', { name: 'Channels' }).first().tap().catch(() => {})
  }
  await expect.poll(() => row(p, busy).getAttribute('data-thread-activity')).toBe('busy')
}
// The ring's scale on each frame for a while.
const scales = (p: Page, ms: number) => row(p, busy).locator('.mark-halo').evaluate((el, ms) => new Promise<number[]>(done => {
  const out: number[] = [], start = performance.now()
  const step = () => {
    const m = new DOMMatrix(getComputedStyle(el).transform)
    out.push(Math.round(m.a * 1000) / 1000)
    performance.now() - start < ms ? requestAnimationFrame(step) : done(out)
  }
  requestAnimationFrame(step)
}), ms)

for (const phone of [false, true]) for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`a working row's pip breathes; unread alone has no ring (${theme}, ${phone ? 'phone' : 'desktop'})`, async () => {
    const p = await f.page(phone ? 'phone' : 'desktop', { theme }, phone ? { ios: true, touch: true } : {})
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
      await work(p)
      const halo = row(p, busy).locator('.mark-halo')
      await expect.poll(() => halo.getAttribute('data-visible')).toBe('')
      expect(await row(p, fresh).locator('.mark-halo').count()).toBe(0)
      // Centred on the pip.
      const [pip, ring] = await row(p, busy).evaluate(el => {
        const r = el.getBoundingClientRect(), a = getComputedStyle(el, '::after'), h = el.querySelector('.mark-halo')!.getBoundingClientRect()
        return [r.top + r.height / 2 + parseFloat(a.marginTop) + parseFloat(a.height) / 2, h.top + h.height / 2]
      })
      expect(Math.abs(pip! - ring!)).toBeLessThan(1)
      const frames = await scales(p, 1400)
      expect(Math.max(...frames) - Math.min(...frames)).toBeGreaterThan(0.1)
      const log = process.env['FRAMES_TO']
      if (log) fs.appendFileSync(log, JSON.stringify({ engine, theme, phone, scale: frames.filter((_, i) => i % 6 === 0) }) + '\n')
      const shots = process.env['SHOTS_TO']
      if (shots) {
        fs.mkdirSync(shots, { recursive: true })
        const box = (await row(p, busy).boundingBox())!
        const clip = { x: Math.max(0, box.x - 20), y: box.y - 6, width: box.width + 20, height: box.height * 2 + 12 }
        // A strip across one breath.
        for (let i = 0; i < 6; i++) { await p.screenshot({ path: path.join(shots, `halo-${theme}-${phone ? 'phone' : 'desktop'}-${i}.png`), clip }); await p.waitForTimeout(400) }
      }
      // Out of view, it holds still.
      await p.evaluate(id => { const el = document.querySelector<HTMLElement>(`.channel-list [data-nav="${id}"]`)!; el.style.marginTop = '4000px' }, busy)
      await expect.poll(() => halo.getAttribute('data-visible')).toBe(null)
      expect(await halo.evaluate(el => getComputedStyle(el).animationName)).toBe('none')
    } finally { await p.context().close() }
  }, 45_000)
}

test.skipIf(!ready)('with reduced motion the ring is there and still', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await work(p)
    const halo = row(p, busy).locator('.mark-halo')
    await halo.waitFor()
    expect(await halo.evaluate(el => getComputedStyle(el).backgroundImage)).toContain('radial-gradient')
    const frames = await scales(p, 600)
    expect(new Set(frames).size).toBe(1)
  } finally { await p.context().close() }
}, 30_000)
