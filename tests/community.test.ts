// An ordinary Discord community into the hub: roles, members with their roles,
// channel permissions, a private thread, a forum, pins, reactions and custom
// emoji come across, forum tags too; what has no place on the hub (stage channels,
// moderation permissions) is reported. A later import never undoes the owner's changes.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { readSecret } from '../src/config.ts'
import { HubAdmin } from '../src/discord/local.ts'
import { DiscordRest } from '../src/discord/rest.ts'
import { pairedDevice, startTestHub } from './helpers.ts'

const G = '1500000000000000000'
const [OWNER, ALICE, BOB, CAROL, BOT] = ['1500000000000000901', '1500000000000000902', '1500000000000000903', '1500000000000000904', '1500000000000000905']
const [MODS, ADMINS] = ['1500000000000000201', '1500000000000000202']
const [CATEGORY, GENERAL, STAFF, FORUM, VOICE, PRIVATE, POST] = ['1500000000000000301', '1500000000000000302', '1500000000000000303', '1500000000000000304', '1500000000000000305', '1500000000000000306', '1500000000000000307']
const EMOJI = '1500000000000000777'
const BIG = 60 * 1024 * 1024 + 3
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4b40000000049454e44ae426082', 'hex')

const user = (id: string, username: string, bot = false) => ({ id, username, global_name: username[0]!.toUpperCase() + username.slice(1), avatar: null, bot })
const message = (id: string, channel: string, author: string, content: string, extra: Record<string, unknown> = {}) => ({ id, channel_id: channel, author: user(author, author === OWNER ? 'owner' : author === ALICE ? 'alice' : 'bob'), content, timestamp: new Date(Number((BigInt(id) >> 22n) + 1420070400000n)).toISOString(), type: 0, attachments: [], embeds: [], ...extra })
const everyone = String(P.VIEW_CHANNEL | P.SEND_MESSAGES | P.READ_MESSAGE_HISTORY)

const routes: Record<string, unknown> = {
  '/users/@me': user('1500000000000000999', 'importer', true),
  [`/users/${OWNER}`]: user(OWNER, 'sam'),
  '/applications/@me': { flags: 1 << 18 },
  [`/guilds/${G}`]: { id: G, name: 'Gardening Club', icon: null, owner_id: OWNER },
  [`/guilds/${G}/channels`]: [
    { id: CATEGORY, type: 4, name: 'Text', position: 0 },
    { id: GENERAL, type: 0, name: 'general', parent_id: CATEGORY, position: 0, rate_limit_per_user: 10 },
    { id: STAFF, type: 0, name: 'staff', parent_id: CATEGORY, position: 1, permission_overwrites: [{ id: G, type: 0, allow: '0', deny: String(P.VIEW_CHANNEL) }, { id: MODS, type: 0, allow: String(P.VIEW_CHANNEL), deny: '0' }] },
    { id: FORUM, type: 15, name: 'questions', position: 2, available_tags: [{ id: '1', name: 'help' }, { id: '2', name: 'solved' }] },
    { id: VOICE, type: 2, name: 'Lounge', parent_id: CATEGORY, position: 3, permission_overwrites: [{ id: G, type: 0, allow: '0', deny: String(P.CONNECT) }, { id: MODS, type: 0, allow: String(P.CONNECT | P.SPEAK), deny: '0' }] },
    { id: '1500000000000000308', type: 13, name: 'Town hall', position: 4 },
  ],
  [`/guilds/${G}/threads/active`]: { threads: [{ id: PRIVATE, type: 12, name: 'plans', parent_id: GENERAL, guild_id: G }, { id: POST, type: 11, name: 'Why are my tomatoes yellow?', parent_id: FORUM, guild_id: G, applied_tags: ['1'] }] },
  [`/guilds/${G}/roles`]: [
    { id: G, name: '@everyone', permissions: everyone, position: 0, color: 0 },
    { id: MODS, name: 'Mods', permissions: String(P.MANAGE_MESSAGES | (1n << 1n)), position: 1, color: 0x2ecc71, hoist: true },
    { id: ADMINS, name: 'Admins', permissions: String(P.ADMINISTRATOR), position: 2, color: 0xe74c3c },
  ],
  [`/guilds/${G}/members`]: [
    { user: user(OWNER, 'owner'), roles: [], joined_at: '2024-01-01T00:00:00Z' },
    { user: user(ALICE, 'alice'), roles: [MODS], nick: 'Al', joined_at: '2024-02-01T00:00:00Z' },
    { user: user(BOB, 'bob'), roles: [], joined_at: '2024-03-01T00:00:00Z' },
    { user: user(CAROL, 'carol'), roles: [ADMINS], joined_at: '2024-04-01T00:00:00Z' },
    { user: user(BOT, 'helper', true), roles: [], joined_at: '2024-05-01T00:00:00Z' },
  ],
  [`/channels/${GENERAL}/messages`]: [
    message('1500000000000001001', GENERAL, OWNER, 'Welcome to the club', { pinned: true }),
    message('1500000000000001002', GENERAL, ALICE, 'Spring planting starts Saturday', { reactions: [{ emoji: { id: null, name: '👍' }, count: 2 }, { emoji: { id: EMOJI, name: 'sprout' }, count: 1 }] }),
  ],
  [`/channels/${STAFF}/messages`]: [message('1500000000000001101', STAFF, ALICE, 'Mods only: the shed key is under the pot')],
  [`/channels/${PRIVATE}/messages`]: [message('1500000000000001201', PRIVATE, ALICE, 'Surprise party for Bob')],
  [`/channels/${POST}/messages`]: [message(POST, POST, BOB, 'They get full sun')],
  [`/channels/${FORUM}/messages`]: [],
  [`/channels/1500000000000001002/reactions/${encodeURIComponent('👍')}`]: [user(ALICE, 'alice'), user(BOB, 'bob')],
  [`/channels/1500000000000001002/reactions/${encodeURIComponent(`sprout:${EMOJI}`)}`]: [user(CAROL, 'carol')],
  [`/channels/${PRIVATE}/thread-members`]: [{ user_id: ALICE }, { user_id: OWNER }],
  [`/guilds/${G}/emojis`]: [{ id: EMOJI, name: 'sprout', animated: false }],
  [`/guilds/${G}/stickers`]: [],
  [`/guilds/${G}/scheduled-events`]: [{ id: '1' }],
}

