// The import's copy of a server's files: what Discord hands out is not always what its message says, and one file that
// cannot be taken must not end the copy of the rest (in a rehearsal it ended the copy of two servers out of two).
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { startTestHub } from './helpers.ts'

const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(900, 7)])
const served: Record<string, { type: string; data: Buffer; length?: number; status?: number }> = {
  '/1/first.txt': { type: 'text/plain; charset=utf-8', data: Buffer.from('first') },
  '/2/refused.bin': { type: 'application/octet-stream', data: Buffer.from('refused') },
  '/6/deleted.txt': { type: 'text/plain', data: Buffer.from('deleted') },
  '/7/gone.txt': { type: 'text/plain', data: Buffer.from('gone'), status: 404 },
  '/3/picture.png': { type: 'image/png', data: png },
  // The connection ends before the length it named.
  '/4/cut.png': { type: 'image/png', data: png.subarray(0, 100), length: png.length },
  '/5/last.txt': { type: 'text/plain', data: Buffer.from('last') },
}
let cdn: http.Server
let dir: string
beforeAll(async () => {
  cdn = http.createServer((req, res) => {
    const file = served[new URL(req.url!, 'http://x').pathname]!
    res.writeHead(file.status ?? 200, { 'content-type': file.type, 'content-length': file.length ?? file.data.length })
    res.write(file.data, () => (file.length ? res.destroy() : res.end()))
  })
  await new Promise<void>((resolve) => cdn.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('VOCORUM_DISCORD_API', `http://127.0.0.1:${(cdn.address() as AddressInfo).port}/api`)
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-files-'))
})
afterAll(async () => {
  vi.unstubAllEnvs()
  cdn.closeAllConnections()
  await new Promise((resolve) => cdn.close(resolve))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('one file the hub refuses or that comes cut off is counted, and the rest is copied with the type Discord hands it out as', async () => {
  const { copyFiles } = await import('../src/discord/import.ts')
  const { HubRefused } = await import('../src/discord/local.ts')
  const origin = `http://127.0.0.1:${(cdn.address() as AddressInfo).port}`
  const got: Array<[string, string | undefined, number]> = []
  const hub = {
    call: async (_method: string, route: string, _body: unknown, options?: { file?: string; type?: string }) => {
      if (route.endsWith('/files-left')) return { files: [] }
      if (route.endsWith('/2')) throw new HubRefused('hub POST answered 422', 422)
      // Its message was deleted on Discord while the import runs.
      if (/\/(6|7\/missing)$/.test(route)) throw new HubRefused('hub POST answered 404: Unknown message', 404)
      got.push([route.split('/').at(-1)!, options?.type, fs.statSync(options!.file!).size])
      return {}
    },
  }
  // Asked for a message whose link said "not found": it is gone.
  const rest = { call: async (_m: string, _r: string, body?: { attachment_urls: string[] }) => (!body ? { status: 404, code: 10008, data: null } : { data: { refreshed_urls: body.attachment_urls.map((url) => ({ original: url, refreshed: `${url}?ex=1` })) } }) }
  const messages = [{ id: '100', attachments: Object.keys(served).map((route) => ({ id: route.split('/')[1]!, filename: route.split('/')[2]!, url: origin + route })) }]
  expect(await copyFiles(rest as never, hub as never, '9', messages as never, dir)).toEqual({ copied: 3, missing: 2, failed: 2, refused: 0 })
  expect(got).toEqual([['1', 'text/plain; charset=utf-8', 5], ['3', 'image/png', png.length], ['5', 'text/plain', 4]])
  expect(fs.readdirSync(dir)).toEqual([])
})

test('a hub that is gone, or an error that is not about one file, still ends the copy', async () => {
  const { copyFiles } = await import('../src/discord/import.ts')
  const { HubRefused } = await import('../src/discord/local.ts')
  const origin = `http://127.0.0.1:${(cdn.address() as AddressInfo).port}`
  for (const error of [new Error('The hub is not answering'), new HubRefused('hub POST answered 500', 500)]) {
    const hub = { call: async (_m: string, route: string) => { if (route.endsWith('/files-left')) return { files: [] }; throw error } }
    const rest = { call: async () => ({ data: { refreshed_urls: [] } }) }
    await expect(copyFiles(rest as never, hub as never, '9', [{ id: '100', attachments: [{ id: '1', filename: 'first.txt', url: `${origin}/1/first.txt` }] }] as never, dir)).rejects.toThrow(error.message)
    expect(fs.readdirSync(dir)).toEqual([])
  }
})

test('a thread on Discord that only shows a thread of the hub gets no messages, but its files from an earlier import are copied too', async () => {
  const { importDiscord } = await import('../src/discord/import.ts')
  const t = await startTestHub()
  try {
    const [server, room, copy] = ['123456789012345000', '123456789012345001', '123456789012345101']
    const base = { guild_id: server, position: 0 }
    const channels = [{ ...base, id: room, type: 0, name: 'room' }], thread = { ...base, id: copy, type: 11, name: 'shown', parent_id: room }
    const admin = async (route: string, body: unknown) => expect((await fetch(`${t.hub.localUrl}/admin/mirror/${route}`, { method: 'POST', headers: { authorization: `Bearer ${fs.readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status).toBe(200)
    await admin('guild', { id: server, name: 'Room' })
    await admin('channels', [...channels, thread])
    const message = { id: '123456789012345999', channel_id: copy, author: { id: '123456789012345111', username: 'bot', bot: true }, content: 'the picture', timestamp: new Date(1_500_000_000_000).toISOString(), type: 0, attachments: [{ id: '3', filename: 'picture.png', content_type: 'image/webp', size: 6, url: 'https://cdn.discordapp.com/attachments/1/3/picture.png', proxy_url: '' }] }
    await admin('messages', [message])
    // The machine's bot told of the link later.
    await t.hub.store.db.execute({ sql: 'INSERT INTO thread_copies (copy, thread, at) VALUES (?, ?, 0)', args: [copy, '123456789012345102'] })
    const origin = `http://127.0.0.1:${(cdn.address() as AddressInfo).port}`
    const read: string[] = []
    const pages: Record<string, unknown> = { [`/guilds/${server}`]: { id: server, name: 'Room' }, [`/guilds/${server}/channels`]: channels, [`/guilds/${server}/threads/active`]: { threads: [thread] } }
    const rest = {
      get: async (route: string) => pages[route] ?? [],
      maybe: async (route: string) => pages[route] ?? null, servers: async () => pages['/users/@me/guilds?limit=200'] ?? null,
      call: async (_m: string, route: string, body?: { attachment_urls: string[] }) => (read.push(route), { status: 200, data: body?.attachment_urls ? { refreshed_urls: body.attachment_urls.map((url) => ({ original: url, refreshed: `${origin}/3/picture.png` })) } : [] }),
    }
    const report = await importDiscord(rest as never, { ...t.config, port: t.hub.port }, t.paths, { guilds: [server], log: () => {} })
    expect(report.guilds[server]).toMatchObject({ files_copied: 1, files_failed: 0, messages_created: 0 })
    expect(read.filter((route) => route.includes(copy))).toEqual([])
    const [file] = JSON.parse((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: message.id } })).attachments)
    expect(file).toMatchObject({ content_type: 'image/png', size: png.length, url: expect.not.stringContaining('discordapp') })
  } finally { await t.cleanup() }
}, 60_000)

test('a file is gone only when its message says so: voice notes, old marks and dead links are asked for again, and a purge keeps what is not proven', async () => {
  const { importDiscord } = await import('../src/discord/import.ts')
  const { executePlan, makePlan } = await import('../src/discord/purge.ts')
  const t = await startTestHub()
  try {
    const n = (i: number) => `1234567890123450${String(i).padStart(2, '0')}`
    const origin = `http://127.0.0.1:${(cdn.address() as AddressInfo).port}`
    const [server, room, thread, closed, deleted, forum, post, shown, copy, blind] = [n(0), n(1), n(2), n(3), n(4), n(5), n(6), n(7), n(8), n(9)] as const
    const base = { guild_id: server, position: 0 }
    const admin = async (route: string, body: unknown) => expect((await fetch(`${t.hub.localUrl}/admin/mirror/${route}`, { method: 'POST', headers: { authorization: `Bearer ${fs.readFileSync(t.paths.adminToken, 'utf8').trim()}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status).toBe(200)
    const channel = { ...base, id: room, type: 0, name: 'room' }
    const board = { ...base, id: forum, type: 15, name: 'forum' }
    const inRoom = (id: string, name: string) => ({ ...base, id, type: 11, name, parent_id: room })
    const active = [inRoom(thread, 'open'), inRoom(closed, 'no access'), { ...inRoom(post, 'post'), parent_id: forum }]
    // `shown`: a thread of the hub, on Discord only as its copy.
    const threads = [...active, inRoom(deleted, 'deleted'), inRoom(shown, 'of the hub'), inRoom(blind, 'without the intent')]
    await admin('guild', { id: server, name: 'Room' })
    await admin('channels', [channel, board, ...threads])
    await t.hub.store.db.execute({ sql: 'INSERT INTO thread_copies (copy, thread, at) VALUES (?, ?, 0)', args: [copy, shown] })
    const picture = (file: string) => ({ id: file, filename: 'picture.png', content_type: 'image/png', size: png.length, url: `https://cdn.discordapp.com/attachments/1/${file}/picture.png`, proxy_url: '' })
    const audio = (file: string) => ({ ...picture(file), filename: 'voice-message.ogg', content_type: 'audio/ogg', duration_secs: 3, waveform: 'AAAA' })
    const message = (id: string, channel_id: string, file: Record<string, unknown>, flags = 0) => ({ id, channel_id, flags, author: { id: n(90), username: 'bot', bot: true }, content: '', timestamp: new Date(1_500_000_000_000).toISOString(), type: 0, attachments: [file] })
    const all = {
      voice: message(n(10), room, audio('21'), 8192), stale: message(n(11), room, picture('22')), marked: message(n(12), room, picture('23')), gone: message(n(13), room, audio('24'), 8192), cut: message(n(14), room, picture('25')),
      // The message a thread started from: in the thread here, in the channel above on Discord.
      starter: message(thread, thread, audio('26'), 8192),
      // In a forum it is in its own thread.
      post: message(post, post, picture('42')), hubs: message(n(31), shown, picture('43')),
      // Its message still names the file, and the file server refuses it. And a message that comes back with nothing in it.
      blocked: message(n(30), room, picture('41')), blank: message(n(32), blind, picture('44')),
      shut: message(n(15), closed, audio('27'), 8192), dead: message(n(16), deleted, picture('28')), deadVoice: message(n(17), deleted, audio('29'), 8192),
    }
    await admin('messages', Object.values(all))
    // As earlier imports wrote it for every link that answered "not found".
    const prisma = t.hub.twin.prisma.message
    await prisma.update({ where: { id: all.marked.id }, data: { attachments: JSON.stringify([{ ...picture('23'), url: '', missing: true }]) } })
    const file = async (m: { id: string }) => JSON.parse((await prisma.findUniqueOrThrow({ where: { id: m.id } })).attachments)[0]
    const paths = t.paths, config = { ...t.config, port: t.hub.port }
    const deletes: string[] = [], asked: string[] = []
    const listed = new Set([...active.map((c) => c.id), room, forum, copy, blind])
    const there = (m: { id: string; attachments: Array<Record<string, unknown>> }) => ({ ...m, attachments: m.attachments.map((a) => ({ ...a, url: `${a['url']}?now` })) })
    // A link just read from Discord works; the stored ones do not any more.
    served['/9/blocked.png'] = { type: 'text/html', data: Buffer.from('blocked'), status: 403 }
    const real = fetch
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => real(String(url).startsWith('https://cdn.discordapp.com/') ? `${origin}${String(url).endsWith('/41/picture.png?now') ? '/9/blocked.png' : String(url).endsWith('?now') ? '/3/picture.png' : '/7/gone.txt'}` : url, init))
    const answers: Record<string, unknown> = {
      [`/channels/${room}/messages/${all.voice.id}`]: there(all.voice), [`/channels/${room}/messages/${all.stale.id}`]: there(all.stale), [`/channels/${room}/messages/${all.marked.id}`]: there(all.marked),
      [`/channels/${room}/messages/${thread}`]: there(all.starter), [`/channels/${room}/messages/${all.blocked.id}`]: there(all.blocked),
      [`/channels/${post}/messages/${post}`]: there(all.post), [`/channels/${copy}/messages/${all.hubs.id}`]: there(all.hubs),
      [`/channels/${blind}/messages/${all.blank.id}`]: { ...all.blank, attachments: [] },
    }
    const pages: Record<string, unknown> = { '/users/@me': { id: n(90) }, [`/guilds/${server}`]: { id: server, name: 'Room' }, [`/guilds/${server}/channels`]: [channel, board], [`/guilds/${server}/threads/active`]: { threads: active } }
    const rest = {
      base: origin,
      get: async (route: string) => pages[route] ?? [],
      maybe: async (route: string) => pages[route] ?? null, servers: async () => pages['/users/@me/guilds?limit=200'] ?? null,
      call: async (method: string, route: string, body?: { attachment_urls?: string[]; messages?: string[] }) => {
        if (route.endsWith('/refresh-urls')) return { status: 200, code: null, data: { refreshed_urls: body!.attachment_urls!.map((url) => ({ original: url, refreshed: `${origin}/${url.includes('/25/') ? '4/cut.png' : '7/gone.txt'}` })) } }
        if (method !== 'GET') { deletes.push(`${method} ${route}`, ...(body?.messages ?? [])); return { status: 204, code: null, data: null } }
        asked.push(route)
        const at = route.split('/')[2]!
        if (/messages\?/.test(route)) return { status: 200, code: null, data: route.includes('after=') ? Object.entries(answers).flatMap(([r, m]) => (r.startsWith(`/channels/${at}/`) && BigInt(r.split('/').at(-1)!) > BigInt(route.split('after=')[1]!) ? [m] : [])) : Object.values(all).filter((m) => (m.id === thread ? room : m.channel_id) === at) }
        if (at === closed) return { status: 403, code: 50001, data: null }
        if (!listed.has(at)) return { status: 404, code: 10003, data: null }
        return answers[route] ? { status: 200, code: null, data: answers[route] } : { status: 404, code: 10008, data: null }
      },
    }
    const plan = () => makePlan(rest as never, config, paths, { guild: server, olderThanDays: 0, authors: ['all'], keep: [], threads: true, kimakiKeep: false })
    const planned = async () => new Set((await plan()).messages.map((m) => m[1]))
    expect(await planned()).toEqual(new Set())

    const run = async () => (await importDiscord(rest as never, config, paths, { guilds: [server], log: () => {} })).guilds[server]
    expect(await run()).toMatchObject({ files_copied: 6, files_missing: 3, files_failed: 4, files_refused: 1 })
    for (const m of [all.voice, all.stale, all.marked, all.starter, all.post, all.hubs]) {
      expect(await file(m)).toEqual(expect.objectContaining({ size: png.length, url: expect.stringContaining('/attachments/') }))
      expect(await file(m)).not.toHaveProperty('missing')
    }
    for (const m of [all.gone, all.dead, all.deadVoice]) expect(await file(m)).toMatchObject({ missing: true, gone: true, url: '' })
    expect(await file(all.shut)).toMatchObject({ missing: true, url: '' })
    for (const m of [all.shut, all.blocked, all.blank, all.cut]) expect(await file(m)).not.toHaveProperty('gone')
    // A deleted thread is asked about once, not once for each of its messages.
    expect(asked.filter((route) => route.includes(`/${deleted}/`))).toHaveLength(1)
    // Said once, it is not asked again; only what is open still is.
    asked.length = 0
    expect(await run()).toMatchObject({ files_copied: 0, files_missing: 0, files_failed: 4, files_refused: 1 })
    expect(asked.filter((route) => /messages\/\d/.test(route)).sort()).toEqual([`/channels/${room}/messages/${all.blocked.id}`, `/channels/${closed}/messages/${all.shut.id}`, `/channels/${blind}/messages/${all.blank.id}`].sort())

    // Now a plan holds all but the four. A copy lost here before it runs keeps its message, and so its thread; so does a
    // message that is no longer here itself.
    const reviewed = await plan()
    expect(new Set(reviewed.messages.map((m) => m[1]))).toEqual(new Set(Object.values(all).filter((m) => ![all.shut, all.cut, all.blocked, all.blank].includes(m)).map((m) => m.id)))
    expect(reviewed.threads.sort()).toEqual([thread, deleted, post, shown].sort())
    const lost = await file(all.starter)
    fs.truncateSync(path.join(paths.attachments, lost.id, lost.filename), 5)
    await prisma.delete({ where: { id: all.stale.id } })
    expect(await executePlan(rest as never, paths, reviewed, { log: () => {} })).toMatchObject({ failed: 0, not_copied: 2 })
    expect(deletes.join(' ')).not.toMatch(new RegExp([thread, all.shut, all.cut, all.blocked, all.blank, all.stale].map((m) => (typeof m === 'string' ? m : m.id)).join('|')))
    expect(deletes.join(' ')).toContain(all.voice.id)
  } finally { vi.unstubAllGlobals(); await t.cleanup() }
}, 60_000)

test('many files that are not here are asked for by the page; an empty page alone proves nothing', async () => {
  const { copyFiles } = await import('../src/discord/import.ts')
  const id = (n: number) => String(1_400_000_000_000_000_000n + BigInt(n))
  // 300 messages with a file each: every third is still on Discord, and 200 newer ones without a file.
  const open = Array.from({ length: 300 }, (_, i) => id(i))
  const there = [...open.filter((_, i) => i % 3 === 0), ...Array.from({ length: 200 }, (_, i) => id(1000 + i))]
  const into = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-pages-'))
  const run = async (chat: 'open' | 'no history' | 'shut' | 'empty', size = 100) => {
    let asked = 0
    const gone: string[] = [], kept: string[] = []
    const url = `http://127.0.0.1:${(cdn.address() as AddressInfo).port}/3/picture.png`
    const message = (m: string) => ({ id: m, attachments: [{ id: `${m}1`, filename: 'picture.png', size: png.length, url }] })
    const rest = { call: async (_method: string, route: string) => {
      asked++
      if (chat === 'shut') return { status: 403, code: 50001, data: null }
      const after = /after=(\d+)/.exec(route)?.[1], one = route.split('/').at(-1)!
      if (after) return { status: 200, code: null, data: chat === 'open' ? there.filter((m) => BigInt(m) > BigInt(after)).slice(0, size).reverse().map(message) : [] }
      if (chat === 'no history') return { status: 403, code: 50001, data: null }
      return chat === 'open' && there.includes(one) ? { status: 200, code: null, data: message(one) } : { status: 404, code: 10008, data: null }
    } }
    const hub = { call: async (_method: string, route: string) => {
      if (route.endsWith('files-left')) return { files: open.map((m) => ({ message_id: m, id: `${m}1`, url: '', size: null })) }
      ;(route.endsWith('/missing') ? gone : kept).push(route.split('/')[4]!)
      return {}
    } }
    return { ...(await copyFiles(rest as never, hub as never, id(5000), [], into)), asked, gone, kept }
  }
  try {
    const all = await run('open')
    expect(all).toMatchObject({ copied: 100, missing: 200, failed: 0 })
    expect(all.kept).toEqual(open.filter((_, i) => i % 3 === 0))
    expect(all.asked).toBeLessThan(5)
    // A page shorter than asked for is not the end of the chat.
    expect(await run('open', 40)).toMatchObject({ copied: 100, missing: 200, failed: 0 })
    expect(await run('empty')).toMatchObject({ copied: 0, missing: 300, failed: 0, asked: 2 })
    expect(await run('no history')).toMatchObject({ copied: 0, missing: 0, failed: 300, asked: 2 })
    expect(await run('shut')).toMatchObject({ copied: 0, missing: 0, failed: 300, asked: 1 })
  } finally { fs.rmSync(into, { recursive: true, force: true }) }
})

test('a run says how far it is, also one that finds nothing new', async () => {
  const { importDiscord } = await import('../src/discord/import.ts')
  const t = await startTestHub()
  try {
    const server = '123456789012345000'
    const channels = Array.from({ length: 26 }, (_, i) => ({ guild_id: server, position: i, id: `1234567890123451${String(i).padStart(2, '0')}`, type: 0, name: `room-${i}` }))
    const pages: Record<string, unknown> = { [`/guilds/${server}`]: { id: server, name: 'Room' }, [`/guilds/${server}/channels`]: channels, [`/guilds/${server}/threads/active`]: { threads: [], members: [] } }
    const rest = { get: async (route: string) => pages[route] ?? [], maybe: async (route: string) => pages[route] ?? null, servers: async () => pages['/users/@me/guilds?limit=200'] ?? null, call: async () => ({ status: 200, data: [] }) }
    for (const run of ['first', 'again']) {
      const said: string[] = []
      const report = await importDiscord(rest as never, { ...t.config, port: t.hub.port }, t.paths, { guilds: [server], log: (line) => said.push(line) })
      expect(report.guilds[server], run).toMatchObject({ complete: 26 })
      expect(said, run).toContain('Room: 25 of 26 channels and threads')
    }
  } finally { await t.cleanup() }
}, 60_000)

test('the "started a thread" row of a copy is left out of the import, and its channel is still complete', async () => {
  const { importDiscord } = await import('../src/discord/import.ts')
  const t = await startTestHub()
  try {
    const [server, room, thread, copy] = ['123456789012345000', '123456789012345001', '123456789012345102', '123456789012345101']
    const channels = [{ guild_id: server, position: 0, id: room, type: 0, name: 'room' }]
    const row = { id: copy, type: 18, channel_id: room, author: { id: '123456789012345111', username: 'bot', bot: true }, content: 'shown', timestamp: new Date(1_500_000_000_000).toISOString(), message_reference: { channel_id: copy, guild_id: server } }
    const pages: Record<string, unknown> = { [`/guilds/${server}`]: { id: server, name: 'Room' }, [`/guilds/${server}/channels`]: channels, [`/guilds/${server}/threads/active`]: { threads: [{ guild_id: server, position: 0, id: copy, type: 11, name: 'shown', parent_id: room }], members: [] } }
    const rest = {
      get: async (route: string) => pages[route] ?? [],
      maybe: async (route: string) => pages[route] ?? null, servers: async () => pages['/users/@me/guilds?limit=200'] ?? null,
      call: async (_m: string, route: string) => ({ status: 200, data: route.startsWith(`/channels/${room}/messages`) && route.includes('after=0') ? [row] : [] }),
    }
    await t.hub.store.db.execute({ sql: 'INSERT INTO thread_copies (copy, thread, at) VALUES (?, ?, 0)', args: [copy, thread] })
    const report = await importDiscord(rest as never, { ...t.config, port: t.hub.port }, t.paths, { guilds: [server], log: () => {} })
    expect(report.guilds[server]).toMatchObject({ complete: 1, messages_created: 0, gaps: {} })
    expect(await t.hub.twin.prisma.message.findUnique({ where: { id: copy } })).toBeNull()
  } finally { await t.cleanup() }
}, 60_000)
