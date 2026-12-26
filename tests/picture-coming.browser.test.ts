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
    await expect.poll(() => picture.getAttribute('src')).toBeNull()
    await p.evaluate(() => {
      const w = window as unknown as { bare: number; without: number }
      w.bare = w.without = 0
      const look = () => {
        for (const img of document.querySelectorAll('.app > .chat .media-cell img:not([src])')) {
          w.without++
          if (getComputedStyle(img).visibility === 'visible' && getComputedStyle(img).opacity !== '0') w.bare++
        }
        requestAnimationFrame(look)
      }
      look()
    })
    await p.locator(`.sidebar [data-nav="${c.id}"]`).first().click()
    await expect.poll(() => picture.evaluate((el: HTMLImageElement) => el.naturalWidth && getComputedStyle(el).visibility)).toBe('visible')
    const { bare, without } = await p.evaluate(() => { const { bare, without } = window as unknown as { bare: number; without: number }; return { bare, without } })
    expect(without, 'frames in which it had no address').toBeGreaterThan(0)
    expect(bare).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