// What Discord says of one person in the server.
let asked: (id: string) => [number, unknown] = (id) => ((routes[`/guilds/${G}/members`] as Array<{ user: { id: string } }>).some((m) => m.user.id === id) ? [200, { user: { id } }] : [404, { code: 10007, message: 'Unknown Member' }])
let fake: http.Server
let t: Awaited<ReturnType<typeof startTestHub>>
let importDiscord: typeof import('../src/discord/import.ts').importDiscord
let rest: DiscordRest

beforeAll(async () => {
  fake = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === `/emojis/${EMOJI}.png`) return res.writeHead(200, { 'content-type': 'image/png' }).end(PNG)
    // A file past every old cap (25 and 50 MB), sent in pieces as a file server does.
    if (url.pathname === '/files/big.bin') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(BIG) })
      let left = BIG
      const piece = Buffer.alloc(1024 * 1024, 7)
      const more = () => {
        while (left > 0) {
          const n = Math.min(left, piece.length)
          left -= n
          if (!res.write(n === piece.length ? piece : piece.subarray(0, n))) return void res.once('drain', more)
        }
        res.end()
      }
      return more()
    }
    let route = url.pathname.replace(/^\/api\/v10/, '')
    // Reactions: /channels/<c>/messages/<m>/reactions/<emoji> keyed by message.
    route = route.replace(/^\/channels\/\d+\/messages\/(\d+)\/reactions\//, '/channels/$1/reactions/')
    const data = routes[route] ?? routes[decodeURIComponent(route)]
    if (data === undefined && /^\/guilds\/\d+\/members\/\d+$/.test(route)) {
      const [status, body] = asked(route.split('/').pop()!)
      return res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    }
    if (data === undefined) return res.writeHead(route.includes('/threads/archived/') ? 200 : 404, { 'content-type': 'application/json' }).end(route.includes('/threads/archived/') ? '{"threads":[]}' : '{"message":"Unknown"}')
    // Pages: everything fits one page, so ?after= past the end is empty.
    const after = url.searchParams.get('after')
    const list = Array.isArray(data) && after && after !== '0' ? data.filter((item: { id?: string }) => typeof item?.id === 'string' && BigInt(item.id) > BigInt(after)) : data
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(list))
  })
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/api/v10`
  process.env['VOCORUM_DISCORD_API'] = base
  ;({ importDiscord } = await import('../src/discord/import.ts'))
  rest = new DiscordRest('test', base)
  t = await startTestHub()
  t.config.ownerDiscordIds = [OWNER]
})

afterAll(async () => {
  delete process.env['VOCORUM_DISCORD_API']
  await t?.cleanup()
  fake?.close()
})

const config = () => ({ ...t.config, port: t.hub.port })
const sees = async (userId: string, channel: string) => (await t.hub.access.view(userId)).channels.has(channel)

test('a community comes across with its roles, members, permissions, private thread, forum, pins, reactions and emoji', async () => {
  const his = () => t.hub.twin.prisma.user.findUnique({ where: { id: t.config.ownerUserId } }).then((u: any) => u.globalName ?? u.username)
  expect(await his()).toBe('owner')
  const report = await importDiscord(rest, config(), t.paths, { guilds: [G], log: () => {} })
  const c = report.guilds[G]!.community!
  // The owner is called there what Discord calls him, not "owner".
  expect(await his()).toBe('Sam')
  expect(c).toMatchObject({ roles: 3, members: 5, overwrites: 2, private_threads: 1, private_thread_members: 2, reactions: 3, emoji: 1, forum_tags: 2 })
  expect(c.admins.sort()).toEqual(['Carol (@carol)', 'you'])
  const missing = c.not_imported.join('\n')
  expect(missing).not.toContain('forum tags')
  for (const text of ['1 stage channels', 'text chat inside 1 voice channels', 'Kick and ban members', 'slow mode on 1 channels', '1 scheduled events', 'bans, invites']) expect(missing).toContain(text)

  const prisma = t.hub.twin.prisma
  expect((await prisma.role.findUnique({ where: { id: MODS } }))).toMatchObject({ name: 'Mods', guildId: G, hoist: true, color: 0x2ecc71 })
  expect((await prisma.role.findUnique({ where: { id: G } }))?.permissions).toBe(everyone)
  expect(await prisma.guildMember.findUnique({ where: { guildId_userId: { guildId: G, userId: ALICE } } })).toMatchObject({ nick: 'Al', roles: JSON.stringify([MODS]) })
  // The owner's Discord account is the hub owner, never a second person.
  expect(await prisma.user.findUnique({ where: { id: OWNER } })).toBeNull()
  expect((await prisma.message.findUnique({ where: { id: '1500000000000001001' } }))?.authorId).toBe(t.config.ownerUserId)

  // Permissions as on Discord: #staff only for Mods, the private thread only for its members.
  expect(await sees(ALICE, STAFF)).toBe(true)
  expect(await sees(BOB, STAFF)).toBe(false)
  expect(await sees(CAROL, STAFF)).toBe(true)
  expect(await sees(ALICE, PRIVATE)).toBe(true)
  expect(await sees(BOB, PRIVATE)).toBe(false)
  expect(await sees(BOB, POST)).toBe(true)
  // The forum keeps its tags and the post its tags, with Discord's ids.
  const state = await (await pairedDevice(t.hub, 'owner-tags')).json('/client/state')
  expect(state.channels.find((ch: { id: string }) => ch.id === FORUM).available_tags).toEqual([{ id: '1', name: 'help', moderated: false, emoji_id: null, emoji_name: null }, { id: '2', name: 'solved', moderated: false, emoji_id: null, emoji_name: null }])
  expect(state.threads.find((ch: { id: string }) => ch.id === POST).applied_tags).toEqual(['1'])
  // The voice channel comes across with its permissions: everyone sees it, only Mods connect.
  expect(await prisma.channel.findUnique({ where: { id: VOICE } })).toMatchObject({ type: 2, name: 'Lounge', parentId: CATEGORY })
  expect(await sees(BOB, VOICE)).toBe(true)
  expect(await t.hub.access.can(BOB, VOICE, P.CONNECT)).toBe(false)
  expect(await t.hub.access.can(ALICE, VOICE, P.CONNECT | P.SPEAK)).toBe(true)

  expect((await prisma.message.findUnique({ where: { id: '1500000000000001001' } }))?.pinned).toBe(true)
  expect((await prisma.channel.findUnique({ where: { id: POST } }))).toMatchObject({ type: 11, parentId: FORUM })
  const reactions = await prisma.reaction.findMany({ where: { messageId: '1500000000000001002' } })
  expect(reactions.map((r) => `${r.emoji} ${r.userId}`).sort()).toEqual([`<:sprout:${EMOJI}> ${CAROL}`, `👍 ${ALICE}`, `👍 ${BOB}`].sort())

  const owner = await pairedDevice(t.hub)
  const res = await owner.fetch(`/client/emojis/${EMOJI}`)
  expect(res.status).toBe(200)
  expect(crypto.createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex')).toBe(crypto.createHash('sha256').update(PNG).digest('hex'))
  expect(await owner.json(`/client/guilds/${G}/emojis`)).toEqual([{ id: EMOJI, name: 'sprout', animated: false }])
})

test('an imported member pairs with a welcome code and lands in the server with their Discord roles', async () => {
  const { TestDevice } = await import('./helpers.ts')
  // Her network identity (learned at first pairing over the private listener; set here directly).
  await t.hub.store.setProfile(ALICE, { tailscaleLogin: 'alice@example.org' })
  await t.hub.refreshLogins()
  const alice = new TestDevice(t.hub, { 'tailscale-user-login': 'alice@example.org' })
  await alice.pair(await t.hub.store.createPairing("alice's device", { userId: ALICE }))
  const state = await alice.json('/client/state')
  const ids = [...state.channels, ...(state.threads ?? [])].map((c: { id: string }) => c.id)
  expect(ids).toContain(STAFF)
  expect(ids).toContain(PRIVATE)
  expect(state.guilds.map((g: { id: string }) => g.id)).toContain(G)
})

test('a later import adds what is new but never undoes what the owner changed on the hub', async () => {
  const prisma = t.hub.twin.prisma
  await prisma.guildMember.update({ where: { guildId_userId: { guildId: G, userId: ALICE } }, data: { roles: '[]' } })
  await prisma.role.update({ where: { id: MODS }, data: { name: 'Gardeners' } })
  await t.hub.store.setOverwrite(STAFF, { id: G, remove: true })
  t.hub.access.invalidate()
  const report = await importDiscord(rest, config(), t.paths, { guilds: [G], log: () => {} })
  expect(report.guilds[G]!.community!.kept).toEqual({ roles: 3, members: 4, overwrites: 2 })
  expect((await prisma.guildMember.findUnique({ where: { guildId_userId: { guildId: G, userId: ALICE } } }))?.roles).toBe('[]')
  expect((await prisma.role.findUnique({ where: { id: MODS } }))?.name).toBe('Gardeners')
  expect(await sees(BOB, STAFF)).toBe(true)
  expect(await prisma.reaction.count({ where: { messageId: '1500000000000001002' } })).toBe(3)
})

test('who leaves the server on Discord leaves it here, and only on Discord\'s own word', async () => {
  const all = routes[`/guilds/${G}/members`] as Array<{ user: { id: string } }>
  const [GONE, HERE] = ['1500000000000000906', '1500000000000000907']
  const written = routes[`/channels/${GENERAL}/messages`] as unknown[]
  const run = () => importDiscord(rest, config(), t.paths, { guilds: [G], log: () => {} })
  const members = async () => new Set((await t.hub.twin.prisma.guildMember.findMany({ where: { guildId: G } })).map((m) => m.userId))
  const said = asked
  try {
    // Somebody let in on the hub has a place that Discord knows nothing of.
    await t.hub.twin.mirrorUser({ id: HERE, username: 'here' })
    await t.hub.community.letIn(G, HERE)
    // Let in before that was marked, and one of them taken out and put back since.
    const early = async (username: string) => {
      const id = await t.hub.twin.createUser({ username })
      await t.hub.store.createPairing(`${username}'s first device`, { userId: id, ttlMs: 1 })
      await t.hub.twin.addGuildMember({ guildId: G, userId: id })
      return id
    }
    const [EARLY, BACK] = [await early('early'), await early('back')]
    await t.hub.community.removedHere(G, BACK)
    await t.hub.community.comesBack(G, BACK)
    const everybody = [ALICE, BOB, CAROL, HERE, EARLY, BACK]
    // No list, an empty one, and errors about a person: nobody leaves for any of them.
    for (const [list, answer] of [[undefined, () => [500, {}]], [[], () => [403, { code: 50001 }]], [[], () => [404, { code: 10004 }]], [[], () => [404, {}]]] as Array<[unknown, typeof asked]>) {
      if (answer('')[0] === 500) asked = () => [401, {}]
      else asked = answer
      routes[`/guilds/${G}/members`] = list
      await run()
      expect([...(await members())]).toEqual(expect.arrayContaining(everybody))
    }

    // Bob left. Somebody who left long ago wrote here once: their words come across, they do not.
    asked = said
    routes[`/guilds/${G}/members`] = all.filter((m) => m.user.id !== BOB)
    routes[`/channels/${GENERAL}/messages`] = [...written, { ...message('1500000000000001003', GENERAL, GONE, 'I was here'), author: user(GONE, 'gone') }]
    expect(await sees(BOB, GENERAL)).toBe(true)
    await run()
    let now = await members()
    expect([ALICE, CAROL, HERE, EARLY, BACK, BOT, t.config.ownerUserId].every((id) => now.has(id))).toBe(true)
    expect([BOB, GONE].filter((id) => now.has(id))).toEqual([])
    expect(await sees(BOB, GENERAL)).toBe(false)
    expect((await t.hub.twin.prisma.message.findUnique({ where: { id: '1500000000000001003' } }))?.authorId).toBe(GONE)
    expect(await t.hub.twin.prisma.message.count({ where: { authorId: BOB } })).toBe(1)

    // A message of his that is copied later does not bring him back; being in the server again does.
    await t.hub.mirror.message(null, { ...message('1500000000000001004', GENERAL, BOB, 'An old one'), guild_id: G } as never)
    expect((await members()).has(BOB)).toBe(false)
    routes[`/guilds/${G}/members`] = all
    await run()
    expect((await members()).has(BOB)).toBe(true)

    // Taken out on the hub: stays out, though Discord still has him.
    const owner = await pairedDevice(t.hub, 'owner-remover')
    expect((await owner.fetch(`/client/guilds/${G}/members/${BOB}`, { method: 'DELETE' })).status).toBe(200)
    await t.hub.mirror.message(null, { ...message('1500000000000001005', GENERAL, BOB, 'One more'), guild_id: G } as never)
    await run()
    expect((await members()).has(BOB)).toBe(false)
    await t.hub.community.letIn(G, BOB)
    t.hub.access.invalidate()
  } finally {
    asked = said
    routes[`/guilds/${G}/members`] = all
    routes[`/channels/${GENERAL}/messages`] = written
  }
})

