// The client API drives a real discord.js bot the way Discord would.

import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import zlib from 'node:zlib'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  GatewayIntentBits,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Interaction,
  type Message,
  type TextChannel,
} from 'discord.js'
import { botTokenKey } from '../src/store.ts'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'
import { withChanges } from '../src/changes.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let phone: TestDevice
let general: string
const received: Message[] = []

beforeAll(async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('laptop')
  await t.hub.reload()
  bot = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildMessageReactions],
    rest: { api: `${t.hub.localUrl}/api`, version: '10' },
  })
  bot.on('messageCreate', (message) => {
    if (!message.author.bot) received.push(message)
  })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  phone = await pairedDevice(t.hub)
  general = (await phone.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
})

afterAll(async () => {
  await bot.destroy()
  await t.cleanup()
})

test('state lists the guild, channels, users and the bot', async () => {
  const state = await phone.json('/client/state')
  expect({
    guild: state.guild.name,
    channels: state.channels.map((c: { name: string }) => c.name),
    users: state.users.map((u: { username: string; bot: boolean }) => `${u.username}${u.bot ? ' (bot)' : ''}`).sort(),
    me: state.me.id === t.config.ownerUserId,
  }).toMatchInlineSnapshot(`
    {
      "channels": [
        "general",
      ],
      "guild": "Home",
      "me": true,
      "users": [
        "Kimaki (bot)",
        "owner",
      ],
    }
  `)
})

test('a file of any size streams to disk, reaches the bot whole, and is served in byte ranges', async () => {
  // 60 MB: past the old 25 MB cap and the multipart route's own limit.
  const big = Buffer.alloc(60 * 1024 * 1024, 7)
  big.write('START', 0)
  big.write('END', big.length - 3)
  const upload = await phone.json('/client/uploads', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-filename': encodeURIComponent('big file.bin') }, body: big })
  expect([upload.size, upload.filename]).toEqual([big.length, 'big file.bin'])
  await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'a big one', attachmentIds: [upload.id] } })
  const message = await waitFor(() => received.find((m) => m.content === 'a big one'))
  const url = message.attachments.first()!.url
  const whole = Buffer.from(await (await fetch(url)).arrayBuffer())
  expect([whole.length, whole.subarray(0, 5).toString(), whole.subarray(-3).toString()]).toEqual([big.length, 'START', 'END'])
  const tail = await fetch(url, { headers: { range: 'bytes=-3' } })
  expect([tail.status, tail.headers.get('content-range'), await tail.text()]).toEqual([206, `bytes ${big.length - 3}-${big.length - 1}/${big.length}`, 'END'])
  const head = await fetch(url, { headers: { range: 'bytes=0-4' } })
  expect([head.status, await head.text()]).toEqual([206, 'START'])
  expect((await fetch(url, { headers: { range: `bytes=${big.length}-` } })).status).toBe(416)
  // Sent in pieces with no length announced (chunked), as an app that cannot hold the file sends it.
  const pieces = await new Promise<{ status: number; body: { size: number; filename: string } }>((resolve, reject) => {
    const req = http.request(`${t.hub.localUrl}/client/uploads`, { method: 'POST', headers: { cookie: phone.cookie!, origin: phone.origin, 'tailscale-user-login': LOGIN, 'content-type': 'video/mp4', 'x-filename': 'clip.mp4' } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()) }))
    })
    req.on('error', reject)
    expect(req.getHeader('content-length')).toBeUndefined()
    for (let i = 0; i < 5; i++) req.write(Buffer.alloc(8 * 1024 * 1024, i))
    req.end()
  })
  expect([pieces.status, pieces.body.size, pieces.body.filename]).toEqual([200, 40 * 1024 * 1024, 'clip.mp4'])
  // An upload cut off half way leaves nothing behind.
  const cut = http.request(`${t.hub.localUrl}/client/uploads`, { method: 'POST', headers: { cookie: phone.cookie!, origin: phone.origin, 'tailscale-user-login': LOGIN, 'content-type': 'application/octet-stream', 'x-filename': 'cut.bin', 'content-length': String(10 * 1024 * 1024) } })
  cut.on('error', () => {})
  cut.write(Buffer.alloc(1024 * 1024))
  const dir = path.join(t.paths.attachments, '.incoming')
  await waitFor(() => fs.existsSync(dir) && fs.readdirSync(dir).length === 1)
  cut.destroy()
  await waitFor(() => fs.readdirSync(dir).length === 0)
}, 120_000)

test('a posted message with an upload reaches the bot; the file is served only when signed or signed in', async () => {
  const form = new FormData()
  form.append('file', new Blob(['hello file'], { type: 'text/plain' }), 'notes.txt')
  const upload = await phone.json('/client/uploads', { method: 'POST', body: form })
  expect(upload.url).toMatch(/^\/attachments\/\d+\/notes\.txt\?ex=[0-9a-f]+&hm=[0-9a-f]{32}$/)

  await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'hello bot', attachmentIds: [upload.id], descriptions: { [upload.id]: ' Meeting notes ' } } })
  const message = await waitFor(() => received.find((m) => m.content === 'hello bot'))
  expect(message.author.id).toBe(t.config.ownerUserId)
  const attachment = message.attachments.first()!
  // Alt text set in the composer: the bot and every device get it as description.
  expect(attachment.description).toBe('Meeting notes')
  const loaded = (await phone.json(`/client/channels/${general}/messages`)).messages.find((m: { id: string }) => m.id === message.id)
  expect(loaded.attachments[0].description).toBe('Meeting notes')
  // Absolute for bots: Kimaki downloads it with a plain fetch.
  expect(attachment.url.startsWith(`${t.hub.localUrl}/attachments/`)).toBe(true)
  expect(await (await fetch(attachment.url)).text()).toBe('hello file')

  const unsigned = attachment.url.split('?')[0]!
  const tampered = attachment.url.replace(/hm=(.)/, (_m, c: string) => `hm=${c === '0' ? '1' : '0'}`)
  expect({
    unsigned: (await fetch(unsigned)).status,
    tampered: (await fetch(tampered)).status,
    session: (await fetch(unsigned, { headers: { cookie: phone.cookie! } })).status,
  }).toEqual({ unsigned: 404, tampered: 404, session: 200 })
})

