// What a person folded or opened in the list over the message box (src/open-lists.ts) is his, not the device's.
import { afterEach, expect, test } from 'vitest'
import { pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
afterEach(async () => { await t?.cleanup() })

test('folded on one device, folded on all of his, and told to them at once', async () => {
  t = await startTestHub()
  const [phone, desk] = [await pairedDevice(t.hub, 'phone'), await pairedDevice(t.hub, 'desk')]
  const lists = async () => (await desk.json('/client/state')).open_lists
  const put = (list: string, json: unknown) => phone.fetch(`/client/open-lists/${list}`, { method: 'PUT', json })
  expect(await lists()).toEqual({})
  const sent: unknown[] = [], send = t.hub.events.send.bind(t.hub.events)
  t.hub.events.send = ((type: string, data: unknown, to: unknown) => { if (type === 'OPEN_LISTS') sent.push([data, to]); return (send as (...a: unknown[]) => unknown)(type, data, to) }) as typeof t.hub.events.send
  expect((await put('shells', { open: true })).status).toBe(204)
  expect(sent).toEqual([[{ open_lists: { shells: true } }, { userId: t.config.ownerUserId }]])
  await put('queue', { open: false })
  await put('shells', { open: false })
  expect(await lists()).toEqual({ shells: false, queue: false })
  expect((await put('constructor', { open: true })).status).toBe(404)
  expect((await put('jobs', { open: 'yes' })).status).toBe(400)
  expect(await t.hub.store.openLists('someone else')).toEqual({})
})
