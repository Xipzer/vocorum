import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold, type Size } from './fold-kit.ts'

let f: Fold, channel: string, source: string, reply: string
const draft = 'Keep this draft\n  and its selection'
const poster = '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><rect width="900" height="600" fill="#465eac"/><circle fill="#4cb88c" cx="240" cy="300" r="160"/></svg>'
const photo = { id: '70', filename: 'photo.png', url: '/attachments/70/photo.png', content_type: 'image/png', width: 900, height: 600, size: 999 }
const tablet = { width: 834, height: 1194 }
const gallery = (url: string) => ({ flags: 1 << 15, attachments: [], components: [{ type: 12, items: [{ media: { url, width: 900, height: 600 } }] }] })
const pairs = process.env['MEDIA_PAIRS_DIR']
let clip: Buffer | undefined

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const thread = await f.demo.kimaki.threads.create({ name: 'Playback' })
  channel = thread.id
  source = (await thread.send('Example')).id
  reply = (await thread.send({ content: 'A separate reply.', reply: { messageReference: source } })).id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

async function scene(size: Size, theme: string, data: object, localEvents = false) {
  const p = await f.page(size, { theme }, { ios: size !== 'desktop', touch: size !== 'desktop' })
  const errors: string[] = []
  let original: object, frame: ((t: string, d: object) => void) | undefined
  if (engine === 'webkit' || localEvents) await p.routeWebSocket('**/client/events', ws => {
    frame = (t, d) => ws.send(JSON.stringify({ t, d }))
    // One the hub's state does not name: what the page asked for as it started is asked for again at once.
    frame('HELLO', { line: 'made-up' })
  })
  p.on('pageerror', e => errors.push(e.name))
  await p.route(`**/client/channels/${channel}/messages?*`, async r => {
    const json = await (await r.fetch()).json()
    for (const m of json.messages) if (m.id === source) original = Object.assign(m, data)
    await r.fulfill({ json })
  })
  const row = p.locator(`#m-${source}`), box = p.locator('.composer textarea').first()
  const open = async () => {
    await f.go(p, `#/c/${channel}`)
    await row.waitFor()
    await box.fill(draft); await box.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(5, 9)); await box.blur()
  }
  const shot = async (name: string, state: object = {}) => {
    if (!pairs) return
    const file = path.join(pairs, `${name}-${theme}-${p.viewportSize()!.width}-${engine}`)
    await p.screenshot({ path: `${file}.png` })
    fs.writeFileSync(`${file}.json`, JSON.stringify(state))
  }
  const check = async () => {
    expect(await box.inputValue()).toBe(draft)
    expect(await box.evaluate(el => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd])).toEqual([5, 9])
    expect(errors).toEqual([])
  }
  const edit = async (patch: object) => {
    const m = { ...original, ...patch }
    if (frame) return frame('MESSAGE_UPDATE', m)
    f.hub.events.send('MESSAGE_UPDATE', m, { channelId: channel })
    await f.hub.events.flush()
  }
  const refresh = async (switchViewer = false) => {
    if (switchViewer) await p.route('**/client/state', async r => {
      const response = await r.fetch({ headers: { ...(await r.request().allHeaders()), 'x-vocorum-state': '' } }), s = await response.json()
      if (!s.me || !s.users) return r.fulfill({ response })
      const person = s.users.find((u: {id: string}) => u.id === s.me.id)
      s.me.id = '909'; s.hub_owner = false
      Object.assign(person, { id: '909', global_name: 'Second reader' })
      await r.fulfill({ json: s })
    })
    const response = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
    const change = { guild_id: f.demo.thread.guildId }
    if (localEvents) frame!('ACCESS_CHANGED', change)
    else { f.hub.events.send('ACCESS_CHANGED', change); await f.hub.events.flush() }
    await (await response).finished()
    if (switchViewer) await expect.poll(() => p.evaluate(() => location.hash)).toBe('#/channels')
    await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  }
  return { p, row, box, errors, open, check, shot, edit, refresh }
}

async function videoSource(p: Page) {
  if (!clip) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-'))
    try {
      const file = path.join(dir, 'clip.webm')
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10', '-t', '8', '-c:v', 'libvpx', '-threads', '1', file])
      clip = fs.readFileSync(file)
    } catch { return false } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  }
  await p.route('**/attachments/**', r => {
    if (r.request().url().includes('poster=1')) return r.fulfill({ contentType: 'image/svg+xml', body: poster })
    const range = r.request().headers()['range']?.match(/^bytes=(\d+)-/)
    const at = Number(range?.[1] ?? 0), size = clip!.length
    return r.fulfill({ status: range ? 206 : 200, contentType: 'video/webm', body: clip!.subarray(at), headers: {
      'accept-ranges': 'bytes', ...(range && { 'content-range': `bytes ${at}-${size - 1}/${size}` }),
    } })
  })
  return true
}

const movie = { ...photo, width: 240, height: 135, filename: 'sample.webm', url: '/attachments/70/sample.webm', content_type: 'video/webm' }
const loop = { type: 'gifv', video: { url: '/attachments/72/loop.webm', width: 160, height: 90 } }
const playback = (el: Element) => {
  const v = el as HTMLVideoElement
  return { src: v.hasAttribute('src'), poster: v.hasAttribute('poster'), ready: v.readyState, paused: v.paused,
    time: v.currentTime, rate: v.playbackRate, volume: v.volume, muted: v.muted, height: v.offsetHeight }
}
const released = { src: false, poster: false, ready: 0, paused: true }
// A headless Chromium tab stays visible when another page is brought to front. Deliver the
// visibility transition explicitly while real videos are still intersecting and decoding.
const background = (p: Page, hidden: boolean) => p.evaluate(value => {
  Object.defineProperties(document, {
    hidden: { value, configurable: true },
    visibilityState: { value: value ? 'hidden' : 'visible', configurable: true },
  })
  document.dispatchEvent(new Event('visibilitychange'))
}, hidden)