const guard = ['nosniff', "default-src 'none'; sandbox"]
const sentFile = async (name: string, type: string, body: Buffer, content: string) => {
  const upload = await phone.json('/client/uploads', { method: 'POST', headers: { 'content-type': type, 'x-filename': name }, body })
  await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content, attachmentIds: [upload.id] } })
  return (await waitFor(() => received.find((m) => m.content === content))).attachments.first()!.url
}
const headersOf = async (url: string) => {
  const res = await fetch(url, { method: 'HEAD' })
  return [res.headers.get('content-type'), res.headers.get('content-disposition')!.split(';')[0], res.headers.get('x-content-type-options'), res.headers.get('content-security-policy')]
}

test('a PDF is shown in place only when asked, and only a file that is one', async () => {
  const real = await sentFile('report.pdf', 'application/pdf', Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n'), 'a real pdf')
  // Any link to it downloads, as before; the embed asks to be shown.
  expect(await headersOf(real)).toEqual(['application/octet-stream', 'attachment', ...guard])
  expect(await headersOf(`${real}&inline=1`)).toEqual(['application/pdf', 'inline', ...guard])
  const shown = await fetch(`${real}&inline=1`, { headers: { range: 'bytes=0-4' } })
  expect([shown.status, shown.headers.get('content-type'), await shown.text()]).toEqual([206, 'application/pdf', '%PDF-'])
  // A page that calls itself a PDF still downloads; a PDF's bytes under a page's type are letters, never a PDF.
  const page = await sentFile('page.pdf', 'application/pdf', Buffer.from('<html><script>alert(1)</script></html>'), 'not a pdf')
  expect(await headersOf(`${page}&inline=1`)).toEqual(['application/octet-stream', 'attachment', ...guard])
  const other = await sentFile('page.html', 'text/html', Buffer.from('%PDF-1.7 <script>alert(1)</script>'), 'pdf bytes as a page')
  expect(await headersOf(`${other}&inline=1`)).toEqual(['text/plain; charset=utf-8', 'inline', ...guard])
})

test('a text file is shown as plain text only when asked, whatever kind of text it is', async () => {
  for (const [name, type] of [['notes.txt', 'text/plain'], ['data.json', 'application/json; charset=utf-8'], ['page.html', 'text/html'], ['run.js', 'text/javascript']] as const) {
    const url = await sentFile(name, type, Buffer.from('<script>alert(1)</script> \u00e9'), `whole ${name}`)
    expect([name, ...(await headersOf(url))]).toEqual([name, 'application/octet-stream', 'attachment', ...guard])
    expect([name, ...(await headersOf(`${url}&inline=1`))]).toEqual([name, 'text/plain; charset=utf-8', 'inline', ...guard])
    const part = await fetch(`${url}&inline=1`, { headers: { range: 'bytes=0-7' } })
    expect([part.status, part.headers.get('content-type'), await part.text()]).toEqual([206, 'text/plain; charset=utf-8', '<script>'])
  }
  // What a browser would run or draw by its own type, and what nobody said is text. A drawing keeps its type, so an <img> shows it.
  for (const [name, type, given] of [['drawing.svg', 'image/svg+xml', 'image/svg+xml'], ['loud.svg', 'image/SVG+xml', 'image/svg+xml'], ['page.xhtml', 'application/xhtml+xml', 'application/octet-stream'], ['notes.bin', 'application/octet-stream', 'application/octet-stream']] as const) {
    const url = await sentFile(name, type, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), `whole ${name}`)
    expect([name, ...(await headersOf(`${url}&inline=1`))]).toEqual([name, given, 'attachment', ...guard])
  }
})

test('bot uploads land on disk, not in the database as data: URIs', async () => {
  const channel = (await bot.channels.fetch(general)) as TextChannel
  const sent = await channel.send({ content: 'diagram', files: [new AttachmentBuilder(Buffer.from('PNGDATA'), { name: 'flow.png' })] })
  expect(sent.attachments.first()!.url).toMatch(/\/attachments\/\d+\/flow\.png\?ex=[0-9a-f]+&hm=/)
  const { messages } = await phone.json(`/client/channels/${general}/messages`)
  const last = messages.at(-1)
  expect(last.attachments[0].url).toMatch(/^\/attachments\/\d+\/flow\.png\?ex=[0-9a-f]+&hm=/)
  expect(await (await phone.fetch(last.attachments[0].url)).text()).toBe('PNGDATA')
})

test('the event socket streams dispatches for the guild', async () => {
  const events: Array<{ t: string; d: any }> = []
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { 'tailscale-user-login': LOGIN, origin: phone.origin, cookie: phone.cookie! } })
  ws.on('message', (data) => events.push(JSON.parse(String(data))))
  await waitFor(() => events.some((e) => e.t === 'HELLO'))
  const channel = (await bot.channels.fetch(general)) as TextChannel
  await channel.sendTyping()
  const sent = await channel.send('streamed')
  await sent.edit('streamed (edited)')
  await sent.react('👍')
  await sent.delete()
  await waitFor(() => events.some((e) => e.t === 'MESSAGE_DELETE'))
  ws.close()
  expect(events.map((e) => e.t).filter((type) => !['PRESENCE_UPDATE', 'SESSION_LINKS', 'SESSION_STATE', 'MACHINES_UPDATE'].includes(type))).toEqual(['HELLO', 'TYPING_START', 'MESSAGE_CREATE', 'MESSAGE_UPDATE', 'MESSAGE_REACTION_ADD', 'MESSAGE_DELETE'])
})

