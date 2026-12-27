// An iPad's whole page has three pictures across, as Discord's, held either way, where their outlines stood.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, picture: Buffer
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  picture = await sharp({ create: { width: 500, height: 361, channels: 3, background: '#48794d' } }).png().toBuffer()
}, 90_000)
afterAll(async () => { await f?.stop() })

/** Four pictures, answered once the returned function is called. */
async function held(p: Page) {
  const room = f.demo.website, id = room.lastMessageId!, local = `/attachments/${room.id}/${id}/plan.png`
  let go = () => {}
  const asked = new Promise<void>((r) => { go = r })
  const attachments = Array.from({ length: 4 }, (_, i) => ({ id: String(100 + i), filename: `Plan ${i}.png`, url: local, width: 500, height: 361, size: picture.length, content_type: 'image/png' }))
  const message = { id, channel_id: room.id, timestamp: new Date().toISOString(), author: { id: f.owner, username: 'Gardener' }, attachments, embeds: [], content: '' }
  await p.route('**/attachments/**', (r) => r.fulfill({ body: picture, contentType: 'image/png' }))
  await p.route('**/client/search?*', async (r) => {
    await asked
    await r.fulfill({ json: { total: 1, results: [{ message, channel: { id: room.id, type: room.type, name: room.name, parent_id: room.parentId }, snippet: null }] } }).catch(() => {})
  })
  return go
}
const boxes = (p: Page, selector: string) => p.locator(`.side-panel ${selector}, .panel-sheet ${selector}`).evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } }))

test.skipIf(!behaviour)('an iPad, held either way: three pictures across the page', async () => {
  const p = await f.page({ width: 1032, height: 1376 }, {}, { touch: true, ios: true })
  try {
    const go = await held(p)
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .chat-title:visible').first().tap()
    await p.getByRole('tab', { name: 'Media', exact: true }).tap()
    await p.locator('.outlines[data-of="tile"]').waitFor()
    const outlines = (await boxes(p, '.outlines .search-media-tile')).slice(0, 4)
    go()
    await expect.poll(async () => (await boxes(p, '.search-media-tile:not(.shape-to-come)')).length).toBe(4)
    expect(await boxes(p, '.search-media-tile')).toEqual(outlines)
    for (const [width, height] of [[1032, 1376], [1376, 1032]] as const) {
      await p.setViewportSize({ width, height })
      await expect.poll(async () => (await boxes(p, '.search-media-tile'))[0]!.w).toBeGreaterThan(width / 3 - 20)
      const tiles = await boxes(p, '.search-media-tile')
      expect(new Set(tiles.slice(0, 3).map((t) => t.y)).size).toBe(1)
      expect(tiles[3]!.y).toBeGreaterThan(tiles[0]!.y)
      expect(Math.abs(tiles[0]!.w - tiles[0]!.h)).toBeLessThanOrEqual(1)
    }
  } finally { await p.context().close() }
}, 60_000)
