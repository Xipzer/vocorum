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

// The same stop meets a film that is told to pause as it plays: its player ends that one, and stands at the same place in a new one.
check('a film that is paused as it plays is not paused by the browser: it stands at the same place under its last picture, and goes on from there', async () => {
  const { p, read } = await open()
  expect(await p.evaluate(async () => {
    document.body.insertAdjacentHTML('beforeend', '<p style="position:relative"><video muted loop autoplay controls src="/help/1/film.webm"></video></p>')
    const v = document.querySelector('video')!, wait = (ms: number) => new Promise((r) => setTimeout(r, ms)), told: string[] = []
    const until = async (is: () => boolean) => { for (let i = 0; i < 300 && !is(); i++) await wait(10); return is() }
    for (const type of ['pause', 'error']) v.addEventListener(type, () => told.push(type))
    await until(() => v.currentTime > 0.3)
    v.playbackRate = 1.5
    const at = v.currentTime, box = JSON.stringify(v.getBoundingClientRect())
    v.pause()
    const still = document.querySelector('canvas')
    // At once, as after any pause; and the browser's own pause was not asked: that one keeps the film it has.
    const said: unknown[] = [v.paused, v.readyState, Math.abs(v.currentTime - at) < 0.1, box === JSON.stringify(v.getBoundingClientRect()), !!still && box === JSON.stringify(still.getBoundingClientRect())]
    said.push(await until(() => !document.querySelector('canvas')), v.readyState > 1, v.paused, Math.abs(v.currentTime - at) < 0.1, v.playbackRate, box === JSON.stringify(v.getBoundingClientRect()), v.getAttribute('style') || null, told.join())
    await v.play()
    said.push(v.currentTime >= at - 0.1, await until(() => v.currentTime > at + 0.2))
    // Told to go on before it stands: it does, once it does.
    v.pause()
    await v.play()
    said.push(!v.paused, v.currentTime > at)
    // And a pause meanwhile holds.
    v.pause()
    const went = v.play().then(() => 'played', (e: DOMException) => e.name)
    v.pause()
    said.push(await went, v.paused)
    // Emptied before it stands, as a chat does with one it leaves: nothing is left of it, and it plays again with a file.
    await until(() => !document.querySelector('canvas'))
    await v.play()
    v.pause()
    v.removeAttribute('src')
    v.load()
    said.push(await until(() => !document.querySelector('canvas')))
    v.src = '/help/1/film.webm'
    await v.play()
    said.push(!v.paused)
    return said
  })).toEqual([true, 0, true, true, true, true, true, true, true, 1.5, true, null, 'pause', true, true, true, true, 'AbortError', true, true, true])
  // Each time from the file it has.
  expect(read).toEqual(['/help/1/film.webm', '/help/1/film.webm'])
  await p.close()
})

const running = (p: Page, attributes: string, style = '') => p.evaluate(async ([a, style]) => {
  document.body.insertAdjacentHTML('beforeend', `<div style="position:relative;width:300px"><video ${a} style="${style}" src="/help/1/film.webm"></video></div>`)
  const v = document.querySelector('video')!, w = window as unknown as { v: HTMLVideoElement; told: string[]; until: (is: () => boolean) => Promise<boolean> }
  w.v = v
  w.until = async (is) => { for (let i = 0; i < 400 && !is(); i++) await new Promise((r) => setTimeout(r, 10)); return is() }
  await v.play()
  await w.until(() => v.currentTime > 0.3)
  w.told = []
  for (const type of ['pause', 'play', 'error']) v.addEventListener(type, () => w.told.push(type))
}, [attributes, style] as const)
declare const v: HTMLVideoElement, told: string[], until: (is: () => boolean) => Promise<boolean>

check('a film paused and at once told to go on does so from there, and says each once', async () => {
  const { p } = await open()
  await running(p, 'loop muted')
  expect(await p.evaluate(async () => {
    const at = v.currentTime
    v.pause()
    await v.play()
    return [!v.paused, Math.abs(v.currentTime - at) < 0.3, await until(() => v.currentTime > at + 0.3 && !document.querySelector('canvas')), told.join()]
  })).toEqual([true, true, true, 'pause,play'])
  await p.close()
})

check('what a page reads of a film it has just paused is what it was', async () => {
  const { p } = await open()
  await running(p, 'loop')
  expect(await p.evaluate(async () => {
    v.volume = 0.4
    v.playbackRate = 1.5
    const at = v.currentTime, read = () => [v.paused, v.ended, Math.abs(v.currentTime - at) < 0.1, v.playbackRate, v.muted, v.volume].join()
    v.pause()
    const first = read()
    await until(() => v.readyState > 1 && !v.seeking)
    return [first, read(), told.join()]
  })).toEqual(['true,false,true,1.5,false,0.4', 'true,false,true,1.5,false,0.4', 'pause'])
  await p.close()
})