test('voice notes carry the voice flag, duration and waveform', async () => {
  const form = new FormData()
  form.append('file', new Blob([Buffer.from('OggS fake')], { type: 'audio/ogg' }), 'voice-message.ogg')
  form.append('voice', '1')
  form.append('durationSecs', '2.5')
  form.append('waveform', Buffer.alloc(32, 7).toString('base64'))
  const upload = await phone.json('/client/uploads', { method: 'POST', body: form })
  await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: `Look at <#${general}>.`, attachmentIds: [upload.id], voice: true } })
  const message = await waitFor(() => received.find((m) => m.attachments.first()?.name === 'voice-message.ogg'))
  // What is written beside it goes out in the same message: "Give to my agent…" names the thread there (R199).
  expect(message.content).toBe(`Look at <#${general}>.`)
  const attachment = message.attachments.first()!
  expect({ flags: message.flags.has('IsVoiceMessage'), duration: attachment.duration, waveform: Boolean(attachment.waveform), type: attachment.contentType }).toEqual({
    flags: true,
    duration: 2.5,
    waveform: true,
    type: 'audio/ogg',
  })
})

test('a voice note takes files with it, and says when one of them was tapped', async () => {
  const upload = async (name: string, type: string, voice = false) => {
    const form = new FormData()
    form.append('file', new Blob([Buffer.from('some bytes')], { type }), name)
    if (voice) for (const [key, value] of [['voice', '1'], ['durationSecs', '9'], ['waveform', Buffer.alloc(32, 7).toString('base64')]] as const) form.append(key, value)
    return (await phone.json('/client/uploads', { method: 'POST', body: form })).id as string
  }
  const note = async () => await upload('voice-message.ogg', 'audio/ogg', true)
  const send = async (attachmentIds: string[], more: object = {}) => await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: '', attachmentIds, voice: true, ...more } })
  const two = [await upload('one.png', 'image/png'), await upload('two.png', 'image/png')]
  const posted = await send([await note(), ...two], { marks: [{ at: 1.234, n: 2 }, { at: 3, n: 1 }, { at: 4, n: 3 }, { at: -1, n: 1 }, { at: 5, n: 0 }, { at: 'x', n: 1 }, null, { at: 6, n: 1.5 }] })
  const marks = [{ at: 1.23, n: 2 }, { at: 3, n: 1 }]
  expect(posted).toMatchObject({ flags: 1 << 13, voice_marks: marks, attachments: [{ filename: 'voice-message.ogg', duration_secs: 9 }, { filename: 'one.png' }, { filename: 'two.png' }] })
  // Its agent's bot is given them too, by the address it asks.
  expect(await bot.rest.get(`/channels/${general}/messages/${posted.id}`)).toMatchObject({ voice_marks: marks })
  const alone = await send([await note()], { marks: [{ at: 1, n: 1 }] })
  expect(alone.flags).toBe(1 << 13)
  expect(alone).not.toHaveProperty('voice_marks')
  // Only the first file is the recording: anything else makes it a message with files, as before.
  const other = await send([await upload('three.png', 'image/png'), await note()], { marks: [{ at: 1, n: 1 }] })
  expect(other.flags ?? 0).toBe(0)
  expect(other).not.toHaveProperty('voice_marks')
  expect((await phone.json('/client/state')).features).toContain('voice-with-files')
})

test('a message in a channel names the model its thread begins on; anything else there is refused', async () => {
  const send = (json: object, channel = general) => phone.fetch(`/client/channels/${channel}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) })
  const start = { model: 'example/quick-2', variant: 'high' }
  const packet = new Promise<Record<string, unknown>>((resolve) => bot.on('raw' as never, ((p: { t: string; d: Record<string, unknown> }) => { if (p.t === 'MESSAGE_CREATE' && p.d['content'] === 'On another model') resolve(p.d) }) as never))
  const once = { nonce: '77001', enforce_nonce: true }
  const posted = await (await send({ content: 'On another model', start: { ...start, name: 'Quick' }, ...once })).json() as { id: string }
  expect(posted).toMatchObject({ start })
  expect((await packet)['start']).toEqual(start)
  // Told again (a restart of the bot, a lost answer): the same message, with the same model.
  expect(await bot.rest.get(`/channels/${general}/messages/${posted.id}`)).toMatchObject({ start })
  expect(await (await send({ content: 'On another model', start: { model: 'example/other' }, ...once })).json()).toMatchObject({ id: posted.id, start })
  expect(await (await send({ content: 'On its own' })).json()).not.toHaveProperty('start')
  for (const wrong of ['example/quick-2', {}, { model: 'quick' }, { model: 'example/quick 2' }, { model: `example/${'x'.repeat(200)}` }, { ...start, variant: 'a b' }, { ...start, variant: 5 }]) expect((await send({ content: 'No', start: wrong })).status).toBe(400)
  const thread = await phone.json(`/client/channels/${general}/messages/${posted.id}/threads`, { method: 'POST', json: { name: 'Begun' } })
  expect((await send({ content: 'In it', start }, thread.id)).status).toBe(400)
})

test('what a bot takes beside a message is known while its computer is away too', async () => {
  const minted = await t.hub.store.addBot('attic')
  await t.hub.reload()
  const guildId = (await phone.json('/client/state')).guild.id as string
  await t.hub.twin.prisma.channel.create({ data: { id: '910000000000000001', type: 4, guildId, name: 'attic' } })
  const attic = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => attic.once('clientReady', () => resolve()))
  const token = `${minted.clientId}:${minted.secret}`
  await attic.login(token)
  await ready
  const hello = async (features: string[]) => expect((await fetch(`${t.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ features }) })).status).toBe(200)
  const said = async () => { const m = (await t.hub.sessions.machines()).find((one) => one.name === 'attic'); return { online: m?.online, features: m?.features ?? [] } }
  try {
    await hello(['delivery', 'start-model', 'voice-marks', 'first-plan-goes-on'])
    expect((await said()).features).toEqual(['first-plan-goes-on', 'voice-marks', 'start-model'])
  } finally { await attic.destroy() }
  await waitFor(async () => (await said()).online === false)
  // What only a computer that is there can do is not offered then.
  expect((await said()).features).toEqual(['voice-marks', 'start-model'])
  expect((await t.hub.store.listBots()).find((b) => b.machine === 'attic')?.takes).toEqual(['voice-marks', 'start-model'])
})

