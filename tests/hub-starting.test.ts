// While the hub starts it does not yet know its bots, devices and sign-ins, and could only refuse
// them: an app's outbox keeps a 403 as final and drops what the person typed, and discord.js keeps
// a gateway closed with 4004 as final and the agent's bot stays offline. Its port opens once it
// knows them; until then a client finds it closed, as during a restart, and tries again.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits } from 'discord.js'
import { backup, restore } from '../src/backup.ts'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { botTokenKey } from '../src/store.ts'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await bot?.destroy()
  bot = undefined
  if (t) await t.cleanup()
})

// A raw gateway connection: how it ends, after an Identify with this token.
function identify(port: number, token: string) {
  return new Promise<string>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/gateway?v=10&encoding=json`)
    ws.on('unexpected-response', (_req, res) => resolve(`refused ${res.statusCode}`))
    ws.on('message', (raw) => {
      const { op } = JSON.parse(String(raw)) as { op: number }
      if (op === 10) ws.send(JSON.stringify({ op: 2, d: { token, intents: 1, properties: { os: 'linux', browser: 'test', device: 'test' } } }))
      if (op === 0) resolve('ready')
    })
    ws.on('close', (code) => resolve(`closed ${code}`))
    ws.on('error', (error) => resolve(`error ${(error as NodeJS.ErrnoException).code}`))
  })
}

const outcome = (request: Promise<Response>) => request.then((r) => `${r.status}`, (e: Error) => `error ${(e.cause as NodeJS.ErrnoException | undefined)?.code}`)

test('a device and a bot that reach the hub while it starts are not refused, and get in once it has', async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('laptop')
  await t.hub.reload()
  const token = `${minted.clientId}:${minted.secret}`
  const phone = await pairedDevice(t.hub)
  const general = (await phone.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const heard: string[] = []
  bot.on('messageCreate', (message) => void (message.author.bot || heard.push(message.content)))
  let reconnects = 0
  bot.on('shardReconnecting', () => reconnects++)
  await new Promise<void>((resolve) => {
    bot!.once('clientReady', () => resolve())
    void bot!.login(token)
  })

  // A restart on the same port whose start is held where it learns its bots and sign-ins.
  const port = t.hub.port
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  let holding = false
  const proto = Hub.prototype as unknown as { syncBots: () => Promise<void> }
  const syncBots = proto.syncBots
  vi.spyOn(proto, 'syncBots').mockImplementation(async function (this: Hub) {
    holding = true
    await held
    return syncBots.call(this)
  })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port, webDir: `${t.paths.root}/web` })
  const started = t.hub.start()
  // The same app, signed in as before, reaching the new process.
  Object.assign(phone, { hub: { localUrl: `http://127.0.0.1:${port}`, port } })
  await waitFor(() => holding)
  const tries = reconnects

  // The person's send, the bot's REST and a gateway connection: none is refused.
  const json = { content: 'typed while it starts', nonce: 'outbox-start', enforce_nonce: true }
  expect({
    send: await outcome(phone.fetch(`/client/channels/${general}/messages`, { method: 'POST', json })),
    rest: await outcome(fetch(`http://127.0.0.1:${port}/api/v10/channels/${general}`, { headers: { authorization: `Bot ${token}` } })),
    gateway: await identify(port, token),
  }).toEqual({ send: 'error ECONNREFUSED', rest: 'error ECONNREFUSED', gateway: 'error ECONNREFUSED' })
  // discord.js keeps trying by itself while the hub is held: a resume, then a new Identify.
  await waitFor(() => reconnects >= tries + 2, { timeout: 30_000 })

  release()
  await started
  await waitFor(() => t.hub.twin.connectedGatewayTokens().has(botTokenKey(token)), { timeout: 30_000 })
  const late = await phone.fetch(`/client/channels/${general}/messages`, { method: 'POST', json })
  expect(late.status).toBe(200)
  await waitFor(() => heard.includes('typed while it starts'))
}, 60_000)

test('a restore is refused while a hub starts from the folder, its port still closed', async () => {
  t = await startTestHub()
  // Its config names the port it really listens on: restore asks there too.
  initHub(t.paths, { port: t.hub.port })
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-starting-'))
  let release = () => {}
  let started: Promise<void> | undefined
  try {
    await backup(t.paths, path.join(work, 'b'))
    const port = t.hub.port
    const held = new Promise<void>((resolve) => (release = resolve))
    let holding = false
    const proto = Hub.prototype as unknown as { syncBots: () => Promise<void> }
    const syncBots = proto.syncBots
    vi.spyOn(proto, 'syncBots').mockImplementation(async function (this: Hub) {
      holding = true
      await held
      return syncBots.call(this)
    })
    await t.hub.stop()
    t.hub = new Hub({ paths: t.paths, config: t.config, port, webDir: `${t.paths.root}/web` })
    started = t.hub.start()
    // Its databases are open and its port is closed.
    await waitFor(() => holding)
    expect(await outcome(fetch(`http://127.0.0.1:${port}/`))).toBe('error ECONNREFUSED')

    const refused = await restore(t.paths, path.join(work, 'b'), { replace: true }).then((r) => `restored, ${r.moved_aside} moved aside`, (e: Error) => e.message)
    expect(refused).toMatch(/A hub is running from .*\(pid \d+\)/)
    expect(fs.readdirSync(path.dirname(t.paths.root)).filter((name) => name.startsWith(`${path.basename(t.paths.root)}.before-restore-`))).toEqual([])

  } finally {
    release()
    await started
    fs.rmSync(work, { recursive: true, force: true })
  }
}, 60_000)

test('once started, an unknown bot and an unknown device are refused as before', async () => {
  t = await startTestHub()
  expect(await identify(t.hub.port, 'nobody:nothing')).toBe('closed 4004')
  const rest = await fetch(`${t.hub.localUrl}/api/v10/guilds/${t.config.guildId}`, { headers: { authorization: 'Bot nobody:nothing' } })
  expect(rest.status).toBe(401)
  const stranger = new TestDevice(t.hub)
  expect((await stranger.fetch('/client/state')).status).toBe(401)
  const outsider = new TestDevice(t.hub, { 'tailscale-user-login': 'someone@example.com' })
  expect((await outsider.fetch('/client/state')).status).toBe(403)
})
