// Every send's receipt is written with the message and copied for a hub version from before that.
// A start takes over the ones only that copy has. It must not read out and write again all the
// others: with 97,000 of them that was 5 to 7 seconds of every restart with the port closed.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Hub } from '../src/hub.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, phone: TestDevice, general: string
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  phone = await pairedDevice(t.hub)
  general = (await phone.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
}, 60_000)
afterAll(async () => { await t?.cleanup() })

const send = async (content: string, nonce: string) => (await phone.fetch(`/client/channels/${general}/messages`, { method: 'POST', json: { content, nonce, enforce_nonce: true } })).json() as Promise<{ id: string }>

test('a start takes over only the receipts the messages do not have, and a send from before is still sent once', async () => {
  const known = await send('sent by this version', 'new-1')
  const old = await send('sent by an older version', 'old-1')
  // As a version from before left it: the receipt is only in the hub's own database.
  await t.hub.twin.prisma.$executeRawUnsafe('DELETE FROM "MessageReceipt" WHERE "nonce" = ?', 'old-1')
  const { port } = t.hub
  await t.hub.stop()

  t.hub = new Hub({ paths: t.paths, config: t.config, port })
  const taken = vi.spyOn(t.hub.twin, 'adoptReceipts')
  await t.hub.start()
  ;(phone as unknown as { hub: Hub }).hub = t.hub
  expect(taken.mock.calls.map(([receipts]) => receipts.map((r) => [r.nonce, r.messageId, r.channelId]))).toEqual([[['old-1', old.id, general]]])
  expect((await send('sent by an older version', 'old-1')).id).toBe(old.id)
  expect((await send('sent by this version', 'new-1')).id).toBe(known.id)
  expect(await t.hub.twin.prisma.message.count({ where: { channelId: general } })).toBe(2)

  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port })
  const again = vi.spyOn(t.hub.twin, 'adoptReceipts')
  await t.hub.start()
  expect(again.mock.calls).toEqual([[[]]])
})

test('what was compared at the last start is not compared again, but for a day before it: only an older version adds receipts', async () => {
  const { port } = t.hub
  const db = t.hub.store.db, row = (nonce: string, at: number) => db.execute({ sql: 'INSERT INTO message_nonces (channel_id, author_id, nonce, message_id, created_at) VALUES (?, ?, ?, ?, ?)', args: [general, t.config.ownerUserId, nonce, '1', at] })
  const looked = async () => Number((await db.execute("SELECT value FROM hub_flags WHERE name = 'receipts_looked'")).rows[0]?.['value'] ?? 0)
  await waitFor(async () => (await looked()) > 0)
  const hour = 3_600_000, then = await looked()
  await row('seen-long-ago', then - 25 * hour)
  await row('just-before', then - 23 * hour)
  await row('after', then + 1)
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port })
  const taken = vi.spyOn(t.hub.twin, 'adoptReceipts')
  await t.hub.start()
  expect(taken.mock.calls[0]![0].map((r) => r.nonce).sort()).toEqual(['after', 'just-before'])
})
