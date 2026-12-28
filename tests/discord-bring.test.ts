// "Move from Discord" without a Kimaki there (src/discord/bring.ts), with a made-up Discord: the token of a bot of the
// person's own, what the bot is allowed, the server that comes to it, and the import. The sheet is
// tests/from-discord.browser.test.ts's.
import fs from 'node:fs'
import http from 'node:http'
import type net from 'node:net'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { initHub, loadConfig } from '../src/config.ts'
import { readsOf } from '../src/discord/connect.ts'
import { jobs, programFrom } from '../src/discord/local.ts'
import { CatchUp } from '../src/discord/move.ts'
import { goOnBringing, type Bring } from '../src/discord/bring.ts'
import { memberDevice, pairedDevice, startTestHub } from './helpers.ts'
import { BOT, G, GENERAL, routes, SAM, SHED, madeUpDiscord } from './move-kit.ts'

const TOKEN = `${'a'.repeat(26)}.bbbbbb.${'c'.repeat(38)}`, APP = '1500000000000000098', BOARD = '1500000000000000104', MONEY = '1500000000000000105'
let t: Awaited<ReturnType<typeof startTestHub>>, sam: Awaited<ReturnType<typeof pairedDevice>>, fake: http.Server, answers = true, asked: Array<{ method: string; path: string; body: unknown }> = [], flags = 0, gives = true, files = 200
const saved = { ...process.env }, was = { ...routes }
const file = () => path.join(t.paths.root, 'discord-bring.json')
const now = () => sam.json<Bring>('/client/setup/bring')
// All of it is read a moment before its process ends, and until then that writes the report too.
const isHere = async () => {
  await expect.poll(async () => (await now()).servers[0]!.state, { timeout: 90_000, interval: 500 }).toBe('here')
  await expect.poll(async () => (await jobs(t.paths)).filter((job) => job.running), { timeout: 60_000 }).toEqual([])
}
const paste = async (token: unknown) => { const r = await sam.fetch('/client/setup/bring', { method: 'POST', json: { token } }); return { status: r.status, body: (await r.json()) as Bring & { error?: string } } }

beforeAll(async () => {
  const inner = madeUpDiscord()
  fake = http.createServer((req, res) => {
    // Discord's file server, which knows no bot.
    if (req.url!.startsWith('/files/')) return void res.writeHead(files, { 'content-type': 'text/plain' }).end('Roses, then beans')
    if (!answers) return void res.writeHead(503).end()
    if (req.headers.authorization !== `Bot ${TOKEN}`) return void res.writeHead(401, { 'content-type': 'application/json' }).end('{"code":0}')
    let body = ''
    req.on('data', (part) => (body += part)).on('end', () => {
      asked.push({ method: req.method!, path: new URL(req.url!, 'http://x').pathname.replace('/api/v10', ''), body: body ? JSON.parse(body) : null })
      if (req.method === 'PATCH') {
        if (gives) flags = JSON.parse(body).flags
        return void res.writeHead(gives ? 200 : 403, { 'content-type': 'application/json' }).end(JSON.stringify(gives ? { id: APP, flags } : { code: 50001 }))
      }
      if (req.url!.endsWith('/applications/@me') && !req.url!.includes('oauth2')) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: APP, flags }))
      inner.emit('request', req, res)
    })
  })
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve))
  process.env['VOCORUM_DISCORD_API'] = `http://127.0.0.1:${(fake.address() as net.AddressInfo).port}/api/v10`
  t = await startTestHub()
  // The import asks the hub at the port its folder names.
  initHub(t.paths, { port: Number(new URL(t.hub.localUrl).port) })
  const bin = path.join(t.paths.root, 'bin')
  fs.mkdirSync(bin)
  for (const name of ['systemctl', 'launchctl']) fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  Object.assign(process.env, { HOME: t.paths.root, PATH: `${bin}${path.delimiter}${saved['PATH']}` })
  sam = await pairedDevice(t.hub)
}, 120_000)
afterAll(async () => {
  if (process.env['BRING_LOG']) fs.cpSync(path.join(t.paths.root, 'import.log'), process.env['BRING_LOG'])
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name]
  Object.assign(process.env, saved)
  fake?.close()
  await t?.cleanup()
})
// The hub has been up for a while, whenever a test begins: in its first seconds it says of what was cut off that it goes on.
beforeEach(() => { vi.spyOn(process, 'uptime').mockReturnValue(600); Object.assign(routes, was); answers = gives = true; asked = []; flags = 0 })

test('the hub finds its own program from the source and from the one file it is built into', () => {
  for (const dir of ['/srv/vocorum/src/discord', '/srv/vocorum/dist']) expect(programFrom(dir)).toBe(path.resolve('/srv/vocorum/bin/vocorum.js'))
})

