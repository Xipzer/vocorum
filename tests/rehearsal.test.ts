// A hub on a copy of the data (VOCORUM_REHEARSAL) brings the real hub's settings, people and schedules,
// and does nothing outside its own folder with them.

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { loadConfig, saveConfig } from '../src/config.ts'
import { jobs } from '../src/discord/local.ts'
import { foreignData, portTaken, quietEnvironment } from '../src/rehearsal.ts'
import { pairedDevice, startTestHub, waitFor } from './helpers.ts'

const before = { ...process.env }
const ends: Array<() => unknown> = []
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end()
  for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key]
  Object.assign(process.env, before)
})

async function hubWithEverything(rehearsal?: string) {
  const pushed: string[] = []
  const service = http.createServer((req, res) => (pushed.push(req.url ?? ''), req.resume(), res.writeHead(201).end()))
  await new Promise<void>((resolve) => service.listen(0, '127.0.0.1', resolve))
  ends.push(() => service.close())
  const base = `http://127.0.0.1:${(service.address() as net.AddressInfo).port}`
  if (rehearsal) process.env['VOCORUM_REHEARSAL'] = rehearsal
  const t = await startTestHub({ push: { allowEndpoint: (url) => url.origin === base } })
  ends.push(() => t.cleanup())
  const phone = await pairedDevice(t.hub, 'phone')
  const keys = crypto.createECDH('prime256v1')
  await phone.json('/client/push', { method: 'PUT', json: { endpoint: `${base}/phone`, keys: { p256dh: keys.generateKeys('base64url'), auth: crypto.randomBytes(16).toString('base64url') } } })
  const state = await phone.json('/client/state')
  const general = state.channels.find((c: { name: string }) => c.name === 'general').id as string
  const said = async (words: string) => (await t.hub.twin.prisma.message.findMany({ where: { content: words } })).length
  const later = (words: string) => phone.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general, content: words, at: new Date(Date.now() + 1500).toISOString() } })
  return { ...t, phone, general, pushed, said, later }
}

test('its settings start nothing: no updates, no private listener, no public address, no shared service, no alarm', async () => {
  const t = await hubWithEverything()
  const live = { ...loadConfig(t.paths)!, updates: 'auto' as const, publicUrl: 'https://hub.example.test', privateListener: { host: '100.64.0.1', port: 443, names: ['hub.example.test'] } as never, copyAlerts: '1', sharedServices: { voice: { kind: 'speech', url: 'http://127.0.0.1:1', machines: ['desk'] } } as never }
  saveConfig(t.paths, live)
  expect(loadConfig(t.paths)).toEqual(live)
  process.env['VOCORUM_REHEARSAL'] = '1'
  const quiet = loadConfig(t.paths)!
  expect(quiet).toMatchObject({ updates: 'off', publicUrl: null, guildId: live.guildId, ownerUserId: live.ownerUserId })
  expect(Object.keys(quiet)).not.toEqual(expect.arrayContaining(['privateListener']))
  expect([quiet.privateListener, quiet.copyAlerts, quiet.sharedServices]).toEqual([undefined, undefined, undefined])
  quietEnvironment(t.paths.root)
  expect(process.env['VOCORUM_SYSTEMCTL']).toMatch(/false$/)
})

test('it sends nothing that is due, and no alert to a device', async () => {
  const real = await hubWithEverything()
  await real.later('from the real hub')
  await waitFor(async () => (await real.said('from the real hub')) === 1)
  const copy = await hubWithEverything('1')
  await copy.later('from the copy')
  await new Promise((r) => setTimeout(r, 3000))
  expect(await copy.said('from the copy')).toBe(0)
  const alert = () => copy.phone.fetch('/client/push/test', { method: 'POST' })
  await alert()
  expect(copy.pushed).toEqual([])
  // The same device and hub, no longer a rehearsal: the alert would have gone out.
  delete process.env['VOCORUM_REHEARSAL']
  await alert()
  expect(copy.pushed).toEqual(['/phone'])
})

test('schedules can be what is tried', async () => {
  const copy = await hubWithEverything('schedules')
  await copy.later('tried in the copy')
  await waitFor(async () => (await copy.said('tried in the copy')) === 1)
})

test('it starts no job on this computer: an update asked for is refused', async () => {
  const copy = await hubWithEverything('1')
  const begin = (copy.hub.updates as unknown as { begin(): Promise<void> }).begin.bind(copy.hub.updates)
  await expect(begin()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('runs on a copy') })
  expect(await jobs(copy.paths)).toEqual([])
})

test("a version that belongs to one hub's data starts on other data only as a rehearsal", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-owner-'))
  ends.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const [own, copy, link] = ['own', 'copy', 'link'].map((name) => path.join(dir, name)) as [string, string, string]
  fs.mkdirSync(own); fs.mkdirSync(copy); fs.symlinkSync(own, link)
  expect(foreignData(own, own)).toBeNull()
  expect(foreignData(own, link)).toBeNull()
  expect(foreignData(null, copy)).toBeNull()
  expect(foreignData(own, copy)).toContain('VOCORUM_REHEARSAL=1')
  process.env['VOCORUM_REHEARSAL'] = '1'
  expect(foreignData(own, copy)).toBeNull()
  // The real data is nobody's to try something on: its hub would send, install and answer nothing.
  expect(foreignData(own, link)).toContain('is the real hub')
  expect(foreignData(null, copy)).toBeNull()
})

test('settings saved while it is said to be a rehearsal lose nothing the rehearsal left out', async () => {
  const t = await hubWithEverything()
  const live = { ...loadConfig(t.paths)!, updates: 'auto' as const, publicUrl: 'https://hub.example.test', privateListener: { host: '100.64.0.1', port: 443, names: ['hub.example.test'] } as never, copyAlerts: '1' }
  saveConfig(t.paths, live)
  // A command run in a shell where the word was left set, on the hub's own folder.
  process.env['VOCORUM_REHEARSAL'] = '1'
  saveConfig(t.paths, { ...loadConfig(t.paths)!, guildName: 'Renamed' })
  delete process.env['VOCORUM_REHEARSAL']
  expect(loadConfig(t.paths)).toEqual({ ...live, guildName: 'Renamed' })
})

test("a copy with the real hub's own port does not start: while that restarts, its agents would write to the copy", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-port-'))
  ends.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const own = path.join(dir, 'own'), copy = path.join(dir, 'copy')
  fs.mkdirSync(own); fs.mkdirSync(copy)
  fs.writeFileSync(path.join(own, 'config.json'), JSON.stringify({ port: 47123 }))
  expect(portTaken(own, copy, 47123)).toBeNull()
  process.env['VOCORUM_REHEARSAL'] = '1'
  expect(portTaken(own, copy, 47123)).toContain('47123')
  for (const port of [0, 47124]) expect(portTaken(own, copy, port)).toBeNull()
  expect(portTaken(path.join(dir, 'none'), copy, 47123)).toBeNull()
})
