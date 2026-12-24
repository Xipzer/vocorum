// The hub is away while a film plays, and Apple's player says nothing of it: the picture stands, the clock goes on. Once
// the hub is back the film goes on where its picture stopped. Chromium's player is not like that, so the test stands in
// for it: from a moment on it counts no more pictures.
import { execFileSync } from 'node:child_process'
import { AttachmentBuilder } from 'discord.js'
import { expect, test } from 'vitest'
import type { Locator } from 'playwright-core'
import { engine, ready, startFold } from './fold-kit.ts'

const clip = (() => {
  try {
    return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15', '-t', '60', '-c:v', 'libvpx', '-b:v', '200k', '-f', 'webm', 'pipe:1'], { timeout: 30_000, maxBuffer: 32e6 })
  } catch { return null }
})()

type Held = HTMLVideoElement & { loads: number }
const play = (video: Locator) => video.evaluate(async (el) => {
  const v = el as Held
  v.muted = true
  v.loads = 0
  v.addEventListener('emptied', () => { v.loads++; for (const own of ['getVideoPlaybackQuality', 'requestVideoFrameCallback'] as const) delete (v as Partial<Held>)[own] })
  await v.play()
})
const stand = (video: Locator) => video.evaluate((el) => {
  const v = el as Held, now = v.getVideoPlaybackQuality()
  Object.defineProperty(v, 'getVideoPlaybackQuality', { configurable: true, value: () => now })
  Object.defineProperty(v, 'requestVideoFrameCallback', { configurable: true, value: () => 1 })
  return v.currentTime
})
// As on an iPhone: the count of a film that runs well moves only every two seconds.
const countsSlowly = (video: Locator, frames: boolean) => video.evaluate((el, frames) => {
  const v = el as Held, count = v.getVideoPlaybackQuality.bind(v)
  let told = count(), at = performance.now()
  Object.defineProperty(v, 'getVideoPlaybackQuality', { configurable: true, value: () => { if (performance.now() - at >= 2000) { told = count(); at = performance.now() } return told } })
  if (!frames) Object.defineProperty(v, 'requestVideoFrameCallback', { configurable: true, value: undefined })
}, frames)
const is = (video: Locator) => video.evaluate((el) => { const v = el as Held; return { at: v.currentTime, paused: v.paused, loads: v.loads, rate: v.playbackRate } })

test.skipIf(!ready || !clip || engine === 'webkit')('a film whose picture stood while the hub was away goes on from there; one that ran, rests or is paused is left alone', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.website.id}`)
    const sent = await f.demo.website.send({ files: [new AttachmentBuilder(clip!, { name: 'sample-back.webm' })] })
    const video = p.locator(`#m-${sent.id} video`)
    await expect.poll(() => video.getAttribute('src')).toBeTruthy()
    // The line to the hub ends, and is there again at once: the page hears that the hub is back.
    const back = async () => {
      const was = new Set(f.hub.events.connections())
      for (const socket of (f.hub.events as unknown as { sockets: Map<{ terminate(): void }, unknown> }).sockets.keys()) socket.terminate()
      await expect.poll(() => f.hub.events.connections().some((c) => !was.has(c)), { timeout: 15_000 }).toBe(true)
      await p.waitForTimeout(500)
    }
    await play(video)
    await p.waitForTimeout(3000)
    await back()
    expect(await is(video)).toMatchObject({ paused: false, loads: 0 })
    for (const frames of [true, false]) {
      await countsSlowly(video, frames)
      for (let i = 0; i < 4; i++) { await p.waitForTimeout(700); await back() }
      expect(await is(video)).toMatchObject({ paused: false, loads: 0 })
    }

    await video.evaluate((v) => { (v as HTMLVideoElement).playbackRate = 1.5 })
    const stopped = await stand(video)
    // Too short to tell, then long enough.
    await p.waitForTimeout(1500)
    await back()
    expect(await is(video)).toMatchObject({ loads: 0 })
    await p.waitForTimeout(5000)
    expect((await is(video)).at).toBeGreaterThan(stopped + 6)
    await back()
    await expect.poll(async () => { const v = await is(video); return v.loads === 1 && !v.paused && v.at > stopped }).toBe(true)
    const on = await is(video)
    expect(on.at).toBeLessThan(stopped + 3)
    expect(on.rate).toBe(1.5)

    // Paused by him, however long: nothing stood.
    await video.evaluate((v) => (v as HTMLVideoElement).pause())
    await p.waitForTimeout(6000)
    await back()
    expect(await is(video)).toMatchObject({ paused: true, loads: 1 })
  } finally { await f.stop() }
}, 60_000)
