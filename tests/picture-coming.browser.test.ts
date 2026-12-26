// A picture that has not been given its address yet shows nothing of its own: an iPhone's engine draws a white frame with
// the file's name there, which stood in a chat for some frames as it slid in again over the list. (Only there is the
// picture of a chat under the list let go of.)
import { afterAll, beforeAll, expect, test } from 'vitest'
import sharp from 'sharp'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!ready || engine !== 'webkit')('a chat that slides in once more shows no frame with a file\'s name where its picture comes', async () => {
  const c = await f.demo.kimaki.threads.create({ name: 'Garden plan' })
  const file = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#4a7c59' } }).png().toBuffer()
  await c.send({ content: 'The bed', files: [{ attachment: file, name: 'bed.png' }] })
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${c.id}`)
    const picture = p.locator('.app > .chat .media-cell img').first()
    await expect.poll(() => picture.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0)
    await p.locator('.app > .chat .chat-header button').first().click()
    await p.locator('.app > .chat[data-covered]').waitFor({ state: 'attached' })
    // Let go of, most often; it stays where the engine still counts it as near.
    await expect.poll(() => picture.getAttribute('src'), { timeout: 1500 }).toBeNull().catch(() => {})
    await p.evaluate(() => {
      const w = window as unknown as { bare: number }
      w.bare = 0
      const look = () => {
        for (const img of document.querySelectorAll('.app > .chat .media-cell img:not([src])')) {
          if (getComputedStyle(img).opacity !== '0') w.bare++
        }
        requestAnimationFrame(look)
      }
      look()
    })
    await p.locator(`.sidebar [data-nav="${c.id}"]`).first().click()
    await expect.poll(() => picture.evaluate((el: HTMLImageElement) => el.naturalWidth && getComputedStyle(el).opacity)).toBe('1')
    const bare = await p.evaluate(() => (window as unknown as { bare: number }).bare)
    expect(bare).toBe(0)
    expect(await picture.evaluate((el: HTMLImageElement) => { el.removeAttribute('src'); return getComputedStyle(el).opacity }), 'without an address').toBe('0')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a picture he has just seen stands in its chat again at once; one that takes its time fades in', async () => {
  const c = await f.demo.kimaki.threads.create({ name: 'Harbour log' })
  await c.send({ content: 'The quay', files: [{ attachment: await sharp({ create: { width: 900, height: 700, channels: 3, background: '#7c4a59' } }).png().toBuffer(), name: 'quay.png' }] })
  let p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    let late = true
    await p.route('**/attachments/**', async (r) => {
      if (late) await new Promise((go) => setTimeout(go, 400))
      await r.fallback()
    })
    const last = () => p.locator('.app > .chat .media-open img').last()
    const fades = async (go: () => Promise<unknown>) => {
      await p.evaluate(() => {
        const w = window as unknown as { part: number; empty: number; on: boolean }
        w.part = w.empty = 0
        w.on = true
        const look = () => {
          const img = [...document.querySelectorAll<HTMLImageElement>('.app > .chat:not([data-covered]) .media-open img')].at(-1)
          const o = img ? Number(getComputedStyle(img).opacity) : 1
          if (o > 0 && o < 1) w.part++
          if (img && !(img.complete && img.naturalWidth && o === 1)) w.empty++
          if (w.on) requestAnimationFrame(look)
        }
        look()
      })
      await go()
      await expect.poll(() => last().evaluate((i: HTMLImageElement) => i.naturalWidth > 0 && getComputedStyle(i).opacity)).toBe('1')
      return p.evaluate(() => { const w = window as unknown as { part: number; empty: number; on: boolean }; w.on = false; return { part: w.part, empty: w.empty } })
    }
    const go = (id: string) => p.evaluate((h) => { location.hash = h }, `#/c/${id}`)
    await f.go(p, `#/c/${f.demo.website.id}`)
    expect((await fades(() => go(c.id))).part, 'the first time').toBeGreaterThan(2)
    late = false
    await go(f.demo.website.id)
    await last().waitFor({ state: 'detached' })
    expect(await fades(() => go(c.id)), 'again').toEqual({ part: 0, empty: 0 })
    // From the device's own copy too, once it has one.
    await p.waitForTimeout(4000)
    for (const time of ['a third time', 'a fourth']) {
      await go(f.demo.website.id)
      await last().waitFor({ state: 'detached' })
      expect(await fades(() => go(c.id)), time).toEqual({ part: 0, empty: 0 })
    }
    // Slid off by Back and in again from the list.
    await p.context().close()
    p = await f.page('phone', {}, { touch: true, ios: true })
    await f.go(p, `#/c/${c.id}`)
    await expect.poll(() => last().evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0)
    await p.locator('.app > .chat:not([data-covered]) .chat-header button').first().click()
    await p.waitForTimeout(1500)
    expect(await fades(() => p.locator(`.sidebar [data-nav="${c.id}"]`).first().click()), 'from the list').toEqual({ part: 0, empty: 0 })
  } finally { await p.context().close() }
}, 60_000)