test('private threads left on Discord once are left by every later run, the one of all servers too', async () => {
  routes['/users/@me/guilds'] = [{ id: G, name: 'Gardening Club' }]
  const threads = async (options: { guilds: string[] | 'all'; privateThreads?: boolean }) => (await importDiscord(rest, config(), t.paths, { ...options, log: () => {} })).guilds[G]!.threads
  try {
    expect(await threads({ guilds: 'all' })).toBe(2)
    expect(await threads({ guilds: [G], privateThreads: false })).toBe(1)
    expect(await threads({ guilds: 'all' })).toBe(1)
    expect(await threads({ guilds: [G], privateThreads: true })).toBe(2)
    expect(await threads({ guilds: 'all' })).toBe(2)
    // Said for a server the bot is not in yet: it holds from its first run on.
    const later = '1500000000000000001'
    await expect(importDiscord(rest, config(), t.paths, { guilds: [later], privateThreads: false, log: () => {} })).rejects.toThrow()
    expect(JSON.parse(fs.readFileSync(path.join(t.paths.root, 'import', 'private-threads-left.json'), 'utf8'))).toEqual([later])
  } finally {
    delete routes['/users/@me/guilds']
  }
})

test('someone added to a private thread later sees it at once', async () => {
  expect(await sees(BOB, PRIVATE)).toBe(false)
  await t.hub.twin.prisma.threadMember.create({ data: { channelId: PRIVATE, userId: BOB } })
  // What the twin broadcasts when a bot adds a member (PUT /channels/:id/thread-members/:user).
  ;(t.hub.twin as any).server.gateway.broadcast('THREAD_MEMBERS_UPDATE', { id: PRIVATE, guild_id: G, member_count: 3, added_members: [{ id: PRIVATE, user_id: BOB }] })
  await t.hub.events.flush()
  expect(await sees(BOB, PRIVATE)).toBe(true)
})

