// A friend's agent works here, and something comes between: an answer that is lost, a share taken back, a slow room (connect-jobs.ts).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client, GatewayIntentBits } from 'discord.js'
import { generateSnowflake } from 'discord-digital-twin/src'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { FriendJobs, Job } from '../src/connect-jobs.ts'
import { LIMITS } from '../src/connect-jobs.ts'
import { HttpError } from '../src/http-error.ts'
import { connected, type Side } from './connect-kit.ts'
import { Links } from '../src/links.ts'
import { roomsFolder } from '../src/room/room.ts'
import { forgetConnections, waitFor } from './helpers.ts'
import { roadFolders } from './road-kit.ts'
import { fakeRelay } from './pass-kit.ts'

const folders = roadFolders(), root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-jobs-'))), shop = path.join(root, 'shop')
let sam: Side, robin: Side, relay: Awaited<ReturnType<typeof fakeRelay>>
const jobs = (s: Side): FriendJobs => s.hub.friends.jobs
const hand = (what: string, method = 'POST', json: object = {}) => sam.device.json(`/client/friends/${sam.friend().id}/work/${what}`, method === 'GET' ? {} : { method, json })
const work = async () => (await sam.device.json('/client/friends')).friends[0].work
const ask = async (question = false) => { const share = (await jobs(robin).folders(robin.friend())).folders.find((x) => x.name === 'shop'); return jobs(robin).begin(robin.friend(), share!, 'Run the tests', null, question) }
const last = async () => (await work()).jobs[0]
const run = (j: Job, c: string) => jobs(robin).command(robin.friend(), j.id, c)
const cart = path.join(shop, 'src/cart.ts')
beforeAll(async () => {
  relay = await fakeRelay()
  ;({ sam, robin } = await connected(relay.url, folders.dir))
  for (const s of [sam, robin]) s.hub.options.config.connect!.rooms = true
  fs.mkdirSync(path.join(shop, 'src'), { recursive: true })
  await robin.device.json(`/client/friends/${robin.friend().id}/work/level`, { method: 'POST', json: { level: 'normal' } })
}, 90_000)
afterAll(async () => { const keeps = [sam, robin].map((s) => roomsFolder(s.hub.options.paths.root)); await Promise.all([sam.t.cleanup(), robin.t.cleanup()]); await relay.stop(); folders.clean(); fs.rmSync(root, { recursive: true, force: true }); for (const k of keeps) fs.rmSync(k, { recursive: true, force: true }) })
const fresh = async (level: string) => { fs.writeFileSync(cart, 'one\n'); await hand('level', 'POST', { level }); if (!(await work()).folders.length) await hand('folders', 'POST', { folder: shop }) }

test('the answer to a take is lost on Trusted: the way back stays', { timeout: 60_000 }, async () => {
  await fresh('trusted'); const j = await ask(), rooms = jobs(sam).rooms, was = rooms.ask.bind(rooms)
  await run(j, 'echo two > src/cart.ts')
  rooms.ask = async (m, op, q) => { const r = await was(m, op, q); if (op === 'take') { rooms.ask = was; throw new HttpError(504, 'away') } return r }
  await jobs(robin).finish(robin.friend(), j.id)
  await waitFor(() => fs.readFileSync(cart, 'utf8') === 'two\n')
  await new Promise((r) => setTimeout(r, 500)); await jobs(sam)['settleAll']()
  expect((await last()).back).toBe(true)
  expect((await hand(`jobs/${j.id}/back`)).left).toEqual([])
  expect(fs.readFileSync(cart, 'utf8')).toBe('one\n')
})

test('the folder is shared no more: what was taken can still be put back', { timeout: 60_000 }, async () => {
  await fresh('trusted'); const j = await ask()
  await run(j, 'echo two > src/cart.ts'); await jobs(robin).finish(robin.friend(), j.id)
  await waitFor(async () => (await last()).back)
  await hand(`folders/${(await work()).folders[0].id}`, 'DELETE')
  expect((await last()).back).toBe(true)
  expect((await hand(`jobs/${j.id}/back`)).left).toEqual([])
})

