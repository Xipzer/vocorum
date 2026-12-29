// Message fields that must survive a reload, not only show live: forwards,
// polls, stickers, interaction metadata, mentions, locked threads, image
// sizes; and the page policy that lets Discord media and players load.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { AttachmentBuilder, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { imageSize } from '../src/attachments.ts'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'
import { P } from '../src/access.ts'

const OWNER_DISCORD = '900000000000000002'
const GUILD = '910000000000000002'
let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let token = ''
let phone: TestDevice
let general: TextChannel
// A 3x2 PNG header.
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000030000000208060000000000', 'hex')

beforeAll(async () => {
  t = await startTestHub()
  await t.hub.stop()
  t.config = initHub(t.paths, { ownerDiscordIds: [OWNER_DISCORD] })
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: `${t.paths.root}/web` })
  await t.hub.start()
  const minted = await t.hub.store.addBot('desktop')
  token = `${minted.clientId}:${minted.secret}`
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(token)
  await ready
  phone = await pairedDevice(t.hub)
  const state = await phone.json('/client/state')
  general = (await bot.channels.fetch(state.channels.find((c: { name: string }) => c.name === 'general').id)) as TextChannel
})

afterAll(async () => {
  await bot.destroy()
  await t.cleanup()
})

const load = async (channelId: string, id: string) => (await phone.json(`/client/channels/${channelId}/messages`)).messages.find((m: { id: string }) => m.id === id)

test('image sizes are read from the file header', () => {
  expect(imageSize(PNG)).toEqual({ width: 3, height: 2 })
  expect(imageSize(Buffer.from('474946383961050007000000', 'hex'))).toEqual({ width: 5, height: 7 })
  // JPEG: SOI, APP0 (length 4), SOF0 with height 9, width 11.
  expect(imageSize(Buffer.from('ffd8ffe00004aaaaffc0001108000900' + '0b03', 'hex'))).toEqual({ width: 11, height: 9 })
  expect(imageSize(Buffer.from('not an image'))).toEqual({ width: null, height: null })
})

test('the size of a photo is the one it is seen in; HEIC, AVIF and drawings have one too', () => {
  const box = (kind: string, ...parts: (string | Buffer)[]) => { const body = Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p))), head = Buffer.alloc(8); head.writeUInt32BE(body.length + 8); head.write(kind, 4, 'latin1'); return Buffer.concat([head, body]) }
  const u32 = (...all: number[]) => Buffer.concat(all.map((n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }))
  const heif = (brand: string, ...props: Buffer[]) => Buffer.concat([box('ftyp', brand, u32(0), 'mif1'), box('meta', u32(0), box('iprp', box('ipco', ...props)))])
  const ispe = (w: number, h: number) => box('ispe', u32(0, w, h))
  // Tiles of 512, the photo, its small copy; and a quarter's turn.
  expect(imageSize(heif('heic', ispe(512, 512), ispe(4032, 3024), ispe(320, 240)))).toEqual({ width: 4032, height: 3024 })
  expect(imageSize(heif('heic', ispe(512, 512), ispe(4032, 3024), box('irot', Buffer.from([3])))) ).toEqual({ width: 3024, height: 4032 })
  expect(imageSize(heif('avif', ispe(1600, 1200)))).toEqual({ width: 1600, height: 1200 })
  // JPEG with Exif's Orientation (6: lying, to be turned), then SOF0 with height 9, width 11.
  const jpeg = (orientation: string) => Buffer.from('ffd8' + 'ffe10022457869660000' + '4d4d002a00000008' + '0001' + '011200030000000100' + orientation + '0000' + '00000000' + 'ffc00011080009000b03', 'hex')
  expect(imageSize(jpeg('06'))).toEqual({ width: 9, height: 11 })
  expect(imageSize(jpeg('01'))).toEqual({ width: 11, height: 9 })
  const drawing = (text: string) => imageSize(Buffer.from(text))
  expect(drawing('<?xml version="1.0"?>\n<!-- a > b -->\n<svg width="12.4px" height="7">')).toEqual({ width: 12, height: 7 })
  expect(drawing('<svg width="100%" viewBox="0 0 30 40">')).toEqual({ width: 30, height: 40 })
  expect(drawing('<html><svg width="3" height="3">')).toEqual({ width: null, height: null })
})