// Some Linux WebKit builds crash on video without the GStreamer WebM plugins.
const webm = engine === 'chromium' || process.env['FOLD_WEBM'] === '1'
for (const boundary of ['switch', 'switch then regrant', 'same viewer'] as const) {
  test.skipIf(!behaviour || !webm)(`Inline video ownership: ${boundary} during renewal`, async ctx => {
    const file = (v: number) => ({ ...movie, url: `${movie.url}?v=${v}` })
    const data = { attachments: [file(1)] }
    const { p, row, box, errors, open, edit, refresh } = await scene('desktop', 'vocorum', data, true)
    const release = Promise.withResolvers<void>()
    try {
      if (!await videoSource(p)) return ctx.skip()
      let second = false, listed = true
      await p.route('**/client/state', async route => {
        const response = await route.fetch({ headers: { ...(await route.request().allHeaders()), 'x-vocorum-state': '' } })
        if (!response.ok()) return route.fulfill({ response })
        const state = await response.json()
        if (!state.me || !state.users || !state.threads) return route.fulfill({ response })
        if (second) {
          const user = state.users.find((u: { id: string }) => u.id === state.me.id)
          state.me.id = '909'; state.hub_owner = false
          Object.assign(user, { id: '909', global_name: 'Second reader' })
        }
        if (!listed) state.threads = state.threads.filter((t: { id: string }) => t.id !== channel)
        await route.fulfill({ json: state })
      })
      const streams: string[] = []
      await p.route('**/sample.webm?*', async route => {
        const query = new URL(route.request().url()).searchParams
        if (!query.has('poster')) {
          streams.push(query.get('v')!)
          if (query.get('v') === '2') await release.promise
        }
        await route.fallback()
      })
      const video = row.locator('.video-attachment video')
      const visit = async (id: string) => p.evaluate(id => { location.hash = `#/c/${id}` }, id)
      const watch = async (time: number) => {
        await video.evaluate(async (v: HTMLVideoElement) => { v.muted = true; await v.play() })
        await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.2)
        await video.evaluate((v: HTMLVideoElement, time) => { v.pause(); v.currentTime = time }, time)
        await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.seeking && v.readyState >= 2 && v.currentTime)).toBe(time)
      }
      const fresh = async (text: string) => {
        await row.locator('video[src]').waitFor()
        await expect.poll(() => box.inputValue()).toBe(text)
        await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
        expect(await video.evaluate(playback)).toMatchObject({ paused: true, poster: true, time: 0, ready: 0 })
        expect(streams).toEqual([])
      }
      await p.addInitScript(() => document.addEventListener('play', e => {
        if (e.target instanceof HTMLVideoElement) {
          const data = document.documentElement.dataset
          data.plays = String(Number(data.plays ?? 0) + 1)
        }
      }, true))
      await open()
      await row.locator('video[src]').waitFor()
      await watch(2.5)
      await edit({ attachments: [file(2)] })
      await expect.poll(() => streams.includes('2')).toBe(true)
      const old = (await video.elementHandle())!
      second = boundary !== 'same viewer'
      listed = boundary === 'switch'
      data.attachments = [file(3)]
      streams.length = 0
      await refresh()
      await video.waitFor({ state: 'detached' })
      expect(await old.evaluate(playback)).toMatchObject(released)
      release.resolve()
      await old.evaluate(el => {
        for (const name of ['loadeddata', 'seeked', 'pause']) el.dispatchEvent(new Event(name))
      })
      // Losing a thread may take its owner to the parent channel's composer.
      expect(await p.locator('.composer textarea').evaluateAll(els => els.map(el => (el as HTMLTextAreaElement).value))).not.toContain(draft)
      expect(streams).toEqual([])
      if (!listed) { listed = true; await refresh() }
      await visit(channel)
      if (second) {
        await fresh('')
        expect(await p.evaluate(() => document.documentElement.dataset.plays)).toBe('1')
        await watch(4)
        second = false
        streams.length = 0
        await refresh()
        await video.waitFor({ state: 'detached' })
        await visit(channel)
        await fresh(draft)
      } else {
        const kept = async () => {
          await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused && v.readyState >= 2 && !v.seeking && v.currentTime)).toBe(2.5)
          expect(await box.inputValue()).toBe(draft)
        }
        await kept()
        await visit(f.demo.kimaki.id)
        await video.waitFor({ state: 'detached' })
        await visit(channel)
        await kept()
      }
      expect(await p.evaluate(() => document.documentElement.dataset.plays)).toBe(boundary === 'same viewer' ? '1' : '2')
      expect(errors).toEqual([])
    } finally { release.resolve(); await p.context().close() }
  })
}

