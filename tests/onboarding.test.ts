// Getting started and moving from Discord. A second hub stands in for
// Discord (the twin speaks Discord's REST API), so the importer and the purge
// run against real HTTP: import keeps ids and verifies every message, the
// purge plans only what the hub holds, executes exactly the reviewed plan, and
// never touches a message whose files the hub has not copied.

import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { initHub } from '../src/config.ts'
import { importDiscord, scan } from '../src/discord/import.ts'
import { CLOSED, executePlan, loadPlan, makePlan, summarise, writeReport } from '../src/discord/purge.ts'
import { DiscordRest } from '../src/discord/rest.ts'
import { doctor } from '../src/doctor.ts'
import { duration, pairingLinks } from '../src/onboard-cli.ts'
import { qrMatrix } from '../src/qr.ts'
import { pairedDevice, startTestHub } from './helpers.ts'

let discord: Awaited<ReturnType<typeof startTestHub>>
let hub: Awaited<ReturnType<typeof startTestHub>>
let rest: DiscordRest
let botId = ''
let guildId = ''
let channelId = ''
let threadId = ''
const posted: string[] = []

const config = () => ({ ...hub.config, port: hub.hub.port })

beforeAll(async () => {
  discord = await startTestHub()
  hub = await startTestHub()
  const bot = await discord.hub.store.addBot('discord-side')
  await discord.hub.reload()
  rest = new DiscordRest(`${bot.clientId}:${bot.secret}`, `${discord.hub.localUrl}/api/v10`)
  botId = (await rest.get<{ id: string }>('/users/@me')).id
  guildId = discord.config.guildId
  const channels = await rest.get<Array<{ id: string; name: string; type: number }>>(`/guilds/${guildId}/channels`)
  channelId = channels.find((c) => c.type === 0)!.id
  for (let i = 0; i < 130; i++) posted.push((await rest.call<{ id: string }>('POST', `/channels/${channelId}/messages`, { content: i === 3 ? 'API_TOKEN=abcd1234efgh5678' : `build ${i} finished` })).data!.id)
  const thread = await rest.call<{ id: string }>('POST', `/channels/${channelId}/threads`, { name: 'Release notes', type: 11 })
  threadId = thread.data!.id
  for (let i = 0; i < 3; i++) posted.push((await rest.call<{ id: string }>('POST', `/channels/${threadId}/messages`, { content: `note ${i}` })).data!.id)
})

afterAll(async () => {
  await hub?.cleanup()
  await discord?.cleanup()
})

test('scan reports servers, threads and the Message Content intent without changing anything', async () => {
  const result = await scan(rest, [guildId])
  expect(result.bot.id).toBe(botId)
  // Real Discord reports the intent; the stand-in may not answer /applications/@me for a hub bot.
  expect([true, null]).toContain(result.message_content_intent)
  expect(result.guilds[0]).toMatchObject({ id: guildId, threads: 1 })
  expect(result.guilds[0]!.unreadable).toEqual([])
})