check('the picture laid over a film goes with it, and as it changes its size', async () => {
  const { p } = await open()
  for (const what of ['leaves', 'narrow', 'large', 'hidden']) {
    await running(p, 'loop muted', 'width:100%')
    expect(await p.evaluate(async (what) => {
      v.pause()
      const before = document.querySelectorAll('canvas').length, box = v.parentElement!
      if (what === 'leaves') v.remove()
      if (what === 'narrow') box.style.width = '120px'
      if (what === 'large') Object.assign(v.style, { position: 'fixed', inset: '0', width: '100%', height: '100%' })
      if (what === 'hidden') box.style.display = 'none'
      // Before the next picture of the page is drawn, not once the film is ready.
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r)))
      const said = [before, document.querySelectorAll('canvas').length, Math.round(v.getBoundingClientRect().width)]
      if (what === 'leaves') { box.append(v); await v.play(); said.push(Number(!v.paused)) }
      box.remove()
      return said
    }, what), what).toEqual(what === 'leaves' ? [1, 0, 0, 1] : [1, 0, what === 'narrow' ? 120 : what === 'large' ? 1280 : 0])
  }
  await p.close()
})

// Help's films do this for ever: a step that has ended begins anew.
check('a jump in a film that plays gives it its file anew too: it plays on from there, and a pause meanwhile holds', async () => {
  const { p, read } = await open()
  await running(p, 'loop muted')
  expect(await p.evaluate(async () => {
    const said: unknown[] = []
    for (const to of [0, 1.5]) {
      v.currentTime = to
      said.push(v.readyState, v.currentTime, !!document.querySelector('canvas'), await until(() => !v.paused && !document.querySelector('canvas') && v.currentTime > to), v.currentTime < to + 1)
    }
    said.push(told.includes('pause'))
    told.length = 0
    v.currentTime = 0.5
    v.pause()
    said.push(await until(() => !document.querySelector('canvas') && !v.seeking), v.paused, v.currentTime, told.join())
    // One that stands jumps as ever.
    v.currentTime = 1
    said.push(!!document.querySelector('canvas'), await until(() => !v.seeking), v.currentTime)
    return said
  })).toEqual([0, 0, true, true, true, 0, 1.5, true, true, true, false, true, true, 0.5, 'pause', false, true, 1])
  expect(read).toEqual(['/help/1/film.webm'])
  await p.close()
})

check('a player that was left at a place gets there once its file shows something, and reads as there from the start', async () => {
  const { p } = await open()
  expect(await p.evaluate(async () => {
    document.body.insertAdjacentHTML('beforeend', '<div><video muted preload="none" src="/help/1/film.webm"></video></div>')
    const v = document.querySelector('video')!, seen: number[] = [], jumps: string[] = []
    v.addEventListener('seeking', () => jumps.push(v.src.slice(0, 5)))
    for (const type of ['emptied', 'loadedmetadata', 'loadeddata', 'seeking', 'seeked']) v.addEventListener(type, () => { if (v.src.startsWith('blob:')) seen.push(v.currentTime) })
    v.currentTime = 1.5
    await v.play()
    const said: unknown[] = [seen.length > 0 && seen.every((t) => t >= 1.5 && t < 1.8), v.currentTime >= 1.5 && v.currentTime < 1.8]
    said.push(jumps.join())
    // Told of another place on the way, it goes there.
    v.currentTime = 0.5
    v.currentTime = 2
    said.push(v.currentTime)
    await new Promise((r) => v.addEventListener('playing', r, { once: true }))
    said.push(v.currentTime >= 2 && v.currentTime < 2.3)
    // With another file on the way, the place is not that one's.
    v.currentTime = 1
    v.src = '/help/3/other.webm'
    said.push(v.currentTime)
    return said
  })).toEqual([true, true, 'blob:', 2, true, 0])
  await p.close()
})

// Seen in the Linux app: the new picture of a GIF was the one before the last, and it stepped back by one as the window lost the focus.
check('a GIF keeps its last picture for as long as it is held; it goes as the GIF goes on, or is told of another place', async () => {
  const { p } = await open()
  await running(p, 'loop muted')
  expect(await p.evaluate(async () => {
    const said: unknown[] = [], over = () => document.querySelectorAll('canvas').length
    for (const what of ['goes on', 'jumps']) {
      v.pause()
      await until(() => v.readyState > 1 && !v.seeking)
      await new Promise((r) => setTimeout(r, 300))
      said.push(over())
      if (what === 'goes on') await v.play()
      else v.currentTime = 1
      said.push(await until(() => !over()), v.paused)
      if (v.paused) await v.play()
    }
    return said
  })).toEqual([1, true, false, 1, true, true])
  await p.close()
})

check('paused again before its first picture was gone, a film has the size it had, not a fixed one', async () => {
  const { p } = await open()
  await running(p, 'loop muted')
  expect(await p.evaluate(async () => {
    for (let i = 0; i < 3; i++) {
      v.pause()
      await v.play()
    }
    v.currentTime = 1
    v.pause()
    await v.play()
    return [await until(() => !document.querySelector('canvas')), v.style.width, v.style.height]
  })).toEqual([true, '', ''])
  await p.close()
})

