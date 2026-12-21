import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
let dm: string
let start: Date
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'maker')
  const invite = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: invite.user.id } })).id
  await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'The parcel arrived.' } })
  await f.demo.website.send(`<@${f.owner}> the survey is ready.`)
  await f.hub.events.flush()
  start = new Date(Date.now() + 30_000)
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const surface of ['Messages', 'Notifications']) {
  test.skipIf(!behaviour)(`${surface}: ages advance on an idle list and catch up on return`, async () => {
    const list = surface === 'Messages'
    const p = await f.page(list ? { width: 820, height: 1180 } : 'phone', { theme: list ? 'dark' : 'vocorum' }, { touch: true, ios: true })
    try {
      await p.clock.install({ time: start })
      await f.go(p, `#/c/${list ? dm : f.demo.kimaki.id}`)
      if (!list) {
        await p.getByRole('button', { name: 'Channels' }).first().tap()
        await p.locator('.user-panel .inbox-button').tap()
      }
      const row = list ? p.locator('.dm-row', { hasText: 'robin' }) : p.locator('.notif-open', { hasText: 'the survey is ready' })
      const age = row.locator('time')
      await age.waitFor()
      const at = Date.parse((await age.getAttribute('datetime'))!)
      expect(await age.innerText()).toBe('now')
      await p.clock.fastForward(35_000)
      await expect.poll(() => age.innerText()).toBe('1m')
      await p.clock.fastForward(60_000)
      await expect.poll(() => age.innerText()).toBe('2m')
      await p.clock.setSystemTime(new Date(at + 3_605_000))
      await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await expect.poll(() => age.innerText()).toBe('1h')
      if (!list) expect(await row.getAttribute('aria-label')).toMatch(/, 1h$/)
      await p.clock.setSystemTime(new Date(at + 61 * 86_400_000))
      await p.evaluate(() => window.dispatchEvent(new Event('pageshow')))
      const date = await p.evaluate(t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), at)
      await expect.poll(() => age.innerText()).toBe(list ? '2mo' : date)
    } finally { await p.context().close() }
  }, 60_000)
}
