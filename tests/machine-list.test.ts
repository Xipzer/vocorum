// Which hub bots are machines (sessions.machines, the list behind Machines: Stats, Logs, Services,
// Copies, Usage). A machine is a computer whose Kimaki is on the hub: one with a Kimaki category, or
// a bot that is no assistant of its own. A bot with its own name (an assistant) is a
// machine only once its Kimaki has said hello. The hub's own Talk and admin bots never are.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { Client, GatewayIntentBits } from 'discord.js'
import { snowflake } from '../src/config.ts'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
const clients: Client[] = []

async function mint(machine: string, ownName?: string) {
  const bot = await t.hub.store.addBot(machine)
  if (ownName) await t.hub.store.setBotUser(machine, ownName, snowflake)
  return `${bot.clientId}:${bot.secret}`
}

async function connect(token: string) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  clients.push(client)
  const ready = new Promise<void>((resolve) => client.once('clientReady', () => resolve()))
  await client.login(token)
  await ready
}

const names = async () => (await t.hub.sessions.machines()).map((m) => m.name).sort()

beforeAll(async () => {
  t = await startTestHub()
}, 60_000)

afterAll(async () => {
  for (const c of clients) await c.destroy()
  await t?.cleanup()
})

test('an assistant bot is no machine; a set-up machine is one before its Kimaki connects', async () => {
  await mint('desk-pc')
  await mint('talk', 'Talk')
  const assistant = await mint('aide', 'Aide')
  await t.hub.reload()
  await connect(assistant)
  expect(await names()).toEqual(['desk-pc'])
})

test("a bot with its own name is a machine once its Kimaki says hello", async () => {
  const token = await mint('studio', 'Studio')
  await t.hub.reload()
  expect(await names()).toEqual(['desk-pc'])
  await connect(token)
  const hello = await fetch(`${t.hub.localUrl}/hub/hello`, {
    method: 'POST',
    headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ features: ['delivery-v1'] }),
  })
  expect(hello.status).toBe(200)
  expect(await names()).toEqual(['desk-pc', 'studio'])
})