// WebKit asks the page's thread for something as it opens a file, and waits. A file taken away right then stopped the page for good
// (webkit.org/b/330831): a GIF did, scrolled past as it began.
check('a file that is being opened is taken away only once it is open, and what was to play then does not', async () => {
  const { p } = await open('?bare')
  await p.addInitScript(() => {
    const w = window as unknown as { ends: number[] }, { load } = HTMLMediaElement.prototype
    w.ends = []
    HTMLMediaElement.prototype.load = function () { w.ends.push(this.readyState); return load.call(this) }
  })
  await p.goto(origin)
  expect(await p.evaluate(async () => {
    const w = window as unknown as { ends: number[] }, wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    document.body.insertAdjacentHTML('beforeend', '<div><video muted loop preload="none" src="/help/1/film.webm"></video></div>')
    const v = document.querySelector('video')!, went = v.play().then(() => 'played', (e: DOMException) => e.name)
    while (!v.src.startsWith('blob:')) await wait(0)
    const said: unknown[] = [v.readyState]
    v.removeAttribute('src')
    v.load()
    said.push(w.ends.length, await went)
    for (let i = 0; i < 200 && !w.ends.length; i++) await wait(10)
    await wait(100)
    said.push(w.ends.length, w.ends.every((ready) => ready > 0), v.readyState, v.paused)
    // It plays as any other with its next file.
    v.src = '/help/1/film.webm'
    await v.play()
    said.push(v.paused)
    // Open, it is emptied at once.
    v.removeAttribute('src')
    v.load()
    said.push(w.ends.length, v.readyState)
    return said
  })).toEqual([0, 0, 'AbortError', 1, true, 0, true, false, 2, 0])
  await p.close()
})

// Held by one listener of the film each, these pictures grew the Linux app's page by 4 MB a pause, until its process ended.
check('a picture that has been laid over a film keeps no memory and leaves no listener on the film', async () => {
  const { p } = await open()
  await running(p, 'loop muted')
  expect(await p.evaluate(async () => {
    let on = 0
    const { addEventListener: add, removeEventListener: remove } = v, stills: HTMLCanvasElement[] = [], counted = new Map<unknown, number>()
    v.addEventListener = function (type: string, fn: never, o?: AddEventListenerOptions) {
      const one = {}
      counted.set(one, 1)
      on++
      const gone = () => { if (counted.delete(one)) on-- }
      if (o?.once) add.call(v, type, gone, { once: true, signal: o.signal })
      o?.signal?.addEventListener('abort', gone)
      kept.push([type, fn, gone])
      add.call(v, type, fn, o)
    } as typeof v.addEventListener
    const kept: Array<[string, unknown, () => void]> = []
    v.removeEventListener = function (type: string, fn: never, o?: EventListenerOptions) {
      kept.find((k) => k[0] === type && k[1] === fn)?.[2]()
      remove.call(v, type, fn, o)
    } as typeof v.removeEventListener
    for (let i = 0; i < 3; i++) {
      for (const jump of [false, true]) {
        if (jump) v.currentTime = 1
        else v.pause()
        stills.push(document.querySelector('canvas')!)
        await v.play()
        await until(() => !document.querySelector('canvas') && v.readyState > 1 && !v.seeking)
      }
    }
    await new Promise((r) => setTimeout(r, 100))
    return [stills.length, stills.reduce((sum, one) => sum + one.width * one.height, 0), on]
  })).toEqual([6, 0, 0])
  await p.close()
})

// WebKit's own clock of a film that goes round stands at 0 from its second round on, though the film runs; it tells of each start.
check('a film in its second round has the place it shows: read, paused there, and as it goes on', async () => {
  const { p } = await open('?bare')
  await p.addInitScript(() => {
    const clock = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!, still = new WeakSet<EventTarget>()
    window.addEventListener('seeking', (e) => { const v = e.target as HTMLVideoElement; if (v.loop && !v.paused) still.add(v) }, true)
    window.addEventListener('emptied', (e) => { still.delete(e.target!) }, true)
    Object.assign(window, { real: (v: HTMLMediaElement) => clock.get!.call(v) as number })
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { ...clock, get(this: HTMLMediaElement) { return still.has(this) ? 0 : clock.get!.call(this) } })
  })
  await p.goto(origin)
  await running(p, 'loop muted')
  expect(await p.evaluate(async () => {
    const real = (window as unknown as { real: (v: HTMLMediaElement) => number }).real, near = (a: number, b: number) => Math.abs(a - b) < 0.12
    let rounds = 0
    v.addEventListener('seeking', () => { if (!v.paused) rounds++ })
    await until(() => rounds > 0 && real(v) > 0.5 && real(v) < v.duration - 0.5)
    const at = v.currentTime, said: unknown[] = [near(at, real(v))]
    v.pause()
    said.push(near(v.currentTime, at))
    await until(() => v.readyState > 1 && !v.seeking)
    said.push(near(real(v), at), near(v.currentTime, at))
    await v.play()
    return [...said, v.currentTime >= at - 0.1]
  })).toEqual([true, true, true, true, true])
  await p.close()
})
