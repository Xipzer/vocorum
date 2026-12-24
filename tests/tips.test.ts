// Tips on the hub (src/tips.ts): how often each was shown is the person's, not the device's.
import { afterEach, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { TIP_TIMES, tipDue } from '../src/tips.ts'
import { pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
afterEach(async () => { await t?.cleanup() })

test('three times and no more, gone once done, off and on again for all his devices', async () => {
  t = await startTestHub()
  const [phone, desk] = [await pairedDevice(t.hub, 'phone'), await pairedDevice(t.hub, 'desk')]
  const tips = async (device = desk) => (await device.json('/client/state')).tips
  const count = (id: string, json: unknown = {}, device = phone) => device.fetch(`/client/tips/${id}`, { method: 'POST', json })
  expect(await tips()).toEqual({})
  const sent: unknown[] = [], send = t.hub.events.send.bind(t.hub.events)
  t.hub.events.send = ((type: string, data: unknown, to: unknown) => { if (type === 'TIPS') sent.push([data, to]); return (send as (...a: unknown[]) => unknown)(type, data, to) }) as typeof t.hub.events.send
  expect((await count('record')).status).toBe(204)
  expect(sent).toEqual([[{ tips: { record: 1 } }, { userId: t.config.ownerUserId }]])
  // Two devices at once: both count.
  await Promise.all([count('record'), count('record', {}, desk)])
  expect(await tips()).toEqual({ record: TIP_TIMES })
  await count('record')
  await count('send-slide', { done: true })
  expect(await tips(phone)).toEqual({ record: TIP_TIMES, 'send-slide': TIP_TIMES })
  expect((await count('of-an-older-page')).status).toBe(404)
  expect((await phone.fetch('/client/tips', { method: 'PUT', json: { on: 'no' } })).status).toBe(400)

  expect((await phone.fetch('/client/tips', { method: 'PUT', json: { on: false } })).status).toBe(204)
  expect(await tips()).toEqual({ off: 1 })
  await phone.fetch('/client/tips', { method: 'PUT', json: { on: true } })
  expect(await tips()).toEqual({})
})

test('who used the hub before it had tips has them off from its next start; a hub that begins has them on', async () => {
  t = await startTestHub()
  const owner = t.config.ownerUserId
  await pairedDevice(t.hub, 'phone')
  expect(await t.hub.store.tips(owner)).toEqual({})
  const again = async () => {
    await t.hub.stop()
    t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: t.hub.options.webDir! })
    await t.hub.start()
  }
  await again()
  expect(await t.hub.store.tips(owner), 'a new start alone changes nothing').toEqual({})
  // As a hub of before: no such table.
  await t.hub.store.db.execute('DROP TABLE user_tips')
  await again()
  expect(await t.hub.store.tips(owner)).toEqual({ off: 1 })
  await t.hub.store.setTips(owner, true)
  await again()
  expect(await t.hub.store.tips(owner), 'his own choice stands').toEqual({})
})

test('no tip where the counts are not known, or he wants none', () => {
  expect([undefined, {}, { talk: 2 }, { talk: 3 }, { off: 1 }].map((counts) => tipDue(counts, 'talk'))).toEqual([false, true, true, false, false])
})
