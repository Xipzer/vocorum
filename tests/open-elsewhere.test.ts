// "Open on Another Device" (src/open-elsewhere.ts): one window of one other device of the same person hears of
// it, the place is read and looked up with his rights, and nobody else learns that a device or a chat exists.
import { AttachmentBuilder, ChannelType, Client, GatewayIntentBits, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { WebSocket } from 'ws'
import { OWN_NAME } from '../src/auth.ts'
import { type OpenElsewhere, placeUrl, readPlace } from '../src/open-elsewhere.ts'
import { LOGIN, memberDevice, pairedDevice, startTestHub, type TestDevice, waitFor } from './helpers.ts'

type Frame = { t: string; d: any }
type Window = { ws: WebSocket; offers: any[]; frames: Frame[]; focus: (d: object) => Promise<void> }
let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client, laptop: TestDevice, phone: TestDevice, other: { userId: string; device: TestDevice }
let token = '', channel = '', secret = '', thread = '', message = '', file = '', covered = ''
const ids: Record<string, string> = {}
const open: WebSocket[] = []

async function window(device: TestDevice, takes = ['open-here']): Promise<Window> {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin } })
  open.push(ws)
  const frames: Frame[] = [], offers: any[] = []
  ws.on('message', (raw) => { const f = JSON.parse(String(raw)) as Frame; frames.push(f); if (f.t === 'OPEN_HERE') offers.push(f.d) })
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  // A message to the hub has been read once its answer to a later ping is back: frames are read in turn.
  const focus = async (d: object) => { ws.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible: true, takes, ...d } })); ws.ping(); await new Promise((r) => ws.once('pong', r)) }
  await focus({})
  return { ws, offers, frames, focus }
}
const ask = async (from: TestDevice, to: string, url: unknown) => {
  const r = await from.fetch(`/client/devices/${to}/open`, { method: 'POST', json: { url } })
  return { status: r.status, body: await r.json() as any }
}
const settle = () => new Promise((r) => setTimeout(r, 60))
// A fresh minute: the limit has a test of its own.
const forget = () => (t.hub.settings as unknown as { elsewhere: { asked: Map<string, number[]> } }).elsewhere.asked.clear()

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  laptop = await pairedDevice(t.hub, 'Laptop')
  phone = await pairedDevice(t.hub, 'iPhone')
  other = await memberDevice(t.hub, 'robin')
  for (const d of (await laptop.json('/client/devices')).devices) ids[d.name] = d.id
  ids['robin'] = (await other.device.json('/client/devices')).devices[0].id
  const minted = await t.hub.store.addBot('desk')
  token = `${minted.clientId}:${minted.secret}`
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((r) => bot.once('clientReady', () => r()))
  await bot.login(token)
  await ready
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const text = (await guild.channels.create({ name: 'garden', type: ChannelType.GuildText })) as TextChannel
  channel = text.id
  const sent = await text.send({ content: 'The plan', files: [new AttachmentBuilder(Buffer.from('# Beds'), { name: 'beds.md' }), new AttachmentBuilder(Buffer.from('# Gift'), { name: 'SPOILER_gift.md' })] })
  message = sent.id
  ;[file, covered] = [...sent.attachments.values()].map((a) => a.id) as [string, string]
  thread = ((await text.threads.create({ name: 'Rose bed' })) as ThreadChannel).id
  // A channel only the owner reads.
  secret = (await laptop.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'quiet', permission_overwrites: [{ id: t.config.guildId, type: 0, allow: '0', deny: '1024' }] } })).id
  const put = await fetch(`${t.hub.localUrl}/hub/workspace/${thread}/items/plan`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': 'The plan' }, body: '<p>Beds</p>' })
  expect(put.status, await put.text()).toBeLessThan(300)
}, 60_000)
afterAll(async () => { for (const ws of open) ws.terminate(); await bot?.destroy(); await t?.cleanup() })

test('only the app\'s own places are read, and what is sent on is built anew', () => {
  for (const url of ['#/c/12', '#/c/12/34', '#/c/12?w=plan', '#/c/12?w=plan@3', '#/c/12?w=a:56']) expect(placeUrl(readPlace(url)!)).toBe(url)
  for (const url of ['', null, 7, { a: 1 }, 'https://example.test/', 'javascript:alert(1)', '//example.test', '#/c/12/34/56', '#/c/12?w=plan&x=1', '#/c/12?w=../x', '#/c/12\n', ' #/c/12', '#/x/terminal', '#pair=ABCDEFGHIJ', '#/c/' + '1'.repeat(300)])
    expect(readPlace(url), String(url)).toBeNull()
})

test('each kind of place arrives with its name, at the device that was asked and no other', async () => {
  const a = await window(phone), mine = await window(laptop), theirs = await window(other.device)
  for (const [url, kind, title] of [[`#/c/${channel}`, 'chat', 'garden'], [`#/c/${channel}/${message}`, 'message', 'garden'], [`#/c/${thread}?w=plan@1`, 'item', 'The plan'], [`#/c/${channel}?w=a:${file}`, 'file', 'beds.md'], [`#/c/${channel}?w=a:${covered}`, 'file', 'Spoiler']] as const) {
    expect(await ask(laptop, ids['iPhone']!, url)).toEqual({ status: 200, body: { reached: true } })
    await waitFor(() => a.offers.some((o) => o.url === url))
    expect(a.offers.at(-1)).toMatchObject({ from: { name: 'Laptop' }, url, kind, title, chat_id: url.includes(thread) ? thread : channel })
  }
  // Covered by its component alone, a file has no name there either.
  const box = await (bot.channels.cache.get(channel) as TextChannel).send({ flags: 1 << 15, files: [new AttachmentBuilder(Buffer.from('x'), { name: 'gift-list.txt' })], components: [{ type: 17, spoiler: true, components: [{ type: 13, file: { url: 'attachment://gift-list.txt' } }] }] } as never)
  await ask(laptop, ids['iPhone']!, `#/c/${channel}?w=a:${box.attachments.first()!.id}`)
  await waitFor(() => a.offers.length === 6)
  expect(a.offers.at(-1)).toMatchObject({ kind: 'file', title: 'Spoiler' })
  await settle()
  expect([a.offers.length, mine.offers.length, theirs.offers.length]).toEqual([6, 0, 0])
  expect(JSON.stringify(a.offers)).not.toContain('gift')
  for (const w of [a, mine, theirs]) w.ws.terminate()
  forget()
})

