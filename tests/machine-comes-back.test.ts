// Right after a restart the hub shows a machine as there while its bot is still on its way back (src/carried.ts), 2 to 8
// seconds. What is asked of it in that time waits for the bot. It was refused at once, though nothing was wrong: an open
// queue said "The machine did not say what runs", a log "No answer", and Asked left Agents until the app was opened anew.
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { loadConfig } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Side = { token: string; socket?: WebSocket; asked: Array<{ what: string; at: number } & Record<string, any>> }
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, yard: Side, shed: Side, thread = ''
const FEATURES = ['asks', 'thread-background', 'machine-log']
const put = (side: Side, pathname: string, method: string, body: unknown) =>
  fetch(`${t.hub.localUrl}${pathname}`, { method, headers: { authorization: `Bot ${side.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
/** Its bot connects and says what it can. */
async function comes(side: Side, features = FEATURES) {
  const socket = side.socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/gateway?v=10&encoding=json`)
  socket.on('error', () => {})
  let ready = false
  socket.on('message', (raw) => {
    const { op, t: what, d } = JSON.parse(String(raw)) as { op: number; t: string; d: Record<string, any> }
    if (op === 10) socket.send(JSON.stringify({ op: 2, d: { token: side.token, intents: 1, properties: { os: 'linux', browser: 'test', device: 'test' } } }))
    if (what === 'READY') ready = true
    if (d?.['request']) side.asked.push({ ...d, what, at: Date.now() })
  })
  await waitFor(() => ready)
  expect((await put(side, '/hub/hello', 'POST', { features })).status).toBe(200)
}
async function side(name: string): Promise<Side> {
  const one = await t.hub.store.addBot(name)
  await t.hub.reload()
  return { token: `${one.clientId}:${one.secret}`, asked: [] }
}
/** As an update does: the hub stops in order and another one starts on the same data and port. */
async function restart() {
  const { port } = t.hub, { cookie } = owner
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: loadConfig(t.paths)!, port, webDir: `${t.paths.root}/web`, extensions: [] })
  await t.hub.start()
  owner = new TestDevice(t.hub)
  owner.cookie = cookie
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  yard = await side('yard')
  shed = await side('shed')
  await comes(yard)
  await comes(shed)
  const garden = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'garden', type: 0 })).id
  thread = ((await (await put(yard, `/api/v10/channels/${garden}/threads`, 'POST', { name: 'The fence', type: 11 })).json()) as { id: string }).id
  await put(yard, `/api/v10/channels/${thread}/messages`, 'POST', { content: 'On it' })
  await waitFor(() => t.hub.sessions.summaryOf(thread)?.machine === 'yard')
}, 60_000)
afterAll(async () => { yard?.socket?.close(); shed?.socket?.close(); await t?.cleanup() })

test('what is asked while the bots are on their way back is answered once they are there', async () => {
  await restart()
  expect((await owner.json('/client/state')).features, 'Asked stays in Agents').toContain('asks')
  const done: string[] = [], ask = (name: string, at: string) => owner.fetch(at).finally(() => done.push(name))
  const list = ask('asks', `/client/asks?since=${Date.now() - 86_400_000}`), runs = ask('background', `/client/threads/${thread}/background`), log = ask('log', '/client/machines/yard/log')
  await new Promise((r) => setTimeout(r, 400))
  expect(done, 'refused meanwhile').toEqual([])

  const back = Date.now()
  await comes(yard)
  // One that comes back as an older one tells nothing any more.
  await comes(shed, ['live'])
  const [a, b, c] = await Promise.all(['ASKS', 'THREAD_BACKGROUND', 'MACHINE_LOG'].map((what) => waitFor(() => yard.asked.find((d) => d.what === what))))
  // The hub's clock as the question left, not as it was asked.
  for (const d of [a!, b!]) {
    expect(d['now']).toBeGreaterThanOrEqual(back)
    expect(Math.abs(d['now'] - d.at)).toBeLessThan(1000)
  }
  const saying = { id: 's1:1', thread_id: thread, message_id: '101', words: 'Paint the fence', state: 'open', note: null, created_at: '2026-01-02T10:00:00Z', updated_at: '2026-01-02T10:00:00Z' }
  expect((await put(yard, `/hub/asks/${a!['request']}`, 'PUT', { asks: [saying] })).status).toBe(200)
  expect((await put(yard, `/hub/background/${b!['request']}`, 'PUT', { items: [{ id: 'one', kind: 'shell', title: 'The paint dries', startedAt: back }] })).status).toBe(200)
  expect((await put(yard, `/hub/machines/log/${c!['request']}`, 'PUT', { lines: [{ at: back, level: 'info', text: 'The brush is clean' }] })).status).toBe(200)
  expect(await (await list).json()).toMatchObject({ asks: [{ id: 's1:1', machine: 'yard' }], missing: ['shed'] })
  expect(await (await runs).json()).toMatchObject({ items: [{ id: 'one', title: 'The paint dries' }] })
  expect(await (await log).json()).toMatchObject({ lines: [{ text: 'The brush is clean' }] })
}, 60_000)

test('a machine that was not there before the restart is not waited for', async () => {
  shed.socket!.close()
  await waitFor(() => !t.hub.queues.connected('shed'))
  await restart()
  const began = performance.now()
  expect((await owner.fetch('/client/machines/shed/log')).status).toBe(409)
  expect(performance.now() - began).toBeLessThan(5000)
}, 60_000)