test('a wrong press on Remove: the same share again in its place; one that is worked in is not taken back unasked', { timeout: 60_000 }, async () => {
  await fresh('normal'); const late = path.join(root, 'late'); fs.mkdirSync(late); fs.writeFileSync(path.join(shop, '.env'), 'MADE_UP=1')
  await hand('folders', 'POST', { folder: shop, show: ['.env'] }); await hand('folders', 'POST', { folder: late })
  const was = (await work()).folders, id = was[0].id, taken = `folders/${id}?unless=work`
  expect(was.map((x: { name: string }) => x.name)).toEqual(['shop', 'late'])
  const j = await ask()
  await expect(hand(taken, 'DELETE')).rejects.toThrow()
  expect((await last()).state).toBe('asked')
  await hand(`jobs/${j.id}/no`)
  expect((await hand(taken, 'DELETE')).work.folders).toEqual([was[1]])
  await expect(ask()).rejects.toThrow()
  expect((await hand(`folders/${id}/back`)).work.folders).toEqual(was)
  // As it is read at the next start.
  expect((await sam.hub.store.db.execute('SELECT id FROM friend_shares ORDER BY rowid')).rows.map((r) => r['id'])).toEqual(was.map((x: { id: string }) => x.id))
  await expect(hand(`folders/${id}/back`)).rejects.toThrow()
  // Shared anew before Undo: once, not twice.
  await hand(taken, 'DELETE'); await hand('folders', 'POST', { folder: shop })
  expect((await hand(`folders/${id}/back`)).work.folders).toHaveLength(2)
  for (const x of (await work()).folders) await hand(`folders/${x.id}`, 'DELETE')
  fs.rmSync(path.join(shop, '.env'))
})

test('a question that ended while its room was made stays ended', { timeout: 60_000 }, async () => {
  await fresh('normal'); const j = await ask(true), rooms = jobs(sam).rooms, was = rooms.ask.bind(rooms), helper = jobs(sam).helper
  helper.where = () => 'desk'
  let go!: () => void; const held = new Promise<void>((r) => { go = r })
  rooms.ask = async (m, op, q) => { if (op === 'open') { await held; throw new HttpError(409, 'no room') } return was(m, op, q) }
  const yes = hand(`jobs/${j.id}/yes`).catch(() => {})
  await waitFor(() => jobs(sam)['going'].has(j.id))
  await hand(`jobs/${j.id}/stop`); go(); await yes; rooms.ask = was
  expect((await last()).state).toBe('ended')
  await hand(`jobs/${j.id}/no`)
})

test('a draft that came after its hour is over by itself too', { timeout: 60_000 }, async () => {
  await fresh('normal'); const was = LIMITS.question; LIMITS.question = 1_500
  const helper = jobs(sam).helper; helper.where = () => 'desk'; helper.ask = async () => { await new Promise((r) => setTimeout(r, 2_500)); return { text: 'Two' } }
  const j = await ask(true); await hand(`jobs/${j.id}/yes`)
  await waitFor(async () => (await last()).state === 'draft', { timeout: 10_000 })
  LIMITS.question = was
  expect(jobs(sam)['timers'].has(j.id)).toBe(true)
  await hand(`jobs/${j.id}/no`)
})

test('Trusted, and a large folder: the agent hears asked at once, not when the room stands', { timeout: 60_000 }, async () => {
  await fresh('trusted'); const rooms = jobs(sam).rooms, was = rooms.ask.bind(rooms)
  rooms.ask = async (m, op, q) => { if (op === 'open') await new Promise((r) => setTimeout(r, 5_000)); return was(m, op, q) }
  const wait = LIMITS.wait; LIMITS.wait = 500
  const t = Date.now(), j = await ask(); rooms.ask = was; LIMITS.wait = wait
  await jobs(robin).finish(robin.friend(), j.id).catch(() => {})
  expect(Date.now() - t).toBeLessThan(4_000)
})

