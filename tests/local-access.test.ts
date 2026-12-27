// The press that has every browser pair, also the one on the hub's own computer (src/local-access.ts): the owner's alone,
// with a fresh confirm; over localhost only with another device that gets him back in; only where the hub starts again by
// itself; never the other way round. The command does the same by the same code (open-access.test.ts).
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { initHub, loadConfig } from '../src/config.ts'
import type { Job } from '../src/discord/local.ts'
import { writePid } from '../src/folder-owner.ts'
import { Hub } from '../src/hub.ts'
import { serviceName, startsAgain } from '../src/setup.ts'
import { memberDevice, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const machine = vi.hoisted(() => ({ jobs: [] as Job[], started: [] as string[][] }))
vi.mock('../src/discord/local.ts', async (original) => ({
  ...(await original<typeof import('../src/discord/local.ts')>()),
  jobs: async () => machine.jobs,
  detach: async (_paths: unknown, name: string, args: string[]) => {
    machine.started.push([name, ...args])
    machine.jobs = [{ name, pid: 1, unit: null, log: '', started: new Date().toISOString(), running: true, last: '' } as unknown as Job]
    return ''
  },
}))

const ROUTE = '/client/setup/local-access'
let t: Awaited<ReturnType<typeof startTestHub>>

beforeEach(async () => {
  machine.jobs = []
  machine.started = []
  t = await startTestHub()
  await t.hub.stop()
  t.config = initHub(t.paths, { localAccess: 'open', privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] } })
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web') })
  await t.hub.start()
  // As setup starts it where there is no service manager.
  writePid(path.join(t.paths.root, 'hub.pid'), process.pid)
}, 60_000)
afterEach(async () => {
  vi.unstubAllEnvs()
  await t?.cleanup()
})

const open = () => loadConfig(t.paths)!.localAccess === 'open'
/** The browser on the hub's computer, straight at its port. */
function local(cookie: string, route = ROUTE, json?: unknown) {
  const origin = `http://localhost:${t.hub.port}`, body = json === undefined ? undefined : JSON.stringify(json)
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: t.hub.port, path: route, method: body ? 'POST' : 'GET', headers: { host: `localhost:${t.hub.port}`, origin, cookie, ...(body && { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }) } }, (res) => {
      let text = ''
      res.setEncoding('utf8').on('data', (chunk: string) => (text += chunk)).on('end', () => resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null }))
    })
    req.on('error', reject).end(body)
  })
}
const hereCookie = async () => (await t.hub.auth.localSession(t.config.ownerUserId)).cookie.split(';')[0]!
const post = (d: TestDevice, route: string, json: unknown) => d.fetch(route, { method: 'POST', json })
async function confirm(d: TestDevice, route = `${ROUTE}/confirm`, action = 'close') {
  const { challengeId, options } = await d.json(route, { method: 'POST', json: { action } })
  return { challengeId, response: d.authenticator.authenticate(options, d.origin) }
}
const idOf = async (name: string) => (await t.hub.store.listDevices()).find((d) => d.name === name)!.id

test('the owner alone, and from another device only with a confirm of its own for this', async () => {
  const phone = await pairedDevice(t.hub, 'phone'), { device: sam } = await memberDevice(t.hub, 'sam')
  expect((await sam.fetch(ROUTE)).status).toBe(403)
  for (const what of ['confirm', 'close']) expect((await post(sam, `${ROUTE}/${what}`, { action: 'close' })).status, what).toBe(403)

  expect(await phone.json(ROUTE)).toMatchObject({ state: 'open', here: false, confirm: true, restarts: true, needs: null, device: null })
  expect((await post(phone, `${ROUTE}/close`, {})).status).toBe(400)
  // One given for something else is worth nothing here.
  expect((await post(phone, `${ROUTE}/close`, await confirm(phone, '/client/computers/confirm', 'add'))).status).toBe(400)
  expect([open(), machine.started]).toEqual([true, []])

  const given = await confirm(phone)
  expect(await phone.json(`${ROUTE}/close`, { method: 'POST', json: given })).toMatchObject({ state: 'closing' })
  expect(open()).toBe(false)
  expect(machine.started).toEqual([['restart', 'restart']])
  expect(await phone.json(ROUTE)).toMatchObject({ state: 'closing' })
  // Once more, meanwhile: the same confirm is spent, and a new one starts no second restart.
  expect((await post(phone, `${ROUTE}/close`, given)).status).toBe(400)
  await phone.json(`${ROUTE}/close`, { method: 'POST', json: await confirm(phone) })
  expect(machine.started).toHaveLength(1)
}, 60_000)

