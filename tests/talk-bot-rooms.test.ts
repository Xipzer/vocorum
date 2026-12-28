// The Talk bot's rooms on a real hub (src/talk/bot.ts): he comes, goes and is cut off, two at once, and what he does
// there: his speed, mute and Hold.

import { expect, test } from 'vitest'
import WebSocket from 'ws'
import type { Client } from 'discord.js'
import type { VoiceConnection } from '@discordjs/voice'
import { memberDevice, waitFor } from './helpers.ts'
import { answers, bot, comesIn, ears, earsClosed, finishes, FOOTER, loudMs, messages, newBot, options, order, owner, posted, said, says, t, talk, thread, wait } from './talk-bot-kit.ts'

test('what the talk needs is sent for as he comes in; his device is told while it does not hear him, and once it does', async () => {
  order.length = 0
  const room = await talk()
  expect(order).toEqual(['opens', 'listens'])
  expect(bot.inUse).toBe(true)
  // Until the bot is there, and then what it says.
  await waitFor(() => room.heard.hears.length === 2)
  ears!.hears!('yes')
  ears!.hears!('soon')
  await waitFor(() => room.heard.hears.length === 3)
  ears!.hears!('not')
  await waitFor(() => room.heard.hears.length === 4)
  ears!.hears!('yes')
  await waitFor(() => room.heard.hears.length === 5)
  expect(room.heard.hears).toEqual(['soon', 'yes', 'soon', 'not', 'yes'])
  await room.leave()
  expect(bot.inUse).toBe(false)
}, 60_000)

test('he hears it at his own speed, also when he changes it or holds in the middle of it', async () => {
  const room = await talk()
  await waitFor(() => room.heard.speed)
  expect(room.heard.speed).toEqual({ rate: 1, hold_rate: 1.5, hold: false })
  // Three sentences of 2 s each; how many of the voice's seconds he hears per second of sound.
  const answer = async (text: string, during: () => void) => {
    says(text)
    await posted(text)
    room.heard.frames = 0
    await answers('One thing. Two things. Three things.', FOOTER)
    await waitFor(() => room.heard.frames > 50)
    during()
    await waitFor(() => Date.now() - room.heard.last > 600, { timeout: 20_000 })
    return room.heard.frames / 50
  }
  expect(await answer('Tell me slowly.', () => {})).toBeGreaterThan(5.9)
  // The first second as it is, the other five at twice the speed.
  const faster = await answer('Tell me again.', () => room.send({ op: 'speed', rate: 2 }))
  expect(faster).toBeGreaterThan(3)
  expect(faster).toBeLessThan(4.5)
  room.send({ op: 'speed', rate: 1 })
  await waitFor(() => room.heard.speed!.rate === 1)
  const held = await answer('And once more.', () => {
    room.send({ op: 'hold', on: true })
    setTimeout(() => room.send({ op: 'hold', on: false }), 2000)
  })
  expect(held).toBeGreaterThan(4.3)
  expect(held).toBeLessThan(5.7)
  await room.leave()
}, 90_000)

test('a bot that starts while he waits in his room joins him there', async () => {
  const room = await talk()
  await bot.stop()
  expect(earsClosed).toBeGreaterThan(0)
  await newBot()
  await waitFor(() => bot.openRooms.includes(thread) && ears)
  says('Are you back again?')
  await posted('Are you back again?')
  await room.leave()
}, 60_000)

test('what he says while the bot is not there is kept, and heard once it is; until then he is told that it gets ready', async () => {
  const room = await talk()
  await waitFor(() => room.heard.hears.at(-1) === 'yes')
  await bot.stop()
  const before = loudMs
  room.send({ op: 'keep', on: true })
  await room.loud(1500)
  expect(room.heard.hears).toEqual(['soon', 'yes', 'soon'])
  await wait(1200)
  expect(loudMs).toBe(before)
  await newBot()
  await waitFor(() => loudMs - before > 1400)
  expect(room.heard.hears).toEqual(['soon', 'yes', 'soon', 'yes'])
  // He held his sentence open meanwhile: it is held here too.
  says('Do not send this')
  await wait(500)
  expect((await messages()).some((m) => m.content === 'Do not send this')).toBe(false)
  room.send({ op: 'keep', on: false })
  await wait(100)
  says('after all')
  await posted('Do not send this after all')
  await room.leave()
}, 60_000)