test('a forum post: a thread whose opening message has its id, only for people who may send there', async () => {
  const owner = await pairedDevice(t.hub, 'owner-forum')
  const made = await owner.json(`/client/channels/${FORUM}/threads`, { method: 'POST', json: { name: 'Best compost?', content: 'Leaves or coffee grounds?' } })
  expect(made.thread).toMatchObject({ type: 11, parent_id: FORUM, name: 'Best compost?' })
  expect(made.message).toMatchObject({ id: made.thread.id, channel_id: made.thread.id, content: 'Leaves or coffee grounds?' })
  expect((await owner.fetch(`/client/channels/${GENERAL}/threads`, { method: 'POST', json: { name: 'x', content: 'y' } })).status).toBe(404)
  expect((await owner.fetch(`/client/channels/${FORUM}/threads`, { method: 'POST', json: { name: '', content: 'y' } })).status).toBe(400)
  // Bob may view the forum but not send there: no post.
  await t.hub.store.setOverwrite(FORUM, { id: G, type: 0, allow: '0', deny: String(P.SEND_MESSAGES) })
  t.hub.access.invalidate()
  await t.hub.store.setProfile(BOB, { tailscaleLogin: 'bob@example.org' })
  await t.hub.refreshLogins()
  const { TestDevice } = await import('./helpers.ts')
  const bob = new TestDevice(t.hub, { 'tailscale-user-login': 'bob@example.org' })
  await bob.pair(await t.hub.store.createPairing("bob's device", { userId: BOB }))
  expect((await bob.fetch(`/client/channels/${FORUM}/threads`, { method: 'POST', json: { name: 'Mine', content: 'hello' } })).status).toBe(403)
})

