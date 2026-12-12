// The + drawer with the photo grid in the iPhone and iPad app, as Discord's there (his recording of
// 12 Dec, item 69): the bar of actions stays at the screen's foot in every frame while a finger draws
// the drawer up to full height and back down, the grid opens with the photos already in it the
// second time, the bar is never gone as they arrive, a second finger never leaves the drawer
// between its places, and the box is lifted over it once per opening.
// The app's photo bridge is stood in for: a library of 80 photos that answers after 150 ms, as the
// shell does when the library is asked for a page.
// DRAWER_STILLS=before|after takes the stills of the drawer at half and full height instead.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const icon = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
const FEATURES = ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos', 'photos-pick']
const IPAD = { width: 1376, height: 1032 }
const stage = process.env['DRAWER_STILLS']

// The photo bridge: `__photos.listed` counts the pages asked for, `__photos.add()` puts a new photo first.
const bridge = `(() => {
  const base = window.__TAURI_INTERNALS__.invoke
  const newest = Date.UTC(2026, 11, 12, 3)
  const all = Array.from({ length: 80 }, (_, i) => ({ id: 'P' + String(i).padStart(3, '0'), kind: 'image', width: 3024, height: 4032, created: newest - i * 600000, name: 'IMG_' + (4150 - i) + '.jpg' }))
  window.__photos = { listed: 0, add: () => all.unshift({ id: 'N' + all.length, kind: 'image', width: 3024, height: 4032, created: all[0].created + 60000, name: 'IMG_new.jpg' }) }
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'photos_status') return 'granted'
    if (cmd === 'photos_recent') {
      window.__photos.listed++
      await new Promise((r) => setTimeout(r, 150))
      return all.filter((p) => args.before === undefined || p.created < args.before).slice(0, args.limit)
    }
    return base(cmd, args)
  }
})()`

const app = async (size: 'phone' | typeof IPAD, storage: Record<string, string> = {}) => {
  const p = await f.page(size, storage, { touch: true, ios: FEATURES })
  await p.context().addInitScript(bridge)
  await p.context().route('**/app/photos/thumb/**', (route) => route.fulfill({ contentType: 'image/png', body: icon }))
  // On his devices the drawer moves: its motion is what is measured here.
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.composer textarea').waitFor()
  return p
}
const plus = (p: Page) => p.getByRole('button', { name: 'Add to message' })
const frame = (p: Page) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))))
const frames = async (p: Page, n: number) => { for (let i = 0; i < n; i++) await frame(p) }
// The drawer's top and the bar's bottom, rounded, once they have stopped moving.
const rest = async (p: Page) => {
  const at = () => p.evaluate(() => [document.querySelector('.attach-sheet')?.getBoundingClientRect().top, document.querySelector('.attach-bar')?.getBoundingClientRect().bottom].map((v) => (v === undefined ? null : Math.round(v))))
  let last = await at()
  for (let i = 0; i < 40; i++) {
    await p.waitForTimeout(100)
    const now = await at()
    if (now.every((v, k) => v !== null && v === last[k])) return { top: now[0]!, bar: now[1]! }
    last = now
  }
  throw new Error(`the drawer never came to rest: ${JSON.stringify(last)}`)
}
const open = async (p: Page) => {
  await plus(p).tap()
  await p.locator('.attach-sheet').waitFor()
  await expect.poll(() => p.locator('.attach-grid img').count()).toBeGreaterThan(0)
  return rest(p)
}
const close = async (p: Page) => {
  await plus(p).tap()
  await p.locator('.attach-sheet').waitFor({ state: 'detached' })
}
// Every frame drawn from now: the bar's bottom (null when there is none), and the drawer's top.
const record = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { __frames: Array<{ bar: number | null; top: number | null; node: boolean }>; __stop: boolean }
  w.__frames = []
  w.__stop = false
  const first = document.querySelector('.attach-bar')
  const tick = () => {
    if (w.__stop) return
    const bar = document.querySelector('.attach-bar'), sheet = document.querySelector('.attach-sheet')
    w.__frames.push({ bar: bar ? bar.getBoundingClientRect().bottom : null, top: sheet ? sheet.getBoundingClientRect().top : null, node: bar === first })
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
})
const recorded = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { __frames: Array<{ bar: number | null; top: number | null; node: boolean }>; __stop: boolean }
  w.__stop = true
  return w.__frames
})
// One finger from (x, y) along dy, a move each frame, and up; then the drawer settles.
const drag = async (p: Page, x: number, y: number, dy: number) => {
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (let i = 1; i <= 16; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: Math.round(y + (dy * i) / 16) }] })
    await frame(p)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await p.waitForTimeout(700)
  await cdp.detach()
}

