import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 25_000)
afterAll(async () => { await f?.stop() })

for (const action of ['delete', 'refresh', 'press delete', 'press refresh', 'channel', 'status', 'composer', 'open', 'click']) {
  test.skipIf(!ready)(`filtered sidebar keeps typing out of the chat: ${action}`, async () => {
    const parent = f.demo.website
    const channel = action === 'channel'
    const status = action === 'status'
    const query = channel ? 'kim' : status ? '' : `Maple ${action} plan`
    const thread = await parent.threads.create({ name: `${query} south` })
    await thread.setName('New shed')
    if (status) await f.hub.store.setRead(f.owner, [[thread.id, (await thread.send('Quiet so far')).id]])
    const next = await parent.threads.create({ name: `${query} north` })
    const p = await f.page('desktop', {}, { windows: true })
    const gate = Promise.withResolvers<void>()
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      const origin = `#/c/${parent.id}`
      await f.go(p, origin)
      const box = p.locator('.composer textarea').first()
      const draft = 'Keep this planting list'
      await box.fill(draft)
      let sends = 0
      p.on('request', req => {
        if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith(`/channels/${parent.id}/messages`)) sends++
      })
      const field = p.getByLabel('Search sessions')
      const row = (id: string) => p.locator(`.sidebar .channel-list [data-nav="${id}"]`).first()
      const target = row(channel ? f.demo.kimaki.id : thread.id)
      const press = action.startsWith('press')
      if (status) {
        const filter = p.getByRole('button', { name: 'Filter threads by status' })
        await filter.click()
        await p.getByRole('menuitemcheckbox', { name: 'Unread', exact: true }).click()
        await p.keyboard.press('Escape')
        await p.getByRole('menu').waitFor({ state: 'detached' })
      }
      await field.fill(query)
      await target.waitFor()
      if (action === 'click') await target.click()
      else if (press) {
        await target.hover()
        await p.mouse.down()
      } else {
        await target.focus()
        expect(await target.evaluate(el => document.activeElement === el)).toBe(true)
      }
      if (action === 'open' || action === 'click') {
        if (action === 'open') await p.keyboard.press('Enter')
        await expect.poll(() => new URL(p.url()).hash === `#/c/${thread.id}`).toBe(true)
        return
      }
      if (action === 'composer') await box.focus()
      const refresh = action.endsWith('refresh') || channel
      if (refresh) {
        let held = false
        await p.route('**/client/state*', async route => {
          held = true
          await gate.promise
          await route.fallback()
        })
        const guildId = parent.guildId
        f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
        await expect.poll(() => held).toBe(true)
      } else if (status) await thread.send('Unread update')
      else await thread.delete()
      await target.waitFor({ state: 'detached', timeout: 2500 })
      if (press) await p.mouse.up()
      if (action === 'composer') {
        expect(await box.evaluate(el => el === document.activeElement)).toBe(true)
        await p.keyboard.type('!')
        expect(await box.inputValue()).toBe(`${draft}!`)
        return
      }
      const suffix = channel ? 'aki' : status ? 'north' : ' north'
      const ownsKeys = await field.evaluate(el => el === document.activeElement)
      await p.keyboard.type(suffix)
      await p.keyboard.press('Enter')
      if (refresh) {
        const reply = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
        gate.resolve()
        await reply
      }
      await p.waitForTimeout(200)
      expect.soft(sends).toBe(0)
      expect.soft(await box.inputValue()).toBe(draft)
      expect.soft(ownsKeys).toBe(true)
      expect(new URL(p.url()).hash === origin).toBe(true)
      expect(await field.inputValue()).toBe(query + suffix)
      expect(await field.evaluate(el => el === document.activeElement)).toBe(true)
      if (!channel) {
        expect(await target.count()).toBe(0)
        await row(next.id).waitFor()
      }
    } finally { gate.resolve(); await p.context().close() }
  }, 15_000)
}