test('over localhost nothing is proven: it needs a device that has finished pairing and was not removed, and he is told which', async () => {
  const cookie = await hereCookie()
  const refused = async (device: string) => {
    expect((await local(cookie)).body).toMatchObject({ state: 'open', here: true, confirm: false, needs: 'device', device: null })
    expect(await local(cookie, `${ROUTE}/close`, { device })).toMatchObject({ status: 409, body: { reason: 'device' } })
    expect([open(), machine.started]).toEqual([true, []])
  }
  // This browser's own row, and a code nobody used.
  await t.hub.store.createPairing('tablet')
  await refused(await idOf('This computer'))
  // One that began and made no passkey, and one that was removed.
  await refused((await t.hub.store.createDevice('half', t.config.ownerUserId)).id)
  await pairedDevice(t.hub, 'old')
  const old = await idOf('old')
  await t.hub.store.revokeDevice(old)
  await refused(old)
  // Another person's gets that person in.
  await memberDevice(t.hub, 'sam')
  await refused((await t.hub.store.listDevices()).find((d) => d.userId && d.userId !== t.config.ownerUserId)!.id)

  await pairedDevice(t.hub, 'phone')
  const phone = await idOf('phone')
  expect((await local(cookie)).body).toMatchObject({ needs: null, device: { id: phone, name: 'phone' } })
  // Not the one the question named: it is asked again, with what is true now.
  expect((await local(cookie, `${ROUTE}/close`, {})).status).toBe(409)
  expect((await local(cookie, `${ROUTE}/close`, { device: old })).status).toBe(409)
  expect(open()).toBe(true)
  expect(await local(cookie, `${ROUTE}/close`, { device: phone })).toMatchObject({ status: 200, body: { state: 'closing' } })
  expect([open(), machine.started.length]).toEqual([false, 1])
}, 60_000)

test('a browser that paired and comes over localhost has shown no other way in either', async () => {
  const laptop = await pairedDevice(t.hub, 'laptop')
  expect((await local(laptop.cookie!)).body).toMatchObject({ here: true, confirm: true, needs: 'device', device: null })
  expect(await local(laptop.cookie!, `${ROUTE}/close`, { ...(await confirm(laptop)), device: await idOf('laptop') })).toMatchObject({ status: 409, body: { reason: 'device' } })
  await pairedDevice(t.hub, 'phone')
  // And with one, its passkey is still asked for.
  expect((await local(laptop.cookie!, `${ROUTE}/close`, { device: await idOf('phone') })).status).toBe(400)
  expect([open(), machine.started]).toEqual([true, []])
}, 60_000)

test('no other device can reach the hub: that comes first', async () => {
  t.config.privateListener = null
  initHub(t.paths, { privateListener: null })
  const cookie = await hereCookie()
  await pairedDevice(t.hub, 'phone')
  expect((await local(cookie)).body).toMatchObject({ needs: 'address' })
  expect(await local(cookie, `${ROUTE}/close`, { device: await idOf('phone') })).toMatchObject({ status: 409, body: { reason: 'address' } })
  expect([open(), machine.started]).toEqual([true, []])
}, 60_000)

test('a hub that does not start again by itself is left as it is, for the commands', async () => {
  fs.rmSync(path.join(t.paths.root, 'hub.pid'))
  const cookie = await hereCookie(), phone = await pairedDevice(t.hub, 'phone')
  expect(await phone.json(ROUTE)).toMatchObject({ state: 'open', restarts: false })
  expect(await local(cookie, `${ROUTE}/close`, { device: await idOf('phone') })).toMatchObject({ status: 409, body: { reason: 'by-hand' } })
  expect((await post(phone, `${ROUTE}/close`, await confirm(phone))).status).toBe(409)
  expect([open(), machine.started]).toEqual([true, []])
}, 60_000)