test('import keeps Discord ids, pages past 100 messages, verifies every channel and resumes', async () => {
  const report = await importDiscord(rest, config(), hub.paths, { guilds: [guildId], log: () => {} })
  const g = report.guilds[guildId]!
  expect(g.gaps).toEqual({})
  expect(g.complete).toBe(g.channels + g.threads)
  for (const id of [posted[0]!, posted[129]!, posted.at(-1)!]) expect(await hub.hub.twin.prisma.message.findUnique({ where: { id } })).not.toBeNull()
  expect(await hub.hub.twin.prisma.message.count({ where: { channelId } })).toBe(130)
  // The copy has Discord's channels and nothing else (no extra #general of the hub's own).
  const onDiscord = new Set((await rest.get<Array<{ id: string }>>(`/guilds/${guildId}/channels`)).map((c) => c.id))
  const inHub = (await hub.hub.twin.prisma.channel.findMany({ where: { guildId } })).map((c) => c.id)
  expect(inHub.filter((id) => !onDiscord.has(id) && id !== threadId)).toEqual([])
  expect(report.secrets).toEqual([expect.objectContaining({ kind: 'env_secret', masked: 'API_TO…5678' })])
  expect(JSON.stringify(report)).not.toContain('abcd1234efgh5678')
  // A second run skips finished channels and creates nothing.
  const again = await importDiscord(rest, config(), hub.paths, { guilds: [guildId], log: () => {} })
  expect(again.guilds[guildId]!.messages_created).toBe(0)
  // Something said on Discord after the import arrives with the next run, finished channels included.
  const later = (await rest.call<{ id: string }>('POST', `/channels/${channelId}/messages`, { content: 'one more' })).data!.id
  posted.push(later)
  const third = await importDiscord(rest, config(), hub.paths, { guilds: [guildId], log: () => {} })
  expect(third.guilds[guildId]!.messages_created).toBe(1)
  expect(await hub.hub.twin.prisma.message.findUnique({ where: { id: later } })).not.toBeNull()
})

test('something said on Discord just before a message typed in the hub comes too, and the report keeps what earlier runs found', async () => {
  const before = (await rest.call<{ id: string }>('POST', `/channels/${channelId}/messages`, { content: 'said on Discord first' })).data!.id
  posted.push(before)
  // Then somebody types in the hub: the newest message of the channel here is one Discord never had.
  const typed = String(BigInt(before) + (1000n << 22n))
  const { authorId } = (await hub.hub.twin.prisma.message.findUnique({ where: { id: posted[0]! } }))!
  await hub.hub.twin.prisma.message.create({ data: { id: typed, channelId, authorId, content: 'typed in the hub after it', timestamp: new Date() } })
  const file = path.join(hub.paths.root, 'import', 'report.json')
  const held = JSON.parse(fs.readFileSync(file, 'utf8'))
  const other = { ...held.guilds[guildId], name: 'read with another bot' }
  fs.writeFileSync(file, JSON.stringify({ ...held, guilds: { ...held.guilds, 424242: other } }))
  const run = await importDiscord(rest, config(), hub.paths, { guilds: [guildId], log: () => {} })
  expect(run.guilds[guildId]!.messages_created).toBe(1)
  expect(await hub.hub.twin.prisma.message.findUnique({ where: { id: before } })).not.toBeNull()
  await hub.hub.twin.prisma.message.delete({ where: { id: typed } })
  // The run answers for its own servers; the file keeps the others, and the secrets seen in any run.
  expect(Object.keys(run.guilds)).toEqual([guildId])
  const report = JSON.parse(fs.readFileSync(file, 'utf8'))
  expect(report.guilds['424242']).toEqual(other)
  expect(report.guilds[guildId]).toMatchObject({ messages_created: 1, finished: expect.any(String) })
  expect(report.secrets).toEqual([expect.objectContaining({ masked: 'API_TO…5678' })])
})

