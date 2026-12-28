import { AttachmentBuilder } from 'discord.js'
import { execFileSync } from 'node:child_process'
import sharp from 'sharp'
import { expect, test } from 'vitest'
import { engine, ready, startFold, still, stills } from './fold-kit.ts'

test.skipIf(!ready)('a visible recording shows a still without fetching video until play', async (ctx) => {
  let clip: Buffer
  try {
    clip = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=800x450:rate=10', '-t', '2', '-c:v', 'libvpx', '-threads', '1', '-f', 'webm', 'pipe:1'])
  } catch { return ctx.skip() }
  const f = await startFold()
  try {
    const sent = await f.demo.website.send({ files: [new AttachmentBuilder(clip, { name: 'sample.webm' })] })
    for (const phone of [false, true]) for (const theme of stills ? ['vocorum', 'dark'] : ['vocorum']) {
      const p = phone ? await f.page('phone', { theme }, { ios: true }) : await f.page('desktop', { theme }, { windows: true })
      const held = Promise.withResolvers<void>()
      let requested = false
      if (!stills) await p.route('**/sample.webm?*poster=1', async r => {
        requested = true
        await held.promise
        await r.continue()
      })
      let streams = 0
      p.on('request', r => { if (r.resourceType() === 'media' && r.url().includes('sample.webm')) streams++ })
      await f.go(p, `#/c/${f.demo.website.id}`)
      const video = p.locator(`#m-${sent.id} video`)
      await video.waitFor()
      if (stills) {
        await video.evaluate(async el => {
          const v = el as HTMLVideoElement
          if (v.poster) { const img = new Image(); img.src = v.poster; await img.decode() }
          else if (!v.readyState) await new Promise(resolve => v.addEventListener('loadeddata', resolve, { once: true }))
        })
        await still(p, `recording-${phone ? 'phone-' : ''}${theme}`)
      } else {
        await expect.poll(() => requested).toBe(true)
        const height = () => p.locator(`#m-${sent.id}`).evaluate(row => row.getBoundingClientRect().height)
        const reserved = await height()
        held.resolve()
        const size = await video.evaluate(async el => {
          const img = new Image(); img.src = (el as HTMLVideoElement).poster; await img.decode()
          return img.naturalWidth
        })
        expect(size).toBeGreaterThan(0)
        expect(size).toBeLessThan(800)
        expect(await height()).toBe(reserved)
        expect(streams).toBe(0)
        await video.evaluate(el => (el as HTMLVideoElement).play())
        await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).currentTime)).toBeGreaterThan(0.2)
        // WebKit's player asks for the film past the page: its requests are not seen here.
        if (engine !== 'webkit') expect(streams).toBeGreaterThan(0)
        expect(await height()).toBe(reserved)
      }
      await p.close()
    }
  } finally { await f.stop() }
})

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
