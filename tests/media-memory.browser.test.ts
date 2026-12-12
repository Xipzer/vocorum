import { AttachmentBuilder } from 'discord.js'
import sharp from 'sharp'
import { expect, test } from 'vitest'
import { ready, startFold, still, stills } from './fold-kit.ts'

test.skipIf(!ready)('scrolling through recordings and pictures releases their sources without moving rows', async () => {
  const f = await startFold()
  try {
    const thread = await f.demo.kimaki.threads.create({ name: 'Recordings' })
    const photo = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#368' } }).jpeg().toBuffer()
    for (let i = 0; i < 12; i++) {
      await thread.send({ content: `Recording ${i}`, files: [new AttachmentBuilder(Buffer.from('video'), { name: 'clip.mp4' })] })
      await thread.send({ files: [new AttachmentBuilder(photo, { name: 'photo.jpg' })] })
    }
    await f.hub.sessions.recompute(thread.id)
    for (const theme of stills ? ['vocorum', 'dark'] : ['vocorum']) {
      const p = await f.page('phone', { theme }, { ios: true })
      await f.go(p, `#/c/${thread.id}`)
      const pictures = p.locator('.media-open img')
      const clips = p.locator('.video-attachment video')
      await expect.poll(() => clips.count()).toBe(12)
      const heights = () => pictures.evaluateAll(all => all.map(img => img.parentElement!.offsetHeight))
      const reserved = await heights()
      for (const i of [11, 0, 11]) {
        await pictures.nth(i).scrollIntoViewIfNeeded()
        await expect.poll(() => pictures.nth(i).evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
        await expect.poll(() => clips.nth(i).getAttribute('src')).toBeTruthy()
        await still(p, `history-${theme}-${i}`)
        const active = () => p.locator('.video-attachment video[src]').count()
        const pixels = await pictures.evaluateAll(all => (all as HTMLImageElement[]).reduce((sum, img) => sum + img.naturalWidth * img.naturalHeight, 0))
        const ratio = await pictures.nth(i).evaluate(img => (img as HTMLImageElement).naturalWidth / img.clientWidth / devicePixelRatio)
        if (stills) console.log({ i, active: await active(), pixels, ratio })
        else {
          await expect.poll(active, { timeout: 2000 }).toBeLessThan(5)
          expect(ratio).toBeLessThan(1.3)
          expect(pixels).toBeLessThan(1_000_000)
          expect(await heights()).toEqual(reserved)
        }
      }
      await p.close()
    }
  } finally { await f.stop() }
})
