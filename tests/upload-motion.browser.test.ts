// The files above the message box as they go up and are taken away, frame by frame. Each motion
// is read from its own timing: the moment the app starts it, a paused copy of each new animation
// and transition is laid over the live one at every 16.7 ms of it (the frames a 60 fps screen
// paints) and removed again before anything is painted, so a busy machine that paints a 200 ms
// motion once still shows where it was meant to be. Only transform and opacity may move.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Locator, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
const icon = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
// A picture with a long tail after its end, which every decoder ignores: big enough to take a while.
const big = (kb: number) => Buffer.concat([icon, Buffer.alloc(kb * 1024)])

// What moves: for each animation or transition started under `.upload-row`, `.upload-tiles` or
// `.attach-sheet`, its target, the properties it moves and, at each 60 fps frame of it, the
// target's opacity and transform (scale x, y and shift x, y) and box (x and width).
type Point = { at: number; opacity: number; sx: number; sy: number; tx: number; ty: number; x: number; w: number }
type Motion = { target: string; pseudo: string; name: string; props: string[]; duration: number; easing: string; points: Point[] }
const recorder = `(() => {
  const w = window, seen = new WeakSet()
  w.__motions = []
  const ROOTS = '.upload-row, .upload-tiles, .attach-sheet'
  const look = () => {
    getComputedStyle(document.body).opacity
    const fresh = document.getAnimations().filter((a) => !seen.has(a) && a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest(ROOTS))
    for (const a of fresh) {
      seen.add(a)
      const e = a.effect, el = e.target, pseudo = e.pseudoElement || ''
      const timing = e.getTiming(), duration = Number(timing.duration)
      if (!(duration > 0) || timing.iterations === Infinity) continue
      const keyframes = e.getKeyframes()
      const props = [...new Set(keyframes.flatMap((k) => Object.keys(k).filter((p) => !['offset', 'easing', 'composite', 'computedOffset'].includes(p))))]
      const points = []
      for (let at = 0; at <= duration + 0.1; at += 1000 / 60) {
        const copy = el.animate(keyframes, { duration, easing: timing.easing, fill: 'both', pseudoElement: pseudo || undefined })
        copy.pause(); copy.currentTime = Math.min(at, duration)
        const s = getComputedStyle(el, pseudo || null), m = new DOMMatrix(s.transform === 'none' ? undefined : s.transform), r = el.getBoundingClientRect()
        points.push({ at: Math.round(at), opacity: +(+s.opacity).toFixed(3), sx: +m.a.toFixed(3), sy: +m.d.toFixed(3), tx: +m.e.toFixed(1), ty: +m.f.toFixed(1), x: Math.round(r.x), w: Math.round(r.width) })
        copy.cancel()
      }
      const name = a.animationName || a.transitionProperty || 'script'
      w.__motions.push({ target: (el.getAttribute('aria-label') || el.className || el.tagName).toString().slice(0, 60), pseudo, name, props, duration, easing: timing.easing, points })
    }
  }
  new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'aria-valuenow'] })
})()`
const motions = (page: Page) => page.evaluate(() => (window as unknown as { __motions: Motion[] }).__motions.splice(0))
const LAYOUT = /^(width|height|min|max|margin|padding|top|left|right|bottom|inset|grid|flex|gap)/
const onlyCompositor = (all: Motion[]) => expect(all.flatMap((m) => m.props.filter((p) => LAYOUT.test(p)).map((p) => `${m.target} ${m.name}: ${p}`))).toEqual([])

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let general: string

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub); browser = await chromium.launch({ executablePath: chrome })
  general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
}, 60_000)
afterAll(async () => { if (ready) { await browser.close(); await t.cleanup() } })

