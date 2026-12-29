// The Workspace's items (src/workspace-items.ts): a machine's hub bot publishes a page or a document
// by sending the file; the thread's readers get the list with every version, an event on each
// change and a signed link to each file. Text that holds a secret is refused whole.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type ButtonInteraction, type CategoryChannel, type Interaction, type TextChannel, type ThreadChannel } from 'discord.js'
import WebSocket from 'ws'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { LOGIN, TestDevice, memberDevice, pairedDevice, startTestHub, waitFor, wallClockForward } from './helpers.ts'

type Item = { id: string; kind: string; title: string; v: number; machine: string; versions: Array<{ v: number; size: number; content_type: string; filename: string; url: string; page_url?: string }>; seen_v: number | null }
const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice
let bot: Client<true>, token: string, peer: string, parent: TextChannel, socket: WebSocket
const frames: Array<{ t: string; d: Record<string, unknown> }> = []

const put = (thread: string, id: string, body: string | Buffer, headers: Record<string, string>, credential = token) =>
  fetch(`${t.hub.localUrl}/hub/workspace/${thread}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${credential}`, ...headers }, body })
const items = async (thread: string) => ((await owner.json(`/client/threads/${thread}/workspace`)) as { items: Item[] }).items

async function session(name: string) {
  const project = (await bot.channels.fetch(parent.id)) as TextChannel
  const thread = (await project.threads.create({ name })) as ThreadChannel
  await thread.send('Working on it')
  await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.machine === machine)
  return thread
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const one = await t.hub.store.addBot(machine), two = await t.hub.store.addBot('fixture-peer')
  token = `${one.clientId}:${one.secret}`
  peer = `${two.clientId}:${two.secret}`
  await t.hub.reload()
  socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
})

afterAll(async () => {
  socket?.close()
  await bot?.destroy()
  if (t) await t.cleanup()
  vi.unstubAllEnvs()
})