test('one sentence for each token that is none, and nothing is kept of it', async () => {
  expect(await now()).toMatchObject({ offered: true, stage: 'token', link: null, failed: null, servers: [] })
  expect(await paste('hunter2')).toMatchObject({ status: 400, body: { error: 'This is not the token. Press Reset Token, then Copy.' } })
  expect(await paste(TOKEN.replace('a', 'z'))).toMatchObject({ status: 400, body: { error: 'Discord does not know this token. Press Reset Token again.' } })
  gives = false
  expect(await paste(TOKEN)).toMatchObject({ status: 409, body: { error: 'Turn on Message Content Intent under Bot, then paste again.' } })
  expect(fs.existsSync(file())).toBe(false)
})

test('the token turns on what the bot reads, says whose it is, and is in one file for the owner alone', async () => {
  routes['/users/@me/guilds'] = []
  const { status, body } = await paste(` Bot ${TOKEN}\n`)
  expect(status).toBe(200)
  // View Channels and Read Message History; the application's own number, which an old bot does not share.
  expect(body).toMatchObject({ stage: 'server', link: `https://discord.com/oauth2/authorize?client_id=${APP}&scope=bot&permissions=66560`, servers: [] })
  expect(asked.filter((a) => a.method !== 'GET')).toEqual([{ method: 'PATCH', path: '/applications/@me', body: { flags: (1 << 19) | (1 << 15) } }])
  if (process.platform !== 'win32') expect(fs.statSync(file()).mode & 0o777).toBe(0o600)
  expect(JSON.stringify(body) + JSON.stringify(await now())).not.toContain('cccc')
  expect(loadConfig(t.paths)!.ownerDiscordIds).toContain(SAM)
})

test('a bot given up before anything was brought with it was the wrong one: whose it is is forgotten as well', async () => {
  routes['/users/@me/guilds'] = []
  expect(await sam.json<Bring>('/client/setup/bring', { method: 'DELETE' })).toMatchObject({ stage: 'token' })
  expect([fs.existsSync(file()), loadConfig(t.paths)!.ownerDiscordIds]).toEqual([false, []])
  await paste(TOKEN)
  expect(loadConfig(t.paths)!.ownerDiscordIds).toEqual([SAM])
})

test('a friend of the hub sees and changes nothing of it', async () => {
  const { device: friend } = await memberDevice(t.hub, 'guest')
  for (const [method, at] of [['GET', ''], ['POST', ''], ['DELETE', ''], ['POST', `/${G}`]] as const)
    expect((await friend.fetch(`/client/setup/bring${at}`, { method, ...(method === 'POST' && { json: {} }) })).status).toBe(403)
})

test('a server the bot came to shows by itself, with what it may not read', async () => {
  const channels = `/guilds/${G}/channels`, shut = [{ id: G, type: 0, allow: '0', deny: '1024' }]
  routes[`/guilds/${G}`] = { ...(was[`/guilds/${G}`] as object), roles: [{ id: G, permissions: '66560' }], approximate_member_count: 3 }
  routes[`/guilds/${G}/members/${BOT}`] = { user: { id: BOT }, roles: [] }
  routes[channels] = (was[channels] as Array<{ id: string }>).map((c) => (c.id === SHED ? { ...c, permission_overwrites: shut } : c))
  await expect.poll(now, { timeout: 15_000 }).toMatchObject({ stage: 'ready', servers: [{ id: G, name: 'Garden Club', channels: 2, people: 2, written: true, closed: ['shed'], state: 'found' }] })
  routes[channels] = (was[channels] as object[]).map((c) => ({ ...c, permission_overwrites: shut }))
  await expect.poll(async () => (await now()).servers[0]!.closed, { timeout: 15_000 }).toEqual(['general', 'shed'])
  const no = await sam.fetch(`/client/setup/bring/${G}`, { method: 'POST', json: {} })
  expect([no.status, ((await no.json()) as { error: string }).error]).toEqual([409, 'The bot may not read anything there.'])
  expect((await sam.fetch('/client/setup/bring/1500000000000000999', { method: 'POST', json: {} })).status).toBe(404)
}, 60_000)