test('the browser of the hub\'s own computer is "This computer" there alone', async () => {
  const owner = t.config.ownerUserId, here = await t.hub.store.createDevice(OWN_NAME, owner, 'web', true), named = `your ${t.hub.sleep.says().kind}`
  const a = await window(phone)
  await (t.hub.settings as unknown as { elsewhere: OpenElsewhere }).elsewhere.send({ userId: owner, device: here }, ids['iPhone']!, `#/c/${channel}`)
  await waitFor(() => a.offers.length === 1)
  expect(a.offers[0].from.name).toBe(named)
  // One that was paired by that name has it from him.
  expect(t.hub.nameElsewhere(await t.hub.store.createDevice(OWN_NAME, owner))).toBe(OWN_NAME)
  a.ws.terminate()
  forget()
})

test('one window: the one in front, else the one used last; one too old to show it does not count', async () => {
  const url = `#/c/${channel}`
  const [one, two, old] = [await window(phone), await window(phone), await window(phone, [])]
  await one.focus({ visible: false })
  await two.focus({ visible: true })
  await old.focus({ visible: true, takes: [] })
  await ask(laptop, ids['iPhone']!, url)
  await settle()
  expect([one.offers.length, two.offers.length, old.offers.length]).toEqual([0, 1, 0])
  await two.focus({ visible: false })
  await one.focus({ visible: false })
  await ask(laptop, ids['iPhone']!, url)
  await settle()
  expect([one.offers.length, two.offers.length, old.offers.length]).toEqual([1, 1, 0])
  one.ws.terminate(); two.ws.terminate()
  await waitFor(() => t.hub.events.connections().length === 1)
  expect((await ask(laptop, ids['iPhone']!, url)).body).toEqual({ reached: false })
  expect(old.offers).toEqual([])
  old.ws.terminate()
  forget()
})

test('another person\'s device, one that does not exist and one signed out are the same answer; so is what he may not read', async () => {
  const theirs = await window(other.device), a = await window(phone)
  const none = await ask(laptop, 'no-such-device', `#/c/${channel}`)
  expect(none.status).toBe(404)
  expect(await ask(laptop, ids['robin']!, `#/c/${channel}`)).toEqual(none)
  expect((await ask(laptop, ids['Laptop']!, `#/c/${channel}`)).status).toBe(400)
  expect((await ask(laptop, ids['iPhone']!, 'https://example.test/')).status).toBe(400)
  expect(theirs.offers).toEqual([])
  // Robin, to a second device of his own: a hidden channel is one that does not exist.
  const second = new (laptop.constructor as typeof TestDevice)(t.hub, { 'tailscale-user-login': other.device.tailscaleLogin })
  await second.pair(await t.hub.store.createPairing('Robin tablet', { userId: other.userId }))
  const tablet = (await other.device.json('/client/devices')).devices.find((d: { name: string }) => d.name === 'Robin tablet').id
  const w = await window(second)
  expect((await ask(other.device, tablet, `#/c/${channel}`)).body).toEqual({ reached: true })
  const hidden = await ask(other.device, tablet, `#/c/${secret}`)
  expect(hidden).toEqual(await ask(other.device, tablet, '#/c/999999999999999999'))
  expect(hidden.status).toBe(404)
  // A message, a file and an item are looked for in the chat that is named, never elsewhere.
  for (const url of [`#/c/${thread}/${message}`, `#/c/${thread}?w=a:${file}`, `#/c/${channel}?w=plan`, `#/c/${thread}?w=plan@9`, `#/c/${thread}?w=plan@0`]) expect((await ask(other.device, tablet, url)).status, url).toBe(404)
  await settle()
  expect(w.offers.length).toBe(1)
  expect(a.offers).toEqual([])
  for (const x of [theirs, a, w]) x.ws.terminate()
  forget()
})

test('a session that ended is sent nothing, though its socket is still there', async () => {
  const third = await pairedDevice(t.hub, 'Old tablet')
  const id = (await laptop.json('/client/devices')).devices.find((d: { name: string }) => d.name === 'Old tablet').id
  const w = await window(third)
  await t.hub.store.deleteSession(third.cookie!.split('=')[1]!)
  expect((await ask(laptop, id, `#/c/${channel}`)).body).toEqual({ reached: false })
  await settle()
  expect(w.offers).toEqual([])
  w.ws.terminate()
  forget()
})

test('ten in a minute, each person for himself', async () => {
  for (let i = 0; i < 10; i++) expect((await ask(laptop, ids['iPhone']!, `#/c/${channel}`)).status).toBe(200)
  expect((await ask(phone, ids['Laptop']!, `#/c/${channel}`)).status).toBe(429)
  expect((await ask(other.device, ids['robin']!, `#/c/${channel}`)).status).toBe(400)
  forget()
})
