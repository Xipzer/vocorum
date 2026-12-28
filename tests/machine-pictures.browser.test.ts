import path from 'node:path'
import { expect, test } from 'vitest'
import { ready, shots, stage, startFold } from './fold-kit.ts'
import { heardTexts } from './helpers.ts'

// Distinct machine keys and display names. The first has an override, the second
// only its own bot's profile, the last no picture at all.
const machines = ['studio', 'lab', 'Notebook'].map((name, i) => ({ name, online: i !== 2, running: i ? 0 : 4, waiting: 0, failed: 0 }))
const picture = (colour: string, shape: string) => ({
  contentType: 'image/svg+xml',
  body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="${colour}"/><path fill="white" d="${shape}"/></svg>`,
})

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!ready)(`${size}: Stats matches each machine to its picture and keeps its status`, async () => {
    const f = await startFold()
    try {
      const phone = size === 'phone'
      const p = await f.page(size, {}, { ios: phone })
      await p.route('**/client/state*', async r => {
        const response = await r.fetch({ headers: { ...r.request().headers(), 'x-vocorum-state': '' } })
        const state = await response.json()
        if (!state.users) return r.fulfill({ response })
        state.machine_icons = { Studio: { avatar: 'custom', guild_icon: null } }
        state.machine_bots = { studio: { discord_user_id: '701', name: 'Studio PC' }, lab: { discord_user_id: '702', name: 'Workshop' } }
        state.users.push({ id: '702', username: 'lab', bot: true, avatar: 'profile' }, { id: '701', username: 'studio', bot: true, avatar: 'other' })
        state.features.push('machine-stats', 'machine-log', 'terminal')
        await r.fulfill({ json: state })
      })
      await p.route('**/client/overview', r => r.fulfill({ json: { machines, sessions: [] } }))
      await p.route('**/client/machines/live', r => r.fulfill({ json: { machines: machines.map(({ name }, i) => ({ name, cpu: Array(16).fill(i ? 3 : 37), mem: { used: 18e9, total: 76e9 }, disk: { used: 310e9, total: 640e9 }, at: Date.now() })) } }))
      await p.route('**/client/machine-icons/Studio/avatar?*', r => r.fulfill(picture('#7153c6', 'M16 3L19 13L29 16L19 19L16 29L13 19L3 16L13 13Z')))
      await p.route('**/client/avatars/702?*', r => r.fulfill(picture('#097877', 'M3 23L12 8L17 16L21 11L29 23Z')))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
      const button = p.locator('.machines-button')
      if (phone) await button.tap()
      else await button.click()
      const panel = p.locator('.machines-panel')
      await panel.getByText('2 of 3 online').waitFor()
      expect(await panel.locator(phone ? '.in-lines .settings-name' : '.db-machine-name').allInnerTexts()).toEqual(['Studio PC', 'Workshop', 'Notebook'])
      expect(await heardTexts(panel.locator('.db-machine-state'))).toEqual(phone ? ['4 running'] : ['4 running', 'Idle', 'Offline'])
      if (stage !== 'before') {
        const icons = panel.locator(phone ? '.in-lines .settings-item > .db-face' : '.db-machine-icon')
        await expect.poll(() => icons.locator('img').evaluateAll(images => images.map(img => img instanceof HTMLImageElement && img.naturalWidth > 0 && img.getAttribute('src')!.split('#').at(-1)))).toEqual([
          '/client/machine-icons/Studio/avatar?v=custom', '/client/avatars/702?v=profile',
        ])
        expect([await icons.last().locator('img').count(), await icons.last().innerText()]).toEqual([0, ''])
      }
      if (stage) {
        await panel.locator('.db-meters').first().waitFor()
        for (const theme of ['vocorum', 'dark', 'light']) {
          await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
          await panel.screenshot({ path: path.join(shots, `stats-${stage}-${size}-${theme}.png`), animations: 'disabled' })
        }
      }
    } finally { await f.stop() }
  }, 60_000)
}