test('without a talk room nothing is said', async () => {
  await answers('Nobody listens to this.', FOOTER)
  await wait(500)
  expect(said).toEqual([])
})

const enter = async () => {
  const ws = comesIn()
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
  const leave = async () => {
    ws.close()
    await waitFor(() => bot.openRooms.length === 0)
  }
  return { leave }
}

test('his finger on the button is the first sign: what the talk needs is sent for before he comes in', async () => {
  order.length = 0
  const soon = (id: string) => owner.fetch(`/client/threads/${id}/talk-soon`, { method: 'POST' }).then((r) => r.status)
  expect([await soon(thread), await soon('123456789012345678')]).toEqual([200, 404])
  await waitFor(() => order.length > 0)
  expect([order, bot.inUse]).toEqual([['opens'], false])
})

test('he leaves while the room opens and comes back: it opens', async () => {
  const guild = bot.client.guilds.cache.first()!
  const real = guild.voiceAdapterCreator
  // The hub's voice does not answer the first time.
  let asked = 0
  Object.defineProperty(guild, 'voiceAdapterCreator', { configurable: true, get: () => () => ({ sendPayload: () => ++asked > 0, destroy() {} }) })
  const first = await enter()
  await waitFor(() => asked)
  await first.leave()
  Object.defineProperty(guild, 'voiceAdapterCreator', { configurable: true, get: () => real })
  const room = await talk()
  await waitFor(() => room.heard.speed)
  await room.leave()
}, 60_000)

test('he comes while the bot has lost the hub: it opens once it is back', async () => {
  const gateway = (t.hub.twin as unknown as { server: { gateway: { clients: Iterable<{ ws: WebSocket }> } } }).server.gateway
  for (const client of [...gateway.clients]) client.ws.close(4009, 'lost')
  const me = await enter()
  await waitFor(() => bot.openRooms.length === 1, { timeout: 40_000 })
  await me.leave()
}, 60_000)

test('cut off from the voice and in again: his speed stays, and what he cut off is not said on', async () => {
  const room = await talk()
  await waitFor(() => room.heard.speed)
  says('Tell me the long one.')
  await posted('Tell me the long one.')
  await answers('Part one.')
  await waitFor(() => room.heard.frames > 25)
  room.send({ op: 'speed', rate: 1.5 })
  await waitFor(() => room.heard.speed!.rate === 1.5)
  await room.loud(1440)
  type Inside = { rooms: Map<string, unknown>; close(room: unknown): void; joinOpenRooms(before: unknown): Promise<void>; paceIn(thread: string): number }
  const inside = bot as unknown as Inside
  const before = inside.rooms.get(thread)
  inside.close(before)
  await inside.joinOpenRooms(before)
  await answers('Part two.', FOOTER)
  await wait(800)
  expect(said).toEqual(['Part one.'])
  expect(inside.paceIn(thread)).toBe(1.5)
  room.send({ op: 'speed', rate: 1 })
  await waitFor(() => inside.paceIn(thread) === 1)
  await room.leave()
}, 60_000)