test.skipIf(process.platform !== 'linux')('a service that is there and runs another hub, or none, does not start this one again', async () => {
  fs.rmSync(path.join(t.paths.root, 'hub.pid'))
  const home = path.join(t.paths.root, 'home'), bin = path.join(home, 'bin'), unit = path.join(home, `.config/systemd/user/${serviceName(t.paths)}.service`)
  fs.mkdirSync(bin, { recursive: true })
  const runs = (pid: number) => fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\necho MainPID=${pid}\n`, { mode: 0o755 })
  vi.stubEnv('HOME', home)
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env['PATH']}`)
  runs(process.pid)
  expect(await startsAgain(t.paths)).toBe(false)
  fs.mkdirSync(path.dirname(unit), { recursive: true })
  fs.writeFileSync(unit, '')
  expect(await startsAgain(t.paths)).toBe(true)
  runs(0)
  expect(await startsAgain(t.paths)).toBe(false)
  runs(process.pid)
  vi.stubEnv('VOCORUM_REHEARSAL', '1')
  expect(await startsAgain(t.paths)).toBe(false)
  vi.stubEnv('VOCORUM_REHEARSAL', '')
  // Its background process is another one: this hub was started by hand beside it.
  writePid(path.join(t.paths.root, 'hub.pid'), process.ppid)
  expect(await startsAgain(t.paths)).toBe(false)
}, 60_000)

test('nothing in the app opens it again', async () => {
  const phone = await pairedDevice(t.hub, 'phone')
  await phone.json(`${ROUTE}/close`, { method: 'POST', json: await confirm(phone) })
  t.config.localAccess = null
  for (const [method, route] of [['PUT', ROUTE], ['DELETE', ROUTE], ['POST', ROUTE], ['POST', `${ROUTE}/open`], ['DELETE', `${ROUTE}/close`]] as const)
    expect((await phone.fetch(route, { method, json: { localAccess: 'open', state: 'open' } })).status, `${method} ${route}`).toBe(404)
  expect(await phone.json(`${ROUTE}/close`, { method: 'POST', json: { localAccess: 'open' } })).toMatchObject({ state: 'closed' })
  expect(open()).toBe(false)
}, 60_000)

/** Whatever is answered at the hub's own port, as it came. */
function ask(route: string, headers: Record<string, string> = {}, method = 'GET') {
  return new Promise<{ status: number; type: string; headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
    http.request({ host: '127.0.0.1', port: t.hub.port, path: route, method, headers: { host: `localhost:${t.hub.port}`, ...headers } }, (res) => {
      let text = ''
      res.setEncoding('utf8').on('data', (chunk: string) => (text += chunk)).on('end', () => resolve({ status: res.statusCode ?? 0, type: res.headers['content-type'] ?? '', headers: res.headers, text }))
    }).on('error', reject).end()
  })
}
const PAGE = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' }
const REFUSED = { error: 'Forbidden: this hub only opens on a paired device, at its app address' }

