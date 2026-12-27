// Who tells the services of the hub's own computer, and which machines are that computer (services.ts host): the hub where it
// reads them itself, on a Mac the agent there, which is asked as every other machine's is.
import os from 'node:os'
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Services } from '../src/services.ts'
import { LOGIN, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
const clients: Client[] = [], tokens: Record<string, string> = {}
const get = async (url: string) => {
  const r = await fetch(`${t.hub.localUrl}${url}`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  return { status: r.status, body: await r.json() }
}
const bot = (machine: string, route: string, method: string, body: unknown) =>
  fetch(`${t.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${tokens[machine]}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
/** Its agent connects, answers for its services as Kimaki does on a Mac, and says which computer it is on. */
async function comes(machine: string, hostname: string, services: object[]) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } })
  clients.push(client)
  const ready = once(client, 'clientReady')
  client.on('raw', (p: { t: string; d: { request: string } }) => { if (p.t === 'MACHINE_SERVICES') void bot(machine, `/hub/machines/services/${p.d.request}`, 'PUT', { services }) })
  await client.login(tokens[machine])
  await ready
  expect((await bot(machine, '/hub/hello', 'POST', { features: ['machine-services'], node: { hostname, tailnet: null } })).status).toBe(200)
}
async function on<T>(platform: NodeJS.Platform, work: () => Promise<T>): Promise<T> {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...real, value: platform })
  try { return await work() } finally { Object.defineProperty(process, 'platform', real) }
}
const host = async () => ((await get('/client/services')).body as { host: ReturnType<Services['host']> }).host

beforeAll(async () => {
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/nowhere/systemctl')
  t = await startTestHub({ extensions: [] })
  for (const machine of ['admin', 'desk', 'attic']) { const b = await t.hub.store.addBot(machine); tokens[machine] = `${b.clientId}:${b.secret}` }
  await t.hub.reload()
  owner = await pairedDevice(t.hub)
}, 60_000)
afterAll(async () => {
  for (const c of clients) await c.destroy()
  await t?.cleanup()
  vi.unstubAllEnvs()
})

test("on a Mac the agent of the hub's own computer tells its services, and Admin is no computer of its own", async () => {
  const service = { unit: 'dev.vocorum', description: '', status: 'running', since: '2026-01-02T10:00:00.000Z', memory: 41e7, restarts: 0, error: null }
  await comes('attic', 'attic-pc', [])
  // The Admin agent alone: it has no name for the computer.
  await comes('admin', os.hostname(), [service])
  expect(await on('darwin', host)).toMatchObject({ machine: null, here: ['admin'], told: 'agent' })
  await comes('desk', os.hostname(), [service])
  expect(await on('darwin', host)).toMatchObject({ machine: 'desk', here: ['desk', 'admin'], told: 'agent' })
  expect(await on('darwin', () => get('/client/machines/desk/services'))).toEqual({ status: 200, body: { services: [service] } })
  expect(await on('linux', host)).toMatchObject({ machine: 'desk', here: ['desk', 'admin'], told: 'hub' })
  expect(await on('win32', host)).toMatchObject({ machine: 'desk', here: ['desk', 'admin'], told: null })
  // In another network a Mac has another name, and another computer may have this one: the hub's folder knows its agent.
  const own = vi.spyOn(t.hub.computerStates, 'own', 'get').mockReturnValue('attic')
  try { expect(await on('darwin', host)).toMatchObject({ machine: 'attic', here: ['attic', 'admin'] }) } finally { own.mockRestore() }
})
