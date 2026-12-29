// Who sits at the hub's own computer and has no device yet that could confirm (src/step-up.ts sitsThere): he can choose the folder
// of his backup and see its key, as he can add a computer. Nobody else can, and he no more once a device of his can confirm.

import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import type { BackupView } from '../src/night-copy-types.ts'
import { RESTIC } from './global-setup.ts'
import { LOGIN, memberDevice, pairedDevice, startTestHub } from './helpers.ts'

const ready = fs.existsSync(RESTIC) && process.platform === 'linux'
const KEY = '/client/secrets/backup-key', LINE = '/client/computers/line'
const drive = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-drive-'))
let t: Awaited<ReturnType<typeof startTestHub>>, cookie = ''

/** From this computer over loopback, with any head: a browser sets what fetch would not let a test set. */
const ask = (method: string, at: string, body?: object, head: Record<string, string | undefined> = {}) => new Promise<{ status: number; said: Record<string, unknown> }>((resolve, reject) => {
  const host = `localhost:${t.hub.port}`, headers = Object.fromEntries(Object.entries({ host, origin: `http://${host}`, cookie, 'content-type': 'application/json', ...head }).filter((h): h is [string, string] => h[1] !== undefined))
  const req = http.request({ host: '127.0.0.1', port: t.hub.port, method, path: at, headers }, (res) => {
    let text = ''
    res.on('data', (part) => { text += part }).on('end', () => resolve({ status: res.statusCode!, said: text.startsWith('{') ? JSON.parse(text) as Record<string, unknown> : { error: text } }))
  })
  req.on('error', reject)
  req.end(body && JSON.stringify(body))
})
const view = async () => (await ask('GET', '/client/backup')).said as unknown as BackupView

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  fs.rmSync(path.join(t.paths.root, 'backup.json'), { force: true })
  t.config = initHub(t.paths, { localAccess: 'open' })
  fs.mkdirSync(path.join(t.paths.root, 'restic'), { recursive: true })
  fs.copyFileSync(RESTIC, path.join(t.paths.root, 'restic', path.basename(RESTIC)))
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web') })
  Object.assign(t.hub.nightCopies, { run: async () => {} })
  await t.hub.start()
  cookie = (await t.hub.auth.localSession(t.config.ownerUserId)).cookie.split(';')[0]!
}, 120_000)
afterAll(async () => {
  await t?.cleanup()
  fs.rmSync(drive, { recursive: true, force: true })
})

test.skipIf(!ready)('he chooses a folder and sees its key there; a page that is not the hub’s own gets neither', async () => {
  expect((await view()).sits_there).toBe(true)
  // A web app of the Workspace is at another port, or without an address where it is drawn at the hub's; another site has its own.
  const own = `localhost:${t.hub.port}`
  const others: Array<[string, Record<string, string | undefined>]> = [
    ['a web app of the Workspace', { origin: 'http://localhost:47500' }], ['one drawn at the hub’s address', { origin: 'null' }], ['another site', { origin: 'https://example.com' }],
    ['no page', { origin: undefined }], ['a name that leads here', { host: 'rebound.example.com', origin: 'http://rebound.example.com' }],
    ['by its number', { host: `127.0.0.1:${t.hub.port}`, origin: `http://${own}` }],
    ['through a proxy here', { 'x-forwarded-for': '192.0.2.9' }], ['through Tailscale', { 'tailscale-user-login': LOGIN, 'x-forwarded-for': '100.64.0.9' }],
  ]
  for (const [who, head] of others) for (const [method, at, body] of [['PUT', KEY, { folder: drive }], ['POST', `${KEY}/reveal`, {}], ['POST', LINE, {}]] as const) {
    const { status, said } = await ask(method, at, body, head)
    expect([who, at, status >= 400 && status < 500, 'value' in said]).toEqual([who, at, true, false])
  }
  expect((await view()).folder).toBeUndefined()

  const chosen = await ask('PUT', KEY, { folder: drive })
  expect(chosen).toMatchObject({ status: 200, said: { choice: 'folder', folder: drive, sits_there: true, value: expect.stringMatching(/^([0-9A-Z]{5}-){5}[0-9A-Z]{5}$/) } })
  expect((await ask('POST', `${KEY}/reveal`, {})).said['value']).toBe(chosen.said['value'])
  // The same check as for a computer: no confirm is asked there either.
  expect((await ask('POST', LINE, {})).said['error'] ?? '').not.toMatch(/passkey|confirm/i)
}, 60_000)

test.skipIf(!ready)('a friend gets nothing of it, and it ends the moment a device of his can confirm', async () => {
  const { device: friend } = await memberDevice(t.hub, 'robin')
  expect((await friend.fetch(`${KEY}/reveal`, { method: 'POST', json: {} })).status).toBe(403)
  expect((await friend.fetch(KEY, { method: 'PUT', json: { folder: drive } })).status).toBe(403)
  expect((await view()).sits_there, 'a friend’s device is none of his').toBe(true)

  const phone = await pairedDevice(t.hub)
  expect((await view()).sits_there).toBeUndefined()
  for (const [method, at, body] of [['PUT', KEY, { folder: drive }], ['POST', `${KEY}/reveal`, {}]] as const) {
    expect(await ask(method, at, body)).toMatchObject({ status: 403, said: { error: 'Confirm this on a device of yours that can' } })
  }
  // The phone itself confirms, as ever.
  expect((await phone.fetch(`${KEY}/reveal`, { method: 'POST', json: {} })).status).toBe(400)
  const devices = await t.hub.store.listDevices()
  await t.hub.store.revokeDevice(devices.find((d) => d.name === 'phone')!.id)
  await vi.waitFor(async () => expect((await view()).sits_there).toBe(true))
}, 60_000)