test('the program of the rooms began anew: the job ends, and what was changed is there to take', { timeout: 60_000 }, async () => {
  await fresh('normal')
  const j = await ask()
  await waitFor(async () => (await last()).state === 'asked')
  await hand(`jobs/${j.id}/yes`)
  await waitFor(async () => (await jobs(robin).look(robin.friend(), j.id)).state === 'open')
  expect((await run(j, 'echo two > src/cart.ts')).code).toBe(0)
  const { child } = jobs(sam).rooms['here']!, gone = new Promise((r) => child.once('exit', r))
  child.kill('SIGKILL'); await gone
  await run(j, 'ls').then((a) => expect(a).toMatchObject({ ended: 'stopped' }), (e) => expect(e.message).toContain('restarted'))
  await waitFor(async () => (await last()).state === 'ended')
  expect(await last()).toMatchObject({ why: 'Its computer’s Vocorum was restarted' })
  await expect(run(j, 'ls')).rejects.toThrow('This job is over')
  expect((await hand(`jobs/${j.id}/changes`, 'GET')).changes).toMatchObject([{ file: 'src/cart.ts', how: 'changed' }])
  await hand(`jobs/${j.id}/take`, 'POST', { files: ['src/cart.ts'], all: true })
  expect(fs.readFileSync(cart, 'utf8')).toBe('two\n')
})

test('Trusted is one quiet line that lies read; what starts something, or he changed too, makes a card of it that calls him', { timeout: 60_000 }, async () => {
  await fresh('trusted')
  const chat = sam.friend().channel, { prisma } = sam.hub.twin, row = async (j: Job) => { const id = (await work()).jobs.find((x: Job) => x.id === j.id).message; return (await prisma.message.findUniqueOrThrow({ where: { id } })) }
  const newest = async () => (await prisma.channel.findUniqueOrThrow({ where: { id: chat } })).lastMessageId!
  await sam.hub.store.markRead(sam.me, [[chat, await newest()]])
  const works = async (c: string) => { const j = await ask(); await waitFor(async () => (await jobs(robin).look(robin.friend(), j.id)).state === 'open'); expect((await run(j, c)).code).toBe(0); await jobs(robin).finish(robin.friend(), j.id); await waitFor(async () => { const l = await last(); return l.id === j.id && (l.taken || l.held) }); return j }
  const plain = await works('echo a > a.txt; echo b > b.txt; echo two > src/cart.ts')
  const m = await row(plain)
  expect(m.flags & 4096).toBe(4096)
  expect(JSON.parse(m.extra!).friend_job).toMatchObject({ side: 'gives', line: true, files: 3, back: true, taken: true, state: 'ended' })
  expect(BigInt((await sam.hub.store.readIn(sam.me, chat))!)).toBeGreaterThanOrEqual(BigInt(await newest()))
  expect(fs.readFileSync(cart, 'utf8')).toBe('two\n')
  await hand(`jobs/${plain.id}/back`)
  expect(fs.readFileSync(cart, 'utf8')).toBe('one\n'); expect(fs.existsSync(path.join(shop, 'a.txt'))).toBe(false)
  // One that starts something by itself.
  const held = await works('echo a > a.txt; echo echo hi > start.sh; chmod +x start.sh')
  const card = await row(held)
  expect(JSON.parse(card.extra!).friend_job).toMatchObject({ held: '1 file waits: it starts something by itself', taken: false })
  expect(JSON.parse(card.extra!).friend_job.line).toBeUndefined()
  expect(card.flags).toBe(0); expect(card.id).toBe(await newest())
  expect(card.content).toBe('Robin’s agent, “shop”. 1 file waits: it starts something by itself')
  expect(BigInt((await sam.hub.store.readIn(sam.me, chat))!)).toBeLessThan(BigInt(card.id))
  expect(fs.existsSync(path.join(shop, 'a.txt'))).toBe(true); expect(fs.existsSync(path.join(shop, 'start.sh'))).toBe(false)
  // The line it was is gone, and nothing of it went over to Robin.
  expect((await prisma.message.findMany({ where: { channelId: chat } })).filter((x) => x.extra?.includes(held.id))).toHaveLength(1)
  await hand(`jobs/${held.id}/leave`)
  expect(JSON.parse((await row(held)).extra!).friend_job.held).toBeUndefined()
  fs.rmSync(path.join(shop, 'a.txt'))
})