test('a silent message keeps SUPPRESS_NOTIFICATIONS and nothing else the client asks for', async () => {
  const posted = await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'quiet update', flags: (1 << 12) | (1 << 2) | (1 << 15) } })
  expect(posted.flags).toBe(1 << 12)
  const message = await waitFor(() => received.find((m) => m.content === 'quiet update'))
  expect(message.flags.toArray()).toEqual(['SuppressNotifications'])
  expect((await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'loud update' } })).flags ?? 0).toBe(0)
})

test('a press he was told nobody took no longer counts once he answers anew', async () => {
  const held: ButtonInteraction[] = [], took: string[] = []
  const hold = (interaction: Interaction) => { if (interaction.isButton() && interaction.customId.startsWith('late-')) held.push(interaction) }
  bot.on('interactionCreate', hold)
  try {
    const channel = (await bot.channels.fetch(general)) as TextChannel
    const button = (label: string) => new ButtonBuilder().setCustomId(`late-${label}`).setLabel(label).setStyle(ButtonStyle.Primary)
    const { id: messageId } = await channel.send({ content: 'Shall I?', components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button('yes'), button('no'))] })
    const press = (customId: string) => phone.json('/client/interactions', { method: 'POST', json: { type: 'button', channelId: general, messageId, customId, attempt: crypto.randomUUID() } })
    const take = (interaction: ButtonInteraction) => interaction.deferUpdate().then(() => { took.push(interaction.customId) }, () => {})
    expect((await press('late-yes')).acknowledged).toBe(false)
    const second = press('late-no')
    await waitFor(() => held.length === 2)
    await take(held[0]!)
    await take(held[1]!)
    expect((await second).acknowledged).toBe(true)
    expect(took).toEqual(['late-no'])
    // With nothing pressed after it, a bot that is only slow can still take it.
    expect((await press('late-yes')).acknowledged).toBe(false)
    await take(held[2]!)
    expect(took).toEqual(['late-no', 'late-yes'])
  } finally { bot.off('interactionCreate', hold) }
}, 30_000)

test('buttons, selects and modals round-trip through the bot', async () => {
  bot.on('interactionCreate', async (interaction) => {
    if (interaction.isButton() && interaction.customId === 'open') {
      await interaction.showModal(
        new ModalBuilder()
          .setCustomId('ask')
          .setTitle('Question')
          .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('answer').setLabel('Answer').setStyle(TextInputStyle.Short))),
      )
    }
    if (interaction.isStringSelectMenu()) await interaction.update({ content: `picked ${interaction.values.join(',')}`, components: [] })
    if (interaction.isModalSubmit() && interaction.customId === 'ask') await interaction.reply({ content: `answer: ${interaction.fields.getTextInputValue('answer')}` })
  })
  const channel = (await bot.channels.fetch(general)) as TextChannel
  const prompt = await channel.send({
    content: 'choose',
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('open').setLabel('Open').setStyle(ButtonStyle.Primary)),
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId('pick').addOptions({ label: 'A', value: 'a' }, { label: 'B', value: 'b' })),
    ],
  })

  const click = await phone.json('/client/interactions', { method: 'POST', json: { type: 'button', channelId: general, messageId: prompt.id, customId: 'open' } })
  expect({ type: click.type, modal: click.data.custom_id, title: click.data.title }).toEqual({ type: 9, modal: 'ask', title: 'Question' })

  const submit = await phone.json('/client/interactions', { method: 'POST', json: { type: 'modal', channelId: general, messageId: prompt.id, customId: 'ask', components: [{ type: 4, customId: 'answer', row: true, value: '42' }] } })
  expect({ type: submit.type, content: submit.data.content }).toEqual({ type: 4, content: 'answer: 42' })

  const select = await phone.json('/client/interactions', { method: 'POST', json: { type: 'select', channelId: general, messageId: prompt.id, customId: 'pick', values: ['b'] } })
  expect(select.type).toBe(7)
  const { messages } = await phone.json(`/client/channels/${general}/messages`)
  expect(messages.find((m: { id: string }) => m.id === prompt.id).content).toBe('picked b')
  // An empty list is sent, as Discord sends it: a page that lays a row over the one it holds
  // must not keep the buttons that were taken off.
  expect(messages.find((m: { id: string }) => m.id === prompt.id).components).toEqual([])

  // The bot took the buttons off with that answer. A press from a page that still draws them (a
  // second device, a page that was away) is refused with a reason the page reads: it then says
  // that the buttons are no longer active and reads the message again.
  const late = await phone.fetch('/client/interactions', { method: 'POST', json: { type: 'button', channelId: general, messageId: prompt.id, customId: 'open' } })
  expect(late.status).toBe(400)
  expect(await late.json()).toEqual({ error: 'No such component on this message', reason: 'no-such-component' })
  const lateMenu = await phone.fetch('/client/interactions', { method: 'POST', json: { type: 'select', channelId: general, messageId: prompt.id, customId: 'pick', values: ['a'] } })
  expect(await lateMenu.json()).toEqual({ error: 'No such component on this message', reason: 'no-such-component' })
})