test('an old bookmark on that computer leads to the new address, with no script and nothing about devices or people', async () => {
  await pairedDevice(t.hub, 'phone')
  await memberDevice(t.hub, 'sam')
  expect((await ask('/', PAGE)).status).toBe(200)
  t.config.localAccess = null

  const app = t.hub.privateListener!.appOrigins[0]!, cookie = await hereCookie()
  for (const headers of [PAGE, { ...PAGE, 'sec-fetch-mode': 'navigate' }, { ...PAGE, cookie }]) {
    const page = await ask('/', headers)
    expect([page.status, page.type, page.headers['cache-control']]).toEqual([403, 'text/html; charset=utf-8', 'no-store'])
    expect(page.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    expect(page.headers['set-cookie']).toBeUndefined()
    expect(page.text).toContain('Vocorum has a new address here')
    expect(page.text).toContain(`href="${app}"`)
    expect(page.text).toContain('Settings, Devices, Add a device')
    expect([...page.text.matchAll(/(?:href|src)="([^"]*)"/g)].map((m) => m[1])).toEqual([app, expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/$/)])
    expect(page.text).not.toMatch(/<script|<img|<link|<form|phone|sam|owner|This computer/)
    for (const line of page.text.slice(page.text.indexOf('<main>')).split(/<\/(?:p|h1|a)>/)) expect(line.replace(/<[^>]*>/g, ' ').trim().split(/\s+/).length, line).toBeLessThanOrEqual(16)
  }
  // Whatever page is asked for, it is this one: nothing of the app is there.
  const first = (await ask('/', PAGE)).text
  for (const route of ['/index.html', '/theme.js', '/sw.js', '/assets/x.js', '/%2e%2e/config.json', '/?x=<script>']) expect((await ask(route, PAGE)).text, route).toBe(first)
}, 60_000)

test('nothing but that page is there, and nobody gets it who comes another way', async () => {
  const phone = await pairedDevice(t.hub, 'phone'), cookie = await hereCookie()
  t.config.localAccess = null
  const refused = async (what: string, ...args: Parameters<typeof ask>) => {
    const answer = await ask(...args)
    expect([answer.status, args[2] === 'HEAD' ? REFUSED : JSON.parse(answer.text)], what).toEqual([403, REFUSED])
  }
  await refused('no page asked for', '/')
  await refused('a script', '/theme.js', { accept: '*/*' })
  await refused('fetched by a page', '/', { ...PAGE, 'sec-fetch-mode': 'cors' })
  await refused('a post', '/', PAGE, 'POST')
  await refused('a head', '/', PAGE, 'HEAD')
  for (const route of ['/client/state', '/client/auth/status', ROUTE, '/w/x', '/kit/v1/kit.js']) for (const headers of [PAGE, { ...PAGE, cookie }]) await refused(route, route, headers)
  // Another name, and all that a proxy or a tunnel adds.
  for (const host of [`127.0.0.1:${t.hub.port}`, 'localhost', 'hub.example.com', `localhost:${t.hub.port + 1}`]) {
    const page = await ask('/', { ...PAGE, host })
    expect([page.status, page.text], host).toEqual(await ask('/', { host }).then((r) => [r.status, r.text]))
    expect(page.text, host).not.toContain('new address')
  }
  for (const name of ['x-forwarded-for', 'x-forwarded-host', 'forwarded', 'via', 'cf-connecting-ip', 'x-real-ip', 'tailscale-funnel-request']) await refused(name, '/', { ...PAGE, [name]: '203.0.113.7' })
  // The private network gets the app there, as it did.
  expect(await (await phone.fetch('/', { headers: PAGE })).text()).not.toContain('new address')
}, 60_000)

test('a hub with no address of its own for devices goes on refusing: there is nowhere to lead to', async () => {
  t.config.localAccess = null
  t.config.privateListener = null
  expect(JSON.parse((await ask('/', PAGE)).text)).toEqual(REFUSED)
}, 60_000)

test('a restart that never came: it says open again, and the next press starts another', async () => {
  const phone = await pairedDevice(t.hub, 'phone')
  await phone.json(`${ROUTE}/close`, { method: 'POST', json: await confirm(phone) })
  machine.jobs = machine.jobs.map((job) => ({ ...job, running: false }))
  expect(await phone.json(ROUTE)).toMatchObject({ state: 'open', restarts: true })
  // What is written stays as he asked: the app never opens it again.
  expect(open()).toBe(false)
  expect(await phone.json(`${ROUTE}/close`, { method: 'POST', json: await confirm(phone) })).toMatchObject({ state: 'closing' })
  expect(machine.started).toHaveLength(2)
}, 60_000)

test('at localhost it is refused while no device could come in: Tailscale is off, before the start or since', async () => {
  const phone = await pairedDevice(t.hub, 'phone')
  const refused = async () => {
    const cookie = await hereCookie()
    expect((await local(cookie)).body).toMatchObject({ state: 'open', needs: 'network' })
    expect(await local(cookie, `${ROUTE}/close`, { device: await idOf('phone') })).toMatchObject({ status: 409, body: { reason: 'network' } })
    expect([open(), machine.started]).toEqual([true, []])
  }
  // It went since: the listener still stands, and the next start would not have the address.
  const { config } = t.hub.privateListener!, address = config.address
  config.address = '192.0.2.1'
  await refused()
  // A device that asks through another door has shown that there is one.
  expect(await phone.json(ROUTE)).toMatchObject({ here: false, needs: null })
  config.address = address
  expect((await local(await hereCookie())).body).toMatchObject({ needs: null })

  // It was never there: the hub waits for the address.
  await t.hub.stop()
  t.config = initHub(t.paths, { privateListener: { ...t.config.privateListener!, address: '192.0.2.1' } })
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web') })
  await t.hub.start()
  await refused()
}, 60_000)
