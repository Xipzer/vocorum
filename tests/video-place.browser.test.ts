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

test.skipIf(!ready || !clip || engine === 'webkit')('a film he pressed Play on turns a ring until its picture is there', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.website.id}`)
    const sent = await f.demo.website.send({ files: [new AttachmentBuilder(clip!, { name: 'sample-slow.webm' })] })
    const video = p.locator(`#m-${sent.id} video`), ring = p.locator(`#m-${sent.id}`).getByRole('status', { name: 'Loading the video' })
    await expect.poll(() => video.getAttribute('src')).toBeTruthy()
    // As on a slow line: the length is known, no picture yet.
    await video.evaluate((v) => Object.defineProperty(v, 'readyState', { configurable: true, get: () => 1 }))
    expect(await ring.count()).toBe(0)
    await video.evaluate((v) => (v as HTMLVideoElement).play())
    await ring.waitFor()
    const [r, v] = [(await ring.boundingBox())!, (await video.boundingBox())!]
    expect(Math.abs(r.x + r.width / 2 - v.x - v.width / 2)).toBeLessThanOrEqual(1)
    expect(Math.abs(r.y + r.height / 2 - v.y - v.height / 2)).toBeLessThanOrEqual(1)
    await video.evaluate((v) => { delete (v as unknown as { readyState?: number }).readyState; v.dispatchEvent(new Event('canplay')) })
    await ring.waitFor({ state: 'detached' })
  } finally { await f.stop() }
}, 40_000)

test.skipIf(!ready || !clip || engine === 'webkit')('a film he has just sent keeps its picture from its own file, and plays the hub\'s once that is gone', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.website.id}`)
    // Nothing of the film comes back from the hub, as on a slow line.
    let open!: () => void
    const held = new Promise<void>((r) => { open = r })
    await p.route(/\/attachments\/\d+\//, async (r) => { await held; await r.continue().catch(() => {}) })
    await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'sent.webm', mimeType: 'video/webm', buffer: clip! })
    await p.locator('.composer textarea').first().fill('A film from here')
    await p.keyboard.press('Enter')
    const video = p.locator('.chat .message').filter({ hasText: 'A film from here' }).locator('.video-attachment video')
    await expect.poll(() => video.evaluate((v) => [(v as HTMLVideoElement).videoWidth, (v as HTMLVideoElement).readyState >= 2]), { timeout: 15_000 }).toEqual([320, true])
    // The row of the sending gives way to the hub's, which takes the same file.
    await expect.poll(() => video.getAttribute('src')).toMatch(/^blob:/)
    // Drawn again, it opens on the frame taken from it, not on a dark box.
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await video.waitFor({ state: 'detached' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await expect.poll(() => video.getAttribute('poster')).toMatch(/^blob:/)
    await video.dispatchEvent('error')
    await expect.poll(() => video.getAttribute('src')).toMatch(/^\/attachments\//)
    open()
  } finally { await f.stop() }
}, 40_000)

test.skipIf(!ready || !clip || engine === 'webkit')('one film plays at a time: Play on another stops the first, in the chat and in the viewer', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.website.id}`)
    const one = await f.demo.website.send({ files: [new AttachmentBuilder(clip!, { name: 'sample-one.webm' })] })
    const two = await f.demo.website.send({ files: [new AttachmentBuilder(clip!, { name: 'sample-two.webm' })] })
    const [a, b] = [one, two].map((m) => p.locator(`#m-${m.id} video`)) as [ReturnType<typeof p.locator>, ReturnType<typeof p.locator>]
    const play = (v: typeof a) => v.evaluate(async (el) => { const v = el as HTMLVideoElement; v.muted = v.loop = true; await v.play() })
    const plays = () => Promise.all([a, b].map((v) => v.evaluate((el) => !(el as HTMLVideoElement).paused)))
    for (const v of [a, b]) await expect.poll(() => v.getAttribute('src')).toBeTruthy()
    await play(a)
    expect(await plays()).toEqual([true, false])
    await play(b)
    await expect.poll(plays).toEqual([false, true])
    await play(a)
    await expect.poll(plays).toEqual([true, false])
    await p.locator(`#m-${two.id}`).getByRole('button', { name: /full|expand|open/i }).first().click()
    const big = p.locator('.lightbox video')
    await expect.poll(() => big.getAttribute('src')).toBeTruthy()
    await play(big)
    await expect.poll(plays).toEqual([false, false])
    expect(await big.evaluate((el) => (el as HTMLVideoElement).paused)).toBe(false)
  } finally { await f.stop() }
}, 40_000)