for (const [name, size] of [['phone', 'phone'], ['iPad', IPAD]] as const) {
  test.skipIf(!behaviour || Boolean(stage))(`${name}, as the app: the bar stays at the screen's foot in every frame while the drawer is drawn up to full height and back down`, async () => {
    const p = await app(size)
    try {
      const half = await open(p)
      const x = Math.round((await p.locator('.attach-grab').boundingBox())!.x + (await p.locator('.attach-grab').boundingBox())!.width / 2)
      await record(p)
      await drag(p, x, half.top + 12, -(half.top - 40))
      const full = await rest(p)
      await drag(p, x, full.top + 12, half.top - full.top)
      const after = await rest(p)
      const seen = await recorded(p)
      // The drawer did go up to full height and back to half.
      expect(full.top).toBeLessThan(half.top - 200)
      expect(after.top).toBe(half.top)
      expect(seen.length).toBeGreaterThan(40)
      const off = seen.filter((s) => s.bar === null || Math.abs(s.bar - half.bar) > 1)
      expect(off, `frames where the bar was not at ${half.bar}`).toEqual([])
    } finally { await p.context().close() }
  }, 90_000)
}

test.skipIf(!behaviour || Boolean(stage))('phone, as the app: opened again, the grid has its photos in the first frame drawn, and new ones join without the shown tiles being drawn again', async () => {
  const p = await app('phone')
  try {
    await open(p)
    await close(p)
    await p.evaluate(() => (window as unknown as { __photos: { add: () => void } }).__photos.add())
    // From the drawer's first frame: how many photos the grid shows, whether the bar is there and in
    // its first node, and the tiles of that first frame, marked, to find them again.
    await p.evaluate(() => {
      const w = window as unknown as { __open: Array<{ photos: number; bar: boolean }>; __first: Element[] }
      w.__open = []
      const tick = () => {
        const sheet = document.querySelector('.attach-sheet')
        if (!sheet) return void requestAnimationFrame(tick)
        const tiles = [...sheet.querySelectorAll('.attach-grid li:has(img)')]
        if (!w.__open.length) w.__first = tiles
        w.__open.push({ photos: tiles.length, bar: Boolean(sheet.querySelector('.attach-bar')) })
        if (w.__open.length < 40) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await plus(p).tap()
    await expect.poll(() => p.evaluate(() => (window as unknown as { __open: unknown[] }).__open.length)).toBe(40)
    const opened = await p.evaluate(() => (window as unknown as { __open: Array<{ photos: number; bar: boolean }> }).__open)
    expect(opened[0]!.photos).toBeGreaterThan(0)
    expect(opened.filter((o) => o.photos === 0 || !o.bar)).toEqual([])
    // Listed again behind it: the new photo comes first, and the tiles that were shown are the same ones.
    await expect.poll(() => p.locator('.attach-grid img').first().getAttribute('src')).toContain('/N80?')
    // (The oldest of the first page has made room for it.)
    const kept = await p.evaluate(() => {
      const first = (window as unknown as { __first: Element[] }).__first
      const now = new Set([...document.querySelectorAll('.attach-grid img')].map((img) => img.getAttribute('src')))
      const still = first.filter((li) => now.has(li.querySelector('img')!.getAttribute('src')))
      return { first: first.length, still: still.length, same: still.every((li) => li.isConnected) }
    })
    expect(kept).toEqual({ first: 60, still: 59, same: true })
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || Boolean(stage))('phone, as the app: the bar is drawn in every frame as the photos arrive, and stays where it is once the drawer is in place', async () => {
  const p = await app('phone')
  try {
    // The first opening: the photos come 150 ms after the drawer.
    await p.evaluate(() => {
      const w = window as unknown as { __arrive: Array<{ photos: number; bar: number | null; node: boolean; top: number }> }
      w.__arrive = []
      let node: Element | null = null
      const tick = () => {
        const sheet = document.querySelector('.attach-sheet')
        if (!sheet) return void requestAnimationFrame(tick)
        const bar = sheet.querySelector('.attach-bar')
        node ??= bar
        w.__arrive.push({ photos: sheet.querySelectorAll('.attach-grid img').length, bar: bar ? Math.round(bar.getBoundingClientRect().bottom) : null, node: bar === node, top: Math.round(sheet.getBoundingClientRect().top) })
        if (w.__arrive.length < 60) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await plus(p).tap()
    await expect.poll(() => p.evaluate(() => (window as unknown as { __arrive: unknown[] }).__arrive.length), { timeout: 10_000 }).toBe(60)
    const seen = await p.evaluate(() => (window as unknown as { __arrive: Array<{ photos: number; bar: number | null; node: boolean; top: number }> }).__arrive)
    const came = seen.findIndex((s) => s.photos > 0)
    expect(came).toBeGreaterThan(0)
    expect(seen.filter((s) => s.bar === null || !s.node)).toEqual([])
    const settled = seen.at(-1)!
    // From the frame the drawer was in place, the bar does not move, the photos' arrival included.
    const placed = seen.findIndex((s) => s.top === settled.top)
    expect(seen.slice(placed).filter((s) => s.bar !== settled.bar)).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || Boolean(stage))('phone, as the app: a second finger during a drag, then both up, and the drawer settles at its half or full height', async () => {
  const p = await app('phone')
  try {
    const half = await open(p)
    const full = await (async () => {
      const x = Math.round((await p.locator('.attach-grab').boundingBox())!.x + (await p.locator('.attach-grab').boundingBox())!.width / 2)
      await drag(p, x, half.top + 12, -(half.top - 40))
      return rest(p)
    })()
    await drag(p, 200, full.top + 12, half.top - full.top)
    expect((await rest(p)).top).toBe(half.top)
    const cdp = await p.context().newCDPSession(p)
    const y = half.top + 12
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y, id: 1 }] })
    for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: y - i * 20, id: 1 }] }); await frame(p) }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: y - 160, id: 1 }, { x: 120, y: y - 100, id: 2 }] })
    await frames(p, 2)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
    const after = await rest(p)
    expect([half.top, full.top]).toContain(after.top)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || Boolean(stage))('phone, as the app: the box is lifted over the drawer once as it opens', async () => {
  const p = await app('phone')
  try {
    await p.evaluate(() => {
      const w = window as unknown as { __lifts: number }
      w.__lifts = 0
      window.addEventListener('vocorum:keyboard', () => w.__lifts++)
    })
    await open(p)
    expect(await p.evaluate(() => (window as unknown as { __lifts: number }).__lifts)).toBe(1)
  } finally { await p.context().close() }
}, 90_000)

// Stills for the pair: the drawer at half and at full height, phone as the app, in the Vocorum and Dark themes.
test.skipIf(!ready || !stage)('stills: the drawer at half and full height', async () => {
  const dir = path.join(os.homedir(), '.cache/chat-touch/stills')
  fs.mkdirSync(dir, { recursive: true })
  for (const [theme, storage] of [['vocorum', {}], ['dark', { theme: 'dark' }]] as const) {
    const p = await app('phone', storage)
    try {
      // Opened once so the grid's thumbnails are loaded, then opened for the stills.
      await open(p)
      await close(p)
      const half = await open(p)
      await p.waitForTimeout(400)
      await p.screenshot({ path: path.join(dir, `drawer-${stage}-${theme}-half.png`) })
      const x = Math.round((await p.locator('.attach-grab').boundingBox())!.x + (await p.locator('.attach-grab').boundingBox())!.width / 2)
      await drag(p, x, half.top + 12, -(half.top - 40))
      await rest(p)
      await p.waitForTimeout(400)
      await p.screenshot({ path: path.join(dir, `drawer-${stage}-${theme}-full.png`) })
    } finally { await p.context().close() }
  }
}, 120_000)