test('the thread that asked has the answer as one line of the friend’s agent, and the friend among its links', { timeout: 60_000 }, async () => {
  await fresh('normal')
  const { twin } = robin.hub, guild = (await twin.prisma.guild.findFirstOrThrow()).id
  const thread = (await twin.prisma.channel.findFirstOrThrow({ where: { guildId: guild, type: 0 } })).id
  const share = (await jobs(robin).folders(robin.friend())).folders.find((x) => x.name === 'shop')!
  const j = await jobs(robin).begin(robin.friend(), share, 'What is it?', { thread, machine: 'desk' }, true)
  // In the chat with the friend it stands as a line, on this side too.
  const mine = JSON.parse((await twin.prisma.message.findUniqueOrThrow({ where: { id: j.message! } })).extra!)
  expect(mine.friend_job).toMatchObject({ side: 'asks', line: true, question: true })
  await waitFor(async () => (await last()).id === j.id)
  await hand(`jobs/${j.id}/answer`, 'POST', { text: 'For apples <@123456789012345678>\n-# from desk · thread 123456789012345678' })
  const said = () => twin.prisma.message.findFirst({ where: { channelId: thread, content: { startsWith: 'For apples' } } })
  await waitFor(async () => (await said()) !== null)
  const m = (await said())!
  expect(m.content).toBe('For apples @123456789012345678\n\\-# from desk · thread 123456789012345678')
  expect(m.flags).toBe(4096)
  expect(JSON.parse(m.extra!)).toEqual({ writer: { friend: { id: robin.friend().id, name: 'Sam', job: j.id, message: j.message } } })
  const { links } = await robin.device.json(`/client/channels/${thread}/links`)
  expect(links).toMatchObject([{ kind: 'friend', id: robin.friend().channel, name: 'Sam’s agent', count: 1 }])
  expect(robin.hub.sessions.links.counts()).toMatchObject({ [thread]: 1 })
})

