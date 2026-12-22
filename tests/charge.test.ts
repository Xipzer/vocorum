// A hub another computer can take over from writes only while its permission holds, and is read meanwhile.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { APP_LOGIN_PREFIX } from '../src/auth.ts'
import { Charge, NOBODY, OTHER } from '../src/charge.ts'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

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

test('he can read for as long as it is shut: a device seen long ago, and an app that has to sign in again', async () => {
  const app = async (url: string, json?: object, token = '') => {
    const answer = await fetch(`${t.hub.localUrl}${url}`, { method: json ? 'POST' : 'GET', headers: { 'tailscale-user-login': LOGIN, ...(json && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) }, body: json && JSON.stringify(json) })
    return { status: answer.status, body: await answer.json() as Record<string, string> }
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const { body: { keyId } } = await app('/client/auth/app/register', { code: await t.hub.store.createPairing('app'), publicKey: publicKey.export({ format: 'jwk' }).x })
  await t.hub.store.db.execute('UPDATE devices SET last_seen_at = 1')
  permit({ began: null })
  for (const url of ['/client/state', `/client/channels/${channel}/messages`]) {
    await t.hub.store.db.executeHere('UPDATE devices SET last_seen_at = 1')
    expect([url, (await device.fetch(url)).status]).toEqual([url, 200])
  }
  const { body: { challengeId, challenge } } = await app('/client/auth/app/challenge', {})
  const signature = crypto.sign(null, Buffer.from(`${APP_LOGIN_PREFIX}\n${challenge}\n${keyId}`), privateKey).toString('base64url')
  const signed = await app('/client/auth/app/login', { challengeId, keyId, signature })
  expect(signed.status).toBe(200)
  expect((await app('/client/state', undefined, signed.body['token'])).status).toBe(200)
  expect((await say('still shut')).status).toBe(503)
})

test('an app that lost its hub is told which number this one has, and a device of this hub where else it may run', async () => {
  const said = path.join(t.paths.root, 'in-charge.json')
  const others = [{ address: '192.0.2.7', port: 8443 }]
  fs.writeFileSync(said, JSON.stringify({ folder, others }))
  permit({ epoch: 4 })
  const stranger = async () => (await fetch(`${t.hub.localUrl}/hub/in-charge`, { headers: { 'tailscale-user-login': LOGIN } })).json()
  expect(await stranger()).toEqual({ epoch: 4, in_charge: true })
  expect(await device.json('/hub/in-charge')).toEqual({ epoch: 4, in_charge: true, others })
  permit({ epoch: 4, began: null, why: 'other' })
  expect(await stranger()).toEqual({ epoch: 4, in_charge: false })
  expect((await fetch(`${t.hub.localUrl}/hub/in-charge`, { headers: { 'tailscale-user-login': 'someone@else.test' } })).status).toBe(403)
  const { charge } = t.hub as unknown as { charge: unknown }
  Object.assign(t.hub, { charge: null })
  expect((await device.fetch('/hub/in-charge')).status).toBe(404)
  Object.assign(t.hub, { charge })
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
