// A film among the pictures in Search and on a chat's page has the round play mark it has in a chat, also while its still
// has not come or cannot be made: it was a picture like the others, or an empty tile.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
// WebKit on Linux closes its window over a film's bytes that are none.
const able = behaviour && engine === 'chromium'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
beforeAll(async () => {
  if (!able) return
  f = await startFold()
  await f.demo.website.send({ content: 'The pier', files: [{ attachment: Buffer.alloc(4096, 7), name: 'pier.mp4' }, { attachment: PNG, name: 'pier.png' }] })
}, 90_000)
afterAll(async () => { await f?.stop() })

for (const [name, size, touch] of [['a computer', { width: 1440, height: 900 }, false], ['a phone', { width: 402, height: 874 }, true]] as const)
  test.skipIf(!able)(`${name}: a film's tile has the play mark in its middle, a picture's has none`, async () => {
    const p = await f.page(size, {}, { touch })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      if (touch) await p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
      else await p.keyboard.press('Control+f')
      await p.getByRole('tab', { name: 'Media' }).click()
      const film = p.locator('.search-media-tile[aria-label^="pier.mp4"]'), picture = p.locator('.search-media-tile[aria-label^="pier.png"]')
      await film.waitFor()
      expect(await picture.locator('.media-play').count()).toBe(0)
      const [tile, mark] = await Promise.all([film.boundingBox(), film.locator('.media-play').boundingBox()])
      expect(Math.abs(mark!.x + mark!.width / 2 - tile!.x - tile!.width / 2)).toBeLessThan(1)
      expect(Math.abs(mark!.y + mark!.height / 2 - tile!.y - tile!.height / 2)).toBeLessThan(1)
    } finally { await p.context().close() }
  }, 60_000)