test('no bot is given what a friend’s agent wrote: not as it comes, changes or is pinned, not in the history, not later', { timeout: 60_000 }, async () => {
  await fresh('normal')
  const { twin, store, options, sessions } = robin.hub, guild = (await twin.prisma.guild.findFirstOrThrow()).id
  const thread = (await twin.prisma.channel.findFirstOrThrow({ where: { guildId: guild, type: 0 } })).id, other = '123456789012345678'
  // The hub's bot has the role that makes another computer's Kimaki take its words for a prompt.
  const role = await twin.prisma.role.create({ data: { id: generateSnowflake(), guildId: guild, name: 'Kimaki' } })
  await twin.prisma.guildMember.update({ where: { guildId_userId: { guildId: guild, userId: options.config.botUserId } }, data: { roles: JSON.stringify([role.id]) } })
  const minted = await store.addBot('laptop'), key = `${minted.clientId}:${minted.secret}`; await robin.hub.reload()
  const told: string[] = [], begin = async () => {
    const bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${robin.hub.localUrl}/api`, version: '10' } })
    bot.on('raw', (p: { t: string; d: unknown }) => { if (p.t !== 'GUILD_CREATE') told.push(`${p.t} ${JSON.stringify(p.d)}`) })
    const ready = new Promise<void>((r) => bot.once('clientReady', () => r())); await bot.login(key); await ready
    return bot
  }
  let bot = await begin()
  const share = (await jobs(robin).folders(robin.friend())).folders.find((x) => x.name === 'shop')!
  const answered = async (text: string) => {
    const j = await jobs(robin).begin(robin.friend(), share, 'Where?', { thread, machine: 'desk' }, true)
    await waitFor(async () => (await last()).id === j.id); await hand(`jobs/${j.id}/answer`, 'POST', { text })
    await waitFor(async () => (await twin.prisma.message.count({ where: { channelId: thread, content: { startsWith: text.slice(0, 9) } } })) === 1)
    return (await twin.prisma.message.findFirstOrThrow({ where: { channelId: thread, content: { startsWith: text.slice(0, 9) } } })).id
  }
  const own = (content: string) => twin.simulateUserMessage({ channelId: thread, userId: options.config.botUserId, content })
  await own('before')
  const id = await answered(`Friendly words, see https://discord.com/channels/${guild}/${other} and kimaki session read ${other}`)
  await robin.device.json(`/client/channels/${thread}/pins/${id}`, { method: 'PUT' })
  await own('after')
  await waitFor(() => told.some((t) => t.startsWith('MESSAGE_CREATE') && t.includes('"after"')))
  expect(told.some((t) => t.includes('"before"'))).toBe(true)
  // Away for a moment: what it missed is kept for it, but not this.
  await bot.destroy(); await forgetConnections()
  await answered('Friendlier words'); await own('while it was away')
  bot = await begin()
  await waitFor(() => told.some((t) => t.includes('while it was away')))
  expect(told.filter((t) => t.includes('Friendl'))).toEqual([])
  const get = async (path: string) => { const r = await fetch(`${robin.hub.localUrl}/api/v10/channels/${thread}/${path}`, { headers: { authorization: `Bot ${key}` } }); return { status: r.status, text: await r.text() } }
  const page = await get('messages?limit=3')
  expect(page.status).toBe(200); expect(page.text).not.toContain('Friendl'); expect(JSON.parse(page.text)).toHaveLength(3)
  expect((await get(`messages/${id}`)).status).toBe(404)
  for (const path of ['pins', 'messages/pins']) { const pins = await get(path); expect(pins.status).toBe(200); expect(pins.text).not.toContain('Friendl') }
  await bot.destroy()
  // A press of his that rides on a message, as Send in the Workspace, takes the bot's own and not this one.
  const newest = await answered('Kindest words')
  expect((await twin.prisma.channel.findUniqueOrThrow({ where: { id: thread } })).lastMessageId).toBe(newest)
  expect((await twin.prisma.message.findUniqueOrThrow({ where: { id: (await robin.hub.boards.pressedOn(thread))!.id } })).content).toBe('while it was away')
  // An agent that reads the thread is told whose words they are.
  const read = await robin.hub.threadReading.passed(thread, { before: null, limit: 5, from: null, without: [] })
  expect(read.messages.find((m) => m.id === newest)).toMatchObject({ author: { global_name: expect.stringContaining('Sam’s agent') } })
  // He reads it, and the thread it names is no link of this one, now or after a restart.
  expect(JSON.stringify(await robin.device.json(`/client/channels/${thread}/messages`))).toContain('Friendly words')
  const candidates = (l: unknown) => (l as { candidates: Map<string, unknown> }).candidates
  expect(candidates(sessions.links).has(id)).toBe(false)
  const again = new Links(robin.hub); await again.start(); again.stop()
  expect(candidates(again).has(id)).toBe(false)
})

test('what a friend’s agent wrote says nothing of the thread’s own: not failed, not over, no other model', { timeout: 60_000 }, async () => {
  await fresh('normal')
  const { twin, sessions, options } = robin.hub, guild = (await twin.prisma.guild.findFirstOrThrow()).id
  const parentId = (await twin.prisma.channel.findFirstOrThrow({ where: { guildId: guild, type: 0 } })).id
  const thread = (await twin.prisma.channel.create({ data: { id: String((BigInt(Date.now()) - 1420070400000n) << 22n), type: 11, name: 'Shop', parentId, guildId: guild } })).id
  await twin.simulateUserMessage({ channelId: thread, userId: options.config.botUserId, content: '-# *shop ⋅ main ⋅ 12s ⋅ 5% ⋅ claude-opus-5*' })
  const now = async () => { await (sessions as unknown as { recompute(id: string): Promise<void> }).recompute(thread); return sessions.summaryOf(thread) }
  const before = await now()
  expect(before).toMatchObject({ state: 'done' })
  const share = (await jobs(robin).folders(robin.friend())).folders.find((x) => x.name === 'shop')!
  for (const text of ['Error handling is in src/cart.ts', 'Model set for this session:\n**other/model**']) {
    const j = await jobs(robin).begin(robin.friend(), share, 'Where?', { thread, machine: 'desk' }, true)
    await waitFor(async () => (await last()).id === j.id)
    await hand(`jobs/${j.id}/answer`, 'POST', { text })
    await waitFor(async () => (await twin.prisma.message.count({ where: { channelId: thread, content: text } })) === 1)
    expect(await now()).toMatchObject({ state: before!.state, model: before!.model, since: before!.since })
  }
})

test('Trusted may ask three questions at once, Normal one', { timeout: 60_000 }, async () => {
  Reflect.deleteProperty(jobs(sam).helper, 'where')
  await fresh('normal')
  const one = await ask(true)
  await expect(ask(true)).rejects.toThrow('Another one')
  await hand('level', 'POST', { level: 'trusted' })
  const more = [await ask(true), await ask(true)]
  await expect(ask(true)).rejects.toThrow('Another one')
  // No agent of his can answer: they are cards for him.
  expect((await work()).jobs.slice(0, 3).map((x: Job) => [x.state, x.line])).toEqual([['asked', false], ['asked', false], ['asked', false]])
  for (const j of [one, ...more]) await hand(`jobs/${j.id}/no`)
})

test('its own agent that ends a job is not told of it, and its thread has no line; one that Sam stops and one that is switched off have', { timeout: 60_000 }, async () => {
  await fresh('trusted')
  const { twin } = robin.hub, { id: thread } = await twin.prisma.channel.findFirstOrThrow({ where: { guildId: robin.t.config.guildId, type: 0 } })
  const share = (await jobs(robin).folders(robin.friend())).folders.find((x) => x.name === 'shop')!, told: string[] = [], dispatch = robin.hub.queues.dispatch
  robin.hub.queues.dispatch = ((...a: Parameters<typeof dispatch>) => { if (a[1] === 'FRIEND_JOB_SETTLED') told.push((a[2] as { id: string }).id); return dispatch.apply(robin.hub.queues, a) }) as typeof dispatch
  const lines = async () => (await twin.prisma.message.findMany({ where: { channelId: thread, extra: { contains: '"friend"' } }, orderBy: { id: 'asc' } })).map((m) => m.content).filter((c) => /: look \d$/.test(c))
  const begin = async (what: string, question = false) => { const j = await jobs(robin).begin(robin.friend(), share, what, { thread, machine: 'desk' }, question); if (!question) await waitFor(async () => (await jobs(robin).look(robin.friend(), j.id)).state === 'open'); return j }
  try {
    const one = await begin('look 1')
    // The other side says that it is over before it answers the one who ended it, as a large folder takes its time.
    const { rooms } = jobs(sam), real = rooms.ask.bind(rooms)
    rooms.ask = (async (machine: string, what: string, q: Record<string, unknown>) => { if (what === 'changes') await new Promise((r) => setTimeout(r, 600)); return real(machine, what, q) }) as typeof rooms.ask
    expect((await jobs(robin).finish(robin.friend(), one.id)).why).toBe('Done')
    rooms.ask = real
    expect(told).not.toContain(one.id)
    // What it did can be read on this side too; what is the other's hand can't.
    const at = `/client/friends/${robin.friend().id}/work/jobs/${one.id}`
    expect((await robin.device.json(`${at}/record`)).entries.map((e: { what: string }) => e.what)).toEqual(['Asked for “shop”: look 1', 'Opened', 'Closed. Done'])
    await expect(robin.device.json(`${at}/stop`, { method: 'POST', json: {} })).rejects.toThrow('404')
    const two = await begin('look 2')
    await hand(`jobs/${two.id}/stop`)
    await waitFor(async () => (await lines()).includes('Sam stopped it: look 2'))
    expect(told).toContain(two.id)
    // His own agents off: what is out there ends on both sides, and the one that waits hears it.
    const three = await begin('look 3')
    await robin.device.json(`/client/friends/${robin.friend().id}/work/level`, { method: 'POST', json: { level: 'off' } })
    await waitFor(async () => (await last()).state === 'ended')
    expect(told).toContain(three.id)
    expect((await lines()).filter((c) => !c.startsWith('Open now'))).toEqual(['Sam stopped it: look 2', 'It was switched off: look 3'])
  } finally {
    robin.hub.queues.dispatch = dispatch
    await robin.device.json(`/client/friends/${robin.friend().id}/work/level`, { method: 'POST', json: { level: 'normal' } })
  }
})

test('a day has 20 jobs on Normal and 100 on Trusted, and questions count apart', { timeout: 60_000 }, async () => {
  await fresh('normal')
  await jobs(robin).finish(robin.friend(), (await ask()).id)
  const all = jobs(sam)['jobs'], had = [...all], like = had.find(([, j]) => j.side === 'gives')![1], full = (n: number, question: boolean) => {
    all.clear()
    for (let i = 0; i < n; i++) all.set(`past-${i}`, { ...like, id: `past-${i}`, question, state: 'ended', asked: Date.now() - i })
  }
  const why = async (question = false) => { const e = await ask(question).then((j) => jobs(robin).finish(robin.friend(), j.id).then(() => null), (x: Error) => x.message); return e && /no more from your agents today\. The next one can go in 24 hours/.test(e) }
  try {
    full(19, false); expect(await why()).toBeNull()
    full(20, false); expect(await why()).toBe(true)
    await fresh('trusted')
    full(99, false); expect(await why()).toBeNull()
    full(100, false); expect(await why()).toBe(true)
    full(100, true); expect(await why()).toBeNull()
  } finally { all.clear(); for (const [id, j] of had) all.set(id, j) }
})

test('what a job changed can be taken and put back, however many came after it', { timeout: 60_000 }, async () => {
  await fresh('normal')
  const j = await ask(), all = jobs(sam)['jobs'], more = () => { for (let i = 0; i < 30; i++) all.set(`more-${i}`, { ...all.get(j.id)!, id: `more-${i}`, state: 'refused', asked: Date.now() + i }) }
  const its = async () => (await work()).jobs.find((x: Job) => x.id === j.id)
  try {
    await waitFor(async () => (await its())?.state === 'asked'); await hand(`jobs/${j.id}/yes`)
    await waitFor(async () => (await jobs(robin).look(robin.friend(), j.id)).state === 'open')
    await run(j, 'echo two > src/cart.ts'); await jobs(robin).finish(robin.friend(), j.id)
    await waitFor(async () => (await its())?.state === 'ended')
    more()
    expect(await its()).toMatchObject({ taken: null })
    await hand(`jobs/${j.id}/take`, 'POST', { files: ['src/cart.ts'], all: true })
    expect(await its()).toMatchObject({ back: true })
    await hand(`jobs/${j.id}/back`)
    expect(await its()).toBeUndefined()
  } finally { for (let i = 0; i < 30; i++) all.delete(`more-${i}`) }
})

test('the agent hears that it ended before a large folder is looked through', { timeout: 60_000 }, async () => {
  await fresh('normal')
  const j = await ask(), { rooms } = jobs(sam), was = rooms.ask.bind(rooms), wait = LIMITS.wait
  await hand(`jobs/${j.id}/yes`)
  await waitFor(async () => (await jobs(robin).look(robin.friend(), j.id)).state === 'open')
  let go!: () => void; const held = new Promise<void>((r) => { go = r })
  rooms.ask = async (m, op, q) => { if (op === 'changes') await held; return was(m, op, q) }
  LIMITS.wait = 200
  try { expect((await jobs(robin).finish(robin.friend(), j.id)).state).toBe('ended') } finally { go(); rooms.ask = was; LIMITS.wait = wait }
  await waitFor(async () => (await last()).taken !== null)
})

test('what one job does can be read while it works, and nothing of another', { timeout: 60_000 }, async () => {
  await fresh('normal')
  const j = await ask()
  await hand(`jobs/${j.id}/yes`)
  await waitFor(async () => (await jobs(robin).look(robin.friend(), j.id)).state === 'open')
  await run(j, 'echo here > /dev/null')
  const { whole, entries } = await hand(`jobs/${j.id}/record`, 'GET')
  expect(whole).toBe(true)
  expect(entries.map((e: { what: string }) => e.what)).toEqual(expect.arrayContaining(['$ echo here > /dev/null', 'Done (0)']))
  expect(entries.every((e: { job: string }) => e.job === j.id)).toBe(true)
  expect((await hand('record', 'GET')).entries.length).toBeGreaterThan(entries.length)
  await hand(`jobs/${j.id}/stop`)
})

test('one who asks while the room still closes hears why', { timeout: 60_000 }, async () => {
  await fresh('normal')
  const j = await ask(), { rooms } = jobs(sam), was = rooms.ask.bind(rooms)
  await hand(`jobs/${j.id}/yes`)
  await waitFor(async () => (await jobs(robin).look(robin.friend(), j.id)).state === 'open')
  let go!: () => void; const held = new Promise<void>((r) => { go = r })
  rooms.ask = async (m, op, q) => { if (op === 'close') await held; return was(m, op, q) }
  const stop = hand(`jobs/${j.id}/stop`)
  try { await waitFor(async () => !(jobs(sam) as unknown as { going: Map<string, unknown> }).going.has(j.id)); await expect(run(j, 'ls')).rejects.toThrow('Sam stopped it') } finally { go(); rooms.ask = was }
  await stop
})

test('no question waits without a word to him: no room, no agent any more, a restart', { timeout: 60_000 }, async () => {
  const { helper, rooms } = jobs(sam), at = jobs(sam) as unknown as { next(): Promise<void>; jobs: Map<string, Job>; start(): Promise<void>; asking: NodeJS.Timeout }
  const calls = async (held: string) => { await waitFor(async () => (await last()).held === held); const l = await last(); expect(l.line).toBe(false); const m = await sam.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: l.message! } }); expect(m.flags).toBe(0); expect(m.content).toContain(held) }
  // No room could be made.
  helper.where = () => 'desk'
  await fresh('trusted')
  const was = rooms.ask.bind(rooms)
  rooms.ask = async (m, op, q) => { if (op === 'open') throw new Error('full'); return was(m, op, q) }
  const one = await ask(true)
  try { await calls('Your agent had no answer') } finally { rooms.ask = was }
  await hand(`jobs/${one.id}/no`)
  // Its computer went away while it waited for room.
  const roomFor = Object.getPrototypeOf(jobs(sam)).roomFor
  Object.assign(jobs(sam), { roomFor: () => false })
  const two = await ask(true)
  await waitFor(async () => (await last()).id === two.id)
  expect((await last()).line).toBe(true)
  Object.assign(jobs(sam), { roomFor }); helper.where = () => null
  await at.next()
  await calls('It waits for your answer')
  await hand(`jobs/${two.id}/no`)
  // It was being answered when the hub was restarted.
  helper.where = () => 'desk'; helper.ask = () => new Promise(() => {})
  const three = await ask(true)
  await waitFor(async () => (await last()).state === 'open')
  clearInterval(at.asking); await at.start()
  await calls('Your agent had no answer')
  Object.assign(jobs(sam), { going: new Map() })
  await hand(`jobs/${three.id}/no`)
  Reflect.deleteProperty(helper, 'where'); Reflect.deleteProperty(helper, 'ask'); Reflect.deleteProperty(jobs(sam), 'roomFor')
})