test('a local ballot replaces, retries and withdraws without double counting', async () => {
  for (const allowMultiselect of [false, true]) {
    const poll = await general.send({ poll: { question: { text: 'When?' }, answers: [{ text: 'Today' }, { text: 'Tomorrow' }], duration: 1, allowMultiselect } })
    const path = `/client/channels/${general.id}/messages/${poll.id}/poll`
    const vote = (answers: number[]) => phone.json(path, { method: 'PUT', json: { answers } })
    await expect(vote([3])).rejects.toThrow('400')
    await expect(vote([1, 1])).rejects.toThrow('400')
    if (!allowMultiselect) await expect(vote([1, 2])).rejects.toThrow('400')
    await Promise.all([vote([1]), vote([1])])
    expect((await load(general.id, poll.id)).poll.results.answer_counts[0]).toEqual({ id: 1, count: 1, me_voted: true })
    await vote(allowMultiselect ? [1, 2] : [2])
    expect((await phone.json(path)).results.answer_counts).toEqual([{ id: 1, count: Number(allowMultiselect), me_voted: allowMultiselect }, { id: 2, count: 1, me_voted: true }])
    await vote([])
    expect((await load(general.id, poll.id)).poll.results.answer_counts.map((a: { count: number }) => a.count)).toEqual([0, 0])
  }
})