test('a press on a control that is disabled in the stored message is refused, and the bot never sees it', async () => {
  const seen: string[] = []
  const on = (interaction: { isButton(): boolean; isStringSelectMenu(): boolean; customId: string }) => { if (interaction.isButton() || interaction.isStringSelectMenu()) seen.push(interaction.customId) }
  bot.on('interactionCreate', on as never)
  try {
    const channel = (await bot.channels.fetch(general)) as TextChannel
    const prompt = await channel.send({
      content: 'held',
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('held-off').setLabel('Off').setStyle(ButtonStyle.Primary).setDisabled(true)),
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId('held-pick').setDisabled(true).addOptions({ label: 'A', value: 'a' })),
      ],
    })
    const button = await phone.fetch('/client/interactions', { method: 'POST', json: { type: 'button', channelId: general, messageId: prompt.id, customId: 'held-off' } })
    expect(button.status).toBe(400)
    expect(await button.json()).toEqual({ error: 'This component is disabled', reason: 'no-such-component' })
    const menu = await phone.fetch('/client/interactions', { method: 'POST', json: { type: 'select', channelId: general, messageId: prompt.id, customId: 'held-pick', values: ['a'] } })
    expect(menu.status).toBe(400)
    expect(await menu.json()).toEqual({ error: 'This component is disabled', reason: 'no-such-component' })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(seen).toEqual([])
  } finally {
    bot.off('interactionCreate', on as never)
  }
})

test('modal selects, radio groups and checkboxes reach the bot in Discord shape, channel picks limited to visible channels', async () => {
  const raw = new Promise<Record<string, any>>((resolve) => {
    const on = (packet: { t?: string; d?: { type?: number; data?: Record<string, any> } }) => {
      if (packet.t !== 'INTERACTION_CREATE' || packet.d?.type !== 5 || packet.d.data?.['custom_id'] !== 'form') return
      bot.off('raw', on)
      resolve(packet.d.data)
    }
    bot.on('raw', on)
  })
  bot.on('interactionCreate', async (interaction) => {
    if (interaction.isButton() && interaction.customId === 'open-form') await interaction.showModal(new ModalBuilder().setCustomId('form').setTitle('Form').addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Name').setStyle(TextInputStyle.Short))))
    if (interaction.isModalSubmit() && interaction.customId === 'form') await interaction.reply({ content: 'form received' })
  })
  // The bot opens the form for this person: only then can it be submitted.
  const opener = await ((await bot.channels.fetch(general)) as TextChannel).send({ content: 'a form', components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('open-form').setLabel('Open').setStyle(ButtonStyle.Primary))] })
  expect((await phone.json('/client/interactions', { method: 'POST', json: { type: 'button', channelId: general, messageId: opener.id, customId: 'open-form' } })).type).toBe(9)
  const owner = t.config.ownerUserId
  const components = [
    { type: 3, customId: 'flavours', id: 11, parentId: 10, values: ['apple', 'cherry'] },
    { type: 4, customId: 'name', value: 'Bea' },
    { type: 5, customId: 'who', values: [owner] },
    { type: 8, customId: 'where', values: [general, '1'] },
    { type: 21, customId: 'size', value: 'large' },
    { type: 22, customId: 'extras', values: ['sprinkles'] },
    { type: 23, customId: 'gift', value: true },
  ]
  const submit = await phone.json('/client/interactions', { method: 'POST', json: { type: 'modal', channelId: general, customId: 'form', components } })
  expect(submit.data.content).toBe('form received')
  const data = await raw
  expect(data['components']).toEqual([
    { type: 18, id: 10, component: { type: 3, id: 11, custom_id: 'flavours', values: ['apple', 'cherry'] } },
    { type: 18, component: { type: 4, custom_id: 'name', value: 'Bea' } },
    { type: 18, component: { type: 5, custom_id: 'who', values: [owner] } },
    { type: 18, component: { type: 8, custom_id: 'where', values: [general] } },
    { type: 18, component: { type: 21, custom_id: 'size', value: 'large' } },
    { type: 18, component: { type: 22, custom_id: 'extras', values: ['sprinkles'] } },
    { type: 18, component: { type: 23, custom_id: 'gift', value: true } },
  ])
  expect(data['resolved']).toMatchObject({ users: { [owner]: { id: owner } }, members: { [owner]: {} }, channels: { [general]: { id: general } } })
})

