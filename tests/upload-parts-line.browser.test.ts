// The page and the hub together: a file in the message box goes up in parts; with the line cut in the middle, or the
// page loaded again there, it goes on where it stopped (web/src/upload-parts.ts and src/upload-parts.ts).
import crypto from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const how of ['the line is cut', 'the page is loaded again'] as const) {
  test.skipIf(!behaviour)(`${how} in the middle: the file goes on where it stopped`, async () => {
    const parts = f.hub.attachments.parts, take = parts.part
    const from: number[] = []
    let had = 0, cut = false
    const p = await f.page({ width: 1000, height: 700 }, {}, {})
    parts.part = async (id, device, at, req) => {
      if (cut) { req.destroy(); return { ok: false, have: 0 } }
      from.push(at)
      const took = await take.call(parts, id, device, at, req)
      if (from.length === 3) {
        had = took.have
        cut = true
        ;(req as IncomingMessage).socket.destroy()
      }
      return took
    }
    try {
      const file = crypto.randomBytes(6_000_000)
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.composer > input[type=file]').first().setInputFiles({ name: 'long.bin', mimeType: 'application/octet-stream', buffer: file })
      await waitFor(() => cut)
      const before = from.length
      if (how === 'the page is loaded again') await p.reload()
      else await p.waitForTimeout(1_500)
      cut = false
      const done = await waitFor(async () => (await f.hub.store.db.execute({ sql: 'SELECT id, filename FROM attachments WHERE size = ? ORDER BY created_at DESC LIMIT 1', args: [file.length] })).rows[0], { timeout: 40_000 })
      expect(from[before]).toBe(had)
      expect(from.filter((at) => at === 0)).toHaveLength(1)
      expect(fs.readFileSync(f.hub.attachments.fileOf(done as never)).equals(file)).toBe(true)
      await f.hub.store.db.execute({ sql: 'DELETE FROM attachments WHERE id = ?', args: [String(done['id'])] })
    } finally {
      parts.part = take
      await p.context().close()
    }
  }, 90_000)
}

test.skipIf(!behaviour)('taken out of the box on its way, the hub keeps nothing of it', async () => {
  const parts = f.hub.attachments.parts, take = parts.part, drop = parts.drop
  let hold = false
  const ids = new Set<string>(), dropped: string[] = []
  parts.part = async (id, device, at, req) => {
    ids.add(id)
    const took = await take.call(parts, id, device, at, req)
    if (at > 0) { hold = true; await waitFor(() => !hold, { timeout: 20_000 }) }
    return took
  }
  parts.drop = async (id, device) => { await drop.call(parts, id, device); dropped.push(id) }
  const p = await f.page({ width: 1000, height: 700 }, {}, {})
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.composer > input[type=file]').first().setInputFiles({ name: 'not-this.bin', mimeType: 'application/octet-stream', buffer: crypto.randomBytes(3_000_000) })
    await waitFor(() => hold)
    await p.getByRole('button', { name: /^Remove/ }).first().click()
    await waitFor(() => dropped.length)
    hold = false
    expect(dropped).toEqual([...ids])
    expect(fs.readdirSync((parts as unknown as { dir: string }).dir).filter((name) => name.startsWith(dropped[0]!))).toEqual([])
  } finally {
    hold = false
    Object.assign(parts, { part: take, drop })
    await p.context().close()
  }
}, 60_000)