test('people not joined yet are marked pending, and only the owner can welcome them, from a device', async () => {
  const owner = await pairedDevice(t.hub, 'owner-welcome')
  const state = await owner.json('/client/state')
  const pending = (id: string) => state.users.find((u: { id: string }) => u.id === id)?.pending ?? false
  expect(pending(CAROL)).toBe(true)
  expect(pending(ALICE)).toBe(false)
  expect(pending(t.config.ownerUserId)).toBe(false)
  const first = await owner.json(`/client/users/${CAROL}/welcome`, { method: 'POST', json: {} })
  expect(first).toMatchObject({ code: expect.stringMatching(/^[A-Z0-9]{10}$/) })
  const second = await owner.json(`/client/users/${CAROL}/welcome`, { method: 'POST', json: {} })
  // A new code replaces the old one.
  expect(await t.hub.store.pairingState(first.code)).toBe('expired')
  expect(await t.hub.store.pairingState(second.code)).toBe('ready')
  expect((await owner.fetch(`/client/users/${ALICE}/welcome`, { method: 'POST', json: {} })).status).toBe(409)
  const { TestDevice } = await import('./helpers.ts')
  const alice = new TestDevice(t.hub, { 'tailscale-user-login': 'alice@example.org' })
  await alice.pair(await t.hub.store.createPairing("alice's second", { userId: ALICE }))
  expect((await alice.fetch(`/client/users/${CAROL}/welcome`, { method: 'POST', json: {} })).status).toBe(403)
})

