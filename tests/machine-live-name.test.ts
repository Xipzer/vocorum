// A machine's live numbers carry the name every list of machines gives it, capitals and all: the
// Dashboard finds a card's numbers by that name.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
}, 60_000)
afterAll(async () => { await t?.cleanup() })

test('live numbers are found under the names in the list of machines', async () => {
  const added = [await t.hub.store.addBot('laptop'), await t.hub.store.addBot('Studio')]
  await t.hub.reload()
  for (const { clientId, secret } of added) {
    const res = await fetch(`${t.hub.localUrl}/hub/machines/stats`, { method: 'PUT', headers: { authorization: `Bot ${clientId}:${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ cpu: [10], mem: { used: 1, total: 2 }, disk: { used: 1, total: 2 } }) })
    expect(res.status).toBe(200)
  }
  const names = async (path: string): Promise<string[]> => (await owner.json(path)).machines.map((m: { name: string }) => m.name)
  const live = await names('/client/machines/live')
  expect(live).toEqual(['laptop', 'Studio'])
  expect(await names('/client/overview')).toEqual(expect.arrayContaining(live))
})