test('poll totals are shared, selections are private and a revoked viewer cannot finish a vote or read', async () => {
  const guild = `/client/guilds/${t.config.guildId}`
  const invite = await phone.json(`${guild}/invites`, { method: 'POST', json: { username: 'poll_reader' } })
  const login = 'poll-reader@example.test'
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  const peer = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await peer.pair(invite.code)
  const poll = await general.send({ poll: { question: { text: 'Time?' }, answers: [{ text: 'Today' }, { text: 'Tomorrow' }], duration: 1, allowMultiselect: true } })
  const path = `/client/channels/${general.id}/messages/${poll.id}/poll`
  const vote = (answers: number[]) => ({ method: 'PUT', json: { answers } })
  const results = async (reader: TestDevice) => (await reader.json(path)).results.answer_counts
  await phone.json(path, vote([1, 2]))
  await peer.json(path, vote([2]))
  const expected = (mine: boolean) => [{ id: 1, count: 1, me_voted: mine }, { id: 2, count: 2, me_voted: true }]
  expect(await results(phone)).toEqual(expected(true))
  expect(await results(peer)).toEqual(expected(false))
  const store = t.hub.store, counts = store.pollCounts.bind(store)
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let waiting = 0
  const gate = vi.spyOn(store, 'pollCounts').mockImplementation(async (ids, user) => {
    const rows = await counts(ids, user)
    if (ids.includes(poll.id) && user === invite.user.id) {
      if (++waiting === 2) entered.resolve()
      await release.promise
    }
    return rows
  })
  try {
    const read = peer.fetch(path), write = peer.fetch(path, vote([1]))
    await entered.promise
    await phone.json(`/client/channels/${general.id}/permissions/${invite.user.id}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
    release.resolve()
    for (const answer of await Promise.all([read, write, peer.fetch(path)])) {
      expect.soft([403, 404]).toContain(answer.status)
      expect.soft(await answer.text()).not.toContain('answer_counts')
    }
    expect(await results(phone)).toEqual(expected(true))
  } finally { release.resolve(); gate.mockRestore() }
})

test('expired and finalised polls preserve their ballots and reject replacement and withdrawal', async () => {
  for (const final of [true, false]) {
    const poll = await general.send({ poll: { question: { text: 'Time?' }, answers: [{ text: 'Today' }, { text: 'Tomorrow' }], duration: 1, allowMultiselect: false } })
    const path = `/client/channels/${general.id}/messages/${poll.id}/poll`
    const vote = (answers: number[]) => phone.fetch(path, { method: 'PUT', json: { answers } })
    expect((await vote([1])).status).toBe(200)
    const messages = t.hub.twin.prisma.message
    const row = await messages.findUniqueOrThrow({ where: { id: poll.id } })
    const extra = JSON.parse(row.extra!)
    if (final) extra.poll.results = { is_finalized: true, answer_counts: [] }
    else extra.poll.expiry = new Date(0).toISOString()
    // Close after the request has loaded its original message and counted votes.
    const store = t.hub.store, counts = store.pollCounts.bind(store)
    const gate = vi.spyOn(store, 'pollCounts').mockImplementationOnce(async (ids, user) => {
      const result = await counts(ids, user)
      await messages.update({ where: { id: poll.id }, data: { extra: JSON.stringify(extra) } })
      return result
    })
    try { expect((await vote([2])).status).toBe(409) } finally { gate.mockRestore() }
    for (const answers of [[2], []]) expect((await vote(answers)).status).toBe(409)
    expect((await phone.json(path)).results.answer_counts[0]).toEqual({ id: 1, count: 1, me_voted: true })
  }
})

test('bot uploads, polls and forwards, and mentions survive a reload', async () => {
  const image = await general.send({ content: `<@${t.config.ownerUserId}> chart`, files: [new AttachmentBuilder(PNG, { name: 'chart.png' })] })
  const loaded = await load(general.id, image.id)
  expect(loaded.attachments[0]).toMatchObject({ width: 3, height: 2 })
  expect(loaded.mentions.map((u: { id: string }) => u.id)).toEqual([t.config.ownerUserId])

  const poll = await general.send({ poll: { question: { text: 'Ship it?' }, answers: [{ text: 'Yes' }, { text: 'No' }], duration: 1, allowMultiselect: false } })
  expect((await load(general.id, poll.id)).poll).toMatchObject({ question: { text: 'Ship it?' }, answers: [{ answer_id: 1 }, { answer_id: 2 }] })

  const forward = await image.forward(general)
  expect((await load(general.id, forward.id)).message_snapshots[0].message.content).toContain('chart')
})

test('mirrored Discord fields are kept: forwards, polls, stickers, who used a command; locked threads stay locked', async () => {
  const put = (path: string, body: unknown) => fetch(`${t.hub.localUrl}/hub/mirror${path}`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  await put(`/guilds/${GUILD}`, { name: 'Side Projects' })
  await put('/channels/920000000000000020', { guild_id: GUILD, type: 0, name: 'log' })
  await put('/channels/930000000000000020', { guild_id: GUILD, type: 11, name: 'read only', parent_id: '920000000000000020', thread_metadata: { locked: true, archived: true } })
  const thread = (await phone.json('/client/state')).threads.find((c: { id: string }) => c.id === '930000000000000020')
  expect(thread.thread_metadata).toMatchObject({ locked: true, archived: true })
  await put('/messages/940000000000000020', {
    channel_id: '920000000000000020',
    author: { id: '960000000000000002', username: 'Desktop PC', bot: true },
    content: '',
    message_snapshots: [{ message: { content: 'forwarded text' } }],
    sticker_items: [{ id: '1', name: 'wave', format_type: 1 }],
    poll: { question: { text: 'Mirror' }, answers: [{ answer_id: 1, poll_media: { text: 'Yes' } }, { answer_id: 2, poll_media: { text: 'No' } }], expiry: null, results: { is_finalized: false, answer_counts: [{ id: 1, count: 4, me_voted: true }] } },
    interaction_metadata: { id: '5', type: 2, user: { id: OWNER_DISCORD, username: 'owner' }, name: 'model' },
  })
  const message = await load('920000000000000020', '940000000000000020')
  expect(message.message_snapshots[0].message.content).toBe('forwarded text')
  expect(message.sticker_items[0].name).toBe('wave')
  expect(message.interaction_metadata.name).toBe('model')
  const path = `/client/channels/${message.channel_id}/messages/${message.id}/poll`
  expect((await phone.fetch(path, { method: 'PUT', json: { answers: [1] } })).status).toBe(403)
  expect((await phone.json(path)).results.answer_counts[0]).toEqual({ id: 1, count: 4, me_voted: false })
})

test('the app may load Discord media and YouTube or Vimeo players, nothing else from outside', async () => {
  const csp = (await phone.fetch('/')).headers.get('content-security-policy')!
  expect(csp).toContain('img-src \'self\' data: blob: https://cdn.discordapp.com https://media.discordapp.net')
  expect(csp).toContain("frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com")
  expect(csp).not.toMatch(/img-src[^;]* https:(;| )/)
})

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

test.skipIf(!hasFfmpeg)('uploaded videos store their width and height', async () => {
  const video = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:duration=0.2', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'])
  const form = new FormData()
  form.append('file', new Blob([video], { type: 'video/mp4' }), 'clip.mp4')
  const upload = await phone.json('/client/uploads', { method: 'POST', body: form })
  expect(upload).toMatchObject({ width: 320, height: 180 })
  // Not a video: no size, and ffprobe is never asked to guess the format.
  const other = new FormData()
  other.append('file', new Blob([video], { type: 'application/octet-stream' }), 'clip.bin')
  expect(await phone.json('/client/uploads', { method: 'POST', body: other })).toMatchObject({ width: null, height: null })
})

test.skipIf(!hasFfmpeg)('a film has the size it is watched in, also one from before the hub asked and one that lay on its side', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-size-')), flat = path.join(dir, 'flat.mp4'), side = path.join(dir, 'side.mp4')
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:duration=0.2', '-pix_fmt', 'yuv420p', flat])
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-display_rotation', '90', '-i', flat, '-c', 'copy', side])
  const send = async (file: string) => {
    const form = new FormData()
    form.append('file', new Blob([fs.readFileSync(file)], { type: 'video/mp4' }), path.basename(file))
    const up = await phone.json('/client/uploads', { method: 'POST', body: form })
    return { up, sent: await phone.json(`/client/channels/${general.id}/messages`, { method: 'POST', json: { content: path.basename(file), attachmentIds: [up.id] } }) }
  }
  const a = await send(flat), b = await send(side)
  fs.rmSync(dir, { recursive: true })
  expect(b.up).toMatchObject({ width: 180, height: 320 })
  // As an earlier hub left them.
  const { db } = t.hub.store
  await db.execute({ sql: 'UPDATE attachments SET width = NULL, height = NULL, upright = NULL WHERE id = ?', args: [a.up.id] })
  await db.execute({ sql: 'UPDATE attachments SET width = 320, height = 180, upright = NULL WHERE id = ?', args: [b.up.id] })
  for (const [id, width, height] of [[a.sent.id, null, null], [b.sent.id, 320, 180]] as const) {
    const row = await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } })
    await t.hub.twin.prisma.message.update({ where: { id }, data: { attachments: JSON.stringify(JSON.parse(row.attachments).map((f: object) => ({ ...f, width, height }))) } })
  }
  // Not measured yet, or a picture: what the message says stands.
  const before = (await phone.json(`/client/channels/${general.id}/messages`)).messages as Array<{ id: string; attachments: object[] }>
  await db.execute({ sql: 'UPDATE attachments SET width = 180, height = 320 WHERE id = ?', args: [b.up.id] })
  const lying = (await phone.json(`/client/channels/${general.id}/messages`)).messages as Array<{ id: string; attachments: object[] }>
  for (const list of [before, lying]) expect(list.find((m) => m.id === b.sent.id)!.attachments[0]).toMatchObject({ width: 320, height: 180 })
  await t.hub.attachments.sizeFilms(() => false)
  const page = (await phone.json(`/client/channels/${general.id}/messages`)).messages as Array<{ id: string; attachments: object[] }>
  expect(page.find((m) => m.id === a.sent.id)!.attachments[0]).toMatchObject({ width: 320, height: 180 })
  expect(page.find((m) => m.id === b.sent.id)!.attachments[0]).toMatchObject({ width: 180, height: 320 })
  expect(await t.hub.store.unsizedFilms()).toEqual([])
})
