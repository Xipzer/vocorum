// Which computer each machine's bot runs on, as its hello says (agent-queues.ts machineNodes), so
// the owner's setup page can tell the computers on his tailnet that run no machine.

import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let token: string, quiet: string
const clients: Client[] = []

const connect = async (credential: string) => {
  const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } })
  clients.push(client)
  const ready = once(client, 'clientReady')
  await client.login(credential)
  await ready
  return client
}
const hello = (body: unknown, credential = token) =>
  fetch(`${t.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const one = await t.hub.store.addBot('office'), two = await t.hub.store.addBot('attic')
  token = `${one.clientId}:${one.secret}`
  quiet = `${two.clientId}:${two.secret}`
  await t.hub.reload()
})

afterAll(async () => {
  for (const c of clients) await c.destroy()
  await t.cleanup()
})

test('a hello names its computer; the hub lists it with when it was last seen', async () => {
  expect(await t.hub.machineNodes()).toEqual([])
  const office = await connect(token)
  const attic = await connect(quiet)

  expect((await hello({ features: ['delivery'], node: { hostname: 'office-pc', tailnet: { host_name: 'office-pc', dns_name: 'office-pc.example.ts.net.' } } })).status).toBe(200)
  // A machine whose computer has no Tailscale, and one that sends something else: its hello stands.
  expect((await hello({ features: ['delivery'], node: { hostname: 'attic', tailnet: null } }, quiet)).status).toBe(200)
  const before = Date.now()
  const listed = await t.hub.machineNodes()
  expect(listed.map(({ last_seen, ...n }) => n).sort((a, b) => a.machine.localeCompare(b.machine))).toEqual([
    { machine: 'attic', hostname: 'attic', tailnet_host: null, tailnet_dns: null },
    { machine: 'office', hostname: 'office-pc', tailnet_host: 'office-pc', tailnet_dns: 'office-pc.example.ts.net.' },
  ])
  for (const n of listed) expect(Math.abs(Date.parse(n.last_seen) - before)).toBeLessThan(5_000)

  // A later hello without a node keeps the computer; a bad node is left out, the hello still answers.
  expect((await hello({ features: ['delivery'] })).status).toBe(200)
  expect((await hello({ features: ['delivery'], node: { hostname: 'no spaces/allowed', tailnet: 5 } }, quiet)).status).toBe(200)
  expect((await t.hub.machineNodes()).find((n) => n.machine === 'office')).toMatchObject({ hostname: 'office-pc' })
  expect((await t.hub.machineNodes()).find((n) => n.machine === 'attic')).toMatchObject({ hostname: 'attic' })

  // Gone from the gateway: last seen stays at its last hello.
  await attic.destroy()
  await new Promise((resolve) => setTimeout(resolve, 1_200))
  const gone = (await t.hub.machineNodes()).find((n) => n.machine === 'attic')!
  expect(Date.now() - Date.parse(gone.last_seen)).toBeGreaterThanOrEqual(1_000)
  expect(Date.now() - Date.parse((await t.hub.machineNodes()).find((n) => n.machine === 'office')!.last_seen)).toBeLessThan(1_000)
  void office
})