test('it comes over in a process of its own, and nothing is written on Discord', async () => {
  // A third stays shut, alone in its category.
  const channels = `/guilds/${G}/channels`, shut = [{ id: G, type: 0, allow: '0', deny: '1024' }]
  routes[`/guilds/${G}`] = { ...(was[`/guilds/${G}`] as object), roles: [{ id: G, permissions: '66560' }] }
  routes[`/guilds/${G}/members/${BOT}`] = { user: { id: BOT }, roles: [] }
  routes[channels] = [...(was[channels] as object[]), { id: BOARD, type: 4, name: 'board', position: 2 }, { id: MONEY, type: 0, name: 'money', parent_id: BOARD, position: 3, last_message_id: '1500000000000001201', permission_overwrites: shut }]
  await expect.poll(async () => (await now()).servers[0]?.closed, { timeout: 15_000 }).toEqual(['money'])
  asked = []
  const begun = (await (await sam.fetch(`/client/setup/bring/${G}`, { method: 'POST', json: {} })).json()) as Bring
  expect(begun.servers).toMatchObject([{ id: G, state: 'reading' }])
  await isHere()
  expect(readsOf(t.paths)[G]).toMatchObject({ whole: true, messages_created: 3, channels: 3, unreadable: ['money'] })
  const here = async () => (await t.hub.twin.prisma.channel.findMany({ where: { guildId: G, type: { in: [0, 4] } } })).map((c) => c.name).sort()
  // An empty one would say that its messages are lost.
  expect(await here()).toEqual(['general', 'shed'])
  const state = await sam.json<{ guilds: Array<{ id: string; name: string }> }>('/client/state')
  expect(state.guilds).toContainEqual(expect.objectContaining({ id: G, name: 'Garden Club' }))
  expect(asked.filter((a) => a.method !== 'GET')).toEqual([])
  for (const log of fs.readdirSync(t.paths.root).filter((name) => name.endsWith('.log'))) expect(fs.readFileSync(path.join(t.paths.root, log), 'utf8')).not.toContain('cccc')
}, 120_000)

test('a channel the bot was let into later comes with what is new', async () => {
  const channels = `/guilds/${G}/channels`
  routes[channels] = [...(was[channels] as object[]), { id: BOARD, type: 4, name: 'board', position: 2 }, { id: MONEY, type: 0, name: 'money', parent_id: BOARD, position: 3, last_message_id: '1500000000000001201' }]
  routes[`/channels/${MONEY}/messages`] = [{ ...(was[`/channels/${GENERAL}/messages`] as object[])[0], id: '1500000000000001201', channel_id: MONEY, content: 'Two pounds left' }]
  await expect.poll(async () => (await now()).servers[0]!.closed, { timeout: 15_000 }).toEqual([])
  expect((await sam.fetch(`/client/setup/bring/${G}`, { method: 'POST', json: {} })).status).toBe(200)
  await expect.poll(async () => (await t.hub.twin.prisma.message.findMany({ where: { channelId: MONEY } })).map((m) => m.content), { timeout: 90_000, interval: 500 }).toEqual(['Two pounds left'])
  await isHere()
  expect((await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: MONEY } })).parentId).toBe(BOARD)
}, 120_000)

test('what was cut off with the computer goes on by itself', async () => {
  const report = path.join(t.paths.root, 'import', 'report.json'), was = JSON.parse(fs.readFileSync(report, 'utf8')), login = JSON.parse(fs.readFileSync(file(), 'utf8'))
  const cut = { ...was, finished: null, guilds: { [G]: { ...was.guilds[G], whole: false } } }
  fs.writeFileSync(report, JSON.stringify(cut))
  // Begun some time ago.
  const at = Date.parse(login.run.at) - 20_000
  fs.writeFileSync(file(), JSON.stringify({ ...login, run: { ...login.run, at: new Date(at).toISOString() } }))
  expect((await now()).servers[0]!.state).toBe('stopped')
  await goOnBringing(t.paths, at + 30_000)
  expect((await now()).servers[0]!.state).toBe('stopped')
  // One that ended by itself waits longer.
  fs.writeFileSync(report, JSON.stringify({ ...cut, finished: was.finished }))
  await goOnBringing(t.paths, at + 90_000)
  expect((await now()).servers[0]!.state).toBe('stopped')
  fs.writeFileSync(report, JSON.stringify(cut))
  await goOnBringing(t.paths, at + 90_000)
  expect((await now()).servers[0]!.state).toBe('reading')
  await isHere()
}, 120_000)

test('one cut off before its first word goes on as soon as the hub is there again', async () => {
  fs.rmSync(path.join(t.paths.root, 'import', 'report.json'))
  const login = JSON.parse(fs.readFileSync(file(), 'utf8')), before = Date.now() - process.uptime() * 1000 - 5_000
  fs.writeFileSync(file(), JSON.stringify({ ...login, run: { ...login.run, at: new Date(before).toISOString() } }))
  expect((await now()).servers[0]!.state).toBe('stopped')
  // The hub looks at it seconds after its start, not at its first round a minute later.
  const hub = new CatchUp(t.paths)
  hub.start()
  try { await expect.poll(async () => (await now()).servers[0]!.state, { timeout: 12_000 }).not.toBe('stopped') } finally { hub.stop() }
  await isHere()
}, 120_000)

