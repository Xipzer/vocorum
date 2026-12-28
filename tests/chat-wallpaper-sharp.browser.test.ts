// The chat wallpaper on a sharp screen (iPhone 3x, Mac 2x): the picture kept on the device covers
// the window with at least one picture pixel per device pixel, in either orientation, for a photo
// and for a panorama; it stays within what iOS Safari can draw; a wallpaper already kept is shown
// as it is, never made again.
import sharp from 'sharp'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold, type Size } from './fold-kit.ts'

let f: Fold
const pictures: Record<string, Buffer> = {}
// A soft gradient that a JPEG keeps small, at a camera's and a panorama's size.
const picture = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#406080' } })
  .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="g"><stop offset="0" stop-color="#ff7a00"/><stop offset="1" stop-color="#0040ff"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`) }])
  .jpeg({ quality: 80 }).toBuffer()

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  pictures['photo'] = await picture(4032, 3024)
  pictures['panorama'] = await picture(12000, 3000)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const kept = (p: Page) => p.evaluate(() => new Promise<{ width: number; height: number; bytes: number; first: number[] } | null>((resolve, reject) => {
  const r = indexedDB.open('vocorum-wallpaper')
  // Reading must not make the database before the app does: an upgrade here is called off.
  r.onupgradeneeded = () => r.transaction!.abort()
  r.onerror = () => (r.error?.name === 'AbortError' ? resolve(null) : reject(r.error))
  r.onsuccess = () => {
    if (!r.result.objectStoreNames.contains('picture')) return resolve(null)
    const g = r.result.transaction('picture').objectStore('picture').get('chat')
    g.onsuccess = () => {
      const v = g.result as Blob | { bytes: ArrayBuffer; type: string } | undefined
      r.result.close()
      if (!v) return resolve(null)
      const blob = v instanceof Blob ? v : new Blob([v.bytes], { type: v.type })
      void Promise.all([createImageBitmap(blob), blob.arrayBuffer()]).then(([b, bytes]) => resolve({ width: b.width, height: b.height, bytes: bytes.byteLength, first: [...new Uint8Array(bytes.slice(0, 64))] }))
    }
  }
}))

async function appearance(p: Page, phone: boolean) {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (phone) {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row', { hasText: /^Appearance$/ }).first().tap()
    await p.locator('.settings-item', { hasText: 'Wallpaper' }).tap()
  } else {
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Appearance$/ }).first().click()
  }
}

const screens: Array<[string, Size, number]> = [['iPhone at 3x', 'phone', 3], ['Mac at 2x', 'desktop', 2]]
for (const [name, size, scale] of screens) for (const kind of ['photo', 'panorama']) {
  test.skipIf(!ready)(`${name}: a ${kind} kept as the wallpaper covers the window at full sharpness, turned either way`, async () => {
    const p = await f.page(size, {}, { ios: size === 'phone', scale })
    try {
      await appearance(p, size === 'phone')
      await p.getByLabel('Wallpaper picture').setInputFiles({ name: `${kind}.jpg`, mimeType: 'image/jpeg', buffer: pictures[kind]! })
      await expect.poll(() => kept(p), { timeout: 30_000 }).not.toBeNull()
      const k = (await kept(p))!
      const view = await p.evaluate(() => ({ w: innerWidth, h: innerHeight, long: Math.max(screen.width, screen.height), dpr: devicePixelRatio }))
      // Drawn to cover the window: picture pixels per device pixel along the side that limits it.
      const density = Math.min(k.width / (view.w * view.dpr), k.height / (view.h * view.dpr))
      console.log('WALLPAPER', name, kind, `${k.width}x${k.height}`, `${(k.bytes / 1e6).toFixed(2)} MB`, 'density', density.toFixed(2))
      expect(view.dpr).toBe(scale)
      expect(density).toBeGreaterThanOrEqual(1)
      // Turned the other way the window's long side lies along the picture's short edge.
      expect(Math.min(k.width, k.height)).toBeGreaterThanOrEqual(view.long * view.dpr)
      expect(k.width * k.height).toBeLessThanOrEqual(4096 * 4096)
      expect(k.bytes).toBeLessThan(8e6)
    } finally { await p.context().close() }
  }, 120_000)
}

test.skipIf(!ready)('a wallpaper kept before is shown as it is, not made again', async () => {
  const old = await picture(2560, 640)
  const p = await f.page('phone', {}, { ios: true, scale: 3 })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.evaluate((bytes) => new Promise<void>((resolve, reject) => {
      const r = indexedDB.open('vocorum-wallpaper', 1)
      r.onupgradeneeded = () => r.result.createObjectStore('picture')
      r.onsuccess = () => {
        const tx = r.result.transaction('picture', 'readwrite')
        tx.objectStore('picture').put({ bytes: new Uint8Array(bytes).buffer, type: 'image/jpeg' }, 'chat')
        tx.oncomplete = () => { r.result.close(); resolve() }
        tx.onabort = () => reject(tx.error)
      }
    }), [...old])
    await p.evaluate(() => localStorage.setItem('chatWallpaper', 'on'))
    await p.reload()
    await expect.poll(() => p.evaluate(() => document.documentElement.dataset['wallpaper'] ?? null)).toBe('on')
    await p.waitForTimeout(500)
    expect(await kept(p)).toEqual({ width: 2560, height: 640, bytes: old.length, first: [...old.subarray(0, 64)] })
  } finally { await p.context().close() }
}, 120_000)
