import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const gap of ['owner', 'machine', 'bot missing', 'bot replaced', 'new bot', 'registration', 'fleet', 'state', 'gateway', 'bot event', 'sibling', 'ordinary', 'fresh', 'refused', 'receipt only'] as const) {
  test.skipIf(!behaviour)(`machine picker after ${gap}`, async () => {
    const p = await f.page('desktop', { theme: gap === 'registration' ? 'dark' : 'vocorum' })
    const layer = p.locator('.settings-layer')
    const picker = p.getByRole('group', { name: 'Maple colour', exact: true })
    const hex = picker.getByLabel('Maple colour: hex')
    const viewer = p.locator('.user-panel-me .user-panel-line')
    const open = async () => {
      await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
      await layer.locator('.settings-nav-item', { hasText: /^Devices$/ }).click()
      await layer.getByRole('button', { name: 'Maple: change colour' }).click()
      await picker.waitFor()
    }
    const close = async () => {
      await p.keyboard.press('Escape')
      await layer.waitFor({ state: 'detached' })
    }
    const choice = (color: string) => picker.getByRole('button', { name: color, exact: true }).click()
    const first = 0x9b59b6, queued = 0x1abc9c, fresh = 0x3498db
    const held = Promise.withResolvers<void>()
    const writes: { path: string; color: number; phase: string }[] = []
    const bot = { discord_user_id: '510008', name: 'Maple', color: 0xff0000 }
    const other = { ...bot, discord_user_id: '510009' }
    const cedar = { ...bot, discord_user_id: '510010', name: 'Cedar' }
    const both = ['maple', 'cedar'].map(name => ({ name, registration_id: name, online: true, running: 1, failed: 0, waiting: 0 }))
    const link = '/client/machines/maple/color'
    const unchanged = gap === 'sibling' || gap === 'ordinary'
    const initial = { path: link, color: first, phase: 'Original' }
    let phase = 'Original', me = '', rows = both, actor = bot
    const settle = async () => p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    const update = async (away: boolean) => {
      phase = away ? 'Away' : 'Returned'
      actor = (gap === 'bot replaced' && away) || gap === 'new bot' || (gap === 'bot event' && away) ? other : bot
      rows = both.map((m, i) => {
        const change = i === 1 ? gap === 'sibling' : ['registration', 'gateway', 'fresh', 'refused', 'receipt only'].includes(gap)
        return { ...m, running: away ? 0 : 3, registration_id: change ? 'replacement' : m.name }
      })
      if (away && ['machine', 'fleet'].includes(gap)) rows = rows.slice(1)
      if (gap === 'gateway' || gap === 'bot event') {
        if (gap === 'gateway') f.hub.events.send('MACHINES_UPDATE', rows)
        else f.hub.events.send('MACHINE_BOTS_UPDATE', { machine: 'maple', ...actor })
        f.hub.events.send('USER_UPDATE', { id: me, global_name: phase })
      } else {
        const state = p.waitForResponse('**/client/state')
        const overview = p.waitForResponse('**/client/overview')
        f.hub.events.send('GUILD_CREATE', { id: f.demo.website.guildId })
        const current = await (await state).json()
        expect(current.me.id).toBe(me)
        expect(current.hub_owner).toBe(!(away && gap === 'owner'))
        expect(current.machines.includes('maple')).toBe(!(away && ['machine', 'state'].includes(gap)))
        expect(current.machine_bots.maple?.discord_user_id).toBe(away && ['machine', 'bot missing'].includes(gap) ? undefined : actor.discord_user_id)
        expect((await (await overview).json()).machines).toEqual(rows)
      }
      await expect.poll(() => viewer.innerText()).toContain(phase)
      await settle()
    }
    try {
      await rewriteState(p, state => {
        me ||= state.me.id
        const away = phase === 'Away'
        Object.assign(state.users.find(u => u.id === me)!, { global_name: phase })
        return { ...state,
          hub_owner: !(away && gap === 'owner'),
          machines: away && ['machine', 'state'].includes(gap) ? ['cedar'] : ['maple', 'cedar'],
          machine_bots: away && ['machine', 'bot missing'].includes(gap) ? { cedar } : { maple: actor, cedar },
        }
      })
      await p.route('**/client/overview', r => r.fulfill({ json: { machines: rows, sessions: [] } }))
      await p.route('**/client/machines/*/color', async r => {
        const req = r.request(), { color } = req.postDataJSON()
        const receipt = { machine: 'maple', ...actor, color }
        if (writes.push({ color, path: new URL(req.url()).pathname, phase }) === 1) {
          await held.promise
          if (gap === 'refused') return r.fulfill({ status: 403, json: { error: 'Refused' } })
        }
        return r.fulfill({ json: receipt })
      })
      const seen = p.waitForResponse('**/client/overview')
      await f.go(p, `#/c/${f.demo.website.id}`)
      expect((await (await seen).json()).machines).toEqual(both)
      await open()
      expect(await hex.inputValue()).toBe('ff0000')
      await choice('#9b59b6')
      await expect.poll(() => writes).toEqual([initial])
      if (gap !== 'receipt only') {
        await choice('#1abc9c')
        expect(await hex.inputValue()).toBe('1abc9c')
      }
      await close()
      await update(true)
      await update(false)
      if (gap === 'fresh') {
        await open()
        await choice('#3498db')
        await close()
      }
      expect(writes).toEqual([initial])
      const answer = p.waitForResponse(`**${link}`)
      held.resolve()
      const response = await answer
      expect(response.status()).toBe(gap === 'refused' ? 403 : 200)
      await response.finished()
      await settle()
      await open()
      if (unchanged || gap === 'fresh') {
        const color = gap === 'fresh' ? fresh : queued
        await expect.poll(() => writes).toEqual([initial, { path: link, color, phase: 'Returned' }])
        await expect.poll(() => hex.inputValue()).toBe(color.toString(16))
      } else {
        expect.soft(writes).toEqual([initial])
        expect(await hex.inputValue()).toBe('ff0000')
        phase = 'Explicit'
        await choice('#3498db')
        await expect.poll(() => hex.inputValue()).toBe('3498db')
        await expect.poll(() => picker.getAttribute('aria-busy')).toBe('false')
        expect(writes).toEqual([initial, { path: link, color: fresh, phase: 'Explicit' }])
      }
    } finally {
      held.resolve()
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }, 30_000)
}
