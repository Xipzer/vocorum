// A film this app has no decoder for loads without an error and plays its sound to an empty box (H.264 in
// the Linux app, H.265 in many). The chat and the viewer say so over the film's still, and an app that can
// opens it in the computer's own player; a film that shows its picture gets no words.
import { execFileSync } from 'node:child_process'
import { AttachmentBuilder } from 'discord.js'
import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

function webm(): Buffer | null {
  try {
    return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15', '-f', 'lavfi', '-i', 'sine=440', '-t', '2', '-c:v', 'libvpx', '-b:v', '200k', '-c:a', 'libopus', '-f', 'webm', 'pipe:1'], { timeout: 30_000 })
  } catch { return null }
}
const clip = webm()
// Played, and how far it is. The promise of play() is not waited for: in a busy round it once never came.
const playing = (v: Element) => {
  const film = v as HTMLVideoElement
  film.muted = true
  void film.play().catch(() => {})
  return film.currentTime
}

test.skipIf(!ready || !clip)('a film without its picture says so over its still, and opens in the video player of an app that can', async () => {
  const f = await startFold()
  try {
    for (const [features, blind] of [[[], true], [['open-video'], true], [['open-video'], false]] as const) {
      const p = await f.page('desktop', {}, { windows: true })
      await p.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.95', platform: 'linux', paired: true, signedOut: false, origin: f.origin, device: 'test', pendingLink: null, features } }))
      await p.addInitScript((blind) => {
        const w = window as unknown as { opened: unknown[]; refuse?: boolean; __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> } }
        const { invoke } = w.__TAURI_INTERNALS__
        w.opened = []
        w.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
          if (cmd !== 'open_video') return invoke(cmd, args)
          w.opened.push(args)
          if (w.refuse) throw 'no player'
          return null
        }
        if (blind) Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { get: () => 0 })
      }, blind)
      await f.go(p, `#/c/${f.demo.website.id}`)
      const sent = await f.demo.website.send({ files: [new AttachmentBuilder(clip!, { name: 'film.webm' })] })
      const row = p.locator(`#m-${sent.id}`), words = row.locator('.video-fallback'), film = row.locator('video')
      await expect.poll(() => film.getAttribute('src')).toBeTruthy()
      expect(await words.count(), 'before it is played').toBe(0)
      await expect.poll(() => film.evaluate(playing), { timeout: 15_000 }).toBeGreaterThan(0.2)
      if (!blind) { expect(await words.count()).toBe(0); await p.context().close(); continue }
      await expect.poll(() => words.innerText()).toBe(`Only the sound plays here. ${features.length ? 'Open in video player' : 'Download'}`)
      expect(await film.evaluate((v) => getComputedStyle(v).backgroundImage)).toContain('poster=1')
      if (features.length) {
        await words.getByRole('button').click()
        await expect.poll(() => p.evaluate(() => (window as unknown as { opened: { path: string }[] }).opened.map((a) => a.path.replace(/\d+/, 'N').split('?')[0]))).toEqual(['/attachments/N/film.webm'])
        // An app that could not: the file is there to have.
        await p.evaluate(() => { (window as unknown as { refuse: boolean }).refuse = true })
        await words.getByRole('button').click()
        await expect.poll(() => words.innerText()).toBe('Unable to open it. Download')
      }
      await row.getByRole('button', { name: 'Open full screen' }).click()
      const viewer = p.locator('.lightbox'), said = viewer.locator('.video-fallback')
      await expect.poll(() => viewer.locator('video').evaluate(playing), { timeout: 15_000 }).toBeGreaterThan(0.2)
      // Download stands in the viewer's own bar.
      await expect.poll(() => said.innerText()).toBe(`Only the sound plays here.${features.length ? ' Open in video player' : ''}`)
      const box = (await viewer.locator('video').boundingBox())!
      expect(Math.round((box.width / box.height) * 10) / 10, 'the still in the film’s own shape').toBe(1.8)
      await p.context().close()
    }
  } finally { await f.stop() }
}, 90_000)

// The hub makes a copy every app can play (src/video-copies.ts). The film he started is stopped while its copy is made,
// the words say so with a ring, and the copy then plays by itself; the viewer and a chat opened again have it at once.
test.skipIf(!ready || !clip)('a film this app cannot show plays from the hub\'s copy, made when he plays it', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop', {}, { windows: true })
    await p.addInitScript(() => {
      const width = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'videoWidth')!.get!
      Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { get(this: HTMLVideoElement) { return this.currentSrc.includes('playable=1') ? width.call(this) : 0 } })
    })
    let asked = 0, go = () => {}
    const held = new Promise<void>((r) => { go = r }), videos = f.hub.attachments.videos, want = videos.want.bind(videos)
    videos.want = async (...args) => { asked++; if (asked === 1) { args[2]({ state: 'making', done: 0.4 }); await held } return want(...args) }
    await f.go(p, `#/c/${f.demo.website.id}`)
    const sent = await f.demo.website.send({ files: [new AttachmentBuilder(clip!, { name: 'film.webm' })] })
    const row = p.locator(`#m-${sent.id}`), words = row.locator('.video-fallback'), film = row.locator('video')
    await expect.poll(() => film.getAttribute('src')).toBeTruthy()
    expect(asked, 'nothing is made for a film nobody played').toBe(0)
    await film.evaluate(playing)
    await expect.poll(() => words.innerText()).toMatch(/^Getting the video ready/)
    await expect.poll(() => film.evaluate((v) => (v as HTMLVideoElement).paused)).toBe(true)
    go()
    await expect.poll(() => film.evaluate((v) => { const film = v as HTMLVideoElement; return film.currentSrc.includes('playable=1') && film.videoWidth > 0 && film.currentTime > 0.2 }), { timeout: 40_000 }).toBe(true)
    expect(await words.count()).toBe(0)
    await row.getByRole('button', { name: 'Open full screen' }).click()
    const viewer = p.locator('.lightbox video')
    await expect.poll(() => viewer.evaluate((v) => (v as HTMLVideoElement).currentSrc)).toContain('playable=1')
    expect(await p.locator('.lightbox .video-fallback').count()).toBe(0)
    expect(asked).toBeLessThan(4)
  } finally { await f.stop() }
}, 90_000)