test('a thread an agent of the hub works in takes what else Discord has in it; the machine bot\'s copy of the agent\'s replies stays out', async () => {
  const prisma = t.hub.twin.prisma
  const at = (ms: number) => String(BigInt(ms - 1_420_070_400_000) << 22n)
  // BOT is the machine's Discord bot: it posts the agent's replies on Discord, and a script posts with its token too.
  await t.hub.mirror.machineBot('desktop', { discord_user_id: BOT, name: 'helper' })
  ;(routes[`/channels/${POST}/messages`] as unknown[]).push(message('1500000000000002001', POST, ALICE, 'Try watering less'))
  await t.hub.twin.simulateUserMessage({ channelId: PRIVATE, userId: t.config.botUserId, content: `The seeds are in, <@${t.config.ownerUserId}>.` })
  const now = Date.now()
  const reply = at(now + 1_000), script = at(now + 2 * 3_600_000), person = at(now + 2 * 3_600_000 + 1_000)
  ;(routes[`/channels/${PRIVATE}/messages`] as unknown[]).push(
    message(reply, PRIVATE, BOT, `The seeds are in, <@${OWNER}>.`, { author: user(BOT, 'helper', true) }),
    message(script, PRIVATE, BOT, 'Daily total: 5,078', { author: user(BOT, 'helper', true) }),
    message(person, PRIVATE, BOB, 'Nice'),
  )
  const lines: string[] = []
  const report = await importDiscord(rest, config(), t.paths, { guilds: [G], log: (line) => lines.push(line) })
  expect(report.guilds[G]!.live_threads).toBe(1)
  expect(await prisma.message.findUnique({ where: { id: '1500000000000002001' } })).not.toBeNull()
  // The agent's reply is on the hub once (the hub's own); the script's post and the person's come across.
  expect(await prisma.message.findUnique({ where: { id: reply } })).toBeNull()
  expect((await prisma.message.findUnique({ where: { id: script } }))?.content).toBe('Daily total: 5,078')
  expect((await prisma.message.findUnique({ where: { id: person } }))?.content).toBe('Nice')
  expect(report.guilds[G]!.gaps).toEqual({})
  // A second run brings nothing twice.
  const again = await importDiscord(rest, config(), t.paths, { guilds: [G], log: () => {} })
  expect(again.guilds[G]!.messages_created).toBe(0)
})

test('what a thread said before its agent answered in it here still comes', async () => {
  // Both sides work together before the history is read: the thread has its newest words here, and nothing of the time before.
  const OLD = '1500000000000004000', early = '1500000000000004001', reply = '1500000000000004002'
  const active = routes[`/guilds/${G}/threads/active`] as { threads: unknown[] }
  active.threads.push({ id: OLD, type: 11, name: 'Water the roof', parent_id: GENERAL, guild_id: G })
  const admin = { authorization: `Bearer ${readSecret(t.paths.adminToken)}`, 'content-type': 'application/json' }
  const add = await fetch(`${t.hub.localUrl}/admin/mirror/channels`, { method: 'POST', headers: admin, body: JSON.stringify([{ id: OLD, guild_id: G, type: 11, name: 'Water the roof', parent_id: GENERAL }]) })
  expect(add.status).toBe(200)
  const said = message(String(BigInt(Date.now() - 1_420_070_400_000) << 22n), OLD, ALICE, 'And today?')
  expect((await fetch(`${t.hub.localUrl}/admin/mirror/messages`, { method: 'POST', headers: admin, body: JSON.stringify([said]) })).status).toBe(200)
  await t.hub.twin.simulateUserMessage({ channelId: OLD, userId: t.config.botUserId, content: 'It rains today' })
  routes[`/channels/${OLD}/messages`] = [message(early, OLD, ALICE, 'How much water does the roof need?'), message(reply, OLD, BOT, 'Ten litres', { author: user(BOT, 'helper', true) }), said]
  const report = await importDiscord(rest, config(), t.paths, { guilds: [G], log: () => {} })
  const here = async () => (await t.hub.twin.prisma.message.findMany({ where: { channelId: OLD }, orderBy: { id: 'asc' } })).map((m) => m.content)
  expect(await here()).toEqual(['How much water does the roof need?', 'Ten litres', 'And today?', 'It rains today'])
  expect(report.guilds[G]!.gaps).toEqual({})
  expect((await importDiscord(rest, config(), t.paths, { guilds: [G], log: () => {} })).guilds[G]!.messages_created).toBe(0)
})

test('an answer from just before the move comes, one given since then stands here once', async () => {
  // The hub's Kimaki runs on Discord since a minute; the agent has answered there, and its answer is not here yet.
  const at = (ms: number) => String(BigInt(Date.now() - ms - 1_420_070_400_000) << 22n)
  const THREAD = at(200_000), before = at(90_000), since = at(30_000), asked = at(31_000)
  const active = routes[`/guilds/${G}/threads/active`] as { threads: unknown[] }
  active.threads.push({ id: THREAD, type: 11, name: 'Count the bees', parent_id: GENERAL, guild_id: G })
  fs.writeFileSync(path.join(t.paths.root, 'discord-side.json'), JSON.stringify({ stage: 'history', bot: { id: BOT, name: 'helper' }, since: Date.now() - 60_000 }))
  routes[`/channels/${THREAD}/messages`] = [message(before, THREAD, BOT, 'Four hives', { author: user(BOT, 'helper', true) }), message(asked, THREAD, ALICE, 'And bees?'), message(since, THREAD, BOT, 'Many', { author: user(BOT, 'helper', true) })]
  // The question came over by itself, and was answered here a moment ago.
  const admin = { authorization: `Bearer ${readSecret(t.paths.adminToken)}`, 'content-type': 'application/json' }
  expect((await fetch(`${t.hub.localUrl}/admin/mirror/channels`, { method: 'POST', headers: admin, body: JSON.stringify([{ id: THREAD, guild_id: G, type: 11, name: 'Count the bees', parent_id: GENERAL }]) })).status).toBe(200)
  await t.hub.twin.simulateUserMessage({ channelId: THREAD, userId: t.config.botUserId, content: 'Many, here' })
  const here = async () => (await t.hub.twin.prisma.message.findMany({ where: { channelId: THREAD }, orderBy: { id: 'asc' } })).map((m) => m.content)
  await importDiscord(rest, config(), t.paths, { guilds: [G], log: () => {} })
  expect(await here()).toEqual(['Four hives', 'And bees?', 'Many, here'])
  active.threads.pop()
  fs.rmSync(path.join(t.paths.root, 'discord-side.json'))
})