// With a mouse; a finger gets the player's own controls.
test.skipIf(!ready || !clip || engine === 'webkit')('a press in the middle of a film starts it, and the next one stops it', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.website.id}`)
    const sent = await f.demo.website.send({ files: [new AttachmentBuilder(clip!, { name: 'sample-middle.webm' })] })
    const film = p.locator(`#m-${sent.id} video`)
    await expect.poll(() => film.getAttribute('src')).toBeTruthy()
    await film.evaluate((el) => { (el as HTMLVideoElement).loop = true })
    expect(await film.evaluate((el) => (el as HTMLVideoElement).readyState)).toBe(0)
    const runs = () => film.evaluate((el) => !(el as HTMLVideoElement).paused)
    await film.click()
    await expect.poll(runs).toBe(true)
    await expect.poll(() => film.evaluate((el) => (el as HTMLVideoElement).currentTime)).toBeGreaterThan(0.2)
    await film.click()
    await expect.poll(runs).toBe(false)
  } finally { await f.stop() }
}, 40_000)

test.skipIf(!ready || !clip || engine === 'webkit')('a film whose size nobody told keeps its place while it stands open in the viewer', async () => {
  const f = await startFold()
  try {
    for (const kind of ['desktop', 'phone'] as const) {
      const p = await f.page(kind)
      const sent = await f.demo.website.send({ files: [new AttachmentBuilder(clip!, { name: `sample-unsaid-${kind}.webm` })] })
      const after = await f.demo.website.send('What stands under it')
      const { db } = f.hub.store, file = sent.attachments.first()!.id
      await db.execute({ sql: 'UPDATE attachments SET width = NULL, height = NULL WHERE id = ?', args: [file] })
      const row = await f.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: sent.id } })
      await f.hub.twin.prisma.message.update({ where: { id: sent.id }, data: { attachments: JSON.stringify(JSON.parse(row.attachments).map((a: object) => ({ ...a, width: null, height: null }))) } })
      await f.go(p, `#/c/${f.demo.website.id}`)
      const video = p.locator(`#m-${sent.id} video`)
      const at = () => p.evaluate(([film, below]) => {
        const v = document.querySelector(`#m-${film} video`)!.getBoundingClientRect()
        return [v.width, v.height, document.getElementById(`m-${below}`)!.getBoundingClientRect().top].map(Math.round)
      }, [sent.id, after.id] as const)
      // Its still is in.
      await expect.poll(async () => { const [w, h] = await at(); return Boolean(h) && w !== h! * 2 }, { timeout: 10_000 }).toBe(true)
      const before = await at()
      await p.locator(`#m-${sent.id}`).getByRole('button', { name: 'Open full screen' }).click()
      await expect.poll(() => p.locator('.lightbox video').getAttribute('src')).toBeTruthy()
      await expect.poll(() => video.getAttribute('src')).toBeNull()
      expect(await at(), `${kind}, open`).toEqual(before)
      await p.keyboard.press('Escape')
      await expect.poll(() => video.getAttribute('src')).toBeTruthy()
      await p.waitForTimeout(400)
      expect(await at(), `${kind}, closed`).toEqual(before)
      await p.context().close()
    }
  } finally { await f.stop() }
}, 60_000)