async function open(name: string, { phone = true } = {}) {
  const starter = (await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: `about ${name}` } })).id
  const id = (await owner.json(`/client/channels/${general}/messages/${starter}/threads`, { method: 'POST', json: { name } })).id as string
  for (let i = 0; i < 6; i++) await owner.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content: `Line ${i} of the thread.` } })
  const context = await browser.newContext({ ...(phone ? { viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } }), colorScheme: 'dark', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await context.addInitScript(recorder)
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${id}`)
  await page.locator('.composer textarea').first().waitFor()
  return { page, id }
}
const input = (page: Page) => page.locator('.composer > input[type=file]')
const pngs = (names: string[], kb = 0) => names.map((n) => ({ name: `${n}.png`, mimeType: 'image/png', buffer: kb ? big(kb) : icon }))
// Uploads at about `kbps` kilobytes a second, so a file's way up can be watched.
async function slowUploads(page: Page, kbps: number) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: kbps * 1024 })
  return () => cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
}
// Every value a file's progress bar says, in order, until it is gone.
const progressSeen = (page: Page, name: string) => page.evaluate((name) => new Promise<number[]>((done) => {
  const seen: number[] = []
  const tick = () => {
    const tile = [...document.querySelectorAll('.upload-thumb, .upload-tile')].find((el) => el.getAttribute('aria-label') === name)
    const bar = tile?.querySelector('.upload-progress[aria-valuenow]')
    const v = bar ? Number(bar.getAttribute('aria-valuenow')) : NaN
    if (!Number.isNaN(v) && seen.at(-1) !== v) seen.push(v)
    if (tile && !tile.classList.contains('busy')) return done(seen)
    requestAnimationFrame(tick)
  }
  tick()
}), name)

for (const phone of [true, false]) {
  test.skipIf(!ready)(`${phone ? 'phone' : 'desktop'}: a file picked from the device says how far it has gone as it goes up`, async () => {
    const { page } = await open(phone ? 'Progress phone' : 'Progress desk', { phone })
    try {
      const fast = await slowUploads(page, 400)
      const watching = progressSeen(page, 'slow.png')
      await input(page).setInputFiles(pngs(['slow'], 1200))
      const seen = await watching
      await fast()
      // Several steps on the way, rising, not one jump at the end.
      expect(seen.filter((v) => v > 0 && v < 100).length).toBeGreaterThanOrEqual(3)
      expect([...seen].sort((a, b) => a - b)).toEqual(seen)
      await expect.poll(() => page.locator('.upload-progress').count()).toBe(0)
    } finally { await page.context().close() }
  }, 60_000)
}

test.skipIf(!ready)('desktop: the ring of a file without a picture stands in the place of its sign, which comes back after it', async () => {
  const { page } = await open('Ring', { phone: false })
  try {
    const fast = await slowUploads(page, 400), sign = page.locator('.upload-file svg').first(), shown = () => sign.evaluate((el) => getComputedStyle(el).opacity)
    await input(page).setInputFiles([{ name: 'notes.pdf', mimeType: 'application/pdf', buffer: big(1200) }])
    const ring = page.locator('.upload-progress.known')
    await ring.waitFor()
    await expect.poll(shown).toBe('0')
    if (process.env['HUB_SCREENSHOTS']) await page.locator('.upload-tile').screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/ring.png` })
    const middle = async (at: Locator) => { const b = (await at.boundingBox())!; return [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)] }
    expect(await middle(ring)).toEqual(await middle(sign))
    await fast()
    await expect.poll(() => page.locator('.upload-progress').count()).toBe(0)
    await expect.poll(shown).toBe('1')
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('phone: a file just up finishes the ring and draws its tick as the picture comes up to full', async () => {
  const { page } = await open('Up')
  try {
    const fast = await slowUploads(page, 600)
    const watching = progressSeen(page, 'up.png')
    const frames = page.evaluate(() => new Promise<number[]>((resolve) => {
      const samples: number[] = []
      let started = false
      function read() {
        const badge = document.querySelector('.upload-progress')
        if (badge) started = true
        else if (started) return resolve(samples)
        const tick = badge?.querySelector('path')
        if (tick) samples.push(parseFloat(getComputedStyle(tick).strokeDashoffset))
        requestAnimationFrame(read)
      }
      read()
    }))
    await input(page).setInputFiles(pngs(['up'], 900))
    await watching
    await fast()
    await expect.poll(() => page.locator('.upload-progress').count()).toBe(0)
    const all = await motions(page)
    onlyCompositor(all)
    const trace = await frames
    expect(trace.some(n => n > 0 && n < 1)).toBe(true)
    expect(trace.at(-1)).toBe(0)
    const fade = all.find((m) => m.name === 'upload-up')
    expect(fade, 'the finished mark fades').toBeTruthy()
    expect(fade!.points[0]!.opacity).toBe(1)
    expect(fade!.points.at(-1)!.opacity).toBe(0)
    // The picture: from the busy 0.55 to full over 200 ms, through the frames between.
    const picture = all.find((m) => m.target === 'IMG' && m.props.includes('opacity'))
    expect(picture, 'the picture comes up').toBeTruthy()
    expect(picture!.duration).toBe(200)
    expect(picture!.points[0]!.opacity).toBeCloseTo(0.55, 2)
    expect(picture!.points.at(-1)!.opacity).toBe(1)
    expect(picture!.points.filter((p) => p.opacity > 0.6 && p.opacity < 0.95).length).toBeGreaterThanOrEqual(3)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('phone: files added past the row\'s right end are brought into view, the row gliding to its end', async () => {
  const { page } = await open('Glide')
  try {
    const row = page.locator('.upload-row')
    await input(page).setInputFiles(pngs(['a']))
    await row.waitFor()
    await page.waitForFunction(() => !document.querySelector('.upload-thumb.busy'))
    const glide = page.evaluate(() => new Promise<number[]>((done) => {
      const el = document.querySelector('.upload-row')!
      const seen: number[] = []
      let still = 0, frames = 0
      const tick = () => {
        const x = Math.round(el.scrollLeft)
        if (seen.at(-1) !== x) { seen.push(x); still = 0 } else if (seen.length > 1) still++
        if (still > 20 || ++frames > 240) done(seen); else requestAnimationFrame(tick)
      }
      tick()
    }))
    await input(page).setInputFiles(pngs(['b', 'c', 'd', 'e', 'f', 'g']))
    const seen = await glide
    const end = await row.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(end).toBeGreaterThan(60)
    expect(seen[0]).toBe(0)
    expect(seen.at(-1)).toBe(end)
    // A glide, not a jump: a place between the start and the end (a busy machine draws few frames of it).
    expect(seen.filter((x) => x > 0 && x < end).length).toBeGreaterThanOrEqual(1)
    const last = await page.locator('.upload-thumb').last().boundingBox()
    expect(last!.x + last!.width).toBeLessThanOrEqual(402)
    // Back in the chat with the files kept, the row starts at its start.
    await page.reload()
    await row.waitFor()
    await page.waitForTimeout(400)
    expect(await row.evaluate((el) => el.scrollLeft)).toBe(0)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('phone: the chat comes down once as a message with a file goes, not again when the thumbnail has faded', async () => {
  const { page } = await open('Goes')
  try {
    await input(page).setInputFiles(pngs(['a']))
    await page.waitForFunction(() => document.querySelector('.upload-thumb') && !document.querySelector('.upload-thumb.busy') && !document.getAnimations().some((a) => a.playState === 'running'))
    await page.locator('.composer textarea').first().fill('With a picture')
    const heights = page.evaluate(() => new Promise<Array<[number, number]>>((done) => {
      const seen: Array<[number, number]> = [], t0 = performance.now()
      const tick = () => {
        const h = document.querySelector('.composer')!.closest('.footer')!.getBoundingClientRect().height | 0, t = performance.now() - t0
        if (seen.at(-1)?.[0] !== h) seen.push([h, t])
        if (t > 2500) done(seen); else requestAnimationFrame(tick)
      }
      tick()
    }))
    await page.getByRole('button', { name: /^Send/ }).first().tap()
    const seen = await heights
    expect(await page.locator('.upload-row').count()).toBe(0)
    // One glide of 150 ms where he is at the end of the chat, or at once: only down, and with no second start.
    const said = seen.map(([h, t]) => `${h}@${Math.round(t)}`).join(' ')
    expect(seen.length, said).toBeGreaterThan(1)
    expect(seen.slice(1).every(([h], i) => h < seen[i]![0]), said).toBe(true)
    expect(seen.at(-1)![1] - seen[1]![1], said).toBeLessThan(350)
  } finally { await page.context().close() }
}, 60_000)

// Its files were at the hub before Send: the row said "Uploading 100%" and offered Cancel for the moment they were moved
// out of the box, and was a line taller for it.
for (const phone of [true, false]) test.skipIf(!ready)(`${phone ? 'phone' : 'desktop'}: a message whose picture was already up says nothing of an upload, and its row keeps its height`, async () => {
  const { page } = await open(`Up before ${phone}`, { phone })
  try {
    await input(page).setInputFiles(pngs(['a']))
    await page.waitForFunction(() => document.querySelector('.upload-thumb, .upload-tile') && !document.querySelector('.upload-thumb.busy, .upload-tile.busy') && !document.getAnimations().some((a) => a.playState === 'running'))
    await page.locator('.composer textarea').first().fill('It was up already')
    await page.evaluate(() => {
      const seen: { said: string[]; heights: number[] } = { said: [], heights: [] }
      Object.assign(window, { rows: seen })
      const row = () => [...document.querySelectorAll<HTMLElement>('.chat-history .message')].findLast((m) => m.textContent!.includes('It was up already'))
      new MutationObserver(() => { const said = row()?.querySelector('.upload-state')?.textContent; if (said && !seen.said.includes(said)) seen.said.push(said) }).observe(document.querySelector('.chat-history')!, { subtree: true, childList: true, characterData: true })
      const frame = () => { const h = row()?.offsetHeight; if (h && seen.heights.at(-1) !== h) seen.heights.push(h); requestAnimationFrame(frame) }
      frame()
    })
    if (phone) await page.getByRole('button', { name: /^Send/ }).first().tap(); else await page.keyboard.press('Enter')
    await page.waitForFunction(() => [...document.querySelectorAll('.chat-history .message:not(.sending, .uploading)')].some((m) => m.textContent!.includes('It was up already')))
    await page.waitForTimeout(400)
    const rows = await page.evaluate(() => (window as unknown as { rows: { said: string[]; heights: number[] } }).rows)
    expect(rows.said).toEqual([])
    expect(rows.heights, rows.heights.join(' ')).toHaveLength(1)
  } finally { await page.context().close() }
}, 60_000)

test.skipIf(!ready)('phone: a picture still on its way up has its height in the row from the first frame', async () => {
  const { page } = await open('Goes up whole')
  const fast = await slowUploads(page, 60)
  try {
    await input(page).setInputFiles(pngs(['a'], 600))
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.upload-thumb.busy img')?.naturalWidth)
    await page.locator('.composer textarea').first().fill('It is going up')
    const heights = page.evaluate(() => new Promise<number[]>((done) => {
      const seen: number[] = [], t0 = performance.now()
      const frame = () => {
        const h = [...document.querySelectorAll<HTMLElement>('.chat-history .message')].findLast((m) => m.textContent!.includes('It is going up'))?.offsetHeight
        if (h && seen.at(-1) !== h) seen.push(h)
        if (performance.now() - t0 > 2500) done(seen); else requestAnimationFrame(frame)
      }
      frame()
    }))
    await page.getByRole('button', { name: /^Send/ }).first().tap()
    const seen = await heights
    expect(await page.locator('.message.uploading .upload-state').count()).toBe(1)
    expect(seen, seen.join(' ')).toHaveLength(1)
    expect(seen[0]).toBeGreaterThan(200)
  } finally { await fast(); await page.context().close() }
}, 60_000)

// The ground under the pictures hung on into the box while the last of them faded: no upper edge for 0.2 s.
for (const how of ['sent', 'taken away'] as const) test.skipIf(!ready)(`phone: the last picture is ${how}, and the box keeps its upper edge while it fades`, async () => {
  const { page } = await open(`Edge ${how}`)
  try {
    await input(page).setInputFiles(pngs(['a']))
    await page.waitForFunction(() => document.querySelector('.upload-thumb') && !document.querySelector('.upload-thumb.busy') && !document.getAnimations().some((a) => a.playState === 'running'))
    await page.locator('.composer textarea').first().fill('With a picture')
    const film = page.evaluate(() => new Promise<{ fading: number; over: number }>((done) => {
      const t0 = performance.now(), seen = { fading: 0, over: -Infinity }
      const tick = () => {
        const line = document.querySelector('.footer > .status-line'), box = document.querySelector('.composer')!
        if (document.querySelector('.upload-thumb.leaving')) {
          seen.fading++
          if (line) seen.over = Math.max(seen.over, line.getBoundingClientRect().bottom - box.getBoundingClientRect().top)
        }
        if (performance.now() - t0 > 2000) done(seen); else requestAnimationFrame(tick)
      }
      tick()
    }))
    if (how === 'sent') await page.getByRole('button', { name: /^Send/ }).first().tap()
    else await page.getByRole('button', { name: /^Remove/ }).first().tap()
    const { fading, over } = await film
    expect(fading, 'frames in which it fades').toBeGreaterThan(0)
    expect(over, 'points of the box under the ground').toBeLessThanOrEqual(0.5)
  } finally { await page.context().close() }
}, 60_000)

for (const at of ['start', 'end'] as const) {
  test.skipIf(!ready)(`phone: a thumbnail removed with the row at its ${at} shrinks where it was and the others slide into place by a transform`, async () => {
    const { page } = await open(`Remove ${at}`)
    try {
      const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
      await input(page).setInputFiles(pngs(names))
      await page.waitForFunction(() => document.querySelectorAll('.upload-thumb:not(.busy)').length === 7 && !document.getAnimations().some((a) => a.playState === 'running'))
      await page.locator('.upload-row').evaluate((el, at) => { el.scrollLeft = at === 'end' ? el.scrollWidth : 0 }, at)
      await page.waitForTimeout(200)
      const xs = () => page.locator('.upload-thumb:not(.leaving)').evaluateAll((all) => Object.fromEntries(all.map((el) => [el.getAttribute('aria-label'), Math.round(el.getBoundingClientRect().x)])))
      const was = await xs()
      await motions(page)
      await page.getByRole('button', { name: 'Remove c.png' }).tap()
      await expect.poll(() => page.locator('.upload-thumb').count()).toBe(6)
      await page.waitForFunction(() => !document.getAnimations().some((a) => a.playState === 'running'))
      const now = await xs()
      const all = await motions(page)
      onlyCompositor(all)
      // The one going: shrinks and fades where it stood.
      const out = all.find((m) => m.name === 'thumb-out')!
      expect(out.props.sort()).toEqual(['opacity', 'scale'])
      expect(Math.abs(out.points[0]!.x - was['c.png']!)).toBeLessThanOrEqual(1)
      expect(out.points.at(-1)!.opacity).toBe(0)
      // Each that moves: from where it was to where it now is, one slide on the same clock, every
      // frame between them, never past.
      const moved = Object.keys(now).filter((k) => Math.abs(now[k]! - was[k]!) > 1)
      expect(moved.length).toBeGreaterThan(0)
      for (const k of moved) {
        const slide = all.find((m) => m.target === k && m.name === 'script')
        expect(slide, `${k} slides`).toBeTruthy()
        expect(slide!.duration).toBe(200)
        expect(Math.abs(slide!.points[0]!.x - was[k]!)).toBeLessThanOrEqual(1)
        expect(Math.abs(slide!.points.at(-1)!.x - now[k]!)).toBeLessThanOrEqual(1)
        const lo = Math.min(was[k]!, now[k]!) - 1, hi = Math.max(was[k]!, now[k]!) + 1
        expect(slide!.points.every((p) => p.x >= lo && p.x <= hi)).toBe(true)
        expect(slide!.points.filter((p) => p.x > lo + 2 && p.x < hi - 2).length).toBeGreaterThanOrEqual(3)
      }
      // At the start the ones after it close the gap; at the end the ones before it come over.
      if (at === 'start') expect(moved.sort()).toEqual(['d.png', 'e.png', 'f.png', 'g.png'])
      else expect(moved.sort()).toEqual(['a.png', 'b.png'])
      // Nothing moves once it is gone.
      await page.waitForTimeout(300)
      expect(await xs()).toEqual(now)
    } finally { await page.context().close() }
  }, 60_000)
}

test.skipIf(!ready)('the ring fills between upload reports without moving its target', async () => {
  const { page } = await open('Fill')
  try {
    const fast = await slowUploads(page, 400)
    const watching = progressSeen(page, 'fill.png')
    const trace = page.evaluate(() => new Promise<{ x: number; left: number; reported: number }[]>(resolve => {
      const values: { x: number; left: number; reported: number }[] = []
      const read = () => {
        const bar = document.querySelector('.upload-progress[aria-valuenow]')
        if (bar && !bar.closest('.busy')) return resolve(values)
        const arc = bar?.querySelector('.send-arc')
        if (arc && bar) values.push({ x: bar.getBoundingClientRect().x, left: parseFloat(getComputedStyle(arc).strokeDashoffset), reported: Number(bar.getAttribute('aria-valuenow')) })
        requestAnimationFrame(read)
      }
      read()
    }))
    await input(page).setInputFiles(pngs(['fill'], 1200))
    await watching
    await fast()
    const middle = (await trace).filter(v => v.reported > 25 && v.reported < 90)
    expect(middle.some((v, i) => i && middle[i - 1]!.reported === v.reported && middle[i - 1]!.left > v.left)).toBe(true)
    expect(new Set(middle.map(v => Math.round(v.x))).size).toBe(1)
    onlyCompositor(await motions(page))
  } finally { await page.context().close() }
}, 60_000)