test('a file that did not come is said, and comes by itself once Discord gives it', async () => {
  const at = `/channels/${GENERAL}/messages`, url = `${new URL(process.env['VOCORUM_DISCORD_API']!).origin}/files/plan.txt`, id = '1500000000000001301'
  const channels = `/guilds/${G}/channels`, one = { id: '1500000000000001302', filename: 'plan.txt', size: 17, content_type: 'text/plain', url }
  routes[at] = [...(was[at] as object[]), { ...(was[at] as object[])[0], id, content: 'The plan', attachments: [one] }]
  routes[channels] = (was[channels] as Array<{ id: string }>).map((c) => (c.id === GENERAL ? { ...c, last_message_id: id } : c))
  routes[`${at}/${id}`] = (routes[at] as object[]).at(-1)
  const lacks = async () => (await now()).servers[0]!.lacks, run = () => JSON.parse(fs.readFileSync(file(), 'utf8')).run as { at: string; servers: string[]; tries?: number }
  const bring = async () => { expect((await sam.fetch(`/client/setup/bring/${G}`, { method: 'POST', json: {} })).status).toBe(200); await isHere() }
  files = 503
  await bring()
  expect(await lacks()).toEqual({ messages: 0, files: 1, refused: 0 })
  const first = run()
  await goOnBringing(t.paths, Date.parse(first.at) + 9 * 60_000)
  expect(run()).toEqual(first)
  await goOnBringing(t.paths, Date.parse(first.at) + 11 * 60_000)
  expect(run().tries).toBe(1)
  await isHere()
  // Each time it waits twice as long.
  const second = run()
  await goOnBringing(t.paths, Date.parse(second.at) + 11 * 60_000)
  expect(run()).toEqual(second)
  // Named and not given out: nobody gets it, and nothing asks for it again.
  files = 404
  await bring()
  expect(await lacks()).toEqual({ messages: 0, files: 0, refused: 1 })
  const third = run()
  await goOnBringing(t.paths, Date.parse(third.at) + 25 * 3600_000)
  expect(run()).toEqual(third)
  // The hub was started a moment ago: nothing goes on with a server that is here, and a press fetches that one alone.
  const up = vi.spyOn(process, 'uptime').mockReturnValue(1)
  try {
    expect((await now()).servers[0]!.state).toBe('here')
    expect((await sam.fetch(`/client/setup/bring/${G}`, { method: 'POST', json: {} })).status).toBe(200)
  } finally { up.mockRestore() }
  expect(run().servers).toEqual([G])
  await isHere()
  files = 200
  await bring()
  expect(await lacks()).toBeUndefined()
}, 240_000)

test('a server the bot was put out of stays named, and does not keep the next one from coming', async () => {
  const login = JSON.parse(fs.readFileSync(file(), 'utf8')), gone = { id: '1500000000000000777', name: 'Old Shed' }
  fs.writeFileSync(file(), JSON.stringify({ ...login, asked: [gone, ...login.asked] }))
  await expect.poll(async () => (await now()).servers.map((g) => [g.name, g.state]), { timeout: 15_000 }).toEqual([['Garden Club', 'here'], ['Old Shed', 'stopped']])
  await goOnBringing(t.paths)
  expect(JSON.parse(fs.readFileSync(file(), 'utf8')).run).toEqual(login.run)
  expect((await sam.fetch(`/client/setup/bring/${gone.id}`, { method: 'POST', json: {} })).status).toBe(404)
  fs.writeFileSync(file(), JSON.stringify(login))
}, 60_000)

test('the bot of another person does not make that account the owner\'s too', async () => {
  const owner = routes['/oauth2/applications/@me']
  routes['/oauth2/applications/@me'] = { owner: { id: '1500000000000000555', username: 'robin' } }
  expect((await paste(TOKEN)).status).toBe(200)
  routes['/oauth2/applications/@me'] = owner
  expect(loadConfig(t.paths)!.ownerDiscordIds).toEqual([SAM])
}, 60_000)

test('with Discord out of reach, or its token taken back there, what came over stays named and the page says so', async () => {
  answers = false
  await expect.poll(now, { timeout: 30_000, interval: 1_000 }).toMatchObject({ failed: 'Discord did not answer. Try again.', servers: [{ id: G, name: 'Garden Club', state: 'here' }] })
}, 60_000)

test('Done with Discord: the token goes, the server stays', async () => {
  expect(await sam.json<Bring>('/client/setup/bring', { method: 'DELETE' })).toMatchObject({ stage: 'token', servers: [] })
  expect(fs.existsSync(file())).toBe(false)
  expect((await sam.json<{ guilds: Array<{ id: string }> }>('/client/state')).guilds.some((g) => g.id === G)).toBe(true)
})
