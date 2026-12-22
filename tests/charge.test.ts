// A hub another computer can take over from writes only while its permission holds, and is read meanwhile.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { Charge, NOBODY, OTHER } from '../src/charge.ts'
import { Hub } from '../src/hub.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let device: TestDevice
let token = '', channel = '', folder = ''
const permit = (more: object | null = {}) => {
  const file = path.join(folder, 'permit.json')
  if (!more) return fs.rmSync(file, { force: true })
  fs.writeFileSync(`${file}.new`, JSON.stringify({ why: 'yes', epoch: 1, lasts: 90, began: new Charge(folder).now(), ...more }))
  fs.renameSync(`${file}.new`, file)
}
const say = (content: string) => device.fetch(`/client/channels/${channel}/messages`, { method: 'POST', json: { content, nonce: `n-${content}`, enforce_nonce: true } })
const post = (content: string) => fetch(`${t.hub.localUrl}/api/v10/channels/${channel}/messages`, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ content }) })
const kept = (content: string) => t.hub.twin.prisma.message.count({ where: { channelId: channel, content } })

beforeAll(async () => {
  t = await startTestHub()
  device = await pairedDevice(t.hub)
  const bot = await t.hub.store.addBot('desk')
  await t.hub.reload()
  token = `${bot.clientId}:${bot.secret}`
  channel = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'work', type: 0 })).id
  expect((await say('before')).status).toBe(200)
  folder = path.join(t.paths.root, 'charge')
  fs.mkdirSync(folder)
  fs.writeFileSync(path.join(t.paths.root, 'in-charge.json'), JSON.stringify({ folder }))
})
afterAll(async () => void (await t?.cleanup()))
beforeEach(() => permit())

test('a start without a permission can be read, takes nothing, and goes on by itself with the first yes', async () => {
  const { port } = t.hub
  await t.hub.stop()
  permit(null)
  const hub = (t.hub = new Hub({ paths: t.paths, config: t.config, port, webDir: path.join(t.paths.root, 'web') }))
  ;(device as unknown as { hub: Hub }).hub = hub
  let started = false
  const start = hub.start().then(() => { started = true })
  await waitFor(async () => (await fetch(`${hub.localUrl}/client/status`).catch(() => null)) !== null)
  for (const url of ['/client/state', `/client/channels/${channel}/messages`, '/client/search?q=before'])
    expect([url, (await device.fetch(url)).status]).toEqual([url, 200])
  const no = await say('shut')
  expect([no.status, await no.json()]).toEqual([503, { error: NOBODY, reason: 'not_in_charge' }])
  expect((await post('shut too')).status).toBe(503)
  permit({ began: null, why: 'other', holder: 'the other' })
  expect(await (await say('shut')).json()).toMatchObject({ error: OTHER })
  expect(started).toBe(false)
  permit()
  await start
  expect((await say('shut')).status).toBe(200)
  expect((await post('shut too')).status).toBe(200)
  expect(await kept('shut')).toBe(1)
}, 60_000)

test('a permission that runs out stops the next write, by whichever clock says so', async () => {
  const now = new Charge(folder).now()
  const ago = (clock: string, seconds: number) => ({ began: { ...now, [clock]: (now as unknown as Record<string, number>)[clock]! - seconds } })
  for (const clock of ['wall', ...(now.up === undefined ? [] : ['up']), ...(now.host === undefined ? [] : ['host'])]) {
    permit(ago(clock, 60))
    expect([clock, (await say(`${clock} in time`)).status]).toEqual([clock, 200])
    permit(ago(clock, 95))
    expect([clock, (await say(`${clock} late`)).status, await kept(`${clock} late`)]).toEqual([clock, 503, 0])
  }
  permit({ began: { ...now, boot: 'another start' } })
  expect((await say('after a restart')).status).toBe(503)
  fs.writeFileSync(path.join(folder, 'permit.json'), '{"began"')
  expect((await say('half a file')).status).toBe(503)
})

test('a transaction that is open when it runs out keeps nothing', async () => {
  await expect(t.hub.twin.prisma.$transaction(async (tx) => {
    await tx.channel.update({ where: { id: channel }, data: { topic: 'late' } })
    permit({ began: null })
  })).rejects.toThrow()
  await expect(t.hub.store.db.batch([{ sql: 'CREATE TABLE late (a)', args: [] }], 'write', () => true)).rejects.toMatchObject({ status: 503 })
  permit()
  expect((await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: channel } })).topic).toBeNull()
  // Nothing hangs in it: the next one goes through.
  expect((await say('after the open one')).status).toBe(200)
})

test('asking costs a write next to nothing', () => {
  const charge = new Charge(folder)
  charge.refused()
  const began = performance.now()
  for (let i = 0; i < 2000; i++) expect(charge.refused()).toBeNull()
  const each = (performance.now() - began) / 2000
  expect(each).toBeLessThan(1)
})