test('a page and a document are published, versioned, listed with signed links and announced', async () => {
  const thread = await session('workspace')
  expect(await items(thread.id)).toEqual([])
  const page = '<!doctype html><title>Deploys</title><h1>Deploys</h1>'
  const first = await put(thread.id, 'deploy-dash', page, { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': encodeURIComponent('Deploy dashboard'), 'x-ws-show': '1' })
  expect(first.status).toBe(200)
  expect(await first.json()).toMatchObject({ id: 'deploy-dash', v: 1 })
  await waitFor(() => frames.some((f) => f.t === 'WORKSPACE_ITEM' && f.d['id'] === 'deploy-dash'))
  expect(frames.find((f) => f.t === 'WORKSPACE_ITEM')!.d).toEqual({ thread_id: thread.id, id: 'deploy-dash', kind: 'html', title: 'Deploy dashboard', v: 1, machine, updated_at: expect.any(String), show: true })
  // Asked to look: one card in the chat, from the agent, naming the item and version; it is not
  // part of the run (the thread's state is as it was).
  const cards = async () => ((await owner.json(`/client/channels/${thread.id}/messages`)) as { messages: Array<{ content: string; author: { bot?: boolean }; workspace?: unknown }> }).messages.filter((m) => m.workspace)
  await waitFor(async () => (await cards()).length === 1)
  expect((await cards())[0]).toMatchObject({ content: 'Page: Deploy dashboard', author: { bot: true }, workspace: { item: 'deploy-dash', v: 1, kind: 'html', title: 'Deploy dashboard' } })
  expect(frames.some((f) => f.t === 'MESSAGE_CREATE' && (f.d['workspace'] as { item?: string } | undefined)?.item === 'deploy-dash')).toBe(true)
  const stateBefore = t.hub.sessions.summaryOf(thread.id)?.state
  // A second version keeps its title and kind when they are not sent again.
  expect(await (await put(thread.id, 'deploy-dash', page + '<p>two</p>', { 'content-type': 'text/html' })).json()).toMatchObject({ v: 2 })
  // A large document: no size limit, streamed.
  const big = Buffer.alloc(9 * 1024 * 1024, 0x61)
  expect((await put(thread.id, 'report', big, { 'content-type': 'application/pdf', 'x-ws-kind': 'doc' })).status).toBe(200)
  const list = await items(thread.id)
  expect(list.map((i) => i.id)).toEqual(['report', 'deploy-dash'])
  // Published without asking to look: no card, and the run's state is untouched.
  expect(await cards()).toHaveLength(1)
  // Asked to look at what is already there: no new version, one more card for version 2, and only one however often.
  const look = (id: string, credential = token) => fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/items/${id}/show`, { method: 'POST', headers: { authorization: `Bot ${credential}` } })
  expect(await (await look('deploy-dash')).json()).toEqual({ id: 'deploy-dash', v: 2, card: true })
  expect(await (await look('deploy-dash')).json()).toEqual({ id: 'deploy-dash', v: 2, card: false })
  expect((await cards()).map((c) => (c.workspace as { v: number }).v)).toEqual([1, 2])
  expect(frames.filter((f) => f.t === 'WORKSPACE_ITEM' && f.d['id'] === 'deploy-dash' && f.d['show'] === true)).toHaveLength(3)
  expect((await items(thread.id)).find((i) => i.id === 'deploy-dash')!.v).toBe(2)
  expect((await look('nope')).status).toBe(404)
  expect((await look('deploy-dash', peer)).status).toBe(404)
  await t.hub.sessions.recompute(thread.id)
  expect(t.hub.sessions.summaryOf(thread.id)).toMatchObject({ state: stateBefore, machine })
  const dash = list.find((i) => i.id === 'deploy-dash')!
  expect(dash).toMatchObject({ kind: 'html', title: 'Deploy dashboard', v: 2, machine, seen_v: null })
  expect(dash.versions.map((v) => [v.v, v.filename, v.content_type])).toEqual([[1, 'deploy-dash.html', 'text/html'], [2, 'deploy-dash.html', 'text/html']])
  expect(list[0]!.versions[0]!.size).toBe(big.length)
  // The link alone opens the file (a sandboxed frame has no cookies), and never as a page of the hub's origin.
  const got = await fetch(`${t.hub.localUrl}${dash.versions[0]!.url}`)
  expect(got.status).toBe(200)
  expect(await got.text()).toBe(page)
  expect(got.headers.get('content-security-policy')).toContain('sandbox')
  expect((await fetch(`${t.hub.localUrl}${dash.versions[0]!.url.replace(/hm=[0-9a-f]+/, 'hm=0')}`)).status).toBe(404)
  // Seen moves forward only.
  expect(await owner.json(`/client/threads/${thread.id}/workspace/deploy-dash/seen`, { method: 'POST', json: { v: 2 } })).toEqual({ id: 'deploy-dash', seen_v: 2 })
  await owner.json(`/client/threads/${thread.id}/workspace/deploy-dash/seen`, { method: 'POST', json: { v: 1 } })
  expect((await items(thread.id)).find((i) => i.id === 'deploy-dash')!.seen_v).toBe(2)
  expect((await owner.fetch(`/client/threads/${thread.id}/workspace/deploy-dash/seen`, { method: 'POST', json: { v: 9 } })).status).toBe(400)
})

test('the films and pictures of a page are under its own signed link, in ranges, and go with it', async () => {
  const thread = (await session('Clips')).id
  const film = Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from('ftypisom'), crypto.randomBytes(20_000)])
  const html = `<!doctype html><title>Clips</title><video src="data:video/mp4;base64,${film.toString('base64')}"></video>`
  const page = (title: string) => put(thread, title, html, { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': title })
  expect((await page('one')).status).toBe(200)
  expect((await page('two')).status).toBe(200)
  const list = await items(thread), at = (id: string) => list.find((i) => i.id === id)!.versions[0]!
  expect((await items(thread)).find((i) => i.id === 'one')!.versions[0]!.page_url, 'the same address the next time').toBe(at('one').page_url)
  const get = (path: string, headers: Record<string, string> = {}) => fetch(`${t.origin()}${path}`, { headers: { 'tailscale-user-login': LOGIN, ...headers } })
  const shown = await get(at('one').page_url!), words = await shown.text()
  const address = /src="([^"]+)"/.exec(words)![1]!
  expect(words.length).toBeLessThan(1000)
  expect(address).toBe(at('one').page_url!.replace('?', '/0?'))
  // The page may ask for its own files, not for another's.
  const id = /\/w\/(\d+)\//.exec(address)![1]!
  expect(shown.headers.get('content-security-policy')).toMatch(new RegExp(`media-src data: blob: (?:\\S+/w/${id}/ ?)+ `))
  const whole = await get(address)
  expect([whole.status, whole.headers.get('content-type'), Buffer.from(await whole.arrayBuffer()).equals(film)]).toEqual([200, 'video/mp4', true])
  const some = await get(address, { range: 'bytes=100-199' })
  expect([some.status, some.headers.get('content-range'), Buffer.from(await some.arrayBuffer()).equals(film.subarray(100, 200))]).toEqual([206, `bytes 100-199/${film.length}`, true])
  // A picture goes whole however it is asked for: the hub hands out a smaller copy of it once that is made.
  const picture = await sharp(Buffer.from(Array.from({ length: 300 * 300 }, (_, i) => (i % 300) * Math.floor(i / 300) % 251)), { raw: { width: 300, height: 300, channels: 1 } }).png().toBuffer()
  expect((await put(thread, 'three', `<!doctype html><title>Clips</title><img src="data:image/png;base64,${picture.toString('base64')}">`, { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': 'three' })).status).toBe(200)
  const drawn = (await items(thread)).find((i) => i.id === 'three')!.versions[0]!.page_url!.replace('?', '/0?')
  await expect.poll(async () => (await get(drawn)).headers.get('content-type'), { timeout: 20_000 }).toBe('image/webp')
  const part = await get(drawn, { range: 'bytes=100-199' }), got = Buffer.from(await part.arrayBuffer())
  expect([part.status, part.headers.get('accept-ranges'), (await sharp(got).greyscale().raw().toBuffer()).equals(await sharp(picture).greyscale().raw().toBuffer())]).toEqual([200, null, true])
  // Not without the link's signature, with another page's, for a part it does not have, or by a way out of its folder.
  const other = at('two').page_url!.split('?')[1]!
  for (const no of [address.split('?')[0]!, address.replace(/\?.*/, `?${other}`), address.replace('/0?', '/1?'), address.replace('/0?', '/types.json?'), address.replace('/0?', '/0/0?'), address.replace('/0?', '/..%2Fpage.html?')]) expect((await get(no)).status, no.split('?')[0]).toBe(404)
  // What is downloaded, and what its source shows, is the page as it was published.
  expect(await (await owner.fetch(at('one').url)).text()).toBe(html)
  expect((await (await owner.fetch(`${at('one').url}&page=1`)).text()).length).toBeLessThan(1000)
  expect((await get(`${at('one').url.split('?')[0]}?part=0`)).status).not.toBe(200)
  const folder = path.join(t.paths.attachments, id)
  expect(fs.existsSync(folder)).toBe(true)
  await fetch(`${t.origin()}/hub/workspace/${thread}/items/one`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  expect(fs.existsSync(folder)).toBe(false)
  expect((await get(address)).status).toBe(404)
})

test('a part of a text goes out packed to a page that unpacks it, and of nothing else', async () => {
  const thread = await session('long-words')
  const long = `<!doctype html><title>Long</title>${Array.from({ length: 3000 }, (_, i) => `<p>Row ${i} of the long report, a table in words.</p>`).join('')}`
  await put(thread.id, 'long', long, { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': 'Long' })
  await put(thread.id, 'notes', long, { 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': 'Notes' })
  const list = ((await owner.json(`/client/threads/${thread.id}/workspace`)) as { items: Item[] }).items, size = Buffer.byteLength(long)
  for (const id of ['long', 'notes']) {
    const url = `${list.find((i) => i.id === id)!.versions[0]!.url}${id === 'long' ? '&page=1' : ''}`
    const got = await owner.fetch(`${url}&packed=100-65635`, { headers: { range: 'bytes=100-65635' } }), body = Buffer.from(await got.arrayBuffer())
    expect([got.status, got.headers.get('content-type'), got.headers.get('content-range')]).toEqual([200, 'application/gzip', `bytes 100-65635/${size}`])
    expect(body.length).toBeLessThan(65536 / 4)
    expect(zlib.gunzipSync(body).equals(Buffer.from(long).subarray(100, 65636))).toBe(true)
    // Past the end only what there is; asked for wrongly, or too much at once, the range as it always was.
    expect((await owner.fetch(`${url}&packed=${size - 10}-${size + 500}`)).headers.get('content-range')).toBe(`bytes ${size - 10}-${size - 1}/${size}`)
    for (const wrong of ['x', `${size}-${size + 1}`, '9-2']) expect((await owner.fetch(`${url}&packed=${wrong}`, { headers: { range: 'bytes=0-9' } })).status).toBe(206)
    expect((await fetch(`${t.origin()}${url.split('?')[0]}?packed=0-9`)).status).not.toBe(200)
    // A browser that kept it would cut the next range out of what is packed: only the one that is named in the address is kept.
    expect(got.headers.get('cache-control')).toBe('no-store')
    expect((await owner.fetch(`${url}&packed=100-65635`)).headers.get('cache-control')).toContain('immutable')
  }
  // What is no text goes out as it is, the range alone.
  const sent = await thread.send({ files: [{ name: 'noise.bin', attachment: Buffer.alloc(500, 0x9d) }] })
  const file = (await owner.json(`/client/channels/${thread.id}/messages`)).messages.find((m: { id: string }) => m.id === sent.id).attachments[0].url as string
  const part = await owner.fetch(`${file.replace(/^https?:\/\/[^/]+/, '')}&packed=100-199`)
  expect([part.status, part.headers.get('content-range'), (await part.arrayBuffer()).byteLength]).toEqual([200, 'bytes 100-199/500', 100])
})

test('looked at on one of his devices is looked at on all of them, and on nobody else’s', async () => {
  const thread = await session('two-screens')
  await put(thread.id, 'plan', '# The plan', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': 'Plan' })
  const tablet = await pairedDevice(t.hub, 'tablet'), { device: other } = await memberDevice(t.hub, 'sam')
  const seenBy = async (d: TestDevice) => ((await d.json(`/client/threads/${thread.id}/workspace`)) as { items: Item[] }).items[0]!.seen_v
  expect(await Promise.all([owner, tablet, other].map(seenBy))).toEqual([null, null, null])
  await tablet.json(`/client/threads/${thread.id}/workspace/plan/seen`, { method: 'POST', json: { v: 1 } })
  expect(await Promise.all([owner, tablet, other].map(seenBy))).toEqual([1, 1, null])
  await waitFor(() => frames.some((f) => f.t === 'WORKSPACE_SEEN'))
  expect(frames.filter((f) => f.t === 'WORKSPACE_SEEN').at(-1)!.d).toEqual({ thread_id: thread.id, id: 'plan', v: 1 })
  // Another person's look is not told to him.
  await put(thread.id, 'plan', '# The plan, again', { 'content-type': 'text/markdown' })
  const told = frames.filter((f) => f.t === 'WORKSPACE_SEEN').length
  await other.json(`/client/threads/${thread.id}/workspace/plan/seen`, { method: 'POST', json: { v: 2 } })
  await t.hub.events.flush()
  expect(await Promise.all([owner, tablet, other].map(seenBy))).toEqual([1, 1, 2])
  expect(frames.filter((f) => f.t === 'WORKSPACE_SEEN').length).toBe(told)
})

test('what is refused: a secret in the text, a wrong type or id, another machine, an archived thread', async () => {
  const thread = await session('refusals')
  const html = { 'content-type': 'text/html', 'x-ws-kind': 'html' }
  const secret = await put(thread.id, 'leaky', '<p>token: ghp_abcdefghijklmnopqrstuvwxyz0123456789</p>', html)
  expect(secret.status).toBe(422)
  expect(await secret.text()).not.toContain('ghp_')
  expect(await items(thread.id)).toEqual([])
  // A picture inlined as a data: URL, whose base64 holds a key shape by chance: it is not a secret.
  // Across the 4 MB pieces the file is read in, a run cut at a piece's edge is judged whole.
  const run = (n: number, mark = '') => 'iVBORw0+Kgo/'.repeat(Math.ceil(n / 12)).slice(0, n) + mark + 'Qk9+P/'.repeat(300)
  const picture = `<img src="data:image/png;base64,${run(2000, 'AIza' + 'x'.repeat(35))}">`
  expect((await put(thread.id, 'inline-picture', `<p>Chart</p>${picture}`, html)).status).toBe(200)
  const long = `<p>${'x'.repeat(4 * 1024 * 1024 - 1500)}</p><img src="data:image/png;base64,${run(5000, 'AKIAABCDEFGHIJKLMNOP')}">`
  expect((await put(thread.id, 'long-picture', long, html)).status).toBe(200)
  // A real key in the page's text beside such a picture is still found, even across a piece edge.
  expect((await put(thread.id, 'leaky-picture', `${picture}<p>token: ghp_abcdefghijklmnopqrstuvwxyz0123456789</p>`, html)).status).toBe(422)
  const edge = `<p>${'x'.repeat(4 * 1024 * 1024 - 20)} ghp_abcdefghijklmnopqrstuvwxyz0123456789</p>`
  expect((await put(thread.id, 'leaky-edge', edge, html)).status).toBe(422)
  expect((await put(thread.id, 'Bad_Id', '<p>x</p>', html)).status).toBe(400)
  expect((await put(thread.id, 'script', 'alert(1)', { 'content-type': 'text/javascript', 'x-ws-kind': 'doc' })).status).toBe(400)
  expect((await put(thread.id, 'page', '# not html', { 'content-type': 'text/markdown', 'x-ws-kind': 'html' })).status).toBe(400)
  expect((await put(thread.id, 'empty', '', html)).status).toBe(400)
  expect((await put(thread.id, 'notes', '# Notes', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc' })).status).toBe(200)
  // An item keeps its kind, and only its own machine writes it.
  expect((await put(thread.id, 'notes', '<p>x</p>', html)).status).toBe(400)
  expect((await put(thread.id, 'notes', '# Mine now', { 'content-type': 'text/markdown' }, peer)).status).toBe(403)
  expect((await put('123', 'notes', '# x', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc' })).status).toBe(404)
  await thread.setArchived(true)
  expect((await put(thread.id, 'notes', '# Later', { 'content-type': 'text/markdown' })).status).toBe(409)
})

test('a page is taken with a script that works a seed out, and refused with a secret in the same script', async () => {
  const thread = await session('scripts')
  const page = (script: string) => `<!doctype html><canvas></canvas><script>\n${script}\nfunction rand() {\n  seed = seed + 0x6D2B79F5 | 0\n  const key = [seed, 1].join(',')\n}\n</script>`
  const html = { 'content-type': 'text/html', 'x-ws-kind': 'html' }
  expect((await put(thread.id, 'dots', page('let seed = 1337'), html)).status).toBe(200)
  for (const script of ['seed = "correct horse battery"', 'const apiKey = "abc12345"', '// DB_PASSWORD=hunter2', "const apiKey = decode(\n  'hunter2hunter2')", 'const secretKey = [174, 47, 154, 16, 202, 9, 77, 31]']) expect((await put(thread.id, 'dots', page(script), html)).status, script).toBe(422)
  // What a 3D engine writes is taken; a refusal tells the line and the name, never the value.
  expect((await put(thread.id, 'dots', page('this.mapPass=null;defines.HORIZONTAL_PASS="";e.cacheKey=n;t={keys:["a"],seed:1337}'), html)).status).toBe(200)
  const told = await (await put(thread.id, 'dots', page('let a = 1\nconst apiKey = "abc12345"\nconst b = { password: "hunter2x9" }'), html)).text()
  expect(told).toContain('line 3 beside \\"apiKey\\", line 4 beside \\"password\\"')
  expect(told).not.toMatch(/abc12345|hunter2/)
  const notes = await (await put(thread.id, 'notes', '# Notes\n\nPassword: hunter2x9\n', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc' })).text()
  expect(notes).toContain('line 3 beside \\"Password\\"')
})

test('a film and a sound are kept, and downloaded, with the ending of what they are', async () => {
  const thread = await session('films')
  const types = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/x-flac': 'flac', 'audio/vnd.made-up': 'bin', 'video/exe': 'bin', 'audio/x-bat': 'bin' }
  for (const [i, type] of Object.keys(types).entries()) expect((await put(thread.id, `launch-${i}`, Buffer.from([0, 1, 2, i]), { 'content-type': type, 'x-ws-kind': 'doc' })).status).toBe(200)
  const names = (await items(thread.id)).map((x) => [x.versions[0]!.content_type, x.versions[0]!.filename.split('.').pop()])
  expect(Object.fromEntries(names)).toEqual(types)
})

test('closing an item removes it and its files; a deleted thread takes its items with it', async () => {
  const thread = await session('closing')
  await put(thread.id, 'one', '# One', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc' })
  await put(thread.id, 'two', '# Two', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc' })
  const [two, one] = await items(thread.id)
  const closed = await fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/items/one`, { method: 'DELETE', headers: { authorization: `Bot ${token}` } })
  expect(await closed.json()).toEqual({ id: 'one', closed: true })
  await waitFor(() => frames.some((f) => f.t === 'WORKSPACE_ITEM_CLOSED' && f.d['id'] === 'one' && f.d['thread_id'] === thread.id))
  expect((await items(thread.id)).map((i) => i.id)).toEqual(['two'])
  expect((await fetch(`${t.hub.localUrl}${one!.versions[0]!.url}`)).status).toBe(404)
  await thread.delete()
  await waitFor(async () => (await t.hub.store.db.execute({ sql: 'SELECT COUNT(*) AS n FROM workspace_items WHERE thread = ?', args: [thread.id] })).rows[0]!['n'] === 0)
  await waitFor(async () => (await fetch(`${t.hub.localUrl}${two!.versions[0]!.url}`)).status === 404)
})

test('a page asks its agent: the click goes to the machine of the item alone, which reads what was asked', async () => {
  const thread = await session('asking')
  await put(thread.id, 'deploy-dash', '<button>Approve</button>', { 'content-type': 'text/html', 'x-ws-kind': 'html' })
  await put(thread.id, 'deploy-dash', '<button>Approve now</button>', { 'content-type': 'text/html' })
  const act = (body: unknown, item = 'deploy-dash') => owner.fetch(`/client/threads/${thread.id}/workspace/${item}/actions`, { method: 'POST', json: body })
  const other = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  const otherReady = once(other, 'clientReady')
  await other.login(peer)
  await otherReady
  const got: string[] = [], peerGot: string[] = []
  let silent = false
  const onBot = (i: Interaction) => {
    if (!i.isButton() || i.channelId !== thread.id) return
    got.push(i.customId)
    if (!silent) void fetch(`${t.hub.localUrl}/api/v10/interactions/${i.id}/${(i as ButtonInteraction).token}/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 6 }) })
  }
  const onPeer = (i: Interaction) => void (i.isButton() && i.channelId === thread.id && peerGot.push(i.customId))
  bot.on('interactionCreate', onBot)
  other.on('interactionCreate', onPeer)
  try {
    const data = { environment: 'production', note: 'x'.repeat(5000) }
    const done = await act({ v: 2, name: 'approve', data })
    expect(done.status).toBe(200)
    const { custom_id, result } = (await done.json()) as { custom_id: string; result: string }
    expect(result).toBe('done')
    expect(custom_id).toMatch(/^ws:deploy-dash:2:[A-Za-z0-9_-]+$/)
    expect(got).toEqual([custom_id])
    expect(peerGot).toEqual([])
    // What was asked, for the item's machine only.
    const actionId = custom_id.split(':')[3]!
    const read = (credential: string) => fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/actions/${actionId}`, { headers: { authorization: `Bot ${credential}` } })
    expect(await (await read(token)).json()).toEqual({ item: 'deploy-dash', v: 2, name: 'approve', data, user: { id: t.config.ownerUserId, name: expect.any(String) } })
    expect((await read(peer)).status).toBe(404)
    // A time sync that sets the wall clock forward is not ten minutes gone by (clock-step.test.ts).
    const back = wallClockForward(11 * 60_000)
    try {
      expect((await read(token)).status).toBe(200)
    } finally {
      back()
    }
    // An old version, an unknown item or a bad name asks nothing.
    expect((await act({ v: 1, name: 'approve' })).status).toBe(409)
    expect((await act({ v: 2, name: 'approve' }, 'nope')).status).toBe(404)
    expect((await act({ v: 2, name: 'Not A Name' })).status).toBe(400)
    expect(got).toHaveLength(1)
    // The agent does not answer: said so, and the action cannot be read later.
    silent = true
    const unanswered = (await (await act({ v: 2, name: 'approve' })).json()) as { custom_id: string; result: string }
    expect(unanswered.result).toBe('unanswered')
    expect((await fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/actions/${unanswered.custom_id.split(':')[3]}`, { headers: { authorization: `Bot ${token}` } })).status).toBe(404)
    await thread.setArchived(true)
    expect((await act({ v: 2, name: 'approve' })).status).toBe(409)
  } finally {
    bot.off('interactionCreate', onBot)
    await other.destroy()
  }
}, 60_000)

test('two devices race the same Briefing: one accepted payload and one mock turn', async () => {
  const thread = await session('one response')
  const other = await pairedDevice(t.hub, 'second-reader')
  await put(thread.id, 'sheet', '<p>Questions</p>', { 'content-type': 'text/html', 'x-ws-kind': 'html' })
  const turns: string[] = []
  const take = async (i: Interaction) => {
    if (!i.isButton() || i.channelId !== thread.id) return
    const r = await fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/actions/${i.customId.split(':')[3]}`, {headers:{authorization:`Bot ${token}`}})
    if (!r.ok) return
    turns.push((await r.json() as {data:{text:string}}).data.text)
    await i.deferUpdate()
  }
  bot.on('interactionCreate',take)
  const messages=t.hub.twin.prisma.message,find=messages.findMany
  const gate=Promise.withResolvers<void>()
  let visits=0
  // Each send looks for the message to click: neither goes on before both have come this far.
  const pause=vi.spyOn(messages,'findMany').mockImplementation(((args:Parameters<typeof find>[0])=>{
    if (args?.take!==20) return find(args)
    if (++visits===2) gate.resolve()
    return gate.promise.then(()=>find(args))
  }) as never)
  const send=(d:TestDevice,text:string)=>d.fetch(`/client/threads/${thread.id}/workspace/sheet/actions`,{method:'POST',json:{name:'briefing',v:1,data:{briefing:'questions',picks:{a:{text}},answers:[{id:'a',title:'Question',state:'answered',answer:text}],text}}})
  try {
    const both=await Promise.all([send(owner,'first'),send(other,'second')])
    expect(both.map(r=>r.status).sort()).toEqual([200,409])
    const winner=await both.find(r=>r.ok)!.json() as {sent:{text:string}}
    expect(turns).toEqual([winner.sent.text])
    expect((await send(other,'retry')).status).toBe(409)
    expect((await items(thread.id))[0]).toMatchObject({answers:[{text:winner.sent.text,v:1,briefing:'questions'}]})
  } finally {gate.resolve();pause.mockRestore();bot.off('interactionCreate',take)}
})

test('reusing a closed page name and version refuses the old attachment before dispatch',async()=>{
  const thread=await session('reissued')
  const publish=()=>put(thread.id,'sheet','<p>Version</p>',{'content-type':'text/html','x-ws-kind':'html'})
  await publish()
  const file=async()=> (await items(thread.id))[0]!.versions[0]!.url.match(/\/attachments\/(\d+)\//)![1]!
  const attachment=await file()
  expect((await fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/items/sheet`,{method:'DELETE',headers:{authorization:`Bot ${token}`}})).ok).toBe(true)
  await publish()
  expect(await file()).not.toBe(attachment)
  const stale=await owner.fetch(`/client/threads/${thread.id}/workspace/sheet/actions`,{method:'POST',json:{v:1,attachment,name:'review'}})
  expect(stale.status).toBe(409)
})

test('an unread page action expires on lost visibility, cancellation or version change',async()=>{
  const thread=await session('current only')
  const publish=()=>put(thread.id,'sheet','<p>Version</p>',{'content-type':'text/html','x-ws-kind':'html'})
  await publish()
  const prepare=()=>t.hub.workspace.action(thread.id,'sheet',t.config.ownerUserId,{v:1,name:'review',data:'private draft'})
  const read=(action:{customId:string})=>fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/actions/${action.customId.split(':')[3]}`,{headers:{authorization:`Bot ${token}`}})
  const cancelled=await prepare();cancelled.forget()
  expect((await read(cancelled)).status).toBe(404)
  const hidden=await prepare()
  const access=vi.spyOn(t.hub.access,'can').mockResolvedValue(false)
  try {expect.soft((await read(hidden)).status).toBe(404)} finally {access.mockRestore()}
  const stale=await prepare();await publish()
  expect((await read(stale)).status).toBe(404)
})

test('a Briefing answered on the other chat: its machine marks it sent, once, and nothing reaches the agent', async () => {
  const thread = await session('briefing elsewhere')
  const json = { 'content-type': 'application/json', 'x-ws-kind': 'briefing' }
  const spec = { title: 'Needs you', sections: [{ title: 'Needs you', items: [{ id: 'land', title: '1. OK to land?', choices: [{ label: 'Land it' }, { label: 'Not yet' }] }] }] }
  expect((await put(thread.id, 'status', JSON.stringify(spec), json)).status).toBe(200)
  const clicks: string[] = []
  const onBot = (i: Interaction) => { if (i.isButton() && i.channelId === thread.id) clicks.push(i.customId) }
  bot.on('interactionCreate', onBot)
  const answers = [{ id: 'land', title: '1. OK to land?', state: 'answered', answer: 'Land it' }]
  const body = (v: number, extra: Record<string, unknown> = {}) => JSON.stringify({ v, briefing: 'briefing', picks: { land: { choice: 'Land it' } }, answers, text: 'Answers to Needs you\n1. OK to land?: Land it', user_id: t.config.ownerUserId, ...extra })
  const answer = (v: number, credential = token, extra: Record<string, unknown> = {}) =>
    fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/items/status/answers`, { method: 'PUT', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: body(v, extra) })
  try {
    // Another machine, an older version, an unknown person, a missing item: refused.
    expect((await answer(1, peer)).status).toBe(404)
    expect((await answer(0)).status).toBe(400)
    expect((await answer(1, token, { user_id: '1' })).status).toBe(400)
    expect((await fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/items/none/answers`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: body(1) })).status).toBe(404)
    const first = await answer(1)
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ v: 1, briefing: 'briefing', answers, user_id: t.config.ownerUserId })
    await waitFor(() => frames.some((f) => f.t === 'WORKSPACE_ITEM' && f.d['thread_id'] === thread.id && f.d['id'] === 'status'))
    expect((await items(thread.id))[0]!).toMatchObject({ answers: [{ v: 1, briefing: 'briefing', answers }] })
    const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`,{method:'POST',json:{username:'reader'}})
    await t.hub.store.setProfile(invite.user.id,{tailscaleLogin:'reader@example.test'})
    await t.hub.reload()
    const reader=new TestDevice(t.hub,{'tailscale-user-login':'reader@example.test'})
    await reader.pair(invite.code)
    const path=`/client/threads/${thread.id}/workspace`
    const visible=await reader.json(path)
    expect(visible.items[0].id).toBe('status')
    expect.soft(visible.items[0].answers).toBeUndefined()
    const access=vi.spyOn(t.hub.access,'can').mockResolvedValue(false)
    try {
      const lost=await owner.fetch(path)
      expect.soft(await lost.text()).not.toContain('Land it')
    }finally{access.mockRestore()}
    expect((await items(thread.id))[0]!).toMatchObject({answers:[{v:1,answers}]})
    // Once: a repeat, and then a Send from the page, are refused.
    expect((await answer(1)).status).toBe(409)
    const send = await owner.fetch(`/client/threads/${thread.id}/workspace/status/actions`, { method: 'POST', json: { v: 1, name: 'briefing', data: { briefing: 'briefing', picks: { land: { choice: 'Not yet' } }, answers, text: 'x' } } })
    expect(send.status).toBe(409)
    // Nothing was clicked to the agent: it already has the answers from the other chat.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(clicks).toEqual([])
  } finally {
    bot.off('interactionCreate', onBot)
  }
}, 60_000)

test('several things compared come under a kind of their own, and are kept as a page like any other', async () => {
  const thread = await session('compared')
  const page = '<!doctype html><link rel="stylesheet" href="/kit/v3/kit.css"><script type="application/json" data-vk-compare>{"things":[]}</script>'
  expect(await (await put(thread.id, 'flats', page, { 'content-type': 'text/html', 'x-ws-kind': 'compare', 'x-ws-title': 'Five flats' })).json()).toMatchObject({ id: 'flats', v: 1 })
  expect(await items(thread.id)).toMatchObject([{ id: 'flats', kind: 'html', title: 'Five flats' }])
})

test('a Briefing: published as JSON and kept as its page; one Send per version reaches the agent and is kept', async () => {
  const { answersPrompt, briefingPage, checkBriefing } = await import('../src/briefing.ts')
  const thread = await session('briefing')
  const json = { 'content-type': 'application/json', 'x-ws-kind': 'briefing' }
  const spec = { title: 'Needs you', stats: [{ value: '3', label: 'landed today' }], sections: [
    { title: 'Needs you', items: [
      { id: 'land', title: '1. Colour picker: OK to land?', choices: [{ label: 'Land it', primary: true }, { label: 'I want changes' }] },
      { id: 'panels', title: '2. Which panels do you use?', multi: ['Search', 'Pins'], free: true },
    ] },
    { title: 'Fixed and live', items: [{ id: 'send', title: 'Send button on the theme colour', badge: 'live on your hub', tone: 'ok' }] },
  ] }
  // Not a Briefing: refused with the reason, nothing kept.
  const bad = await put(thread.id, 'status', JSON.stringify({ ...spec, sections: [] }), json)
  expect(bad.status).toBe(400)
  expect(await bad.text()).toContain('sections must have 1 to 12 entries')
  expect(await items(thread.id)).toEqual([])
  expect((await put(thread.id, 'status', '<p>x</p>', { 'content-type': 'text/html', 'x-ws-kind': 'briefing' })).status).toBe(400)
  // Kept as the page that draws it with the kit, titled from the Briefing.
  expect((await put(thread.id, 'status', JSON.stringify(spec), json)).status).toBe(200)
  const [item] = await items(thread.id)
  expect(item).toMatchObject({ id: 'status', kind: 'html', title: 'Needs you', v: 1 })
  const checked = checkBriefing(spec)
  if (!('briefing' in checked)) throw new Error(checked.invalid)
  expect(await (await fetch(`${t.hub.localUrl}${item!.versions[0]!.url}`)).text()).toBe(briefingPage(checked.briefing, 'Needs you'))
  expect(((await owner.json('/client/state')) as { features: string[] }).features).toContain('workspace-briefing')
  await put(thread.id, 'status', JSON.stringify(spec), { 'content-type': 'application/json' }).then((r) => expect(r.status).toBe(400))
  expect((await put(thread.id, 'status', JSON.stringify(spec), json)).status).toBe(200)

  // The agent's side (Kimaki): read what was asked and turn it into one turn of the person.
  const turns: string[] = []
  const onBot = async (i: Interaction) => {
    if (!i.isButton() || i.channelId !== thread.id) return
    const asked = (await (await fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/actions/${i.customId.split(':')[3]}`, { headers: { authorization: `Bot ${token}` } })).json()) as { item: string; name: string; data: { text: string; answers: never } }
    await fetch(`${t.hub.localUrl}/api/v10/interactions/${i.id}/${(i as ButtonInteraction).token}/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 6 }) })
    if (asked.name === 'briefing') turns.push(answersPrompt({ item: asked.item, text: asked.data.text, answers: asked.data.answers }))
  }
  bot.on('interactionCreate', onBot)
  const answers = [{ id: 'land', title: '1. Colour picker: OK to land?', state: 'answered', answer: 'Land it' }, { id: 'panels', title: '2. Which panels do you use?', state: 'open', answer: null }]
  const text = 'Answers to Needs you (1 answered, 1 left open)\n1. Colour picker: OK to land?: Land it\nLeft open: 2. Which panels do you use?'
  try {
    const send = (v: number, picks: unknown, list: unknown = answers) =>
      owner.fetch(`/client/threads/${thread.id}/workspace/status/actions`, { method: 'POST', json: { v, name: 'briefing', data: { briefing: 'briefing', picks, answers: list, text } } })
    // An earlier version cannot send; a Send without every item's answer is refused.
    expect((await send(1, { land: { choice: 'Land it' } })).status).toBe(409)
    expect((await send(2, 'nope')).status).toBe(400)
    expect((await send(2, { land: { choice: 'Land it' } }, [])).status).toBe(400)
    const first = (await (await send(2, { land: { choice: 'Land it' } })).json()) as { result: string }
    expect(first).toMatchObject({ result: 'done', sent: { v: 2, briefing: 'briefing', picks: { land: { choice: 'Land it' } }, answers, user_id: t.config.ownerUserId } })
    await waitFor(() => turns.length === 1)
    expect(turns[0]).toBe(`${text}\n\nWorkspace status: answers ${JSON.stringify({ answers })}`)
    // Once sent from a version, that version shows it and sends no more; every device reads it.
    expect((await send(2, { land: { choice: 'I want changes' } })).status).toBe(409)
    expect((await items(thread.id))[0]!).toMatchObject({ answers: [{ v: 2, briefing: 'briefing', picks: { land: { choice: 'Land it' } }, answers, text }] })
    // A newer version can change an answer: sent again, kept beside the first.
    expect((await put(thread.id, 'status', JSON.stringify(spec), json)).status).toBe(200)
    expect(((await (await send(3, { land: { choice: 'I want changes' } })).json()) as { result: string }).result).toBe('done')
    expect(((await items(thread.id))[0] as unknown as { answers: Array<{ v: number }> }).answers.map((a) => a.v)).toEqual([2, 3])
    expect(turns).toHaveLength(2)
  } finally {
    bot.off('interactionCreate', onBot)
  }
}, 60_000)

test('the answer to a page that names an older kit, or none, says which one to name', async () => {
  const kit = path.join(t.hub.api.webDir, 'workspace-kit')
  const thread = await session('kits'), html = { 'content-type': 'text/html', 'x-ws-kind': 'html' }
  const note = async (id: string, body: string) => ((await (await put(thread.id, id, body, html)).json()) as { note?: string }).note
  const page = (version: string) => `<!doctype html><link rel="stylesheet" href="/kit/${version}/kit.css"><body class="vk">Rows`
  // A hub that serves no kit has nothing to say.
  expect(await note('one', page('v1'))).toBeUndefined()
  fs.mkdirSync(kit)
  fs.writeFileSync(path.join(kit, 'manifest.json'), JSON.stringify({ latest: 'v3', versions: [] }))
  try {
    expect(await note('one', `${page('v1')} once more`)).toBe('This page loads /kit/v1/. Name /kit/v3/ instead: plain HTML (tables, forms, folds, lists) looks like the app there, with no style of your own.')
    expect(await note('one', page('v3'))).toBeUndefined()
    // A comparison made for the agent names the kit it was made for.
    expect(await note('flats', page('v2').replace('kit.css', 'compare.js'))).toBeUndefined()
    expect(await note('newest', page('latest'))).toBe('This page loads /kit/latest/. Name /kit/v3/ instead, so that it stays drawn as you made it.')
    expect(await note('own', '<!doctype html><h1>Rows</h1>')).toContain('/kit/v3/kit.css')
    const doc = await put(thread.id, 'doc', '# Rows', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc' })
    expect(await doc.json()).not.toHaveProperty('note')
  } finally { fs.rmSync(kit, { recursive: true }) }
  // It is taken as it was sent.
  expect((await items(thread.id)).find((i) => i.id === 'one')!.v).toBe(3)
})
