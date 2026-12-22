import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const gap of ['owner', 'machine', 'registration', 'bot return', 'other machine', 'ordinary'] as const) {
  for (const status of [200, 403]) test.skipIf(!behaviour)(`current colour and fresh selection: ${gap}, old ${status}`, async () => {
    const p = await f.page('desktop', { theme: status === 403 ? 'dark' : 'vocorum' })
    const bot = { discord_user_id: '510008', name: 'Maple', color: 0xe74c3c }
    const cedar = { ...bot, discord_user_id: '510010', name: 'Cedar' }
    const old = Promise.withResolvers<void>(), latest = Promise.withResolvers<void>()
    const writes: string[] = []
    const original = 'PUT /client/machines/maple/color 9b59b6 Original'
    const intentional = 'PUT /client/machines/maple/color 3498db Returned'
    const settings = p.locator('.settings-layer')
    const picker = settings.getByRole('group', { name: 'Maple colour', exact: true })
    const field = picker.getByLabel('Maple colour: hex')
    const pick = (color: string) => picker.getByRole('button', { name: `#${color}`, exact: true })
    const open = async () => {
      await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
      await settings.locator('.settings-nav-item', { hasText: /^Devices$/ }).click()
      await settings.getByRole('button', { name: 'Maple: change colour' }).click()
      await picker.waitFor()
    }
    const close = async () => {
      await p.keyboard.press('Escape')
      await settings.waitFor({ state: 'detached' })
    }
    const shown = async (colour: string, busy: boolean) => {
      expect(await field.inputValue()).toBe(colour)
      expect(await pick(colour).getAttribute('aria-pressed')).toBe('true')
      expect(await picker.getAttribute('aria-busy')).toBe(String(busy))
      expect(await picker.getByRole('alert').count()).toBe(0)
    }
    let phase = 'Original'
    const rows = () => ['maple', 'cedar'].filter(name => name !== 'maple' || phase !== 'Away' || gap !== 'machine').map(name => ({
      name, running: phase === 'Original' ? 0 : 1, online: true, failed: 0, waiting: 0,
      registration_id: phase !== 'Original' && ((name === 'maple' && gap === 'registration') || (name === 'cedar' && gap === 'other machine')) ? 'new' : name,
    }))
    const refresh = async (next: string) => {
      phase = next
      const snapshot = p.waitForResponse('**/client/state')
      const fleet = p.waitForResponse('**/client/overview')
      f.hub.events.send('GUILD_CREATE', { id: f.demo.website.guildId })
      const state = await (await snapshot).json()
      expect(state.hub_owner).toBe(!(next === 'Away' && gap === 'owner'))
      if (next === 'Returned') expect(state.machine_bots.maple).toEqual({ ...bot, color: 0xf1c40f })
      expect((await (await fleet).json()).machines).toEqual(rows())
      await expect.poll(() => p.locator('.user-panel-me .user-panel-line').innerText()).toContain(next)
      await p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    }
    try {
      await rewriteState(p, state => {
        const away = phase === 'Away'
        const maple = { ...bot, ...(away && gap === 'bot return' && { discord_user_id: '510009' }), ...(phase === 'Returned' && { color: 0xf1c40f }) }
        Object.assign(state.users.find(u => u.id === state.me.id)!, { global_name: phase })
        return { ...state, hub_owner: !(away && gap === 'owner'), machines: rows().map(row => row.name),
          machine_bots: away && gap === 'machine' ? { cedar } : { maple, cedar } }
      })
      await p.route('**/client/overview', r => r.fulfill({ json: { machines: rows(), sessions: [] } }))
      await p.route('**/client/machines/*/color', async r => {
        const req = r.request(), { color } = req.postDataJSON()
        const count = writes.push(`${req.method()} ${new URL(req.url()).pathname} ${color.toString(16)} ${phase}`)
        if (count === 1) {
          await old.promise
          if (status === 403) return r.fulfill({ status, json: { error: 'Old choice refused' } })
        } else if (color === 0x3498db) await latest.promise
        return r.fulfill({ json: { machine: 'maple', ...bot, color } })
      })
      await f.go(p, `#/c/${f.demo.website.id}`)
      await open()
      await shown('e74c3c', false)
      await pick('9b59b6').click()
      await expect.poll(() => writes).toEqual([original])
      await pick('1abc9c').click()
      await shown('1abc9c', true)
      await close()
      await refresh('Away')
      await refresh('Returned')
      await open()
      await shown('f1c40f', false)
      await picker.evaluate(el => {
        const check = () => {
          if (el.querySelector('[role="alert"]')) document.body.dataset.oldAlert = 'seen'
          if (el.querySelector('[aria-pressed="true"]')?.getAttribute('aria-label') === '#1abc9c') document.body.dataset.oldSwatch = 'seen'
        }
        new MutationObserver(check).observe(el, { attributes: true, childList: true, subtree: true })
      })
      await pick('3498db').click()
      await shown('3498db', true)
      expect(writes).toEqual([original])
      const answer = p.waitForResponse('**/client/machines/maple/color')
      old.resolve()
      const reply = await answer
      expect(reply.status()).toBe(status)
      await reply.finished()
      await expect.poll(() => writes).toEqual([original, intentional])
      await shown('3498db', true)
      latest.resolve()
      await expect.poll(() => picker.getAttribute('aria-busy')).toBe('false')
      await shown('3498db', false)
      expect(await p.evaluate(() => [document.body.dataset.oldAlert, document.body.dataset.oldSwatch])).toEqual([undefined, undefined])
      await close()
      await open()
      await shown('3498db', false)
      expect(writes).toEqual([original, intentional])
    } finally {
      old.resolve()
      latest.resolve()
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }, 30_000)
}
