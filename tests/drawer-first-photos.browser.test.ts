// The + drawer's first opening since the app started comes up with his photos on it, as Discord's (film 1,
// 12 Dec, X031): it rose with the camera alone, and the photos popped in once the library had answered.
// They are read as the message box takes the focus or a finger comes down on +, and only where he has
// already given access: nothing is asked for before he opens the drawer. As the app on a phone, both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { settle } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
// A library that takes as long to answer as his does (300 to 430 ms, item 69).
const open = async (access: 'granted' | 'undetermined') => {
  const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport', 'photos', 'photos-pick'] })
  await p.addInitScript(`(() => {
    const base = window.__TAURI_INTERNALS__.invoke
    window.__asked = []
    const all = Array.from({ length: 80 }, (_, i) => ({ id: 'P' + i, kind: 'image', width: 3024, height: 4032, created: 1765500000000 - i * 600000, name: 'IMG_' + i + '.jpg' }))
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (!cmd.startsWith('photos_')) return base(cmd, args)
      window.__asked.push(cmd)
      if (cmd === 'photos_status' || cmd === 'photos_request') return '${access}'
      if (cmd !== 'photos_recent') return base(cmd, args)
      await new Promise((r) => setTimeout(r, 350))
      return all.filter((p) => args.before === undefined || p.created < args.before).slice(0, args.limit)
    }
  })()`)
  await p.context().route('**/app/photos/thumb/**', (r) => r.fulfill({ contentType: 'image/png', body: PIXEL, headers: { 'cache-control': 'private, max-age=3600' } }))
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.composer textarea').first().waitFor()
  await settle(p)
  return p
}

test.skipIf(!behaviour)('as the app on a phone, the first opening after typing shows the photos from its first frame', async () => {
  const p = await open('granted')
  try {
    await p.locator('.composer textarea').first().tap()
    await p.waitForTimeout(700)
    await p.evaluate(() => {
      const w = window as unknown as { tiles: number[] }
      w.tiles = []
      const look = () => {
        const el = document.querySelector('.attach-sheet')
        if (el) w.tiles.push(el.querySelectorAll('.attach-tile img').length)
        if (w.tiles.length < 12) requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    await p.locator('.composer .icon-button.attach').tap()
    await expect.poll(() => p.evaluate(() => (window as unknown as { tiles: number[] }).tiles.length)).toBe(12)
    expect(Math.min(...await p.evaluate(() => (window as unknown as { tiles: number[] }).tiles)), 'photos in every frame drawn').toBeGreaterThanOrEqual(11)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('as the app on a phone, the box taking the focus asks for no access and lists nothing without it', async () => {
  const p = await open('undetermined')
  try {
    await p.locator('.composer textarea').first().tap()
    await p.waitForTimeout(700)
    const asked = () => p.evaluate(() => (window as unknown as { __asked: string[] }).__asked)
    expect((await asked()).filter((c) => c !== 'photos_status')).toEqual([])
    await p.locator('.composer .icon-button.attach').tap()
    await expect.poll(asked).toContain('photos_request')
  } finally { await p.context().close() }
}, 60_000)
