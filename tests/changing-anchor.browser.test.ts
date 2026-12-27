import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Message } from 'discord.js'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { askOlder } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
const rooms = new Map<string, { id: string; early: Message[]; notes: Message[]; send: () => Promise<Message> }>()
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const thread = await f.demo.website.threads.create({ name: 'Garden report' })
  for (const [name, room] of [['channel', f.demo.website], ['thread', thread]] as const) {
    // Enough before what he has read that a link to the first of them leaves a stretch that is not loaded: what is new to
    // him is read whole as the chat opens.
    const early = [], notes = []
    for (let i = 0; i < 160; i++) early.push(await room.send(`Early ${i}\nGreenhouse`))
    for (let i = 0; i < 168; i++) notes.push(await room.send(`Survey ${i}\nGreenhouse`))
    rooms.set(name, { id: room.id, early, notes, send: () => room.send('A new report\nTwo raised beds\nAnd a pond') })
  }
}, 120_000)
afterAll(async () => { await f?.stop() })

for (const name of ['channel', 'thread']) for (const load of ['older', 'gap', 'superseded']) {
  test.skipIf(!behaviour)(`${name}: losing the leading row while loading ${load} history keeps the next row in place`, async () => {
    const { id, early, notes, send } = rooms.get(name)!
    const read = async () => (await f.hub.store.readState(f.owner))[id]
    const seen = notes[91]!.id
    await f.hub.store.setRead(f.owner, [[id, seen]])
    const p = await f.page('phone', {}, { ios: true })
    const gate = Promise.withResolvers<void>()
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      const pane = p.locator('.chat-history').first()
      const row = (key: string) => pane.locator(`#m-${key}`)
      const link = (key: string) => `#/c/${id}/${key}`
      const gap = load === 'gap'
      const target = (gap ? early[0]! : notes[141]!).id
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.evaluate(hash => { location.hash = hash }, link(target))
      await pane.locator(`#m-${target}.highlight`).waitFor({ timeout: 4000 })
      await p.locator('.chat .composer textarea').first().fill('Check the garden')
      if (gap) await pane.locator('[data-gap]').waitFor({ state: 'attached' })
      // Keep the page cursor intact: it is a visible interior row that goes.
      const index = gap ? 48 : load === 'older' ? 133 : 137
      await row(notes[index]!.id).evaluate(el => el.scrollIntoView({ block: 'start' }))
      await p.waitForTimeout(150)
      const [first, next] = await pane.evaluate(el => {
        const view = el.getBoundingClientRect()
        return [...el.querySelectorAll('[id^="m-"]')].filter(n => {
          const r = n.getBoundingClientRect()
          return r.top >= view.top && r.bottom <= view.bottom
        }).slice(0, 2).map(n => n.id.slice(2))
      })
      const neighbour = row(next!)
      const y = () => neighbour.evaluate(el => el.getBoundingClientRect().top - el.closest('.chat-history')!.getBoundingClientRect().top)
      const at = await y()
      let asked = 0
      await p.route(u => u.pathname.endsWith(`/channels/${id}/messages`) && u.searchParams.has('before'), async route => {
        asked++
        await gate.promise
        await route.fallback()
      })
      if (gap) await pane.dispatchEvent('wheel', { deltaY: 12 })
      else await askOlder(pane)
      await expect.poll(() => asked).toBe(1)
      expect(await y()).toBeCloseTo(at, 0)
      await notes.find(n => n.id === first)!.delete()
      await row(first!).waitFor({ state: 'detached', timeout: 2500 })
      const latest = await send()
      await row(latest.id).waitFor({ state: 'attached', timeout: 2500 })
      if (gap) {
        const height = await neighbour.evaluate(n => n.clientHeight)
        await notes.find(n => n.id === next)!.edit('Greenhouse\nAn extra bed\nTomatoes\nCucumbers\nHerbs')
        await expect.poll(() => neighbour.evaluate(n => n.clientHeight)).toBeGreaterThan(height)
      }
      const changed = await y()
      const move = name === 'thread' ? 23 : 0
      if (move) await pane.evaluate((el, dy) => { el.scrollTop -= dy }, move)
      const moved = await y()
      const newer = notes[149]!.id
      const hit = pane.locator(`#m-${newer}.highlight`)
      let placed = 0
      if (load === 'superseded') {
        // Back cancels the former destination. A fresh link takes over the
        // still-mounted reader before the held page is allowed to land.
        await p.locator('.chat-header .menu').first().evaluate((el, hash) => {
          ;(el as HTMLButtonElement).click()
          location.hash = hash
        }, link(newer))
        await hit.waitFor({ timeout: 2500 })
        placed = await hit.evaluate(el => el.getBoundingClientRect().top)
      }
      gate.resolve()
      await row(notes[gap ? 20 : 105]!.id).waitFor({ state: 'attached', timeout: 3000 })
      await pane.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame) })
      expect(asked).toBe(1)
      expect.soft(changed).toBeCloseTo(at, 0)
      expect.soft(moved).toBeCloseTo(at + move, 0)
      if (load === 'superseded') expect(await hit.evaluate(el => el.getBoundingClientRect().top)).toBeCloseTo(placed, 0)
      else expect.soft(await y()).toBeCloseTo(at + move, 0)
      expect(await read()).toBe(seen)
      await p.locator('.new-bar-jump').tap({ timeout: 2500 })
      await pane.locator(`#m-${notes[92]!.id}.highlight`).waitFor({ timeout: 2500 })
      expect(await read()).toBe(seen)
      const arrow = p.locator('.present-button')
      for (let i = 0; i < 2; i++) {
        if (i) {
          await p.evaluate(hash => { location.hash = hash }, link(notes[112]!.id))
          await pane.locator(`#m-${notes[112]!.id}.highlight`).waitFor({ timeout: 2500 })
        }
        await arrow.tap({ timeout: 2500 })
        await expect.poll(() => row(latest.id).evaluate(el => {
          const view = el.closest('.chat-history')!.getBoundingClientRect(), r = el.getBoundingClientRect()
          return r.top >= view.top && r.bottom <= view.bottom + 1
        })).toBe(true)
        expect(await arrow.count()).toBe(0)
      }
      await expect.poll(read).toBe(latest.id)
      expect(await p.locator('.chat .composer textarea').first().inputValue()).toBe('Check the garden')
    } finally { gate.resolve(); await p.context().close() }
  }, 20_000)
}
