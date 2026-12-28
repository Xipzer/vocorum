// A file's card, a picture and a code block under a finger. The card's name and text did nothing and its
// icons were 32 px, two apart; a dark "Open in Workspace" button lay on every picture; Copy was 28 px.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder } from 'discord.js'
import type { Locator } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-kit.ts'

const stills = process.env['CARDS_STILLS']
let f: Fold
const ids: Record<string, string> = {}
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const say = async (name: string, body: Parameters<typeof f.demo.website.send>[0]) => { ids[name] = (await f.demo.website.send(body)).id }
  const png = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
  await say('ts', { files: [new AttachmentBuilder(Buffer.from(Array.from({ length: 24 }, (_, i) => `export const plank${i} = ${i}`).join('\n')), { name: 'planks.ts' })] })
  await say('code', '```ts\nexport const pier = { planks: 212, sound: true }\nconst b = 2\nconst c = 3\nconst d = 4\n```')
  await say('zip', { files: [new AttachmentBuilder(Buffer.alloc(900, 7), { name: 'pier.zip' })] })
  await say('pdf', { files: [new AttachmentBuilder(Buffer.from('%PDF-1.4 pier'), { name: 'survey-of-the-old-pier.pdf' })] })
  await say('md', { files: [new AttachmentBuilder(Buffer.from('# Pier\n\nEvery plank, counted.\n'), { name: 'notes-about-the-pier.md' })] })
  await say('pictures', { files: ['a', 'b', 'c'].map((n) => new AttachmentBuilder(png, { name: `${n}.png` })) })
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

/** How far a press reaches from the middle of `of`: the width and height that still land on it. */
const reach = (of: Locator) => of.evaluate((e) => {
  const b = e.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2
  const on = (dx: number, dy: number) => { const hit = document.elementFromPoint(x + dx, y + dy); return !!hit && (hit === e || e.contains(hit)) }
  const far = (dx: number, dy: number) => { let n = 0; while (n < 80 && on(dx * (n + 1), dy * (n + 1))) n++; return n }
  return { w: far(1, 0) + far(-1, 0) + 1, h: far(0, 1) + far(0, -1) + 1 }
})

for (const [name, size] of [['phone', 'phone'], ['iPad', { width: 1376, height: 1032 }]] as const) test.skipIf(!ready)(`${name}: a finger opens a file anywhere on its card, and what else stands there is 44 px`, async () => {
  const p = await f.page(size, {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = (id: string) => p.locator(`#m-${ids[id]}`)
    await row('md').locator('.text-file-markdown').waitFor()
    if (stills) for (const id of Object.keys(ids)) await row(id).screenshot({ path: path.join(stills, `${name}-${id}.png`) })

    for (const icon of [row('zip').locator('.file-download'), row('md').getByRole('link', { name: 'Download notes-about-the-pier.md' }), row('md').getByRole('button', { name: 'View source' }), row('code').locator('.codeblock-copy')]) {
      await icon.scrollIntoViewIfNeeded()
      const at = await reach(icon)
      expect(at.w).toBeGreaterThanOrEqual(43)
      expect(at.h).toBeGreaterThanOrEqual(43)
    }
    // As low as Discord's on a phone, with its square sign: ours was the computer's card, 74 high.
    expect(await row('zip').locator('.file-box').evaluate((box) => [(box as HTMLElement).offsetHeight, box.querySelector('.file-glyph svg')!.getBoundingClientRect().height])).toEqual([56, 32])
    // The card's corner, its glyph and the line of its size all belong to its name.
    for (const [id, card, link] of [['zip', '.file-box', '.file-link'], ['pdf', '.file-box', '.file-link'], ['md', '.text-file-foot', '.text-file-name']] as const) {
      const hits = await row(id).locator(card).evaluate((box, link) => {
        const b = box.getBoundingClientRect(), size = box.querySelector('.file-bytes')!.getBoundingClientRect()
        return [[b.left + 6, b.top + 6], [size.left + 4, size.top + size.height / 2], [b.left + 6, b.bottom - 6]].map(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest(link))
      }, link)
      expect(hits, id).toEqual([true, true, true])
    }
    expect(await p.locator('.file-row .open-in-workspace:visible, .text-file-foot .open-in-workspace:visible, .media-cell .open-in-workspace:visible').count()).toBe(0)

    const picture = row('pictures').locator('.media-open').first()
    await picture.scrollIntoViewIfNeeded()
    await holdRow(picture)
    await p.getByRole('button', { name: 'Open in Workspace' }).or(p.getByRole('menuitem', { name: 'Open in Workspace' })).click()
    await expect.poll(() => p.evaluate(() => location.hash)).toContain('?w=')
  } finally { await p.context().close() }

  const q = await f.page(size, {}, { ios: true, touch: true })
  try {
    await f.go(q, `#/c/${f.demo.website.id}`)
    const size = q.locator(`#m-${ids['md']} .text-file-foot .file-bytes`)
    await size.scrollIntoViewIfNeeded()
    const at = (await size.boundingBox())!
    await q.touchscreen.tap(at.x + 6, at.y + at.height / 2)
    await expect.poll(() => q.evaluate(() => location.hash)).toContain('?w=')
  } finally { await q.context().close() }
}, 90_000)

test.skipIf(!ready)('a computer keeps its buttons: on a picture under the pointer, and beside a file', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const cell = p.locator(`#m-${ids['pictures']} .media-cell`).first()
    await cell.hover()
    await expect.poll(() => cell.locator('.open-in-workspace').evaluate((e) => getComputedStyle(e).opacity)).toBe('1')
    expect(await p.locator(`#m-${ids['pdf']} .open-in-workspace`).isVisible()).toBe(true)
    expect(await p.locator(`#m-${ids['md']}`).getByRole('link', { name: 'View whole file' }).isVisible()).toBe(true)
    const name = await p.locator(`#m-${ids['md']} .text-file-name`).evaluate((e) => ({ h: e.getBoundingClientRect().height, font: getComputedStyle(e).font }))
    expect(name.h).toBe(18)
    if (stills) for (const id of ['md', 'pdf']) await p.locator(`#m-${ids[id]}`).screenshot({ path: path.join(stills, `computer-${id}.png`) })
  } finally { await p.context().close() }
}, 60_000)

// Its arrow comes once the file is read. Set out from 4 px too far, it drew the name back before it pushed it on.
for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: the name of a text file stands where it stood as its arrow sets out`, async () => {
  const p = await f.page(size, {}, { motion: true })
  try {
    let read = () => {}
    const until = new Promise<void>((done) => { read = done })
    await p.route(/planks\.ts/, async (r) => { await until; await r.continue() })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const card = p.locator(`#m-${ids['ts']} .text-file`), arrow = card.locator('.text-file-toggle'), left = async () => (await card.locator('.text-file-name').boundingBox())!.x
    await card.waitFor()
    expect(await arrow.count()).toBe(0)
    const stood = await left()
    // Held at its first moment.
    await card.evaluate((el) => el.addEventListener('animationstart', (e) => { for (const run of (e.target as Element).getAnimations()) { run.pause(); run.currentTime = 0 } }))
    read()
    await expect.poll(() => arrow.evaluateAll((all) => all[0]?.getAnimations()[0]?.playState)).toBe('paused')
    expect(await left()).toBeCloseTo(stood, 0)
    await arrow.evaluate((el) => { for (const run of el.getAnimations()) run.finish() })
    expect(await left() - stood, 'the arrow makes itself no room').toBeCloseTo(44, 0)
  } finally { await p.context().close() }
}, 40_000)