for (const journey of ['renewal', 'remount', 'covered mosaic', 'source fragment'] as const) {
  test.skipIf(!behaviour || !webm)(`Inline video return: ${journey} keeps the decoded pause point`, async ctx => {
    const tile = journey === 'covered mosaic'
    const fragment = journey === 'source fragment' ? '#chapter-2' : ''
    const url = movie.url + '?v=1' + fragment
    // One video is a standalone player. A second attachment exercises the mosaic tile.
    const attachments = [{ ...movie, url }]
    if (tile) attachments.push({ ...photo, id: '72', url: '/attachments/72/photo.png?poster=1' })
    const { p, row, open, edit, check } = await scene('desktop', tile ? 'vocorum' : 'dark', { attachments })
    try {
      if (!await videoSource(p)) return ctx.skip()
      await p.addInitScript(() => document.addEventListener('play', e => {
        if (e.target instanceof HTMLVideoElement) document.documentElement.dataset.videoPlayed = 'yes'
      }, true))
      await open()
      const video = row.locator(tile ? '.media-cell video' : '.video-attachment video')
      const loaded = async (url: string, fresh = false) => {
        await expect.poll(() => video.getAttribute('src').then(src => src?.split('#')[0])).toBe(url.split('#')[0])
        // Only force a fresh poster to decode. A restored player must seek on its own.
        if (fresh) {
          expect(await video.getAttribute('preload')).toBe('none')
          await video.evaluate((v: HTMLVideoElement) => { v.preload = 'auto' })
        }
        // WebKit can report the requested time before decoding, then seek to the poster.
        await expect.poll(() => video.evaluate((v: HTMLVideoElement) =>
          [v.videoWidth, v.videoHeight, v.readyState >= 2, !v.seeking, !v.error])).toEqual([320, 180, true, true, true])
        await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
        expect(await video.evaluate((v: HTMLVideoElement) => [v.paused, v.autoplay, v.seeking])).toEqual([true, false, false])
      }
      await loaded(url, true)
      expect(await video.getAttribute('src')).toBe(fragment ? url : url + '#t=0.1')
      expect(await video.getAttribute('poster')).toBe(movie.url + '?v=1&poster=1')
      await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 2.5 })
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.seeking && v.currentTime)).toBe(2.5)
      const renewed = movie.url + '?v=2'
      if (journey === 'renewal') {
        await edit({ attachments: [{ ...movie, url: renewed }] })
      } else if (journey === 'remount') {
        await edit({ attachments: [] })
        await video.waitFor({ state: 'detached' })
        await edit({ attachments })
      } else {
        await background(p, true)
        expect(await video.evaluate(playback)).toMatchObject(released)
        await background(p, false)
      }
      await loaded(journey === 'renewal' ? renewed : url)
      expect(await video.evaluate(playback)).toMatchObject({ paused: true, time: 2.5, poster: false })
      expect(await video.getAttribute('preload')).toBe('metadata')
      expect(await video.getAttribute('src')).toBe(journey === 'renewal' ? renewed : url)
      expect(await p.evaluate(() => document.documentElement.dataset.videoPlayed)).toBeUndefined()
      await check()
      const resumed = await video.evaluate(async (v: HTMLVideoElement) => { v.muted = true; await v.play(); return v.currentTime })
      expect(resumed).toBeGreaterThanOrEqual(2.5)
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(2.55)
      await video.evaluate((v: HTMLVideoElement) => v.pause())
      if (journey === 'renewal') {
        await p.evaluate(() => { delete document.documentElement.dataset.videoPlayed })
        const replacement = '/attachments/71/sample.webm?v=2'
        await edit({ attachments: [{ ...movie, id: '71', url: replacement }] })
        await loaded(replacement, true)
        expect(await video.getAttribute('src')).toBe(replacement + '#t=0.1')
        expect(await video.getAttribute('poster')).toBe(replacement + '&poster=1')
        expect((await video.evaluate(playback)).time).toBeLessThanOrEqual(0.1)
        expect(await p.evaluate(() => document.documentElement.dataset.videoPlayed)).toBeUndefined()
      }
      await check()
    } finally { await p.context().close() }
  })
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour || engine !== 'chromium')(`covered media: channel transition keeps no second player ${theme}`, async ctx => {
    const { p, row, open, shot } = await scene('phone', theme, { attachments: [movie], embeds: [loop] })
    try {
      if (!await videoSource(p)) return ctx.skip()
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await open()
      const gif = row.locator('.gifv')
      await expect.poll(() => gif.evaluate(playback).then(s => s.time)).toBeGreaterThan(0.1)
      const old = (await gif.elementHandle())!
      const copy = await p.evaluate(async id => {
        const attach = Element.prototype.attachShadow
        let root: ShadowRoot | undefined
        Element.prototype.attachShadow = function (options) {
          const shadow = attach.call(this, options)
          if (this.classList.contains('chat-ghost')) root = shadow
          return shadow
        }
        location.hash = `#/c/${id}`
        await new Promise(r => setTimeout(r, 200))
        Element.prototype.attachShadow = attach
        const videos = [...(root?.querySelectorAll('video') ?? [])]
        return { captured: !!root, count: videos.length, active: videos.filter(v => !v.paused).length, sources: videos.filter(v => v.hasAttribute('src')).length }
      }, f.demo.kimaki.id)
      const original = await old.evaluate(playback)
      await shot('channel-copy', { original, copy })
      expect(original).toMatchObject(released)
      expect(copy).toMatchObject({ captured: true, active: 0, sources: 0 })
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour || engine !== 'chromium')(`covered media: channel list and viewer ${theme}`, async ctx => {
    const { p, row, open, shot, check } = await scene('phone', theme, { attachments: [movie], embeds: [loop] })
    try {
      if (!await videoSource(p)) return ctx.skip()
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await open()
      const inline = row.locator('.video-attachment video'), gif = row.locator('.gifv')
      const read = async () => ({ clip: await inline.evaluate(playback), loop: await gif.evaluate(playback) })
      await p.waitForFunction(() => (document.querySelector<HTMLVideoElement>('.gifv')?.currentTime ?? 0) > 0.1, null, { timeout: 3500 })
      await inline.evaluate(async el => {
        const v = el as HTMLVideoElement
        v.muted = true; await v.play(); v.playbackRate = 1.5; v.currentTime = 2
        localStorage.setItem('video:playOnOpen', '0')
      })
      const start = await read()
      await p.locator('.chat-header .menu').tap()
      await p.locator('.chat[aria-hidden="true"]').waitFor({ state: 'attached', timeout: 2500 })
      const intersecting = await row.locator('video').evaluateAll(els => Promise.all(els.map(el => new Promise<boolean>(resolve => {
        const io = new IntersectionObserver(([e]) => { io.disconnect(); resolve(e!.isIntersecting) })
        io.observe(el)
      }))))
      const first = await read()
      await p.waitForTimeout(200)
      const covered = await read()
      await shot('channels-covered', { start, intersecting, first, covered })
      expect.soft(intersecting).toEqual([true, true])
      expect.soft(covered.clip).toMatchObject(released)
      expect.soft(covered.loop).toMatchObject(released)
      await p.locator(`.sidebar.open [data-nav="${channel}"]`).first().tap({ timeout: 3000 })
      await p.locator('.chat:not([aria-hidden]) .video-expand').waitFor({ timeout: 3000 })
      await expect.poll(() => gif.evaluate(playback).then(s => s.paused)).toBe(false)
      const back = await read()
      expect.soft(back.clip.paused).toBe(true)
      expect.soft(back.clip.time).toBeGreaterThanOrEqual(start.clip.time - 0.05)
      expect.soft(back.clip.rate).toBe(1.5)
      expect.soft(back.clip.height).toBe(start.clip.height)
      await inline.evaluate(el => { const v = el as HTMLVideoElement; v.pause(); v.currentTime = 3 })
      await row.getByLabel('Open full screen').click()
      const viewer = p.locator('.lightbox-stage video')
      await p.waitForFunction(() => (document.querySelector<HTMLVideoElement>('.lightbox-stage video')?.readyState ?? 0) >= 2)
      const behind = await read()
      await shot('viewer-covered', { back, behind, viewer: await viewer.evaluate(playback) })
      expect.soft(behind.clip).toMatchObject(released)
      expect.soft(behind.loop).toMatchObject(released)
      expect.soft(await viewer.evaluate(playback)).toMatchObject({ time: 3, rate: 1.5, paused: true })
      await p.keyboard.press('Escape')
      await viewer.waitFor({ state: 'detached' })
      await expect.poll(() => gif.evaluate(playback).then(s => s.paused)).toBe(false)
      expect.soft((await read()).clip.paused).toBe(true)
      await check()
    } finally { await p.context().close() }
  }, 20_000)

  test.skipIf(!behaviour || engine !== 'chromium')(`covered media: background and paused loop ${theme}`, async ctx => {
    const { p, row, open, shot, check } = await scene('desktop', theme, { attachments: [movie], embeds: [loop] })
    try {
      if (!await videoSource(p)) return ctx.skip()
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await open()
      const inline = row.locator('.video-attachment video'), gif = row.locator('.gifv')
      await expect.poll(() => gif.evaluate(playback).then(s => s.time)).toBeGreaterThan(0.1)
      await inline.evaluate(async el => {
        const v = el as HTMLVideoElement
        v.muted = true; await v.play(); v.pause(); v.currentTime = 2; v.playbackRate = 1.25
      })
      await background(p, true)
      const first = await gif.evaluate(playback)
      await p.waitForTimeout(200)
      const hidden = [await inline.evaluate(playback), await gif.evaluate(playback)]
      await background(p, false)
      await expect.poll(() => gif.evaluate(playback).then(s => !s.paused && s.time > 0.1)).toBe(true)
      const active = await inline.evaluate(playback)
      await gif.evaluate(el => (el as HTMLVideoElement).pause())
      await background(p, true)
      await background(p, false)
      await p.waitForTimeout(160)
      const stopped = await gif.evaluate(playback)
      await shot('background', { first, hidden, active, stopped })
      for (const state of hidden) expect.soft(state).toMatchObject(released)
      expect.soft(active).toMatchObject({ time: 2, rate: 1.25, paused: true })
      expect.soft(stopped.paused).toBe(true)
      await check()
    } finally { await p.context().close() }
  }, 15_000)

  test.skipIf(!behaviour || engine !== 'chromium')(`interrupted viewer returns the selected frame after offscreen release ${theme}`, async ctx => {
    const { p, row, open, shot, check } = await scene('desktop', theme, gallery(movie.url))
    try {
      if (!await videoSource(p)) return ctx.skip()
      await open()
      const inline = row.locator('.video-attachment video'), viewer = p.locator('.lightbox-stage video')
      await inline.evaluate(async el => {
        const v = el as HTMLVideoElement
        v.muted = true; await v.play(); v.pause(); v.currentTime = 3; v.playbackRate = 1.5
        localStorage.setItem('video:playOnOpen', '0')
      })
      await row.getByLabel('Open full screen').click()
      await p.waitForFunction(() => (document.querySelector<HTMLVideoElement>('.lightbox-stage video')?.readyState ?? 0) >= 2)
      const handle = (await viewer.elementHandle())!
      await viewer.evaluate(el => {
        const v = el as HTMLVideoElement
        v.volume = 0.25; v.currentTime = 5; v.playbackRate = 0.75
      })
      await background(p, true)
      const away = await viewer.evaluate(playback)
      await background(p, false)
      await p.waitForFunction(() => (document.querySelector<HTMLVideoElement>('.lightbox-stage video')?.readyState ?? 0) >= 2)
      const restored = await viewer.evaluate(playback)
      // The launching row can leave the viewport while the portal is still playing.
      await inline.evaluate(el => { (el as HTMLElement).style.transform = 'translateY(-200vh)' })
      await expect.poll(() => inline.evaluate(playback).then(s => s.src)).toBe(false)
      await p.keyboard.press('Escape')
      await viewer.waitFor({ state: 'detached' })
      const left = await handle.evaluate(playback)
      await inline.evaluate(el => { (el as HTMLElement).style.transform = '' })
      await row.locator('video[src]').waitFor()
      const returned = await inline.evaluate(playback)
      await inline.evaluate(async el => { const v = el as HTMLVideoElement; await v.play(); v.pause() })
      const resumed = await inline.evaluate(playback)
      // Opt in to playing on open, then dismiss while the tab is hidden. The owner must
      // keep the last viewer frame, without starting a second player underneath it.
      await p.evaluate(() => localStorage.removeItem('video:playOnOpen'))
      await row.getByLabel('Open full screen').click()
      await p.waitForFunction(at => {
        const video = document.querySelector<HTMLVideoElement>('.lightbox-stage video')
        return video && !video.paused && video.currentTime > at + 0.05
      }, resumed.time, { timeout: 3000 })
      await background(p, true)
      const suspended = await viewer.evaluate(playback)
      await p.keyboard.press('Escape')
      await viewer.waitFor({ state: 'detached' })
      const closed = await inline.evaluate(playback)
      await background(p, false)
      await row.locator('video[src]').waitFor()
      const back = await inline.evaluate(playback)
      await shot('interrupted-return', { away, restored, left, returned, resumed, suspended, closed, back })
      expect.soft(away).toMatchObject(released)
      expect.soft(restored).toMatchObject({ time: 5, rate: 0.75, volume: 0.25, muted: true, paused: true })
      expect.soft(left).toMatchObject(released)
      expect.soft(returned).toMatchObject({ time: 5, rate: 0.75, volume: 0.25, muted: true, paused: true })
      expect.soft(resumed.time).toBeCloseTo(5, 1)
      expect.soft(suspended).toMatchObject(released)
      expect.soft(closed).toMatchObject(released)
      expect.soft(back.time).toBeGreaterThan(5.05)
      expect.soft(back.paused).toBe(true)
      await check()
    } finally { await p.context().close() }
  })
}

for (const theme of pairs ? ['vocorum', 'dark'] : ['vocorum']) {
  for (const size of (pairs ? ['phone', tablet, 'desktop'] : ['phone']) as Size[]) {
    const label = `${theme} ${typeof size === 'string' ? size : 'tablet'}`
    for (const kind of ['attachment', 'gallery'] as const) test.skipIf(!behaviour || engine !== 'chromium')(`player handoff keeps position, mute and speed in both directions: ${label} ${kind}`, async ctx => {
      const { p, row, open, check, shot, edit } = await scene(size, theme, kind === 'gallery' ? gallery('/attachments/70/sample.webm') : { attachments: [{ ...photo, filename: 'sample.webm', url: '/attachments/70/sample.webm', content_type: 'video/webm' }] })
      try {
        if (!await videoSource(p)) return ctx.skip()
        await open()
        const inline = row.locator('video[src]'), viewer = p.locator('.lightbox-stage video')
        const state = (v: Element) => {
          const video = v as HTMLVideoElement
          return { time: video.currentTime, muted: video.muted, rate: video.playbackRate, paused: video.paused }
        }
        await inline.evaluate(async el => {
          const v = el as HTMLVideoElement
          v.muted = true; v.playbackRate = 1.5
          await v.play(); v.pause(); v.currentTime = 3
          localStorage.setItem('video:playOnOpen', '0')
        })
        await expect.poll(() => inline.evaluate(state).then(s => s.time)).toBeCloseTo(3, 1)
        await row.getByLabel('Open full screen').click()
        await p.waitForFunction(() => { const v = document.querySelector('.lightbox-stage video') as HTMLVideoElement; return v?.readyState >= 2 && !v.seeking })
        const opened = await viewer.evaluate(state)
        await shot(`${kind}-expanded`, opened)
        expect.soft(opened).toMatchObject({ muted: true, rate: 1.5, paused: true })
        expect.soft(opened.time).toBeCloseTo(3, 1)
        await viewer.evaluate(async el => {
          const v = el as HTMLVideoElement
          v.muted = true; v.playbackRate = 0.75; await v.play(); v.pause(); v.currentTime = 5
        })
        await p.keyboard.press('Escape')
        await viewer.waitFor({ state: 'detached' })
        const returned = await inline.evaluate(state)
        await shot(`${kind}-returned`, returned)
        expect.soft(returned).toMatchObject({ paused: true, muted: true, rate: 0.75 })
        expect.soft(returned.time).toBeCloseTo(5, 1)
        if (kind === 'gallery') {
          await row.getByLabel('Open full screen').click()
          await viewer.evaluate(el => (el as HTMLVideoElement).play())
          const old = await viewer.elementHandle()
          await edit(gallery('/attachments/72/replacement.webm'))
          await row.locator('video[src*="replacement.webm"]').waitFor()
          const replace = { previousPaused: await old!.evaluate(el => (el as HTMLVideoElement).paused), viewer: await viewer.count(), next: await inline.evaluate(state) }
          await shot('gallery-replaced', replace)
          expect.soft(replace).toMatchObject({ previousPaused: true, viewer: 0, next: { rate: 1, paused: true } })
        }
        await check()
      } finally { await p.context().close() }
    })

    test.skipIf(!behaviour)(`a voice reply keeps its identity and player as the transcript arrives: ${label}`, async () => {
      const sound = Buffer.alloc(44 + 4 * 16000)
      sound.write('RIFF'); sound.writeUInt32LE(sound.length - 8, 4); sound.write('WAVEfmt ', 8); sound.writeUInt32LE(16, 16)
      sound.writeUInt16LE(1, 20); sound.writeUInt16LE(1, 22); sound.writeUInt32LE(8000, 24); sound.writeUInt32LE(16000, 28)
      sound.writeUInt16LE(2, 32); sound.writeUInt16LE(16, 34); sound.write('data', 36); sound.writeUInt32LE(sound.length - 44, 40)
      const text = 'Same words, same speaker.\nNext line.'
      const { p, row, open, check, shot, edit, refresh } = await scene(size, theme, { flags: 8192, content: '', voice_note: { attachment_id: '71', duration_secs: 4 }, attachments: [
        { id: '71', filename: 'note.wav', content_type: 'audio/wav', size: sound.length, url: '/attachments/71/note.wav?ex=12&hm=ab' },
      ] })
      try {
        await p.route('**/attachments/**', r => r.fulfill({ contentType: 'audio/wav', body: sound }))
        await open()
        const quote = p.locator(`#m-${reply} .reply-preview`), player = row.locator('.voice-message')
        const name = await row.locator('.voice-note-label svg').innerHTML()
        const read = async () => ({ excerpt: await quote.locator('.reply-text').innerText(), voice: await quote.locator('svg.reply-media').evaluateAll((icons, mark) => icons.some(el => el.innerHTML === mark), name), pill: await player.boundingBox() })
        const empty = await read()
        await shot('without-transcript', empty)
        expect.soft(empty.excerpt).toContain('0:04')
        expect.soft(empty.voice).toBe(true)
        await player.locator('.voice-volume').click()
        await player.locator('.voice-speed').click()
        await player.locator('.voice-play').click()
        await player.getByRole('button', { name: 'Pause voice note' }).waitFor()
        await player.locator('.voice-play').click()
        const saved = await player.locator('audio').elementHandle()
        await player.locator('.voice-wave').focus()
        await p.keyboard.press('ArrowLeft')
        await edit({ content: text })
        await row.locator('.voice-transcript').waitFor()
        const transcribed = await read()
        await shot('with-transcript', transcribed)
        expect.soft(transcribed.voice).toBe(true)
        expect(transcribed.excerpt).toContain('Same words')
        expect(await row.locator('.voice-transcript').textContent()).toBe(text)
        expect(await row.locator('.voice-message + .voice-transcript').count()).toBe(1)
        expect(await player.locator('audio').evaluate((v, old) => v === old && (old as HTMLAudioElement).muted && (old as HTMLAudioElement).playbackRate === 1.5, saved)).toBe(true)
        if (engine === 'chromium') {
          await player.locator('.voice-play').click()
          await p.locator('.voice-mini-toggle[aria-label="Pause playback"]').waitFor()
          await refresh()
          const state = { paused: await saved!.evaluate(el => (el as HTMLAudioElement).paused), dock: await p.locator('.voice-mini').count() }
          await shot('audio-access', state)
          // An access check that keeps access keeps the note playing (only a settled loss stops it).
          expect.soft(state).toEqual({ paused:false, dock:1 })
        }
        await check()
      } finally { await p.context().close() }
    })
    const archive = (id: number, filename: string) => ({ id: String(id), filename, url: `/attachments/${id}/${filename}`, size: 8 })
    for (const [code, reason] of [[410, /unavailable|not available/i], [403, /access/i], [200, /incomplete|empty/i], [206, /incomplete/i]] as const) {
      test.skipIf(!behaviour || engine !== 'chromium')(`archive preview rejects ${code} and waits for an explicit retry: ${label}`, async () => {
        const gone = { ...archive(85, 'missing.wav'), missing: true }
        const file = archive(86, 'notes.txt')
        const { p, row, open, check, shot } = await scene(size, theme, { attachments: [gone, file] })
        const reads: string[] = []
        try {
          await p.route('**/attachments/**', r => {
            reads.push(new URL(r.request().url()).pathname)
            return reads.length === 1 ? r.fulfill({ status: code, body: code === 200 ? '' : 'part' }) : r.fulfill({ body: 'restored' })
          })
          await open()
          await row.locator('.file-row').or(row.locator('.text-file-meta').filter({ hasText: /line/ })).first().waitFor()
          const stamp = await row.locator('.message-time').getAttribute('title')
          await shot(`archive-preview-${code}`, { reads })
          expect(await row.locator('.missing-file').innerText()).toContain('missing.wav')
          expect(await row.locator('.missing-file a, audio').count()).toBe(0)
          expect(reads).toEqual([file.url])
          expect(await row.innerText()).toContain('Example')
          await check()
          expect(await row.innerText()).toMatch(reason)
          expect(await row.innerText()).not.toContain('1 line')
          const retry = row.getByRole('button', { name: 'Retry preview' })
          await retry.click()
          await row.locator('.text-file-body').getByText('restored').waitFor()
          expect(await retry.count()).toBe(0)
          expect(reads).toEqual([file.url, file.url])
          expect(await row.locator('.message-time').getAttribute('title')).toBe(stamp)
          await check()
        } finally { await p.context().close() }
      })
    }

    if (size === 'desktop') continue
    // A busy line (502 to 504) is no failure: it is asked again quietly (fetchFile in api.ts).
    for (const [kind, code, reason] of [
      ['expired', 410, /unavailable|not available/i], ['denied', 403, /access/i], ['temporary', 500, /try again/i],
      ['empty', 200, /empty|incomplete/i], ['partial', 206, /incomplete/i], ['truncated', 200, /incomplete/i], ['interrupted', 200, /try again/i],
      ['too large', 200, /up to 64 MB. Save this one on a computer/],
    ] as const) test.skipIf(!behaviour || engine !== 'chromium')(`archive download rejects ${kind} bytes before a good retry: ${label}`, async () => {
      const file = archive(87, 'archive.zip')
      const { p, row, open, check, shot } = await scene(size, theme, { attachments: [file] })
      const downloads: string[] = []
      p.on('download', d => downloads.push(d.suggestedFilename()))
      try {
        await open()
        const state = await p.evaluateHandle(({ kind, code, url }) => {
          const log = { calls: 0, shares: [] as string[] }
          const fetch = window.fetch
          window.fetch = async (...args) => {
            if (String(args[0]) !== url) return fetch(...args)
            if (++log.calls > 1) return new Response('restored', { headers: { 'content-length': '8' } })
            if (kind === 'interrupted') return new Response(new ReadableStream({
              start(stream) { stream.enqueue(new TextEncoder().encode('part')) },
              pull(stream) { stream.error(new TypeError('Connection closed')) },
            }))
            const headers = new Headers()
            if (kind === 'truncated') headers.set('content-length', '8')
            if (kind === 'too large') headers.set('content-length', String(65 * 1024 * 1024))
            if (kind === 'partial') headers.set('content-range', 'bytes 0-3/8')
            return new Response(kind === 'empty' ? '' : 'part', { status: code, headers })
          }
          Object.defineProperty(navigator, 'canShare', { value: () => true })
          Object.defineProperty(navigator, 'share', { value: async ({ files }: ShareData) => {
            const file = files![0]!
            log.shares.push(`${file.name}:${await file.text()}`)
          } })
          return log
        }, { kind, code, url: file.url })
        const download = row.getByRole('link', { name: 'Download archive.zip' })
        await download.tap()
        await p.waitForFunction(log => log.shares.length || document.querySelector('.copy-notice, .media-export'), state)
        const first = await state.jsonValue()
        await shot(`archive-download-${kind}`, first)
        expect.soft(first).toEqual({ calls: 1, shares: [] })
        expect.soft(await p.locator('.copy-notice[role=alert]').allInnerTexts()).toEqual([expect.stringMatching(reason)])
        expect(await p.locator('.copy-notice[role=status], .media-export').count()).toBe(0)
        await download.tap()
        await p.waitForFunction(s => s.shares.some(v => v.endsWith(':restored')), state)
        expect.soft(await state.jsonValue()).toEqual({ calls: 2, shares: ['archive.zip:restored'] })
        expect(downloads).toEqual([])
        expect(await row.innerText()).toContain('Example')
        await check()
      } finally { await p.context().close() }
    })

    test.skipIf(!behaviour || engine !== 'chromium')(`archive replacement retires playback and a held same-name download: ${label}`, async () => {
      const files = (n: number) => [archive(n, 'archive.zip'), { ...archive(n + 1, 'note.wav'), content_type: 'audio/wav', size: 80044 }]
      const { p, row, open, check, edit, shot } = await scene(size, theme, { attachments: files(90) })
      try {
        const wav = Buffer.alloc(80044, 128)
        wav.write('RIFF'); wav.writeUInt32LE(80036, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16)
        wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28)
        wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(80000, 40)
        await p.route('**/attachments/**/note.wav', r => r.fulfill({ contentType: 'audio/wav', body: wav }))
        await open()
        const audio = row.locator('audio'), old = (await audio.elementHandle())!
        await audio.evaluate(el => (el as HTMLAudioElement).play())
        expect(await old.evaluate(el => (el as HTMLAudioElement).paused)).toBe(false)
        const state = await p.evaluateHandle(() => {
          const log = { release: () => {}, calls: 0, shares: [] as string[] }
          const fetch = window.fetch, gate = new Promise<void>(resolve => { log.release = resolve })
          window.fetch = async (...args) => {
            if (!String(args[0]).endsWith('/archive.zip')) return fetch(...args)
            if (++log.calls === 1) { await gate; return new Response('obsolete') }
            return new Response('new file')
          }
          Object.defineProperty(navigator, 'canShare', { value: () => true })
          Object.defineProperty(navigator, 'share', { value: async ({ files }: ShareData) => { log.shares.push(await files![0]!.text()) } })
          return log
        })
        const button = row.locator('[download="archive.zip"]')
        await button.tap()
        await p.waitForFunction(s => s.calls === 1, state)
        await edit({ attachments: files(92) })
        await row.locator('audio[src*="/93/"]').waitFor({ state: 'attached' })
        await button.tap()
        await p.waitForFunction(s => s.shares.length, state)
        await state.evaluate(s => s.release())
        await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
        const result = await state.evaluate(s => ({ calls: s.calls, shares: s.shares }))
        const retired = await old.evaluate(el => !el.isConnected && (el as HTMLAudioElement).paused)
        await shot('archive-replaced', { ...result, retired })
        expect(retired).toBe(true)
        expect(await audio.evaluate(el => (el as HTMLAudioElement).paused)).toBe(true)
        expect(result).toEqual({ calls: 2, shares: ['new file'] })
        expect(await p.locator('.copy-notice, .media-export').count()).toBe(0)
        await check()
      } finally { await p.context().close() }
    })
    test.skipIf(!behaviour || engine !== 'chromium')(`late file-link success does not belong to a replacement: ${label}`, async () => {
      const file = (id: string) => ({ id, url:`/attachments/${id}/example.zip`, filename:'example.zip', content_type:'application/zip', size:1024 })
      const { p, row, open, edit, check, shot } = await scene(size, theme, { attachments:[file('70')] })
      try {
        await open()
        const pending = await p.evaluateHandle(() => {
          const log = { release: () => {}, calls:0 }
          Object.defineProperty(navigator, 'clipboard', { value:{ writeText: () => new Promise<void>(done => { log.calls++; log.release = done }) } })
          return log
        })
        await row.locator('.file-row').first().click({ button:'right' })
        await p.locator('.sheet-item').filter({ hasText: /^Copy File Link$/ }).tap()
        await p.waitForFunction(s => s.calls === 1, pending)
        await edit({ attachments: [file('72')] })
        await row.locator('a[download][href*="/72/"]').waitFor()
        await pending.evaluate(async s => { s.release(); await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))) })
        await shot('file-ack')
        expect.soft(await p.locator('.copy-notice').count()).toBe(0)
        await check()
      } finally { await p.context().close() }
    })
    for (const boundary of ['replace', 'embed', 'access kept', 'viewer'] as const) test.skipIf(!behaviour || engine !== 'chromium')(`zoom and late link copy ${boundary === 'access kept' ? 'stay through' : 'retire at'} ${boundary}: ${label}`, async () => {
      const media = boundary === 'embed' ? (url: string) => ({ embeds: [{ type:'image', url, image:{ url, width:900, height:600 } }] }) : gallery
      const { p, row, open, check, shot, edit, refresh } = await scene(size, theme, media(photo.url))
      try {
        await p.route('**/attachments/**', r => r.fulfill({ contentType:'image/svg+xml', body:poster }))
        await open()
        const probe = await p.evaluateHandle(() => {
          const log = { calls: 0, release: () => {} }
          Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => new Promise<void>(resolve => { log.calls++; log.release = resolve }) } })
          return log
        })
        await row.locator('.media-open').tap()
        const img = p.locator('.lightbox-stage img')
        await img.evaluate(el => (el as HTMLImageElement).decode())
        if (await p.getByRole('button', { name: 'Zoom in' }).count()) await p.getByRole('button', { name: 'Zoom in' }).tap()
        else for (let i = 0; i < 2; i++) await img.tap()
        await p.locator('.lightbox[data-pinched]').waitFor()
        await img.click({ button: 'right' })
        await p.locator('.sheet-item').filter({hasText: /^Copy Media Link$/}).tap()
        await p.waitForFunction(s => s.calls === 1, probe)
        await p.locator('.sheet-layer').waitFor({ state:'detached' })
        const cdp = await p.context().newCDPSession(p)
        const { width, height } = p.viewportSize()!
        await cdp.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[{ x:width / 2, y:height / 2 }] })
        if (boundary === 'replace' || boundary === 'embed') {
          await edit(media('/attachments/72/replacement.png'))
          await row.locator('[data-picture*="replacement.png"]').waitFor()
        } else await refresh(boundary === 'viewer')
        // Keep the first touch down through the hold threshold, then release
        // over what replaced it. Neither press belongs to the new content.
        await p.waitForTimeout(650)
        await cdp.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] })
        await cdp.detach()
        await probe.evaluate(async s => { s.release(); await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))) })
        const result = await p.evaluate(() => ({ open: document.querySelectorAll('.lightbox, .sheet-layer, .media-export').length, notices: document.querySelectorAll('.copy-notice').length, scale: visualViewport?.scale, y: scrollY }))
        await shot(`zoom-${boundary}`, result)
        // An access check that keeps access keeps the viewer and its copy; the other boundaries retire both.
        expect.soft(result).toEqual(boundary === 'access kept' ? { open: 1, notices: 1, scale: 1, y: 0 } : { open: 0, notices: 0, scale: 1, y: 0 })
        if (boundary === 'viewer') expect(await p.locator('.composer textarea').count()).toBe(0)
        else await check()
      } finally { await p.context().close() }
    })
    test.skipIf(!behaviour || engine !== 'chromium')(`a pinch followed by a double tap never stacks a second zoom: ${label}`, async () => {
      const { p, row, open, shot, check } = await scene(size, theme, { attachments: [photo] })
      try {
        await p.route('**/attachments/**', r => r.fulfill({ contentType: 'image/svg+xml', body: poster }))
        await open()
        await row.locator('.media-open').tap()
        const img = p.locator('.lightbox-stage img')
        await img.evaluate(el => (el as HTMLImageElement).decode())
        await p.locator('.lightbox').evaluate(async el => { await Promise.allSettled(el.getAnimations({ subtree: true }).map(a => a.finished)) })
        const rect = (await img.boundingBox())!
        const cdp = await p.context().newCDPSession(p)
        const fingers = (type: 'touchStart' | 'touchMove' | 'touchEnd', radius?: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: radius ? [-1, 1].map((side, id) => ({ id, x: rect.x + rect.width / 2 + side * radius, y: rect.y + rect.height / 2 })) : [] })
        await fingers('touchStart', 36); await fingers('touchMove', 90); await fingers('touchEnd'); await cdp.detach()
        const scale = async () => (await img.boundingBox())!.width / rect.width
        await expect.poll(scale).toBeGreaterThan(2)
        await shot('pinched', { scale: await scale() })
        await p.waitForTimeout(350)
        for (let i = 0; i < 2; i++) await p.touchscreen.tap(rect.x + rect.width / 2, rect.y + rect.height / 2)
        await expect.poll(scale).toBeLessThan(1.01)
        await shot('fit', { scale: await scale() })
        expect.soft(Math.abs((await img.boundingBox())!.width - rect.width)).toBeLessThan(1)
        expect(await p.locator('.sheet').count()).toBe(0)
        expect(await p.evaluate(() => visualViewport?.scale)).toBe(1)
        await check()
      } finally { await p.context().close() }
    })
  }
}

