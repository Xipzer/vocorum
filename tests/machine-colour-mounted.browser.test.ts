import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const status of [200, 403]) {
  test.skipIf(!behaviour)(`mounted machine picker: release the retired selection before its ${status}`, async () => {
    const p = await f.page()
    const bot = { name: 'Maple', discord_user_id: '510008', color: 0xe74c3c }
    const machine = { name: 'maple', registration_id: 'original', online: true, running: 0, waiting: 0, failed: 0 }
    const picker = p.getByRole('group', { name: 'Maple colour' })
    const hex = picker.getByLabel('Maple colour: hex')
    const writes: number[] = []
    const release = Promise.withResolvers<void>()
    try {
      await rewriteState(p, s => ({ ...s, hub_owner: true, machine_bots: { maple: bot }, machines: ['maple'] }))
      await p.route('**/client/overview', r => r.fulfill({ json: { machines: [machine], sessions: [] } }))
      await p.route('**/client/machines/maple/color', async r => {
        const { color } = r.request().postDataJSON()
        if (writes.push(color) === 1) {
          await release.promise
          if (status === 403) return r.fulfill({ status, json: { error: 'Old choice refused' } })
        }
        return r.fulfill({ json: { machine: 'maple', ...bot, color } })
      })
      const ready = p.waitForResponse('**/client/overview')
      await f.go(p, `#/c/${f.demo.website.id}`)
      await (await ready).finished()
      await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
      await p.locator('.settings-nav-item', { hasText: /^Devices$/ }).click()
      await p.getByRole('button', { name: 'Maple: change colour' }).click()
      const original = await picker.elementHandle()
      await picker.getByRole('button', { name: '#9b59b6' }).click()
      await expect.poll(() => writes).toEqual([0x9b59b6])
      expect(await picker.getAttribute('aria-busy')).toBe('true')
      f.hub.events.send('MACHINES_UPDATE', [{ ...machine, registration_id: 'replacement' }])
      await expect.poll(() => picker.getAttribute('aria-busy')).toBe('false')
      expect(await hex.inputValue()).toBe('e74c3c')
      const response = p.waitForResponse('**/client/machines/maple/color')
      release.resolve()
      const reply = await response
      expect(reply.status()).toBe(status)
      await reply.finished()
      await p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
      expect(await original!.evaluate(el => el.isConnected)).toBe(true)
      expect(await picker.getByRole('alert').count()).toBe(0)
      expect(await hex.inputValue()).toBe('e74c3c')
      expect(writes).toEqual([0x9b59b6])
      await picker.getByRole('button', { name: '#3498db' }).click()
      await expect.poll(() => writes).toEqual([0x9b59b6, 0x3498db])
      await expect.poll(() => picker.getAttribute('aria-busy')).toBe('false')
      expect(await hex.inputValue()).toBe('3498db')
    } finally {
      release.resolve()
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }, 30_000)
}