test('slash commands and autocomplete', async () => {
  await bot.application!.commands.set(
    [{ name: 'echo', description: 'Echo text', options: [{ name: 'text', description: 'Text', type: 3, required: true, autocomplete: true }] }],
    t.config.guildId,
  )
  bot.on('interactionCreate', async (interaction) => {
    if (interaction.isAutocomplete() && interaction.options.getFocused() !== 'quiet') await interaction.respond([{ name: `${interaction.options.getFocused()}!`, value: 'x' }])
    if (interaction.isChatInputCommand()) await interaction.reply(`echo: ${interaction.options.getString('text')}`)
  })
  const state = await phone.json('/client/state')
  expect(state.commands.map((c: { name: string }) => c.name)).toEqual(['echo'])
  const auto = await phone.json('/client/autocomplete', { method: 'POST', json: { channelId: general, name: 'echo', focused: 'text', options: [{ name: 'text', type: 3, value: 'hi' }] } })
  expect(auto).toEqual({ choices: [{ name: 'hi!', value: 'x' }] })
  const quiet = await phone.json('/client/autocomplete', { method: 'POST', json: { channelId: general, name: 'echo', focused: 'text', options: [{ name: 'text', type: 3, value: 'quiet' }] } })
  expect(quiet).toEqual({ choices: [], unanswered: true })
  const run = await phone.json('/client/commands', { method: 'POST', json: { channelId: general, name: 'echo', options: [{ name: 'text', type: 3, value: 'yo' }] } })
  expect(run.data.content).toBe('echo: yo')
})

test('two simultaneous corrections to one revision leave one reviewable winner', async () => {
  const room = await phone.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'review-corrections' } })
  const messages = `/client/channels/${room.id}/messages`
  const original = await phone.json(messages, { method: 'POST', json: { content: 'Working draft' } })
  const second = await pairedDevice(t.hub, 'Other editor')
  const edit = (device: TestDevice, content: string, edited_timestamp: string | null) => device.fetch(`${messages}/${original.id}`, {
    method: 'PATCH', json: { content, edited_timestamp },
  })
  const responses = await Promise.all([edit(phone, 'First correction', null), edit(second, 'Second correction', null)])
  expect(responses.map(r => r.status).sort()).toEqual([200, 409])
  const won = await responses.find(r => r.ok)!.json() as { id: string; content: string; edited_timestamp: string }
  expect(won.id).toBe(original.id)
  expect(won.edited_timestamp).toBeTruthy()
  const read = async () => (await second.json(messages)).messages
  expect(await read()).toMatchObject([{ id: original.id, content: won.content, edited_timestamp: won.edited_timestamp }])
  const reviewed = await edit(second, 'Reviewed correction', won.edited_timestamp)
  expect(reviewed.status).toBe(200)
  expect((await edit(phone, 'Late retry', won.edited_timestamp)).status).toBe(409)
  expect(await read()).toMatchObject([{ id: original.id, content: 'Reviewed correction' }])
})

test('a message has no length limit: a long one is posted, edited and scheduled whole', async () => {
  const messages = `/client/channels/${general}/messages`
  const long = 'y'.repeat(200_000)
  const whole = await phone.json(messages, { method: 'POST', json: { content: long } })
  expect(whole.content.length).toBe(200_000)
  expect((await phone.json(`${messages}/${whole.id}`, { method: 'PATCH', json: { content: 'z' + long } })).content.length).toBe(200_001)
  expect((await phone.fetch('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general, content: long, at: Date.now() + 3_600_000 } })).status).toBe(200)
  const { messages: kept } = await phone.json(messages)
  expect(kept.filter((m: { content: string }) => /^z?y+$/.test(m.content)).map((m: { content: string }) => m.content.length)).toEqual([200_001])
})

test('a message carries any number of files and any length of text, and a discord.js bot gets all of it', async () => {
  const ids: string[] = []
  for (let i = 0; i < 30; i++) {
    const form = new FormData()
    form.append('file', new Blob([`file ${i}`], { type: 'text/plain' }), `part-${i}.txt`)
    ids.push((await phone.json('/client/uploads', { method: 'POST', body: form })).id)
  }
  const content = `many files ${'x'.repeat(200_000)}`
  // The same file named twice is attached once.
  const posted = await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content, attachmentIds: [...ids, ids[0]] } })
  expect(posted.attachments.map((a: { filename: string }) => a.filename)).toEqual(ids.map((_, i) => `part-${i}.txt`))
  const message = await waitFor(() => received.find((m) => m.id === posted.id))
  expect([message.content.length, message.attachments.size]).toEqual([content.length, 30])
  expect(await (await fetch(message.attachments.last()!.url)).text()).toBe('file 29')
})

test('reactions, thread rename and archive, own message edit and delete', async () => {
  const channel = (await bot.channels.fetch(general)) as TextChannel
  const starter = await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'start a thread' } })
  const thread = await channel.threads.create({ name: 'session', startMessage: starter.id })
  await phone.json(`/client/channels/${general}/messages/${starter.id}/reactions/${encodeURIComponent('🔥')}`, { method: 'PUT' })
  // A reply in the thread names the channel its message lies in, so a bot can read it there.
  const heard = new Promise<Message>((resolve) => bot.on('messageCreate', (m) => { if (m.content === 'this one') resolve(m) }))
  await phone.json(`/client/channels/${thread.id}/messages`, { method: 'POST', json: { content: 'this one', message_reference: { message_id: starter.id } } })
  expect((await (await heard).fetchReference()).id).toBe(starter.id)
  const renamed = await phone.json(`/client/channels/${thread.id}`, { method: 'PATCH', json: { name: 'renamed' } })
  expect(renamed.name).toBe('renamed')
  const archived = await phone.json(`/client/channels/${thread.id}`, { method: 'PATCH', json: { archived: true } })
  expect(archived.thread_metadata.archived).toBe(true)

  // The thread view starts with the starter message, carrying the reaction.
  const { messages } = await phone.json(`/client/channels/${thread.id}/messages`)
  expect(messages[0].id).toBe(starter.id)
  expect(messages[0].reactions_summary).toEqual([{ emoji: '🔥', count: 1, me: true }])

  // A message opens it again, as on Discord; one the hub refuses does not.
  const shut = async () => (await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: thread.id } })).archived
  expect((await phone.fetch(`/client/channels/${thread.id}/messages`, { method: 'POST', json: { content: ' ' } })).status).toBe(400)
  expect(await shut()).toBe(true)
  await phone.json(`/client/channels/${thread.id}/messages`, { method: 'POST', json: { content: 'one more thing' } })
  expect(await shut()).toBe(false)

  const edited = await phone.json(`/client/channels/${general}/messages/${starter.id}`, { method: 'PATCH', json: { content: 'edited' } })
  expect(edited.content).toBe('edited')
  const botMessage = await channel.send('not yours')
  // Editing is for the author only; the owner may delete anyone's (Manage Messages), like Discord.
  expect((await phone.fetch(`/client/channels/${general}/messages/${botMessage.id}`, { method: 'PATCH', json: { content: 'mine now' } })).status).toBe(403)
  expect((await phone.fetch(`/client/channels/${general}/messages/${botMessage.id}`, { method: 'DELETE' })).status).toBe(204)
})

