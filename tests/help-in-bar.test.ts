// Help in the title bar of a person's computers (src/settings.ts): there until he turns it off, on all of them.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, expect, test } from 'vitest'
import { readSecret, saveConfig } from '../src/config.ts'
import { pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
afterEach(async () => { await t?.cleanup() })

test('on at first; off on one computer, off on all of his, and told to him alone', async () => {
  t = await startTestHub()
  const [mac, desk] = [await pairedDevice(t.hub, 'mac'), await pairedDevice(t.hub, 'desk')]
  const shown = async () => (await desk.json('/client/state')).help_in_bar
  const put = (help_in_bar: unknown) => mac.fetch('/client/me', { method: 'PATCH', json: { help_in_bar } })
  expect(await shown()).toBe(true)
  const sent: unknown[] = [], send = t.hub.events.send.bind(t.hub.events)
  t.hub.events.send = ((type: string, data: unknown, to: unknown) => { if (type === 'STATE_UPDATE') sent.push([type, data, to]); return (send as (...a: unknown[]) => unknown)(type, data, to) }) as typeof t.hub.events.send
  expect((await put(false)).status).toBe(200)
  expect(sent).toEqual([['STATE_UPDATE', { help_in_bar: false }, { userId: t.config.ownerUserId }]])
  expect(await shown()).toBe(false)
  expect(await t.hub.settings.helpInBar('someone else')).toBe(true)
  expect((await put('no')).status).toBe(400)
  expect(await shown()).toBe(false)
  await put(true)
  expect(await shown()).toBe(true)
})

test('at the hub\'s computer: the same switch, for a person by name, and nothing else', async () => {
  t = await startTestHub()
  const desk = await pairedDevice(t.hub, 'desk'), owner = (await t.hub.twin.prisma.user.findUniqueOrThrow({ where: { id: t.config.ownerUserId } })).username
  const shown = async () => (await desk.json('/client/state')).help_in_bar
  const set = async (name: string, body: unknown, token = readSecret(t.paths.adminToken)) =>
    (await fetch(`http://127.0.0.1:${t.hub.port}/admin/people/${encodeURIComponent(name)}/settings`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status
  const sent: unknown[] = [], send = t.hub.events.send.bind(t.hub.events)
  t.hub.events.send = ((type: string, data: unknown, to: unknown) => { if (type === 'STATE_UPDATE') sent.push([type, data, to]); return (send as (...a: unknown[]) => unknown)(type, data, to) }) as typeof t.hub.events.send
  const refused = [await set(owner, { help_in_bar: false }, 'wrong'), await set(owner, { help_in_bar: 'no' }), await set(owner, {}), await set(owner, { help_in_bar: false, show_presence: false }), await set('nobody', { help_in_bar: false }), (await desk.fetch(`/admin/people/${owner}/settings`, { method: 'POST', json: { help_in_bar: false } })).status]
  expect(refused.map((status) => status >= 400 && status < 500)).toEqual(refused.map(() => true))
  expect(await shown()).toBe(true)
  expect(sent).toEqual([])
  expect(await set(owner.toUpperCase(), { help_in_bar: false })).toBe(200)
  expect(sent).toEqual([['STATE_UPDATE', { help_in_bar: false }, { userId: t.config.ownerUserId }]])
  expect(await shown()).toBe(false)
  saveConfig(t.paths, { ...t.config, port: t.hub.port })
  const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'people', 'set', owner, 'help-in-bar', 'on'], { env: { ...process.env, VOCORUM_DIR: t.paths.root } })
  expect(stdout).toBe(`${owner}: Help in the top bar is on, on all their computers.\n`)
  expect(await shown()).toBe(true)
  // The owner of a hub may have capitals in his name; somebody else's in small letters is another's.
  await t.hub.twin.prisma.user.update({ where: { id: t.config.ownerUserId }, data: { username: 'Sam' } })
  for (const [i, name] of ['Sam', 'sam', 'SAM'].entries()) expect([name, await set(name, { help_in_bar: i % 2 === 1 }), await shown()]).toEqual([name, 200, i % 2 === 1])
  expect((await fetch(`http://127.0.0.1:${t.hub.port}/admin/people/Sam/access`, { headers: { authorization: `Bearer ${readSecret(t.paths.adminToken)}` } })).status).toBe(200)
  const { id } = await t.hub.twin.prisma.user.create({ data: { id: '900000000000000001', username: 'sam', discriminator: '0' } })
  expect([await set('sam', { help_in_bar: false }), await t.hub.settings.helpInBar(id), await t.hub.settings.helpInBar(t.config.ownerUserId)]).toEqual([200, false, false])
  expect([await set('Sam', { help_in_bar: true }), await t.hub.settings.helpInBar(id), await t.hub.settings.helpInBar(t.config.ownerUserId)]).toEqual([200, false, true])
  expect(await set('SAM', { help_in_bar: false })).toBe(404)
}, 60_000)
