import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
let turn = 0
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const starter = await f.demo.website.send('A garden plan')
  const side = await starter.startThread({ name: 'Planting' })
  await side.send('Bulbs')
  await f.demo.kimaki.send('Workshop')
}, 25_000)
afterAll(async () => { await f?.stop() })

for (const action of ['keyboard', 'pointer', 'filter', 'withdraw', 'withdraw hover', 'press', 'focus', 'refocus', 'click', 'split']) {
  test.skipIf(!behaviour)(`switcher refresh: ${action}`, async () => {
    const q = `Orchard ${++turn}`
    const rooms = []
    for (const suffix of ['Apricot', 'Pear', 'Peach']) rooms.push(await f.demo.website.threads.create({ name: `${q} ${suffix}` }))
    const p = await f.page('desktop', {}, { windows: true })
    const gate = Promise.withResolvers<void>()
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      const origin = `#/c/${action === 'split' ? f.demo.website.id : f.demo.kimaki.id}`
      await f.go(p, origin)
      const main = p.locator('.chat:not(.split) .composer textarea').first()
      const side = p.locator('.split-panel .composer textarea')
      await main.fill('Main draft')
      if (action === 'split') {
        await p.locator('.thread-card').first().click({ timeout: 2500 })
        await side.fill('Other draft', { timeout: 2500 })
      }
      await p.keyboard.press('Control+k')
      const field = p.locator('.switcher input')
      const options = p.locator('.switcher-item')
      const picked = p.locator('.switcher-item.picked .switcher-label')
      // A shortcut must send real typing into the newly opened switcher.
      // A programmatic fill would focus the field even if the shortcut did not.
      await expect.poll(() => field.evaluate(el => document.activeElement === el)).toBe(true)
      await p.keyboard.type(q)
      expect(await field.inputValue()).toBe(q)
      await expect.poll(() => options.count()).toBe(3)
      if (['pointer', 'press', 'withdraw hover'].includes(action)) await options.nth(1).hover()
      else await p.keyboard.press('ArrowDown')
      const chosen = await picked.innerText()
      const target = rooms.find(t => t.name === chosen)!
      const other = rooms.find(t => t !== target)!
      if (action === 'focus' || action === 'refocus') await options.filter({ hasText: other.name }).focus()
      if (action === 'press') await p.mouse.down()
      if (action === 'click') {
        // A directory rename moves an option without changing its identity.
        const name = `Late ${q} Lemon`
        await other.setName(name)
        await options.filter({ hasText: name }).click({ timeout: 2500 })
        await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${other.id}`)
        return
      }
      let held = false
      await p.route('**/client/state', async route => {
        held = true
        await gate.promise
        await route.fallback()
      })
      const guildId = f.demo.website.guildId
      f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
      await expect.poll(() => held).toBe(true)
      await expect.poll(() => options.count()).toBe(0)
      if (action.startsWith('withdraw')) await target.delete()
      if (action === 'press') await p.mouse.up()
      if (action === 'filter' || action === 'focus' || action === 'press') await p.keyboard.type(other.name.slice(q.length))
      const reply = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
      gate.resolve()
      await reply
      await options.first().waitFor({ timeout: 2500 })
      await p.waitForTimeout(100)
      if (action === 'refocus') await field.focus()
      expect.soft(await field.evaluate(el => el === document.activeElement)).toBe(true)
      if (action === 'split') {
        const change = await f.demo.website.send('More planting notes')
        await p.locator(`.chat:not(.split) #m-${change.id}`).first().waitFor({ state: 'attached' })
        await p.keyboard.type(' in switcher')
        expect(await field.inputValue()).toBe(`${q} in switcher`)
        expect(await main.inputValue()).toBe('Main draft')
        // A route change dismisses the overlay. The retained split still
        // owns focus, even though the main composer has been replaced.
        await p.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.kimaki.id)
        await expect.poll(() => main.inputValue()).toBe('')
        await field.waitFor({ state: 'detached' })
        expect(await side.evaluate(el => el === document.activeElement)).toBe(true)
        await p.keyboard.type('!')
        expect(await side.inputValue()).toBe('Other draft!')
        expect(await main.inputValue()).toBe('')
        return
      }
      expect(await main.inputValue()).toBe('Main draft')
      if (action.startsWith('withdraw')) {
        expect(await picked.count()).toBe(0)
        await p.keyboard.press('Enter')
        expect(new URL(p.url()).hash).toBe(origin)
        expect(await field.count()).toBe(1)
        return
      }
      const filtered = ['filter', 'focus', 'press'].includes(action)
      const expected = filtered || action === 'refocus' ? other : target
      expect(await field.inputValue()).toBe(filtered ? other.name : q)
      expect.soft(await picked.innerText()).toBe(expected.name)
      await p.keyboard.press('Enter')
      await field.waitFor({ state: 'detached' })
      await expect.poll(() => new URL(p.url()).hash !== origin).toBe(true)
      expect(new URL(p.url()).hash === `#/c/${expected.id}`).toBe(true)
    } finally { gate.resolve(); await p.context().close() }
  }, 16_000)
}