test('a thread whose id is its parent\'s "started a thread" notice shows only its own messages (item 35)', async () => {
  // As mirrored from Discord: the parent's type 18 notice and the thread share one id.
  const prisma = t.hub.twin.prisma
  const notice = await prisma.message.create({ data: { id: '1000000000000000035', channelId: general, authorId: t.config.ownerUserId, content: 'eval run', type: 18, timestamp: new Date() } })
  await t.hub.twin.mirrorChannel({ id: notice.id, guildId: t.config.guildId, type: 11, name: 'an eval', parentId: general })
  await prisma.message.create({ data: { id: '1000000000000000036', channelId: notice.id, authorId: t.config.ownerUserId, content: 'inside', type: 0, timestamp: new Date() } })
  const { messages } = await phone.json(`/client/channels/${notice.id}/messages`)
  expect(messages.map((m: { content: string }) => m.content)).toEqual(['inside'])
  // Nor is the notice to be had through the thread.
  expect((await phone.fetch(`/client/channels/${notice.id}/messages/${notice.id}`, { method: 'PATCH', json: { content: 'x' } })).status).toBe(404)
})

test('revoking a bot disconnects it and its REST access', async () => {
  const closed = new Promise<number>((resolve) => {
    const gatewayClients = (t.hub.twin as unknown as { server: { gateway: { clients: Array<{ ws: WebSocket; token: string | null }> } } }).server.gateway.clients
    gatewayClients.find((client) => client.token === botTokenKey(bot.token!))!.ws.once('close', (code: number) => resolve(code))
  })
  await t.hub.store.revokeBot('laptop')
  await t.hub.reload()
  expect(await closed).toBe(4004)
  const status = (await fetch(`${t.hub.localUrl}/api/v10/guilds/${t.config.guildId}`, { headers: { authorization: `Bot ${bot.token}` } })).status
  expect(status).toBe(401)
})

test('large JSON goes out compressed when the client accepts it', async () => {
  const plain = await phone.fetch('/client/state', { headers: { 'accept-encoding': 'identity' } })
  expect(plain.headers.get('content-encoding')).toBeNull()
  const text = await plain.text()
  for (const encoding of ['br', 'gzip']) {
    const raw = await new Promise<{ encoding: string | undefined; body: Buffer }>((resolve, reject) => {
      const req = http.get(`${t.hub.localUrl}/client/state`, { headers: { 'accept-encoding': encoding, cookie: phone.cookie!, 'tailscale-user-login': LOGIN, origin: phone.origin } }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ encoding: res.headers['content-encoding'], body: Buffer.concat(chunks) }))
      })
      req.on('error', reject)
    })
    expect(raw.encoding).toBe(encoding)
    const decoded = encoding === 'br' ? zlib.brotliDecompressSync(raw.body) : zlib.gunzipSync(raw.body)
    expect(JSON.parse(decoded.toString()).me).toEqual(JSON.parse(text).me)
    expect(raw.body.length).toBeLessThan(text.length)
  }
})

test('a page in an app that does not unpack asks for packed answers itself, and nobody else gets them so', async () => {
  const get = (headers: Record<string, string>, route = '/client/state') => new Promise<{ headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    http.get(`${t.hub.localUrl}${route}`, { headers: { cookie: phone.cookie!, 'tailscale-user-login': LOGIN, origin: phone.origin, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c)).on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }))
    }).on('error', reject)
  })
  const plain = await get({})
  expect(plain.headers['content-type']).toBe('application/json')
  const packed = await get({ 'x-vocorum-packed': 'gzip' })
  expect([packed.headers['content-type'], packed.headers['content-encoding']]).toEqual(['application/gzip', undefined])
  expect(JSON.parse(zlib.gunzipSync(packed.body).toString()).me).toEqual(JSON.parse(plain.body.toString()).me)
  expect(packed.body.length).toBeLessThan(plain.body.length)
  // A client that says what it unpacks is answered by that alone, and a short answer stays as it is.
  const both = await get({ 'x-vocorum-packed': 'gzip', 'accept-encoding': 'br' })
  expect([both.headers['content-type'], both.headers['content-encoding']]).toEqual(['application/json', 'br'])
  expect((await get({ 'x-vocorum-packed': 'gzip' }, '/client/auth/status')).headers['content-type']).toBe('application/json')
})

