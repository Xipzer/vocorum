// Pictures in a chat, scrolled as he scrolls: one is there when it comes into view (it starts a screen ahead),
// and the ones far from the view hold no picture (their memory: media-memory.browser.test.ts). A window made
// narrower keeps the copies it has; made wider, a picture stays on screen until its sharper copy is there.
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Pictures' })
  thread = t.id
  for (let i = 0; i < 14; i++) {
    const data = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: `hsl(${i * 25},70%,50%)` } }).png().toBuffer()
    await t.send({ content: `shot ${i}`, files: [{ name: `shot-${i}.png`, attachment: data }] })
    await t.send(`words between\n${'more words\n'.repeat(4)}`)
  }
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const phone of [true, false]) {
  test.skipIf(!ready)(`${phone ? 'phone as the app' : 'desktop'}: a picture is loaded before it comes into view, and only near it`, async () => {
    const p = await f.page(phone ? 'phone' : 'desktop', {}, { ios: phone, scale: phone ? 3 : 2 })
    try {
      await f.go(p, `#/c/${thread}`)
      await p.locator('.media-open img').first().waitFor({ state: 'attached' })
      // Each picture's distance from the chat's view, in views (0: in view), and whether it is there.
      const pictures = () => p.locator('.media-open img').evaluateAll((all) => {
        let box: Element = all[0]!
        while (!(box.scrollHeight > box.clientHeight + 200 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement!
        const view = box.getBoundingClientRect()
        return (all as HTMLImageElement[]).map((img) => {
          const r = img.getBoundingClientRect()
          return { away: Math.max(0, view.top - r.bottom, r.top - view.bottom) / view.height, asked: img.hasAttribute('src'), there: img.hasAttribute('src') && img.complete && img.naturalWidth > 0 }
        })
      })
      const ahead = async () => (await pictures()).filter((x) => x.away > 0 && x.away < 0.8)
      expect((await ahead()).length).toBeGreaterThan(0)
      await expect.poll(async () => (await ahead()).every((x) => x.there), { timeout: 4000 }).toBe(true)
      const far = (await pictures()).filter((x) => x.away > 1.2)
      expect(far.length).toBeGreaterThan(0)
      expect(far.filter((x) => x.asked)).toEqual([])
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!ready)('a window made narrower asks for no picture again, and one made wider never blanks a picture', async () => {
  const p = await f.page('desktop')
  try {
    const asked: string[] = []
    const held: (() => void)[] = []
    let hold = false
    await p.route('**/attachments/**', async (r) => {
      asked.push(r.request().url())
      if (hold) await new Promise<void>((go) => held.push(go))
      await r.fallback()
    })
    await p.setViewportSize({ width: 900, height: 900 })
    await f.go(p, `#/c/${thread}`)
    const last = p.locator('.media-open img').last()
    const drawn = () => p.locator('.media-open img[src]').evaluateAll((all) => (all as HTMLImageElement[]).map((i) => i.complete && i.naturalWidth > 0 && !('loading' in i.dataset)))
    const settled = () => expect.poll(async () => { const d = await drawn(); return d.length > 0 && d.every(Boolean) }).toBe(true)
    await settled()
    const wide = await last.evaluate((i) => i.clientWidth)
    await last.scrollIntoViewIfNeeded()
    await p.waitForTimeout(300)
    await settled()
    const before = new Set(asked)
    for (let width = 895; width >= 780; width -= 5) { await p.setViewportSize({ width, height: 900 }); await p.waitForTimeout(20) }
    await p.waitForTimeout(300)
    expect(await last.evaluate((i) => i.clientWidth)).toBeLessThan(wide)
    // A picture that came near as the page grew shorter may ask once; none asks twice.
    const files = asked.map((a) => new URL(a).pathname)
    expect(files.length).toBe(new Set(files).size)
    expect(before.size).toBeGreaterThan(0)
    // Loaded afresh in the narrow window, then widened while the sharper copy is held back.
    await p.reload()
    await last.scrollIntoViewIfNeeded()
    await settled()
    const colour = async () => { const b = (await last.boundingBox())!; return (await sharp(await p.screenshot({ clip: { x: b.x + b.width / 2, y: b.y + 20, width: 2, height: 2 } })).raw().toBuffer()).subarray(0, 3).join() }
    const shown = await colour()
    hold = true
    await p.setViewportSize({ width: 1440, height: 900 })
    await expect.poll(() => held.length).toBeGreaterThan(0)
    await p.waitForTimeout(300)
    await last.scrollIntoViewIfNeeded()
    expect(await last.evaluate((i) => 'loading' in (i as HTMLImageElement).dataset)).toBe(false)
    expect(await colour()).toBe(shown)
    hold = false
    for (const go of held) go()
    await settled()
  } finally { await p.context().close() }
}, 60_000)