test('a message from Discord deleted in the hub stays deleted at the next import, alone, picked with others or by an agent', async () => {
  const phone = await pairedDevice(hub.hub)
  const said = async (content: string) => (await rest.call<{ id: string }>('POST', `/channels/${channelId}/messages`, { content })).data!.id
  const all = [await said('first'), await said('second'), await said('third'), await said('fourth')] as const
  const run = async () => (await importDiscord(rest, config(), hub.paths, { guilds: [guildId], log: () => {} })).guilds[guildId]!
  expect((await run()).messages_created).toBe(4)
  expect((await phone.fetch(`/client/channels/${channelId}/messages/${all[2]}`, { method: 'DELETE' })).status).toBe(204)
  const picked = await phone.fetch(`/client/channels/${channelId}/messages/bulk-delete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message_ids: [all[0], all[1]] }) })
  expect(picked.status, await picked.clone().text()).toBe(200)
  const bot = await hub.hub.store.addBot('hub-side')
  await hub.hub.store.setBotGuilds('hub-side', [guildId])
  await hub.hub.reload()
  const agent = new DiscordRest(`${bot.clientId}:${bot.secret}`, `${hub.hub.localUrl}/api/v10`)
  expect((await agent.call('DELETE', `/channels/${channelId}/messages/${all[3]}`)).status).toBe(204)
  expect(await hub.hub.twin.prisma.message.count({ where: { id: { in: [...all] } } })).toBe(0)
  const again = await run()
  expect(again).toMatchObject({ messages_created: 0, gaps: {}, files_failed: 0 })
  expect(again.complete).toBe(again.channels + again.threads)
  expect(await hub.hub.twin.prisma.message.count({ where: { id: { in: [...all] } } })).toBe(0)
  for (const id of all) await rest.call('DELETE', `/channels/${channelId}/messages/${id}`)
})

test('a thread and a channel from Discord deleted in the hub are not made again, and the rest still counts as whole', async () => {
  const phone = await pairedDevice(hub.hub)
  const make = async (route: string, body: unknown) => (await rest.call<{ id: string }>('POST', route, body)).data!.id
  const category = await make(`/guilds/${guildId}/channels`, { name: 'old things', type: 4 })
  const inside = await make(`/guilds/${guildId}/channels`, { name: 'kept', type: 0, parent_id: category })
  const whole = await make(`/guilds/${guildId}/channels`, { name: 'thrown away', type: 0 })
  const under = await make(`/channels/${whole}/threads`, { name: 'in it', type: 11 })
  const thread = await make(`/channels/${channelId}/threads`, { name: 'done with', type: 11 })
  for (const id of [inside, whole, under, thread]) await make(`/channels/${id}/messages`, { content: 'words' })
  const run = async () => (await importDiscord(rest, config(), hub.paths, { guilds: [guildId], log: () => {} })).guilds[guildId]!
  const here = async () => (await hub.hub.twin.prisma.channel.findMany({ where: { id: { in: [category, inside, whole, under, thread] } }, select: { id: true } })).map((c) => c.id).sort()
  expect((await run()).messages_created).toBeGreaterThanOrEqual(4)
  expect(await here()).toEqual([category, inside, whole, under, thread].sort())
  for (const id of [thread, whole, category]) expect((await phone.fetch(`/client/channels/${id}`, { method: 'DELETE' })).status).toBeLessThan(300)
  expect(await here()).toEqual([inside])
  for (let i = 0; i < 2; i++) {
    const again = await run()
    expect(again).toMatchObject({ messages_created: 0, gaps: {} })
    expect(again.complete).toBe(again.channels + again.threads)
    expect(await here()).toEqual([inside])
  }
  // Its machine made it again, since somebody wrote there: the import brings what that machine did not send.
  await hub.hub.mirror.channel(null, { id: thread, guild_id: guildId, parent_id: channelId, name: 'done with', type: 11 })
  const later = await make(`/channels/${thread}/messages`, { content: 'and more' })
  await run()
  expect(await here()).toEqual([inside, thread].sort())
  expect(await hub.hub.twin.prisma.message.count({ where: { id: later } })).toBe(1)
  await phone.fetch(`/client/channels/${thread}`, { method: 'DELETE' })
  await run()
  expect(await here()).toEqual([inside])
  // Named in an import it is wanted again, with its threads and all its words; what else was deleted stays deleted.
  await importDiscord(rest, config(), hub.paths, { guilds: [guildId], channels: [whole], log: () => {} })
  expect(await here()).toEqual([inside, whole, under].sort())
  expect(await hub.hub.twin.prisma.message.count({ where: { channelId: { in: [whole, under] }, content: 'words' } })).toBe(2)
  await run()
  expect(await here()).toEqual([inside, whole, under].sort())
  for (const id of [inside, whole]) await phone.fetch(`/client/channels/${id}`, { method: 'DELETE' })
  for (const id of [thread, whole, inside, category]) await rest.call('DELETE', `/channels/${id}`)
  // Its "started a thread" row stays in the channel, as on Discord: away with it for the tests that count.
  const row = (await rest.get<Array<{ id: string; type: number }>>(`/channels/${channelId}/messages?limit=5`)).find((m) => m.type === 18)
  if (row) await rest.call('DELETE', `/channels/${channelId}/messages/${row.id}`)
})

test('while it is closed, no plan is made or run against Discord itself, and the command says why before it asks for a token', async () => {
  const real = new DiscordRest('not-a-token')
  const asked: string[] = []
  real.call = (async (method: string, route: string) => (asked.push(`${method} ${route}`), { status: 200, data: { id: '1' }, code: null, message: null })) as typeof real.call
  await expect(makePlan(real, config(), hub.paths, { guild: guildId, olderThanDays: 0, authors: ['bot'], keep: [], threads: true, kimakiKeep: false })).rejects.toThrow(CLOSED)
  await expect(executePlan(real, hub.paths, { id: 'a', messages: [[channelId, posted[0]!, 1]], threads: [threadId] } as never, { log: () => {} })).rejects.toThrow(CLOSED)
  expect(asked).toEqual([])
  for (const args of [[guildId], ['--execute', 'aaaaaaaaaaaa'], ['--execute', 'aaaaaaaaaaaa', '--detach']]) {
    const run = spawnSync(process.execPath, ['bin/vocorum.js', 'discord', 'purge', ...args], { encoding: 'utf8', env: { ...process.env, VOCORUM_DIR: hub.paths.root, VOCORUM_DISCORD_API: '' } })
    expect([run.status, run.stderr]).toEqual([1, expect.stringContaining(CLOSED)])
  }
})

test('purge plans only what the hub holds, and never a message whose files it lacks', async () => {
  // One imported message has a file the hub holds no copy of: it must stay on Discord,
  // even when its link does not look like Discord's file servers.
  const kept = posted[5]!
  await hub.hub.twin.prisma.message.update({ where: { id: kept }, data: { attachments: JSON.stringify([{ id: '1', filename: 'a.png', url: 'http://127.0.0.1:9/attachments/1/a.png' }]) } })
  const plan = await makePlan(rest, config(), hub.paths, { guild: guildId, olderThanDays: 0, authors: ['bot'], keep: [], threads: true, kimakiKeep: false })
  const ids = new Set(plan.messages.map((m) => m[1]))
  expect(ids.has(kept)).toBe(false)
  expect(plan.skipped.not_copied).toBe(1)
  expect(ids.size).toBe(posted.length - 1)
  // The same for a file shown only through a component (an agent's upload) that the hub has not listed and copied.
  const shown = posted[4]!
  await hub.hub.twin.prisma.message.update({ where: { id: shown }, data: { components: JSON.stringify([{ type: 13, file: { url: 'https://cdn.discordapp.com/attachments/1/2/report.md?ex=1', attachment_id: '2' }, name: 'report.md' }]) } })
  const again = await makePlan(rest, config(), hub.paths, { guild: guildId, olderThanDays: 0, authors: ['bot'], keep: [], threads: true, kimakiKeep: false })
  expect(again.skipped.not_copied).toBe(2)
  expect(again.messages.some((m) => m[1] === shown)).toBe(false)
  await hub.hub.twin.prisma.message.update({ where: { id: shown }, data: { components: '[]' } })
  // The message with a secret goes first.
  expect(plan.messages[0]![1]).toBe(posted[3])
  expect(plan.threads).toEqual([threadId])
  // --channels: only that channel and its threads; an unknown one plans nothing.
  const narrow = await makePlan(rest, config(), hub.paths, { guild: guildId, olderThanDays: 0, authors: ['bot'], keep: [], threads: true, kimakiKeep: false, channels: [threadId] })
  expect(new Set(narrow.messages.map((m) => m[0]))).toEqual(new Set([threadId]))
  await expect(makePlan(rest, config(), hub.paths, { guild: guildId, olderThanDays: 0, authors: ['bot'], keep: [], threads: true, kimakiKeep: false, channels: ['1'] })).rejects.toThrow(/none of 1/)
  expect(summarise(plan)).toMatchObject({ messages: posted.length - 1, with_secrets: 1, threads_to_delete: 1 })
  // A changed plan is refused.
  const file = path.join(hub.paths.root, 'purge', `plan-${plan.id}.json`)
  const tampered = JSON.parse(fs.readFileSync(file, 'utf8'))
  tampered.messages.push([channelId, '1', 2])
  fs.writeFileSync(file.replace(plan.id, 'aaaaaaaaaaaa'), JSON.stringify({ ...tampered, id: 'aaaaaaaaaaaa' }))
  expect(() => loadPlan(hub.paths, 'aaaaaaaaaaaa')).toThrow(/changed/)

  // Someone already deleted one by hand: it is found missing by listing, not by a failed delete.
  await rest.call('DELETE', `/channels/${channelId}/messages/${posted[10]}`)
  const progress = await executePlan(rest, hub.paths, loadPlan(hub.paths, plan.id), { log: () => {} })
  expect(progress.failed).toBe(0)
  expect(progress.already_gone).toBe(1)
  expect(progress.deleted).toBe(posted.length - 2)
  expect(progress.threads_deleted).toBe(1)
  const left = await discord.hub.twin.prisma.message.findMany({ where: { channelId }, select: { id: true } })
  expect(left.map((m) => m.id)).toEqual([kept])
  expect(await discord.hub.twin.prisma.channel.findUnique({ where: { id: threadId } })).toBeNull()
  // The hub keeps everything.
  expect(await hub.hub.twin.prisma.message.count({ where: { channelId } })).toBe(132)
  // Running it again is a no-op.
  expect((await executePlan(rest, hub.paths, plan, { log: () => {} })).failed).toBe(0)
  const report = fs.readFileSync(writeReport(hub.paths), 'utf8')
  expect(report).toContain(`${posted.length - 2} of ${posted.length - 1} messages deleted, 1 already gone before this run`)
  expect(report).toContain('What Discord still keeps')
  expect(report).not.toMatch(/[\u2013\u2014]/)
})

test('purge deletes a thread whole in one request, unless Discord has something there the hub lacks', async () => {
  const thread = async (name: string, count: number) => {
    const id = (await rest.call<{ id: string }>('POST', `/channels/${channelId}/threads`, { name, type: 11 })).data!.id
    for (let i = 0; i < count; i++) await rest.call('POST', `/channels/${id}/messages`, { content: `${name} ${i}` })
    return id
  }
  const quiet = await thread('Session quiet', 40)
  const busy = await thread('Session busy', 5)
  const withFile = await thread('Session file', 3)
  await importDiscord(rest, config(), hub.paths, { guilds: [guildId], log: () => {} })
  // One message in a thread has a file the hub never copied: that thread is not planned whole.
  const fileMessage = (await hub.hub.twin.prisma.message.findFirst({ where: { channelId: withFile } }))!
  await hub.hub.twin.prisma.message.update({ where: { id: fileMessage.id }, data: { attachments: JSON.stringify([{ id: '2', filename: 'b.png', url: 'http://127.0.0.1:9/b.png' }]) } })
  const plan = await makePlan(rest, config(), hub.paths, { guild: guildId, olderThanDays: 0, authors: ['bot'], keep: [], threads: true, kimakiKeep: false, channels: [channelId] })
  expect(plan.threads).toEqual(expect.arrayContaining([quiet, busy]))
  expect(plan.threads).not.toContain(withFile)
  expect(summarise(plan).in_whole_threads).toBeGreaterThanOrEqual(45)
  // Said on Discord after the import: the busy thread is emptied message by message and stays.
  const late = (await rest.call<{ id: string }>('POST', `/channels/${busy}/messages`, { content: 'after the import' })).data!.id
  const deletes: string[] = []
  const counting = new DiscordRest((rest as unknown as { token: string }).token, `${discord.hub.localUrl}/api/v10`)
  const call = counting.call.bind(counting)
  counting.call = (async (method: string, route: string, ...rest: unknown[]) => {
    if (method === 'DELETE') deletes.push(route)
    return call(method, route, ...(rest as []))
  }) as typeof counting.call
  const progress = await executePlan(counting, hub.paths, plan, { log: () => {} })
  expect(progress.failed).toBe(0)
  expect(await discord.hub.twin.prisma.channel.findUnique({ where: { id: quiet } })).toBeNull()
  expect(deletes.filter((r) => r.startsWith(`/channels/${quiet}/`))).toEqual([])
  expect(await discord.hub.twin.prisma.channel.findUnique({ where: { id: busy } })).not.toBeNull()
  expect((await discord.hub.twin.prisma.message.findMany({ where: { channelId: busy }, select: { id: true } })).map((m) => m.id)).toEqual([late])
  expect(await discord.hub.twin.prisma.message.findUnique({ where: { id: fileMessage.id } })).not.toBeNull()
  expect(await hub.hub.twin.prisma.message.count({ where: { channelId: quiet } })).toBe(40)
})

test('doctor checks the running hub and gives a fix for every problem', async () => {
  initHub(hub.paths, { port: hub.hub.port })
  const checks = await doctor(hub.paths)
  const byId = Object.fromEntries(checks.map((c) => [c.id, c]))
  expect(byId['config']!.status).toBe('ok')
  expect(byId['hub']!.status).not.toBe('fail')
  // Windows has no file modes to check.
  expect(byId['permissions']!.status).toBe(process.platform === 'win32' ? 'skip' : 'ok')
  for (const c of checks) if (c.status === 'fail' || c.status === 'warn') expect(c.fix, c.id).toBeTruthy()
})

test('pairing links: the setup page by address, the app with the code in the fragment', async () => {
  const { native: _native, ...links } = await pairingLinks({ ...hub.config, privateListener: { address: '100.64.0.5', port: 47443, httpPort: 47080, names: ['desk.example.ts.net', 'hub.home.arpa'], allowedCidrs: [] } }, 'ABCDEFGHJK')
  expect(links).toEqual({ setup: 'http://100.64.0.5:47080/?code=ABCDEFGHJK', app: 'https://desk.example.ts.net:47443/#pair=ABCDEFGHJK' })
  expect(duration('30m')).toBe(1_800_000)
  expect(duration('7d')).toBe(7 * 86_400_000)
  expect(() => duration('soon')).toThrow()
})

test('QR codes are stable and sized for the text', () => {
  const m = qrMatrix('http://100.64.0.5:47080/?code=ABCDEFGHJK')
  expect(m.length).toBe(29) // version 3
  // Finder pattern in the top left corner.
  expect(m[0]!.slice(0, 7)).toEqual([true, true, true, true, true, true, true])
  expect(m[1]!.slice(0, 7)).toEqual([true, false, false, false, false, false, true])
  // Checked against a reference encoder when written; this pins the result.
  expect(crypto.createHash('sha256').update(m.map((r) => r.map(Number).join('')).join('\n')).digest('hex').slice(0, 16)).toBe(QR_HASH)
})
const QR_HASH = '8e54500fef1bfc51'

test('kimaki setup: its own bot, data folder and lock port, token only in a 0600 file', async () => {
  const { kimakiSetup } = await import('../src/kimaki-setup.ts')
  const result = await kimakiSetup(config(), hub.paths, { machine: 'desktop', guilds: [], kimaki: '/usr/bin/true', service: false, extraArgs: [] })
  if (process.platform !== 'win32') expect(fs.statSync(result.envFile).mode & 0o777).toBe(0o600)
  const env = fs.readFileSync(result.envFile, 'utf8')
  expect(env).toMatch(/^KIMAKI_BOT_TOKEN=/m)
  expect(env).toMatch(new RegExp(`^KIMAKI_LOCK_PORT=${result.lockPort}$`, 'm'))
  expect(result.command).toContain(`--data-dir ${path.join(hub.paths.root, 'kimaki-data')}`)
  expect(result.command).not.toContain('KIMAKI_BOT_TOKEN')
  expect((await hub.hub.store.listBots()).some((b) => b.machine === 'desktop' && !b.revokedAt)).toBe(true)
  await expect(kimakiSetup(config(), hub.paths, { machine: 'desktop', guilds: [], kimaki: '/usr/bin/true', service: false, extraArgs: [] })).rejects.toThrow(/already has a hub bot/)
})

test('kimaki setup starts Kimaki with coordinator mode off, unless the person asks for it after --', async () => {
  const { kimakiSetup } = await import('../src/kimaki-setup.ts')
  const plain = await kimakiSetup(config(), hub.paths, { machine: 'laptop', guilds: [], kimaki: '/usr/bin/true', service: false, extraArgs: [] })
  expect(plain.command).toMatch(/ --coordinator false( |$)/)
  const asked = await kimakiSetup(config(), hub.paths, { machine: 'tablet', guilds: [], kimaki: '/usr/bin/true', service: false, extraArgs: ['--coordinator'] })
  expect(asked.command).not.toContain('--coordinator false')
  expect(asked.command).toMatch(/ --coordinator$/)
})

// batch420 C1: the hub gives the machine named "talk" the right to post as the person who spoke in a talk
// room, and "admin" the Admin server. A Kimaki set up under either name would get those rights.
test('kimaki setup refuses the reserved machine names talk and admin, and makes no bot for them', async () => {
  const { kimakiSetup } = await import('../src/kimaki-setup.ts')
  for (const machine of ['talk', 'admin']) {
    await expect(kimakiSetup(config(), hub.paths, { machine, guilds: [], kimaki: '/usr/bin/true', service: false, extraArgs: [] })).rejects.toThrow(/reserved/)
    expect((await hub.hub.store.listBots()).some((b) => b.machine === machine)).toBe(false)
    expect(fs.existsSync(path.join(hub.paths.root, `${machine}.env`))).toBe(false)
  }
})

test('kimaki setup never starts the hub Kimaki through the wrapper that pins the Discord data folder', async () => {
  const { resolveKimaki } = await import('../src/kimaki-setup.ts')
  const dir = fs.mkdtempSync(path.join(hub.paths.root, 'bin-'))
  const wrapper = path.join(dir, 'kimaki')
  fs.writeFileSync(wrapper, "#!/bin/sh\nexport KIMAKI_DATA_DIR='/home/alice/.kimaki'\nexec /usr/bin/node /opt/kimaki/dist/cli.js \"$@\"\n")
  expect(resolveKimaki(wrapper)).toEqual(['/usr/bin/node', '/opt/kimaki/dist/cli.js'])
  fs.writeFileSync(wrapper, "#!/bin/sh\nexport KIMAKI_DATA_DIR='/srv/Sam Smith/.kimaki'\nexec '/srv/Sam Smith/bin/node' '/srv/Sam Smith/kimaki/cli.js' \"$@\"\n")
  expect(resolveKimaki(wrapper)).toEqual(['/srv/Sam Smith/bin/node', '/srv/Sam Smith/kimaki/cli.js'])
  fs.writeFileSync(wrapper, "#!/bin/sh\nexport KIMAKI_DATA_DIR='/home/alice/.kimaki'\nnode cli.js\n")
  expect(() => resolveKimaki(wrapper)).toThrow(/KIMAKI_DATA_DIR/)
  expect(resolveKimaki('/usr/bin/true')).toEqual(['/usr/bin/true'])
})

test('import finds archived threads and --channels keeps to the channels given', async () => {
  const archived = (await rest.call<{ id: string }>('POST', `/channels/${channelId}/threads`, { name: 'old talk', type: 11 })).data!.id
  const said = (await rest.call<{ id: string }>('POST', `/channels/${archived}/messages`, { content: 'from an archived thread' })).data!.id
  await rest.call('PATCH', `/channels/${archived}`, { archived: true })
  const other = (await rest.call<{ id: string }>('POST', `/guilds/${guildId}/channels`, { name: 'elsewhere', type: 0 })).data!.id
  const outside = (await rest.call<{ id: string }>('POST', `/channels/${other}/messages`, { content: 'not this one' })).data!.id
  await importDiscord(rest, config(), hub.paths, { guilds: [guildId], channels: [channelId], log: () => {} })
  expect(await hub.hub.twin.prisma.message.findUnique({ where: { id: said } })).not.toBeNull()
  expect(await hub.hub.twin.prisma.message.findUnique({ where: { id: outside } })).toBeNull()
})

test('thousands of threads are upserted in one write, a thread without guild_id finding its parent in the same request', async () => {
  const { readSecret } = await import('../src/config.ts')
  const token = readSecret(hub.paths.adminToken)
  await hub.hub.mirror.guild(null, '940000000000000001', 'Big server')
  const parent = { id: '940000000000000002', guild_id: '940000000000000001', type: 0, name: 'sessions' }
  const threads = Array.from({ length: 300 }, (_, i) => ({ id: String(940000000000001000n + BigInt(i)), parent_id: parent.id, type: 11, name: `Session ${i}`, thread_metadata: { archived: i % 2 === 0 } }))
  const res = await fetch(`http://127.0.0.1:${hub.hub.port}/admin/mirror/channels`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify([parent, ...threads]) })
  expect(res.status).toBe(200)
  expect(await hub.hub.twin.prisma.channel.count({ where: { parentId: parent.id, guildId: '940000000000000001' } })).toBe(300)
  expect(await hub.hub.twin.prisma.channel.count({ where: { parentId: parent.id, archived: true } })).toBe(150)
})

test('a Discord token file inside the hub folder is refused, so the hub keys are never sent as one', async () => {
  const { discordLogin } = await import('../src/discord/local.ts')
  await expect(discordLogin({ tokenFile: hub.paths.adminToken, stateDir: hub.paths.root })).rejects.toThrow(/inside the hub's folder/)
  await expect(discordLogin({ tokenFile: path.join(hub.paths.root, '..', path.basename(hub.paths.root), 'admin-token'), stateDir: hub.paths.root })).rejects.toThrow(/inside/)
  const outside = path.join(path.dirname(hub.paths.root), `discord-token-${crypto.randomUUID()}`)
  fs.writeFileSync(outside, 'abc.def.ghi', { mode: 0o600 })
  expect(await discordLogin({ tokenFile: outside, stateDir: hub.paths.root })).toEqual({ token: 'abc.def.ghi' })
  fs.rmSync(outside)
})

test('an invitation nobody could follow is refused before a server or a person is made for it', async () => {
  const lone = await startTestHub()
  try {
    // In a process of its own: which hub a command means is settled as it is loaded.
    const said = spawnSync(process.execPath, ['bin/vocorum.js', 'invite', 'sam'], { cwd: path.resolve(import.meta.dirname, '..'), encoding: 'utf8', env: { ...process.env, VOCORUM_DIR: lone.paths.root, HOME: lone.paths.root } })
    expect(said.stderr + said.stdout).toMatch(/only answers on this machine/)
    expect(await lone.hub.store.findGuild('Friends')).toBeFalsy()
    expect(await lone.hub.twin.prisma.user.count({ where: { username: 'sam' } })).toBe(0)
  } finally { await lone.cleanup() }
}, 60_000)
