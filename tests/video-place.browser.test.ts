// A chat video keeps its place when its row is drawn again (he went to another channel and came
// back): it starts where he paused it, not from the start.
import { execFileSync } from 'node:child_process'
import { AttachmentBuilder } from 'discord.js'
import { expect, test } from 'vitest'
import { engine, ready, startFold } from './fold-kit.ts'

function webm(): Buffer | null {
  try {
    return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15', '-t', '4', '-c:v', 'libvpx', '-b:v', '200k', '-f', 'webm', 'pipe:1'], { timeout: 30_000 })
  } catch { return null }
}
const clip = webm()

// Not in WebKit: its Linux build here crashes the page as the WebM loads ("Target crashed").
test.skipIf(!ready || !clip || engine === 'webkit')('a paused chat video starts where he left it after its row is drawn again', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.website.id}`)
    const sent = await f.demo.website.send({ files: [new AttachmentBuilder(clip!, { name: 'sample-place.webm' })] })
    const video = p.locator(`#m-${sent.id} video`)
    await expect.poll(() => video.getAttribute('src')).toBeTruthy()
    await video.evaluate(async (el) => {
      const v = el as HTMLVideoElement
      v.preload = 'auto'
      if (v.readyState < 1) await new Promise((r) => { v.addEventListener('loadedmetadata', r, { once: true }); v.load() })
      v.currentTime = 2.5
      await new Promise((r) => v.addEventListener('seeked', r, { once: true }))
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await video.waitFor({ state: 'detached' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await expect.poll(() => video.getAttribute('src')).toBeTruthy()
    await expect.poll(() => video.evaluate((el) => Math.round((el as HTMLVideoElement).currentTime * 10) / 10)).toBe(2.5)
  } finally { await f.stop() }
}, 40_000)
