import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 25_000)
afterAll(async () => { await f?.stop() })

const actions = [
  'key rename', 'key reorder', 'press rename', 'press reorder', 'press withdraw', 'key withdraw',
  'press refresh', 'key refresh', 'changed query', 'reopen', 'press delayed',
]
for (const action of actions) {
  test.skipIf(!ready)(`thread directory by earlier title: ${action}`, async () => {
    const parent = f.demo.website
    const query = `Orchard ${action} log`
    const other = await parent.threads.create({ name: `${query} north` })
    const delayed = action === 'press delayed'
    const name = `${query} south`
    const target = delayed
      ? await (await parent.send('Early planting notes')).startThread({ name })
      : await parent.threads.create({ name })
    // Put the preview outside the loaded parent page.
    // Read to its end: an unread chat opens at the message he read last, with this one loaded.
    if (delayed) {
      let last = ''
      for (let i = 0; i < 51; i++) last = (await parent.send(`Later note ${i}`)).id
      await f.hub.store.markRead(f.owner, [[parent.id, last]])
    }
    await target.send('Current survey')
    await target.setName('Rose beds')
    const p = await f.page('desktop', {}, { windows: true })
    const gate = Promise.withResolvers<void>()
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      const origin = `#/c/${parent.id}`
      await f.go(p, origin)
      const sessions = p.getByLabel('Search sessions')
      if (action === 'reopen') {
        await sessions.fill(query)
        await p.locator(`.sidebar [data-nav="${target.id}"]`).waitFor()
      }
      const preview = (url: URL) => url.pathname.endsWith(`/channels/${parent.id}/messages`) &&
        url.searchParams.get('before') === String(BigInt(target.id) + 1n)
      let pending = false
      if (delayed) await p.route(preview, async route => {
        pending = true
        await gate.promise
        await route.fallback()
      })
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Notes for the garden')
      let sends = 0
      p.on('request', req => {
        if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith(`/channels/${parent.id}/messages`)) sends++
      })
      const open = p.locator('.chat-header').getByRole('button', { name: 'Threads', exact: true })
      await open.click()
      const field = p.getByLabel('Search thread names')
      await field.fill(query)
      const cards = p.locator('.panel-thread')
      const hit = cards.locator('.thread-open').first()
      const picked = p.locator(`[data-thread="${target.id}"] .thread-open`)
      await expect.poll(() => cards.count()).toBe(2)
      expect(await hit.innerText()).toContain('Rose beds')
      const press = action.startsWith('press')
      if (press) {
        await picked.hover()
        await p.mouse.down()
      } else {
        await field.press('ArrowDown')
        expect(await picked.evaluate(el => el === document.activeElement)).toBe(true)
      }
      const route = () => new URL(p.url()).hash
      if (delayed) {
        await expect.poll(() => pending).toBe(true)
        await field.fill(`${query} north`)
        const reply = p.waitForResponse(r => preview(new URL(r.url())))
        gate.resolve()
        await reply
      } else if (action.endsWith('rename')) {
        await target.setName('Tulip beds')
        await expect.poll(() => picked.innerText()).toContain('Tulip beds')
      } else if (action.endsWith('reorder')) {
        await other.send('Fresh report')
        await expect.poll(() => hit.innerText()).toContain('north')
      } else if (action.endsWith('withdraw')) {
        await target.delete()
        await picked.waitFor({ state: 'detached' })
      } else {
        if (action === 'reopen') {
          const view = f.hub.access.view.bind(f.hub.access)
          vi.spyOn(f.hub.access, 'view').mockImplementation(async user => {
            const before = await view(user)
            if (user !== f.owner) return before
            const channels = new Map(before.channels), listed = new Map(before.listed)
            channels.delete(target.id)
            listed.delete(target.id)
            return { ...before, channels, listed }
          })
        }
        let held = false
        await p.route('**/client/state*', async route => {
          held = true
          await gate.promise
          await route.fallback()
        })
        const guildId = parent.guildId
        f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
        await expect.poll(() => held).toBe(true)
        await expect.poll(() => cards.count()).toBe(0)
        if (press) await p.mouse.up()
        if (action === 'changed query') await field.fill(`${query} north`)
        else if (action !== 'reopen') await p.keyboard.type(' north')
        const reply = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
        gate.resolve()
        await reply
        await hit.waitFor({ timeout: 3000 })
      }
      if (press && !action.endsWith('refresh')) await p.mouse.up()
      else if (!press) await p.keyboard.press('Enter')
      // The row he pressed opens, also where another has come up under the pointer meanwhile.
      const opens = action.endsWith('rename') || action.endsWith('reorder')
      if (opens) {
        await expect.poll(() => route() === `#/c/${target.id}`).toBe(true)
        return
      }
      await p.waitForTimeout(150)
      expect(route() === origin).toBe(true)
      expect.soft(sends).toBe(0)
      expect.soft(await draft.inputValue()).toBe('Notes for the garden')
      if (action.endsWith('withdraw')) await p.keyboard.type(' north')
      expect(await field.inputValue()).toBe(action === 'reopen' ? query : `${query} north`)
      expect(await cards.count()).toBe(1)
      expect(await picked.count()).toBe(0)
      if (action === 'reopen') {
        expect(await sessions.inputValue()).toBe(query)
        expect(await p.locator(`.sidebar [data-nav="${target.id}"]`).count()).toBe(0)
        await p.keyboard.press('Escape')
        await field.waitFor({ state: 'detached' })
        await open.click()
        await field.fill(query)
        expect(await cards.count()).toBe(1)
        expect(await picked.count()).toBe(0)
        await field.press('ArrowDown')
        await p.keyboard.press('Enter')
        await expect.poll(() => route() === `#/c/${other.id}`).toBe(true)
      }
    } finally { gate.resolve(); vi.restoreAllMocks(); await p.context().close() }
  }, 18_000)
}
