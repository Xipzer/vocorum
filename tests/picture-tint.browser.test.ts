// MOT102: while a picture loads, its place shows it as a blur of its own colours, as Discord's iPhone app
// does; ours was an empty grey box. The hub makes the colours from the first copy it serves and sends them
// with the message. They go once the picture is there (it may be see-through), and a spoiler never has any.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Route } from 'playwright-core'
import { AttachmentBuilder } from 'discord.js'
import sharp from 'sharp'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold, id: string
const scene = (w: number, h: number, sky: string, hill: string) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="60%" fill="${sky}"/><rect y="60%" width="100%" height="40%" fill="${hill}"/><circle cx="75%" cy="25%" r="${w / 10}" fill="#ffd34d"/><rect x="10%" y="45%" width="25%" height="35%" fill="#8a3b2a"/></svg>`)).png().toBuffer()
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const thread = await f.demo.kimaki.threads.create({ name: 'Pictures from the garden' })
  const file = async (name: string, ...of: Parameters<typeof scene>) => new AttachmentBuilder(await scene(...of), { name })
  await thread.send({ content: 'one', files: [await file('wide.png', 1800, 1100, '#6fb3e8', '#3f8a4a')] })
  await thread.send({ content: 'covered', files: [await file('SPOILER_end.png', 1800, 1100, '#6fb3e8', '#3f8a4a')] })
  await thread.send({ content: 'three', files: [await file('a.png', 1600, 1600, '#e88f6f', '#55408a'), await file('b.png', 1800, 1100, '#22335f', '#0f1420'), await file('c.png', 1500, 2400, '#cfe8d0', '#2f6a5a')] })
  // As an agent sends them: numbered, each in a gallery of its own.
  await thread.send({
    flags: 1 << 15, files: [await file('d.png', 1800, 1100, '#e8d06f', '#3f4a8a'), await file('e.png', 1800, 1100, '#6fb3e8', '#8a3f4a')],
    components: [{ type: 10, content: '**1.** The gate' }, { type: 12, items: [{ media: { url: 'attachment://d.png' } }] }, { type: 10, content: '**2.** Covered' }, { type: 12, items: [{ media: { url: 'attachment://e.png' }, spoiler: true }] }],
  })
  id = thread.id
}, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

test.skipIf(!behaviour)('a picture on its way shows its colours, then itself alone; a spoiler shows none', async () => {
  // Seen once: the hub has made the copies, and from them the colours.
  const first = await f.page('phone', {}, { ios: true, touch: true })
  await f.go(first, `#/c/${id}`)
  await expect.poll(() => first.evaluate((c) => fetch(`/client/channels/${c}/messages`).then((r) => r.json()).then((r: { messages: Array<{ attachments: Array<{ tint?: string }> }> }) => r.messages.flatMap((m) => m.attachments).filter((a) => a.tint).length), id), { timeout: 15_000 }).toBe(5)
  await first.context().close()

  const p = await f.page('phone', {}, { ios: true, touch: true })
  try {
    const held: Route[] = []
    let hold = true
    await p.route('**/attachments/**', (r) => (hold ? void held.push(r) : r.continue()))
    await f.go(p, `#/c/${id}`)
    const cells = p.locator('.chat-history .media-cell')
    await expect.poll(() => cells.count()).toBe(7)
    const seen = () => cells.evaluateAll((all) => all.map((c) => { const t = c.querySelector('.media-tint'); return t ? Number(getComputedStyle(t).opacity) : null }))
    await expect.poll(seen).toEqual([1, null, 1, 1, 1, 1, null])
    // It lies exactly where the picture will be.
    const boxes = await cells.first().evaluate((c) => ['.media-tint', 'img'].map((s) => { const r = c.querySelector(s)!.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round) }))
    for (const [i, n] of boxes[0]!.entries()) expect(Math.abs(n - boxes[1]![i]!), `side ${i}`).toBeLessThanOrEqual(1)
    if (process.env['SHOTS_TO']) await p.screenshot({ path: `${process.env['SHOTS_TO']}/tint-${engine}-before.png` })
    hold = false
    for (const r of held) await r.continue().catch(() => {})
    await expect.poll(seen).toEqual([0, null, 0, 0, 0, 0, null])
    if (process.env['SHOTS_TO']) await p.screenshot({ path: `${process.env['SHOTS_TO']}/tint-${engine}-after.png` })
  } finally { await p.context().close() }
}, 60_000)