test('an answer the page has already is not sent again, one that changed is, and only a page that names one hears of it', async () => {
  const route = `/client/channels/${general}/messages?limit=50`
  for (let i = 0; i < 12; i++) await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: `One more line about the harbour, number ${i}` } })
  const get = async (had?: string) => {
    const res = await phone.fetch(route, { headers: had === undefined ? {} : { 'x-vocorum-had': had } })
    return { kind: res.headers.get('content-type'), tag: res.headers.get('etag'), text: await res.text() }
  }
  expect(await get()).toMatchObject({ kind: 'application/json', tag: null })
  const first = await get('')
  expect(first.kind).toBe('application/json')
  expect(await get(first.tag!)).toEqual({ kind: 'application/vnd.vocorum.same', tag: first.tag, text: 'same' })
  await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'Something new' } })
  const next = await get(first.tag!)
  expect(next.kind).toBe('application/json')
  expect(next.tag).not.toBe(first.tag)
  expect(next.text).toContain('Something new')
  // What is no answer (a refusal) is said each time.
  expect((await phone.fetch('/client/channels/1/messages?limit=50', { headers: { 'x-vocorum-had': first.tag! } })).ok).toBe(false)
})

test('a page that asks for what differs gets that, and makes the whole answer of it', async () => {
  const route = `/client/channels/${general}/messages?limit=30`, say = (content: string) => phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content } })
  for (let i = 0; i < 30; i++) await say(`A line about the lighthouse, number ${i}`)
  // As the line carries it: what a browser unpacks by itself, and what a page in an app does.
  const get = (headers: Record<string, string>) => new Promise<{ kind: string | undefined; tag: string | undefined; bytes: number; text: string }>((resolve, reject) => {
    http.get(`${t.hub.localUrl}${route}`, { headers: { cookie: phone.cookie!, 'tailscale-user-login': LOGIN, origin: phone.origin, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c)).on('end', () => {
        const body = Buffer.concat(chunks), kind = res.headers['content-type'], how = res.headers['content-encoding']
        resolve({ kind, tag: res.headers.etag, bytes: body.length, text: String(how === 'br' ? zlib.brotliDecompressSync(body) : how === 'gzip' || kind?.endsWith('gzip') ? zlib.gunzipSync(body) : body) })
      })
    }).on('error', reject)
  })
  const BROWSER = { 'accept-encoding': 'gzip, deflate, br' }, SAFARI = { 'accept-encoding': 'gzip, deflate' }, APP = { 'x-vocorum-packed': 'gzip' }, asks = { 'x-vocorum-changes': '1' }
  for (const [as, whole, changed] of [
    [BROWSER, 'application/json', 'application/vnd.vocorum.changes'], [SAFARI, 'application/json', 'application/vnd.vocorum.changes'], [APP, 'application/gzip', 'application/vnd.vocorum.changes+gzip'],
  ] as const) {
    const first = await get({ ...as, 'x-vocorum-had': '' })
    expect(first.kind).toBe(whole)
    await say('A ship, at last 🚢')
    const less = await get({ ...as, ...asks, 'x-vocorum-had': first.tag! }), all = await get({ ...as, 'x-vocorum-had': '' })
    expect([less.kind, less.tag, all.kind]).toEqual([changed, all.tag, whole])
    expect(less.bytes).toBeLessThan(all.bytes / 2)
    expect(all.text).toContain('A ship, at last 🚢')
    expect(withChanges(first.text, JSON.parse(less.text))).toBe(all.text)
    // Whoever packed it for the last one: a browser's answer and an app's are of the same sum.
    await say('And gone')
    const next = await get({ ...(as === APP ? BROWSER : APP), ...asks, 'x-vocorum-had': all.tag! })
    expect(next.kind).toMatch(/changes/)
    expect(withChanges(all.text, JSON.parse(next.text))).toBe((await get({ ...as, 'x-vocorum-had': '' })).text)
    // A page of before, one that has an answer the hub does not know, and one that has none get the whole one.
    for (const headers of [{ 'x-vocorum-had': first.tag! }, { ...asks, 'x-vocorum-had': '"of-another-hub"' }, { ...asks, 'x-vocorum-had': '' }]) expect(await get({ ...as, ...headers })).toMatchObject({ kind: whole, tag: next.tag })
    expect(await get({ ...as, ...asks })).toMatchObject({ kind: whole, tag: undefined })
    expect(await get({ ...as, ...asks, 'x-vocorum-had': next.tag! })).toMatchObject({ kind: 'application/vnd.vocorum.same', text: 'same' })
  }
  // Who unpacks nothing is told nothing in pieces, and a very long answer is none that either side keeps.
  const { tag } = await get({ ...BROWSER, 'x-vocorum-had': '' })
  await say('One more')
  expect((await get({ ...asks, 'x-vocorum-had': tag! })).kind).toBe('application/json')
  await say('a'.repeat(400_000))
  expect((await get({ ...BROWSER, ...asks, 'x-vocorum-had': tag! })).kind).toBe('application/json')
})

test('a body that is not a JSON object and a path with a broken percent-escape get 400', async () => {
  for (const body of ['null', '5', '"read"']) {
    for (const [route, method] of [['/client/read', 'PUT'], [`/client/channels/${general}/messages`, 'POST'], ['/client/commands', 'POST']] as const) {
      expect((await phone.fetch(route, { method, body, headers: { 'content-type': 'application/json' } })).status).toBe(400)
    }
  }
  const message = (await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'react to me' } })).id
  expect((await phone.fetch(`/client/channels/${general}/messages/${message}/reactions/%E0%A4%A`, { method: 'PUT' })).status).toBe(400)
  expect((await phone.fetch('/attachments/1/%E0%A4%A')).status).toBe(400)
  expect((await phone.fetch('/client/app/update/linux/x86_64/%25E0%25A4%25A')).status).toBe(400)
})