// The Linux app's player begins a paused film anew (linux-media.ts): for a moment it has read nothing, and is at its place all the same.
test.skipIf(!ready || !clip || engine === 'webkit')('in the Linux app a film paused as he leaves the chat, or as it opens large, is where he left it', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop', {}, { windows: true })
    await p.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15' }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    const sent = await f.demo.website.send({ files: [new AttachmentBuilder(clip!, { name: 'sample-left.webm' })] })
    const row = p.locator(`#m-${sent.id}`), video = row.locator('video')
    await expect.poll(() => video.getAttribute('src')).toBeTruthy()
    const run = () => video.evaluate(async (el) => {
      const v = el as HTMLVideoElement
      v.loop = true
      await v.play()
      while (v.currentTime < 1) await new Promise((r) => setTimeout(r, 20))
    })
    await run()
    const at = await video.evaluate((el, away) => { const v = el as HTMLVideoElement; v.pause(); const at = v.currentTime; location.hash = away; return at }, `#/c/${f.demo.kimaki.id}`)
    await video.waitFor({ state: 'detached' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await expect.poll(() => video.getAttribute('src')).toBeTruthy()
    await expect.poll(() => video.evaluate((el, at) => Math.abs((el as HTMLVideoElement).currentTime - at) < 0.1, at)).toBe(true)

    await run()
    const open = row.getByRole('button', { name: 'Open full screen' })
    const from = await open.evaluate((el) => { const v = el.closest('.message')!.querySelector('video')!, at = v.currentTime; (el as HTMLElement).click(); return at })
    const big = p.locator('.lightbox video')
    await expect.poll(() => big.evaluate((el, from) => { const v = el as HTMLVideoElement; return v.readyState > 1 && v.currentTime >= from - 0.1 && v.currentTime < from + 1.5 }, from)).toBe(true)
    // The picture laid over the small one does not stay behind it.
    await expect.poll(() => row.locator('canvas').count()).toBe(0)
    expect(await video.evaluate((el) => (el as HTMLVideoElement).paused)).toBe(true)
  } finally { await f.stop() }
}, 60_000)

// WebKit stops the whole page when a file is taken away as it is being opened (linux-media.ts).
test.skipIf(!ready || !clip || engine === 'webkit')('in the Linux app a film that something covers as it opens is emptied once it is open, and has its file again after', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop', {}, { windows: true })
    await p.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15' })
      const ends: boolean[] = (window as unknown as { ends: boolean[] }).ends = [], proto = HTMLMediaElement.prototype, { load } = proto, src = Object.getOwnPropertyDescriptor(proto, 'src')!
      const early = (v: HTMLMediaElement) => { if (/^(blob:.*|)$/.test(v.getAttribute('src') ?? '')) ends.push(!v.readyState && v.networkState === v.NETWORK_LOADING) }
      proto.load = function () { early(this); return load.call(this) }
      Object.defineProperty(proto, 'src', { ...src, set(this: HTMLMediaElement, to: string) { early(this); src.set!.call(this, to) } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const sent = await f.demo.website.send({ files: [new AttachmentBuilder(clip!, { name: 'sample-covered.webm' })] })
    const video = p.locator(`#m-${sent.id} video`)
    await expect.poll(() => video.getAttribute('src')).toBeTruthy()
    const said = await video.evaluate(async (el) => {
      const v = el as HTMLVideoElement, w = window as unknown as { ends: boolean[] }, root = document.querySelector('#root')!, wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
      void v.play().catch(() => {})
      while (!v.src.startsWith('blob:') || v.networkState !== v.NETWORK_LOADING) await wait(0)
      const opening = !v.readyState
      w.ends.length = 0
      root.setAttribute('aria-hidden', 'true')
      await wait(0)
      const taken = !v.hasAttribute('src')
      root.removeAttribute('aria-hidden')
      for (let i = 0; i < 300 && !v.hasAttribute('src'); i++) await wait(10)
      const back = v.hasAttribute('src')
      await v.play()
      return [opening, taken, back, !v.paused, w.ends.length > 0, w.ends.includes(true)]
    })
    expect(said).toEqual([true, true, true, true, true, false])
  } finally { await f.stop() }
}, 60_000)
