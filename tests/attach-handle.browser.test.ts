// The + drawer's handle answers a tap: up to full height, and down to half again (COM0117; Discord's
// is a button too, named Expand). It was a bare strip: only a drag moved the drawer, so a screen
// reader or a keyboard had no way to its other height. As the app on a phone, in both engines.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { settle } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const PHOTOS = `(() => {
  const base = window.__TAURI_INTERNALS__.invoke
  const all = Array.from({ length: 40 }, (_, i) => ({ id: 'P' + i, kind: 'image', width: 3024, height: 4032, created: 1765500000000 - i * 600000, name: 'IMG_' + i + '.jpg' }))
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => cmd === 'photos_status' ? 'granted' : cmd === 'photos_recent' ? all.filter((p) => args.before === undefined || p.created < args.before).slice(0, args.limit) : base(cmd, args)
})()`
const height = (p: Page) => p.locator('.attach-sheet').getAttribute('data-height')
const top = (p: Page) => p.locator('.attach-sheet').evaluate((el) => Math.round(el.getBoundingClientRect().top))

for (const what of ['photos', 'emoji'] as const)
  test.skipIf(!behaviour)(`as the app on a phone, a tap on the ${what} drawer's handle takes it to its other height`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'viewport', 'photos', 'photos-pick'] })
    try {
      await p.addInitScript(PHOTOS)
      await p.context().route('**/app/photos/thumb/**', (r) => r.fulfill({ contentType: 'image/png', body: PIXEL }))
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.composer textarea').waitFor()
      if (what === 'photos') { await p.locator('.composer .icon-button.attach').tap(); await p.locator('.attach-tile img').first().waitFor() }
      else { await p.getByRole('button', { name: 'Emoji', exact: true }).tap(); await p.locator('.emoji-drawer .emoji-cell').first().waitFor() }
      await settle(p)
      const half = await top(p), under = await p.locator('.chat-header').evaluate((el) => Math.round(el.getBoundingClientRect().bottom))
      expect(await height(p)).toBe('half')
      // A finger a little low on the handle is still on it.
      expect(await p.locator('.attach-grab').evaluate((el) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + 21) === el })).toBe(true)
      await p.locator('.attach-grab').tap()
      await expect.poll(() => height(p)).toBe('full')
      await settle(p)
      expect(await top(p)).toBe(under)
      // By a key, as a screen reader's press: back down to where it stood.
      await p.getByRole('button', { name: 'Collapse' }).press('Enter')
      await expect.poll(() => height(p)).toBe('half')
      await settle(p)
      expect(await top(p)).toBe(half)
      expect(await p.getByRole('button', { name: 'Expand' }).count()).toBe(1)
    } finally { await p.context().close() }
  }, 60_000)
