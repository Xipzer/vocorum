import fs from 'node:fs'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { ChannelType, Client, GatewayIntentBits, type ButtonInteraction, type TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Hub } from '../src/hub.ts'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

const machine = 'recovery-runner'
const items = ['one', 'two', 'three'].map((id, i) => ({ id, text: id, queuedAt: 1710000000000 + i }))
let t: Awaited<ReturnType<typeof startTestHub>>, token: string, bot: Client<true>, parent: string
let left: TestDevice, right: TestDevice
const clicks: string[] = []
const buttons = new Map<string, ButtonInteraction>()
const silent = new Set<string>()
type DeliveryFrame = { id: string; content: string; delivery?: string; nonce: string; obligation: { id: string; revision: number }; attachments: { id: string }[] }
const arrivals: DeliveryFrame[] = []
const read = (id: string, reader: TestDevice) => reader.json(`/client/threads/${id}/queue`)
const act = (id: string, reader: TestDevice, json: object, revision?: string) => reader.fetch(`/client/threads/${id}/queue/actions`, {
  method: 'POST', json, headers: revision ? { 'x-queue-revision': revision } : {},
})
const put = (route: string, body: object) => fetch(t.hub.localUrl + route, {
  method: route === '/hub/hello' ? 'POST' : 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const report = (thread: string, seq: number, list: object[] = items) => put(`/hub/queues/${thread}`, { seq, items: list })
const receipts = async () => (await t.hub.store.db.execute('SELECT custom_id, result FROM agent_queue_edits ORDER BY custom_id')).rows
  .map(row => [row['custom_id'], row['result']])

async function connect(features = ['delivery']) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api` } })
  const ready = once(client, 'clientReady')
  await client.login(token)
  await ready
  bot = client as Client<true>
  bot.on('raw', frame => {
    if (frame.t === 'MESSAGE_CREATE' && frame.d.obligation) arrivals.push(frame.d as DeliveryFrame)
  })
  bot.on('interactionCreate', i => {
    if (!i.isButton()) return
    clicks.push(i.customId)
    buttons.set(i.channelId, i)
    if (!silent.has(i.channelId)) void i.deferUpdate()
  })
  const response = await put('/hub/hello', { features })
  expect(response.status).toBe(200)
  return await response.json() as { queueEpoch?: string; features: string[] }
}

async function thread(name: string, seed = true) {
  const project = await bot.channels.fetch(parent) as TextChannel
  const th = await project.threads.create({ name })
  await th.send('Synthetic queue')
  await waitFor(() => t.hub.sessions.summaryOf(th.id)?.machine === machine)
  if (seed) expect((await report(th.id, 1)).status).toBe(200)
  return th.id
}

async function restart(features?: string[]) {
  await bot.destroy()
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: path.join(t.paths.root, 'web'), extensions: [] })
  await t.hub.start()
  // Keep the same two synthetic readers and their sessions across a fresh hub instance.
  left = Object.assign(new TestDevice(t.hub), { cookie: left.cookie })
  right = Object.assign(new TestDevice(t.hub), { cookie: right.cookie })
  return connect(features)
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  t = await startTestHub({ extensions: [] })
  left = await pairedDevice(t.hub, 'first reader')
  right = await pairedDevice(t.hub, 'second reader')
  const runner = await t.hub.store.addBot(machine)
  token = `${runner.clientId}:${runner.secret}`
  await t.hub.reload()
  await connect()
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })
  parent = (await guild.channels.create({ name: 'example', type: ChannelType.GuildText, parent: category.id })).id
})

afterAll(async () => {
  await bot?.destroy()
  await t?.cleanup()
  vi.unstubAllEnvs()
})


// Cut one reader's edit after the bot acknowledged it; the other reader then
// completes an unrelated edit in the same thread; the hub restarts at that
// boundary. Each edit must converge once: no second click, no resurrected
// item, and the cut edit's receipt is not cleared by the unrelated one.
const measured: Record<string, unknown> = {}
afterAll(() => { if (process.env['MEASURE']) fs.writeFileSync(process.env['MEASURE'], JSON.stringify(measured, null, 2) + '\n', { flag: 'wx', mode: 0o600 }) })
for (const cutEdit of [
  { action: 'remove', item: 'three', applied: [items[1]!] },
  { action: 'first', item: 'three', applied: [items[2]!, items[1]!] },
  { action: 'merge', item: 'all', applied: [{ id: 'combined', queuedAt: 1710000000010, parts: items.slice(1) }] },
] as const) test(`${cutEdit.action} cut at acknowledgement, unrelated removal by the other reader, restart`, async () => {
  const id = await thread(`unrelated ${cutEdit.action}`)
  const key = `queue:${cutEdit.action}:${cutEdit.item}`, other = 'queue:remove:one'
  const count = clicks.length
  const start = t.hub.twin.simulateButtonClick.bind(t.hub.twin)
  const cut = vi.spyOn(t.hub.twin, 'simulateButtonClick').mockImplementationOnce(async request => {
    const issued = await start(request)
    await waitFor(async () => (await t.hub.twin.prisma.interactionResponse.findUnique({ where: { interactionId: issued.id } }))?.acknowledged)
    throw new Error('synthetic cut after acknowledgement')
  })
  try {
    expect((await act(id, left, { action: cutEdit.action, item: cutEdit.item })).status).toBe(500)
  } finally { cut.mockRestore() }
  expect((await act(id, right, { action: 'remove', item: 'one' })).status).toBe(200)
  const beforeRestart = await receipts()
  await restart()
  await waitFor(() => t.hub.sessions.summaryOf(id)?.machine === machine)
  // Re-entry: the bot announces the list as it still was.
  expect((await put('/hub/queues', { threads: [{ thread: id, seq: 2, items }] })).status).toBe(200)
  const reentry = await receipts()
  // A reader still showing the list from before the unrelated edit.
  const shown = (await read(id, right)).revision
  // The bot then reports only the unrelated removal applied.
  expect((await report(id, 3, items.slice(1))).status).toBe(200)
  const afterUnrelated = await receipts()
  const staleControl = await act(id, right, { action: cutEdit.action, item: cutEdit.item }, shown)
  const staleClicks = clicks.slice(count).filter(c => c === key).length
  const { revision } = await read(id, left)
  const again = await act(id, left, { action: cutEdit.action, item: cutEdit.item }, revision)
  const againBody = again.status === 200 ? await again.json() : { status: again.status }
  const secondClick = clicks.slice(count).filter(c => c === key).length
  // And finally the cut edit applied.
  expect((await report(id, 4, [...cutEdit.applied])).status).toBe(200)
  const stale = (await report(id, 3, items)).status
  const lists = await Promise.all([left, right].map(async reader => (await read(id, reader)).items))
  measured[cutEdit.action] = { beforeRestart, reentry, afterUnrelated, staleControl: staleControl.status, again: againBody, clicks: clicks.slice(count), final: await receipts(), stale, lists }
  expect(clicks.slice(count).filter(c => c === other)).toHaveLength(1)
  expect(stale).toBe(409)
  for (const list of lists) expect(list).toEqual(cutEdit.applied)
  expect(await receipts()).toEqual([])
  // A control still showing the earlier list never sends the edit again.
  expect(staleControl.status).toBe(409)
  expect(staleClicks).toBe(1)
  if (cutEdit.action === 'merge') {
    // Merge is defined over the whole ordered list: any change retires its
    // receipt, and a press on the new list is a new attempt.
    expect(afterUnrelated.map(r => r[0])).not.toContain(key)
    expect(secondClick).toBe(2)
  } else {
    // Removal and front move follow their item: the unrelated report keeps
    // the receipt and a later press converges on it.
    expect(afterUnrelated.map(r => r[0])).toContain(key)
    expect(againBody).toEqual({ custom_id: key, result: 'done' })
    expect(secondClick).toBe(1)
  }
})