test('a post of the machine bot stays out only when the hub has that very message; what the hub never got comes across once', async () => {
  const LIVE = '1500000000000000309'
  ;(routes[`/guilds/${G}/threads/active`] as { threads: unknown[] }).threads.push({ id: LIVE, type: 11, name: 'watering', parent_id: GENERAL, guild_id: G })
  const at = (ms: number) => String(BigInt(Math.floor(ms) - 1_420_070_400_000) << 22n)
  const start = Date.now() - 3_600_000
  const discord: unknown[] = (routes[`/channels/${LIVE}/messages`] = [])
  const posted = (seconds: number, content: string) => {
    const id = at(start + seconds * 1000)
    discord.push(message(id, LIVE, BOT, content, { author: user(BOT, 'helper', true) }))
    return id
  }
  const here = async (seconds: number, content: string, authorId = t.config.botUserId) => {
    await t.hub.twin.mirrorMessage({ id: at(start + seconds * 1000), channelId: LIVE, authorId, content, timestamp: new Date(start + seconds * 1000) }, { quiet: true })
  }
  await t.hub.mirror.channel(null, { id: LIVE, guild_id: G, type: 11, name: 'watering', parent_id: GENERAL })
  // Before the hub's agent was there.
  posted(0, 'The pump is mended and both beds are wet.')
  posted(10, 'ok'); posted(20, 'ok'); posted(30, 'ok')
  // From here on both sides have it.
  await here(31, 'ok')
  posted(40, '-# » **owner (Vocorum):** And the roses?')
  await here(39, 'And the roses?', t.config.ownerUserId)
  const long = Array.from({ length: 60 }, (_, i) => `Rose ${i + 1} stands in the sun and has had its water today.`)
  posted(50, long.slice(0, 30).join('\n')); posted(51, long.slice(30).join('\n'))
  await here(51.5, long.join('\n'))
  posted(60, '-# *41s ⋅ 12% ⋅ big-model*')
  await here(61, '-# *42s ⋅ 12% ⋅ big-model*')
  const run = async () => (await importDiscord(rest, config(), t.paths, { guilds: [G], log: () => {} })).guilds[G]!
  const came = async () => (await t.hub.twin.prisma.message.findMany({ where: { channelId: LIVE, authorId: BOT }, orderBy: { id: 'asc' } })).map((m) => m.content)
  expect((await run()).gaps).toEqual({})
  expect(await came()).toEqual(['The pump is mended and both beds are wet.', 'ok', 'ok'])
  expect((await run()).messages_created).toBe(0)

  // A post so new that the hub's bot may still be drawing it waits, also when something newer came across meanwhile.
  const drawnSoon = posted(3595, 'The hose is rolled up.')
  const neverDrawn = posted(3596, 'The gate is shut.')
  discord.push(message(at(start + 3597_000), LIVE, ALICE, 'Thanks!'))
  expect(await run()).toMatchObject({ messages_created: 1, waiting: 2 })
  await here(3598, 'The hose is rolled up.')
  const real = Date.now
  const later = vi.spyOn(Date, 'now').mockImplementation(() => real() + 600_000)
  try {
    expect(await run()).toMatchObject({ messages_created: 1 })
  } finally {
    later.mockRestore()
  }
  expect(await t.hub.twin.prisma.message.findUnique({ where: { id: drawnSoon } })).toBeNull()
  expect((await t.hub.twin.prisma.message.findUnique({ where: { id: neverDrawn } }))?.content).toBe('The gate is shut.')
  expect((await run()).messages_created).toBe(0)
})

