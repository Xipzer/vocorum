// The list tells of itself when what he reads moves with no hand of his on anything, and how many changes moved nothing
// (read-moved.ts). It must see a leap, and take none of his own moves for one.
import fs from 'node:fs'
import path from 'node:path'
import type { Message } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { TelemetryBatch, TelemetryEvent } from '../src/telemetry.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

// Of the window so wide: the one before may still send its last.
const events = (wide: number): TelemetryEvent[] => {
  const dir = path.join(f.hub.options.paths.root, 'telemetry')
  return !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((name) => /\d\.jsonl$/.test(name))
    .flatMap((name) => fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as TelemetryBatch).filter((b) => b.size[0] === wide).flatMap((b) => b.events))
    .filter((e) => e.k === 'read-moved' || e.k === 'read-held')
}

for (const [name, size, opts] of [['a computer', 'desktop', {}], ['a phone', 'phone', { touch: true, ios: true }]] as const)
  test.skipIf(!behaviour)(`on ${name} a leap of what he reads is told, his own moves are not, and what moved nothing is counted`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Seed trays ${name}` }), rows: Message[] = []
    for (let i = 0; i < 45; i++) rows.push(await thread.send(`Tray ${i}`))
    const p = await f.page(size, {}, opts)
    try {
      await f.go(p, `#/c/${thread.id}`)
      const list = p.locator('.app > .chat .chat-history')
      await list.locator(`#m-${rows.at(-1)!.id}`).waitFor()
      const wide = p.viewportSize()!.width, since = events(wide).length
      const told = async () => {
        await p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
        await p.waitForTimeout(300)
        return events(wide).slice(since).map(({ k, s, dy, c }) => ({ k, s, ...(dy !== undefined && { dy }), ...(c !== undefined && { c }) }))
      }
      // At the newest message, new ones come in. With the first the list only learns that he stands there: the chat has
      // been in its place since it opened, and nothing in it has changed.
      await p.waitForTimeout(1800)
      for (let i = 0; i < 4; i++) { rows.push(await thread.send(`More ${i}\nand more`)); await p.waitForTimeout(500) }
      // By his own hand to a place further up, where the list then stands.
      await list.evaluate((el) => {
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true }))
        el.scrollTop -= 500
      })
      await p.waitForTimeout(1500)
      await rows[4]!.edit('Tray 4\nis\nmuch\ntaller\nnow')
      await p.waitForTimeout(500)
      await thread.send('One more')
      await p.waitForTimeout(700)
      expect(await told()).toEqual([])
      // Something moves it.
      await list.evaluate((el) => { el.scrollTop += 60 })
      await p.waitForTimeout(900)
      expect(await told()).toEqual([{ k: 'read-moved', s: 'scroll', dy: -60 }])
      await p.evaluate((h) => { location.hash = h }, `#/c/${f.demo.website.id}`)
      await list.locator(`#m-${rows.at(-1)!.id}`).waitFor({ state: 'detached' })
      const all = await told(), held = (s: string) => all.find((e) => e.k === 'read-held' && e.s === s)?.c ?? 0
      expect(all.filter((e) => e.k === 'read-moved').length).toBe(1)
      expect(held('newest')).toBeGreaterThanOrEqual(3)
      expect(held('read')).toBeGreaterThanOrEqual(2)
    } finally { await p.context().close() }
  }, 90_000)
