// The Linux app's player loads nothing from the app's own address; the page hands it each file as a
// blob (web/src/linux-media.ts). Here every media request to the page's own address fails, as there,
// and only fetch gets the file.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache).sort().reverse()
  .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)))
const check = test.runIf(!!executablePath)
const origin = 'http://127.0.0.1:9877/'
let browser: Browser, script: string, film: Buffer
function silence(seconds: number) {
  const size = seconds * 16000, data = Buffer.alloc(44 + size)
  data.write('RIFF'); data.writeUInt32LE(36 + size, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(8000, 24); data.writeUInt32LE(16000, 28)
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(size, 40)
  return data
}
beforeAll(async () => {
  if (!executablePath) return
  const bundle = await build({ bundle: true, write: false, format: 'iife', stdin: { resolveDir: path.resolve(import.meta.dirname, '../web/src'), contents: "import { playFromBlobs } from './linux-media.ts'\nif (!location.search) playFromBlobs()" } })
  script = bundle.outputFiles[0]!.text
  film = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x48:r=30:d=3', '-c:v', 'libvpx', '-deadline', 'realtime', '-f', 'webm', '-'])
  browser = await chromium.launch({ executablePath, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
}, 60_000)
afterAll(() => browser?.close())

async function open(search = '') {
  const p = await browser.newPage()
  const read: string[] = []
  await p.route('**/*', async (r) => {
    const q = r.request(), at = new URL(q.url()).pathname
    if (at === '/') return r.fulfill({ contentType: 'text/html', body: `<body><script>${script}</script></body>` })
    if (q.resourceType() === 'media') return r.abort()
    read.push(at)
    if (at.includes('slow')) await new Promise((done) => setTimeout(done, 400))
    return at.includes('gone') ? r.fulfill({ status: 404 }) : r.fulfill(at.endsWith('.webm') ? { contentType: 'video/webm', body: film } : { contentType: 'audio/wav', body: silence(3) })
  })
  await p.goto(origin + search)
  return { p, read }
}
const player = (p: Page, attributes: string) => p.evaluate((a) => {
  document.body.insertAdjacentHTML('beforeend', `<audio id="a" ${a}></audio>`)
  const w = window as unknown as { errors: number }
  w.errors = 0
  document.querySelector('audio')!.addEventListener('error', () => w.errors++)
}, attributes)
const now = (p: Page) => p.evaluate(() => { const a = document.querySelector('audio')!; return { blob: a.src.startsWith('blob:'), length: a.duration || 0, playing: !a.paused && a.currentTime > 0, errors: (window as unknown as { errors: number }).errors } })

check('without it no file of the page plays here, as in the Linux app', async () => {
  const { p } = await open('?bare')
  await player(p, 'preload="none" src="/attachments/1/a.wav"')
  expect(await p.evaluate(() => document.querySelector('audio')!.play().then(() => 'played', (e) => e.name))).toBe('NotSupportedError')
  await p.close()
})

check('a player gets its file when it is played, and not before', async () => {
  const { p, read } = await open()
  await player(p, 'preload="none" src="/attachments/1/a.wav?hm=x#t=1"')
  await p.waitForTimeout(200)
  expect(read).toEqual([])
  await p.evaluate(() => document.querySelector('audio')!.play())
  await expect.poll(() => now(p)).toEqual({ blob: true, length: 3, playing: true, errors: 0 })
  expect(await p.evaluate(() => document.querySelector('audio')!.currentTime)).toBeGreaterThanOrEqual(1)
  // Again: the file it has.
  await p.evaluate(async () => { const a = document.querySelector('audio')!; a.pause(); await a.play() })
  expect(read).toEqual(['/attachments/1/a.wav'])
  await p.close()
})

check('one that loads or plays by itself gets it too, from where it was to start', async () => {
  const { p, read } = await open()
  await player(p, 'preload="metadata" src="/attachments/1/a.wav"')
  await expect.poll(() => now(p)).toEqual({ blob: true, length: 3, playing: false, errors: 0 })
  await p.evaluate(() => document.querySelector('audio')!.remove())
  await player(p, 'autoplay src="/attachments/2/b.wav"')
  await expect.poll(() => now(p)).toEqual({ blob: true, length: 3, playing: true, errors: 0 })
  await p.evaluate(() => document.querySelector('audio')!.remove())
  await player(p, 'preload="metadata"')
  await p.evaluate(() => { const a = document.querySelector('audio')!; a.src = '/attachments/3/c.wav'; a.currentTime = 2 })
  await expect.poll(() => now(p)).toEqual({ blob: true, length: 3, playing: false, errors: 0 })
  await expect.poll(() => p.evaluate(() => document.querySelector('audio')!.currentTime)).toBe(2)
  expect(read).toHaveLength(3)
  await p.close()
})

check('one that names several forms of its film gets the first that plays here, told to play or not', async () => {
  const { p, read } = await open()
  const forms = (attributes: string) => p.evaluate((a) => document.body.insertAdjacentHTML('beforeend', `<audio ${a}><source src="/help/1/film.none" type="video/none"><source src="/help/1/film.wav" type="audio/wav"></audio>`), attributes)
  const state = () => p.evaluate(() => { const a = document.querySelector('audio')!; return { blob: a.src.startsWith('blob:'), length: a.duration || 0, playing: !a.paused && a.currentTime > 0 } })
  await forms('preload="auto"')
  await expect.poll(state).toEqual({ blob: true, length: 3, playing: false })
  await p.evaluate(() => document.querySelector('audio')!.remove())
  await forms('preload="none"')
  await p.evaluate(() => document.querySelector('audio')!.play())
  await expect.poll(state).toEqual({ blob: true, length: 3, playing: true })
  expect(read).toEqual(['/help/1/film.wav', '/help/1/film.wav'])
  await p.close()
})

// The button of its own controls does not go by the page's play().
check('one that names forms of its film and is started by its own controls goes on by itself', async () => {
  const { p } = await open('?bare')
  await p.addInitScript(() => { (window as unknown as { press: () => Promise<void> }).press = HTMLMediaElement.prototype.play })
  await p.goto(origin)
  await p.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<audio preload="none"><source src="/help/1/film.none" type="video/none"><source src="/help/1/film.wav" type="audio/wav"></audio>')
    void (window as unknown as { press: () => Promise<void> }).press.call(document.querySelector('audio')!).catch(() => {})
  })
  await expect.poll(() => p.evaluate(() => { const a = document.querySelector('audio')!; return { length: a.duration || 0, playing: !a.paused && a.currentTime > 0 } })).toEqual({ length: 3, playing: true })
  await p.close()
})

// WebKitGTK's player loses its place in a file it was told to load whole (linux-media.ts says why).
check('a file is opened for its length first, whatever its player asks for, and is played after that', async () => {
  const { p } = await open('?bare')
  await p.addInitScript(() => {
    const w = window as unknown as { said: string[] }, { play } = HTMLMediaElement.prototype
    w.said = []
    HTMLMediaElement.prototype.play = function () { w.said.push(`play, length ${this.readyState > 0 ? 'known' : 'not known'}`); return play.call(this) }
    const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')!
    Object.defineProperty(HTMLMediaElement.prototype, 'src', { ...src, set(this: HTMLMediaElement, to: string) { if (to.startsWith('blob:')) w.said.push(`file, preload ${this.preload}${this.autoplay ? ', by itself' : ''}`); src.set!.call(this, to) } })
  })
  await p.goto(origin)
  for (const [attributes, played] of [['preload="auto"', true], ['preload="none"', true], ['preload="auto" autoplay', false], ['', true]] as const) {
    await p.evaluate(() => { (window as unknown as { said: string[] }).said = [] })
    await player(p, `${attributes} src="/attachments/1/a.wav"`)
    if (played) await p.evaluate(() => document.querySelector('audio')!.play())
    await expect.poll(async () => (await now(p)).playing).toBe(true)
    const [said, left] = await p.evaluate(() => { const a = document.querySelector('audio')!; return [(window as unknown as { said: string[] }).said, [a.getAttribute('preload'), a.autoplay]] })
    expect(said, attributes).toEqual(['file, preload metadata', 'play, length known'])
    expect(left, attributes).toEqual([/preload="(\w+)"/.exec(attributes)?.[1] ?? null, attributes.includes('autoplay')])
    await p.evaluate(() => document.querySelector('audio')!.remove())
  }
  await p.close()
})

// WebKitGTK tells the failure of the page's own address late: the file is there by then, and is held for the one that failed.
check('an error of the address before it is not the file\'s: it loads, plays, and nobody hears of one', async () => {
  const { p } = await open('?bare')
  // The page's own address is still being loaded as the file comes.
  await p.route('**/film.wav', (r) => (r.request().resourceType() === 'media' ? undefined : r.fallback()))
  await p.addInitScript(() => {
    const proto = HTMLMediaElement.prototype, { play } = proto, src = Object.getOwnPropertyDescriptor(proto, 'src')!, failed = new WeakSet<HTMLMediaElement>()
    let late = true
    Object.defineProperty(proto, 'src', { ...src, set(this: HTMLMediaElement, to: string) {
      src.set!.call(this, to)
      failed.delete(this)
      if (late) queueMicrotask(() => { failed.add(this); this.dispatchEvent(new Event('error')) })
      late = false
    } })
    proto.play = function () { return failed.has(this) ? Promise.reject(new DOMException('', 'NotSupportedError')) : play.call(this) }
  })
  await p.goto(origin)
  await player(p, 'preload="auto" src="/help/1/film.wav"')
  expect(await p.evaluate(() => document.querySelector('audio')!.play().then(() => 'played', (e) => e.name))).toBe('played')
  await expect.poll(() => now(p)).toEqual({ blob: true, length: 3, playing: true, errors: 0 })
  await p.close()
})

check('a pause, or its row gone, while the file is on its way: it does not start', async () => {
  const { p } = await open()
  for (const end of ['pause', 'remove'] as const) {
    await player(p, 'preload="none" src="/attachments/1/slow.wav"')
    expect(await p.evaluate(async (end) => {
      const a = document.querySelector('audio')!, started = a.play().then(() => 'played', (e) => e.name)
      a[end]()
      const said = await started
      const paused = a.paused
      a.remove()
      return [said, paused]
    }, end)).toEqual(['AbortError', true])
  }
  await p.close()
})

check('a file that is not there is one error, and is asked for again the next time', async () => {
  const { p, read } = await open()
  await player(p, 'preload="metadata" src="/attachments/1/gone.wav"')
  await expect.poll(async () => (await now(p)).errors).toBe(1)
  expect(await p.evaluate(() => document.querySelector('audio')!.play().then(() => 'played', (e) => e.name))).toBe('NotSupportedError')
  await p.waitForTimeout(200)
  expect(read).toHaveLength(2)
  expect((await now(p)).blob).toBe(false)
  await p.close()
})

check('a file goes with its player, and a sound outside the page plays again', async () => {
  const { p } = await open()
  await player(p, 'preload="metadata" src="/attachments/1/a.wav"')
  await expect.poll(async () => (await now(p)).length).toBe(3)
  const readable = (blob: string) => p.evaluate((u) => fetch(u).then(() => true, () => false), blob)
  const first = await p.evaluate(() => document.querySelector('audio')!.src)
  expect(await readable(first)).toBe(true)
  await p.evaluate(() => { document.querySelector('audio')!.src = '/attachments/2/b.wav' })
  await expect.poll(() => readable(first)).toBe(false)
  await expect.poll(async () => (await now(p)).length).toBe(3)
  const second = await p.evaluate(() => document.querySelector('audio')!.src)
  expect(second).toMatch(/^blob:/)
  expect(await p.evaluate(async () => {
    document.querySelector('audio')!.remove()
    const a = new Audio('/sounds/ring.wav')
    for (let i = 0; i < 2; i++) { await a.play(); a.pause() }
    return a.src.startsWith('blob:')
  })).toBe(true)
  expect(await readable(second)).toBe(false)
  await p.close()
})

// WebKit pauses a film that leaves the page, and that pause can stop the whole page for good (linux-media.ts says how).
check('a film that leaves the page as it plays has let go of its file before the browser pauses it, and plays again when it comes back', async () => {
  const { p, read } = await open()
  expect(await p.evaluate(async () => {
    const said: unknown[] = [], own = URL.createObjectURL(await fetch('/help/2/own.webm').then((r) => r.blob()))
    for (const src of ['/help/1/film.webm', own]) {
      document.body.insertAdjacentHTML('beforeend', `<div><video muted loop src="${src}"></video></div>`)
      const v = document.querySelector('video')!, box = v.parentElement!
      await v.play()
      // To another place in one go: it plays on.
      document.body.append(v)
      await new Promise((r) => setTimeout(r, 50))
      said.push(v.paused, v.readyState > 0)
      box.append(v)
      await new Promise((r) => setTimeout(r, 50))
      box.remove()
      await Promise.resolve()
      said.push(v.readyState, v.getAttribute('src') === src)
      document.body.append(v)
      await v.play()
      said.push(v.readyState > 0 && !v.paused)
      v.pause()
      v.remove()
    }
    return said
  })).toEqual([false, true, 0, true, true, false, true, 0, true, true])
  expect(read).toEqual(['/help/2/own.webm', '/help/1/film.webm', '/help/1/film.webm'])
  await p.close()
})