// A GIF is motion that never ends: it holds as the rest of the app's does (still.ts).
test.skipIf(!behaviour || engine !== 'chromium')('a GIF holds while the window is not in use, and waits for Play with reduced motion', async ctx => {
  const { p, row, open } = await scene('desktop', 'dark', { attachments: [], embeds: [loop] })
  try {
    if (!await videoSource(p)) return ctx.skip()
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await open()
    const gif = row.locator('.gifv'), at = () => gif.evaluate(playback)
    const use = (on: boolean) => p.evaluate(on => {
      Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => on })
      window.dispatchEvent(new Event(on ? 'focus' : 'blur'))
    }, on)
    await use(true)
    await expect.poll(async () => (await at()).time).toBeGreaterThan(0.1)
    await use(false)
    await expect.poll(async () => (await at()).paused).toBe(true)
    const held = (await at()).time
    await p.waitForTimeout(300)
    expect((await at()).time).toBe(held)
    await use(true)
    await expect.poll(async () => (await at()).time).toBeGreaterThan(held)
    // One he paused himself stays paused.
    await gif.evaluate((v: HTMLVideoElement) => v.pause())
    await use(false)
    await use(true)
    await p.waitForTimeout(200)
    expect((await at()).paused).toBe(true)

    await p.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(() => gif.evaluate((v: HTMLVideoElement) => [v.controls, v.paused])).toEqual([true, true])
    await gif.evaluate((v: HTMLVideoElement) => v.play())
    await expect.poll(async () => (await at()).paused).toBe(false)
  } finally { await p.context().close() }
}, 40_000)