test('an answer somebody deleted here does not come back from its copy on Discord', async () => {
  const DEL = '1500000000000000311'
  const active = routes[`/guilds/${G}/threads/active`] as { threads: unknown[] }
  active.threads.push({ id: DEL, type: 11, name: 'mulch', parent_id: GENERAL, guild_id: G })
  await t.hub.mirror.channel(null, { id: DEL, guild_id: G, type: 11, name: 'mulch', parent_id: GENERAL })
  const at = (ms: number) => String(BigInt(Math.floor(ms) - 1_420_070_400_000) << 22n)
  const start = Date.now() - 3_600_000
  const bot = { author: user(BOT, 'helper', true) }
  routes[`/channels/${DEL}/messages`] = [message(at(start), DEL, BOT, 'The mulch is down.', bot), message(at(start + 60000), DEL, BOT, 'The path is swept.', bot)]
  const ids = [at(start + 1000), at(start + 61000)]
  for (const [i, content] of ['The mulch is down.', 'The path is swept.'].entries()) await t.hub.twin.mirrorMessage({ id: ids[i]!, channelId: DEL, authorId: t.config.botUserId, content, timestamp: new Date(start + i * 60000 + 1000) }, { quiet: true })
  const run = async () => (await importDiscord(rest, config(), t.paths, { guilds: [G], log: () => {} })).guilds[G]!
  expect((await run()).messages_created).toBe(0)
  const phone = await pairedDevice(t.hub, 'deleter')
  const res = await phone.fetch(`/client/channels/${DEL}/messages/${ids[0]}`, { method: 'DELETE' })
  expect(res.status).toBeLessThan(300)
  expect((await run()).messages_created).toBe(0)
  active.threads.pop()
})

test('a run that is cut off keeps what waited in the one before; an old archive brings no answer twice', async () => {
  const CUT = '1500000000000000310'
  const active = routes[`/guilds/${G}/threads/active`] as { threads: unknown[] }
  active.threads.push({ id: CUT, type: 11, name: 'pruning', parent_id: GENERAL, guild_id: G })
  await t.hub.mirror.channel(null, { id: CUT, guild_id: G, type: 11, name: 'pruning', parent_id: GENERAL })
  const at = (ms: number) => String(BigInt(Math.floor(ms) - 1_420_070_400_000) << 22n)
  const start = Date.now() - 3_600_000
  const bot = { author: user(BOT, 'helper', true) }
  const here = async (seconds: number, content: string) => {
    await t.hub.twin.mirrorMessage({ id: at(start + seconds * 1000), channelId: CUT, authorId: t.config.botUserId, content, timestamp: new Date(start + seconds * 1000) }, { quiet: true })
  }
  const old = message(at(start), CUT, BOT, 'The apple tree is pruned.', bot)
  const discord: unknown[] = (routes[`/channels/${CUT}/messages`] = [old])
  await here(1, 'The apple tree is pruned.')
  const archive = path.join(t.paths.root, 'archive')
  fs.mkdirSync(path.join(archive, G), { recursive: true })
  fs.writeFileSync(path.join(archive, G, `${CUT}.jsonl`), `${JSON.stringify(old)}\n`)
  const run = async (from = rest, more = {}) => (await importDiscord(from, config(), t.paths, { guilds: [G], log: () => {}, ...more })).guilds[G]!
  expect((await run(rest, { archive })).messages_created).toBe(0)

  const waits = at(start + 3595_000), late = at(start + 3595_000 + 600_000)
  discord.push(message(waits, CUT, BOT, 'The pear tree too.', bot), message(at(start + 3596_000), CUT, ALICE, 'Lovely'))
  expect(await run()).toMatchObject({ messages_created: 1, waiting: 1 })
  // The next run ends before it wrote anything, with another new post there.
  discord.push(message(late, CUT, BOT, 'And the plum.', bot))
  const real = Date.now
  const later = vi.spyOn(Date, 'now').mockImplementation(() => real() + 600_000)
  const write = HubAdmin.prototype.call
  const cut = vi.spyOn(HubAdmin.prototype, 'call').mockImplementation(function (this: HubAdmin, method, url, body) {
    if (url === '/admin/mirror/messages' && JSON.stringify(body).includes('The pear tree too.')) return Promise.reject(new Error('The hub ended'))
    return write.call(this, method, url, body) as never
  })
  try {
    await expect(run()).rejects.toThrow('The hub ended')
    cut.mockRestore()
    expect(await run()).toMatchObject({ messages_created: 1, waiting: 1 })
  } finally {
    cut.mockRestore()
    later.mockRestore()
  }
  expect((await t.hub.twin.prisma.message.findUnique({ where: { id: waits } }))?.content).toBe('The pear tree too.')
  active.threads.pop()
})

test('a file of any size comes across from Discord whole, never read into memory at once', async () => {
  const base = process.env['VOCORUM_DISCORD_API']!
  routes['/attachments/refresh-urls'] = { refreshed_urls: [] }
  const file = { id: '1500000000000003001', filename: 'big.bin', size: BIG, url: `${new URL(base).origin}/files/big.bin` }
  ;(routes[`/channels/${GENERAL}/messages`] as unknown[]).push(message('1500000000000003002', GENERAL, ALICE, 'the whole recording', { attachments: [file] }))
  const report = await importDiscord(rest, config(), t.paths, { guilds: [G], log: () => {} })
  expect(report.guilds[G]!.files_failed).toBe(0)
  const row = await t.hub.store.getAttachment('1500000000000003001')
  expect(row?.size).toBe(BIG)
  // Nothing left behind in the job's folder.
  expect(fs.readdirSync(path.join(t.paths.root, 'import')).filter((name) => name.startsWith('file-'))).toEqual([])
})
