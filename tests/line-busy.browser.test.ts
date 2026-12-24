// The line to the hub is full (one big answer comes down it) while its live connection stands: today's app then answers small
// questions itself, 502 "Can't reach the hub". He reads no error for that. What he waits for comes once there is room.
import type { Page } from 'playwright-core'
import { AttachmentBuilder } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import sharp from 'sharp'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function fill(p: Page, what: RegExp, status = 502) {
  let full = true, met = 0
  await p.route(what, (r) => {
    if (!full) return r.fallback()
    met++
    return r.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error: "Can't reach the hub. Check the connection and try again.", reason: null }) })
  })
  return { met: () => met, room: () => { full = false } }
}
const list = (p: Page) => p.locator('.app > .chat .chat-history')
const errors = (p: Page) => p.locator('.not-loaded, .media-cell.failed, .history-edge button').count()

for (const as of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`older messages wait for room on the line and then come by themselves (${as})`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Tide table ${as}` }), ids: string[] = []
  for (let i = 0; i < 130; i++) ids.push((await thread.send(`Reading ${i}: ${(i * 7) % 60} cm over the sill`)).id)
  const p = await f.page(as)
  try {
    const line = await fill(p, /\/messages\?.*before=/)
    await f.go(p, `#/c/${thread.id}`)
    await list(p).locator(`#m-${ids.at(-1)}`).waitFor()
    await list(p).evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true })) })
    await expect.poll(line.met, { timeout: 12_000 }).toBeGreaterThan(2)
    expect(await errors(p)).toBe(0)
    line.room()
    await expect.poll(async () => { await list(p).evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true })) }); return list(p).locator(`#m-${ids[5]}`).count() }, { timeout: 15_000, interval: 300 }).toBe(1)
    expect(await errors(p)).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a picture that found the line full is drawn once there is room', async () => {
  const m = await f.demo.website.send({ files: [new AttachmentBuilder(await sharp({ create: { width: 640, height: 400, channels: 3, background: { r: 40, g: 120, b: 160 } } }).png().toBuffer(), { name: 'harbour.png' })] })
  const p = await f.page('desktop')
  try {
    const line = await fill(p, /\/attachments\//)
    await f.go(p, `#/c/${f.demo.website.id}`)
    const picture = list(p).locator(`#m-${m.id} .media-cell img`)
    await picture.waitFor({ state: 'attached' })
    await expect.poll(line.met, { timeout: 8000 }).toBeGreaterThan(2)
    expect(await errors(p)).toBe(0)
    line.room()
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { timeout: 10_000 }).toBe(true)
  } finally { await p.context().close() }
}, 60_000)
