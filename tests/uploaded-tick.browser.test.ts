// Files sent with a message: each ring becomes a tick when the hub has that file, one by one, the last one too though
// its row is drawn anew right then; and the line under them gives way to the agent's receipt without a jump.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import fs from 'node:fs'
import path from 'node:path'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })
const buffer = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))

test.skipIf(!behaviour)('every file gets its tick, and the line goes softly', async () => {
  const p = await f.page('desktop')
  const go = [0, 1, 2].map(() => Promise.withResolvers<void>())
  let n = 0
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.route('**/client/uploads', async (r) => { await go[n++]!.promise; await r.continue() })
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.composer textarea').fill('Three with ticks')
    await p.locator('.composer > input[type=file]').setInputFiles([0, 1, 2].map((i) => ({ name: `t${i}.png`, mimeType: 'image/png', buffer })))
    await p.locator('.composer textarea').press('Enter')
    await p.locator('.message.uploading .upload-bar').waitFor()
    await p.evaluate(() => {
      const seen = { ticks: 0, most: 0, leaving: false, heights: [] as number[] }
      const had = new Set<string>()
      Object.assign(window, { seen })
      const look = () => {
        const row = [...document.querySelectorAll('.message')].findLast((m) => m.textContent?.includes('Three with ticks'))
        const cells = [...row?.querySelectorAll('.media-cell') ?? []]
        cells.forEach((c, i) => { if (c.querySelector('.ticked')) had.add(String(i)) })
        seen.ticks = had.size
        seen.most = Math.max(seen.most, cells.filter((c) => c.querySelector('.ticked')).length)
        seen.leaving ||= Boolean(row?.querySelector('.upload-state.leaving'))
        requestAnimationFrame(look)
      }
      look()
    })
    for (const [i, one] of go.entries()) {
      one.resolve()
      await expect.poll(() => p.evaluate(() => (window as unknown as { seen: { ticks: number } }).seen.ticks)).toBe(i + 1)
    }
    const row = p.locator('.message:not(.uploading):not(.sending)').filter({ hasText: 'Three with ticks' }).last()
    await row.waitFor()
    await expect.poll(() => p.evaluate(() => (window as unknown as { seen: { leaving: boolean } }).seen.leaving)).toBe(true)
    // Nothing of it is left.
    await expect.poll(() => row.locator('.ticked, .upload-state').count()).toBe(0)
  } finally { go.forEach((g) => g.resolve()); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the account card is as tall as the message box beside it', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const [me, box] = [await p.locator('.user-panel').boundingBox(), await p.locator('.footer').first().boundingBox()]
    expect([me!.y, me!.height]).toEqual([box!.y, box!.height])
  } finally { await p.context().close() }
}, 30_000)