test('two people wait in two rooms when it starts: both open at once, and one that does not open holds up no other', async () => {
  const { device } = await memberDevice(t.hub, 'robin')
  const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const m = await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'Another' } })
  const other = (await owner.json(`/client/channels/${general}/messages/${m.id}/threads`, { method: 'POST', json: { name: 'Other plans' } })).id
  const Guild = Object.getPrototypeOf(bot.client.guilds.cache.first()!) as object
  await bot.stop()
  const rooms = [[owner, thread], [device, other]] as const
  const sockets = rooms.map(([who, where]) => new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${where}&talk=1`, { headers: { origin: who.origin, cookie: who.cookie!, 'tailscale-user-login': who.tailscaleLogin } }))
  await Promise.all(sockets.map((ws) => new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))))
  let opened = 0
  const start = async () => {
    opened = 0
    await newBot({ ...options, hearing: (on) => { opened++; return options.hearing(on) } })
  }
  await start()
  // Sooner than the ten seconds after which one that heard nothing is tried again.
  await waitFor(() => opened === 2, { timeout: 5000 })
  await bot.stop()
  // The hub's voice does not answer in the first one.
  const real = Object.getOwnPropertyDescriptor(Guild, 'voiceAdapterCreator')!
  Object.defineProperty(Guild, 'voiceAdapterCreator', { configurable: true, get() {
    const make = real.get!.call(this)
    return (methods: unknown) => {
      const adapter = make(methods)
      return { ...adapter, sendPayload: (p: { d: { channel_id: string } }) => p.d.channel_id === thread || adapter.sendPayload(p) }
    }
  } })
  try {
    await start()
    await waitFor(() => opened === 1 && bot.openRooms.includes(other), { timeout: 25_000 })
  } finally {
    Object.defineProperty(Guild, 'voiceAdapterCreator', real)
  }
  for (const ws of sockets) ws.close()
  await waitFor(() => bot.openRooms.length === 0, { timeout: 15_000 })
}, 90_000)

test('muting himself sends what he said at once, also in the middle of a sentence; with nothing said it sends nothing; and on again he goes on in the same message', async () => {
  const room = await talk()
  const mute = (on: boolean) => room.send({ op: 'state', self_mute: on, self_deaf: false })
  const words = async () => (await messages()).filter((m) => m.author.id === t.config.ownerUserId).map((m) => m.content)
  try {
    // A cough before it: no words.
    const before = await words(), done = finishes
    await room.loud(200)
    mute(true)
    await waitFor(() => finishes === done + 1)
    await wait(300)
    expect(await words()).toEqual(before)
    mute(false)
    await wait(200)
    for (const word of ['Hang', 'it', 'on', 'the']) ears!.word(word)
    const at = Date.now()
    mute(true)
    await posted('Hang it on the')
    expect(Date.now() - at).toBeLessThan(1500)
    mute(false)
    await wait(200)
    says('front page.')
    await posted('Hang it on the front page.')
    expect((await words()).filter((text) => text.startsWith('Hang it on'))).toEqual(['Hang it on the front page.'])
  } finally {
    await answers(FOOTER)
    await room.leave()
  }
}, 60_000)

test('on hold his sentence stays open, muted and past every wait; he sees it, goes on in the same sentence, and it is sent once', async () => {
  const room = await talk()
  const mute = (on: boolean) => room.send({ op: 'state', self_mute: on, self_deaf: false })
  const mine = async () => (await messages()).filter((m) => m.author.id === t.config.ownerUserId && m.content.startsWith('Varnish the')).map((m) => m.content)
  try {
    for (const word of ['Varnish', 'the']) ears!.word(word)
    await waitFor(() => room.heard.open.at(-1) === 'Varnish the')
    const done = finishes
    room.send({ op: 'keep', on: true })
    mute(true)
    await waitFor(() => finishes === done + 1)
    // The last word comes only now, and the hearing says that he has finished.
    ears!.word('door')
    for (let i = 0; i < 5; i++) ears!.finished(1)
    await waitFor(() => room.heard.open.at(-1) === 'Varnish the door')
    await wait(5500)
    expect(await mine()).toEqual([])
    room.send({ op: 'keep', on: false })
    mute(false)
    // The quiet after it is still the pause of before, and the hearing says so with every frame of it.
    for (let i = 0; i < 20; i++) {
      await wait(80)
      ears!.finished(1)
    }
    expect(await mine()).toEqual([])
    says('green.')
    await posted('Varnish the door green.')
    expect(await mine()).toEqual(['Varnish the door green.'])
    await waitFor(() => room.heard.open.at(-1) === '')
    // Held again and gone: nothing is sent.
    ears!.word('Then')
    room.send({ op: 'keep', on: true })
    mute(true)
    await wait(300)
  } finally {
    await room.leave()
    await answers(FOOTER)
  }
  await wait(500)
  expect((await messages()).some((m) => m.content === 'Then')).toBe(false)
}, 60_000)

test('the bot\'s connection breaks while he holds: Resume in the break counts, and his sentence is sent once and whole; who comes after him gets nothing of it', async () => {
  const inside = bot as unknown as { rooms: Map<string, { userId: string; connection: { disconnect(): void } }>; holds: Map<string, string>; broken: Map<string, { userId: string; words: string[] }> }
  const broken = async () => {
    const was = inside.rooms.get(thread)!
    was.connection.disconnect()
    while (inside.rooms.get(thread) === was) await wait(2)
  }
  const back = () => waitFor(() => bot.openRooms.includes(thread) && !inside.broken.has(thread))
  const mine = async () => (await messages()).filter((m) => /^(Glue|Sand)/.test(m.content)).map((m) => m.content)
  const room = await talk()
  try {
    for (const word of ['Glue', 'the']) ears!.word(word)
    room.send({ op: 'keep', on: true })
    await waitFor(() => inside.holds.has(thread))
    await broken()
    room.send({ op: 'keep', on: false })
    await back()
    await wait(300)
    expect(await mine()).toEqual([])
    says('chair.')
    await posted('Glue the chair.')
    expect(await mine()).toEqual(['Glue the chair.'])
    // Held through the break: still held after it.
    ears!.word('Sand')
    room.send({ op: 'keep', on: true })
    await waitFor(() => inside.holds.has(thread))
    await broken()
    await back()
    ears!.word('it')
    await wait(5500)
    expect(await mine()).toEqual(['Glue the chair.'])
    // What another left open here is not his.
    await broken()
    room.send({ op: 'keep', on: false })
    while (inside.holds.has(thread)) await wait(2)
    inside.broken.set(thread, { userId: '1', words: ['Another', 'person'] })
    inside.holds.set(thread, '1')
    await back()
    says('Sand the table.')
    await posted('Sand the table.')
  } finally {
    await room.leave()
    await answers(FOOTER)
  }
  expect([inside.holds.get(thread), inside.broken.size]).toEqual(['1', 0])
  inside.holds.clear()
}, 60_000)

test('he leaves while the connection is broken: nothing of his sentence is kept', async () => {
  const inside = bot as unknown as { rooms: Map<string, { connection: { disconnect(): void } }>; holds: Map<string, string>; broken: Map<string, unknown> }
  const room = await talk()
  ears!.word('Forget')
  room.send({ op: 'keep', on: true })
  await waitFor(() => inside.holds.has(thread))
  const was = inside.rooms.get(thread)!
  was.connection.disconnect()
  while (inside.rooms.get(thread) === was) await wait(2)
  await room.leave()
  await waitFor(() => !inside.holds.has(thread) && !inside.broken.has(thread))
  await answers(FOOTER)
}, 60_000)

test('held on one device, he presses Talk on another, or the bot did not hear that he left: the new talk is heard and starts with nothing of the old', async () => {
  const mine = async () => (await messages()).filter((m) => /(Paint|Lift|to all|to you)/.test(m.content)).map((m) => m.content)
  const hold = async (...words: string[]) => {
    const room = await talk()
    for (const word of words) ears!.word(word)
    room.send({ op: 'keep', on: true })
    await waitFor(() => (bot as unknown as { holds: Map<string, string> }).holds.has(thread))
    return room
  }
  await hold('Paint', 'the')
  const other = await talk()
  await wait(300)
  says('Hello to all.')
  await posted('Hello to all.')
  await other.leave()
  const unheard = await hold('Lift', 'the')
  const { client } = bot as unknown as { client: Client }
  const hears = client.listeners('voiceStateUpdate') as Array<() => void>
  client.removeAllListeners('voiceStateUpdate')
  try { await unheard.leave() } finally { for (const listener of hears) client.on('voiceStateUpdate', listener) }
  ;(client as unknown as NodeJS.EventEmitter).emit('shardReady', 0)
  const again = await talk()
  says('Good morning to you.')
  await posted('Good morning to you.')
  await again.leave()
  await answers(FOOTER)
  expect((await mine()).sort()).toEqual(['Good morning to you.', 'Hello to all.'])
}, 60_000)

test('he is gone again at the moment the line to him opens: nothing is sent on the closed line, which would end Talk', async () => {
  const thrown: string[] = [], usual = process.listeners('uncaughtException')
  process.removeAllListeners('uncaughtException').on('uncaughtException', (error) => thrown.push(error.message))
  const { rooms } = bot as unknown as { rooms: Map<string, { connection: VoiceConnection }> }
  let state = 'waits'
  const look = setInterval(() => {
    for (const { connection } of rooms.values()) {
      if (state !== 'waits' || !('networking' in connection.state)) continue
      state = 'watched'
      // 2: it has a line, and asks for its own address there.
      connection.state.networking.on('stateChange', (_, now) => { if (now.code === 2 && state === 'watched') { state = 'gone'; connection.destroy() } })
    }
  })
  const ws = comesIn()
  try {
    await waitFor(() => state === 'gone')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(thrown).toEqual([])
  } finally {
    clearInterval(look)
    ws.close()
    process.removeAllListeners('uncaughtException')
    for (const one of usual) process.on('uncaughtException', one)
    await waitFor(() => bot.openRooms.length === 0)
  }
}, 60_000)
