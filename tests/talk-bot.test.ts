// The Talk bot on a real hub (src/talk/bot.ts): what he says is posted as his, the agent's answer is said
// in his talk room and nowhere else, and speaking over it ends it. Hearing and voice are stand-ins: the
// test says which words were heard, and the voice is a tone that notes what it was given.

import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import tls from 'node:tls'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits, type TextBasedChannel } from 'discord.js'
import type { VoiceConnection } from '@discordjs/voice'
import { generateSnowflake } from 'discord-digital-twin/src'
import { TalkBot, postTurn } from '../src/talk/bot.ts'
import type { EarsEvents } from '../src/talk/ears.ts'
import { lightVoice } from '../src/talk/mouth.ts'
import { LOGIN, TestDevice, memberDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let bot: TalkBot
let options: ConstructorParameters<typeof TalkBot>[0]
let slow = 0
let agent: Client
let voice: http.Server
let deskToken = ''
let thread = ''
let ears: EarsEvents | null = null
let earsClosed = 0
let finishes = 0
let said: string[] = []
let order: string[] = []
const VOICE_KEY = 'voice-key'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const messages = async () => (await owner.json(`/client/channels/${thread}/messages`)).messages as Array<{ id: string; content: string; talk?: boolean; author: { id: string } }>

async function talk() {
  // The run before is over.
  await answers(FOOTER)
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${thread}&talk=1`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  const heard = { open: [] as string[], hears: [] as string[], voice: [] as string[], frames: 0, last: 0, speed: null as null | { rate: number; hold_rate: number; hold: boolean } }
  ws.on('message', (data, binary) => {
    if (!binary) {
      const { op, ...rest } = JSON.parse(String(data))
      if (op === 'speed') heard.speed = rest
      if (op === 'voice') heard.voice.push(rest.voice)
      if (op === 'open') heard.open.push(rest.text)
      if (op === 'hears') heard.hears.push(rest.hears)
      return
    }
    heard.frames++
    heard.last = Date.now()
  })
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
  await waitFor(() => bot.openRooms.includes(thread) && ears)
  // A quiet microphone.
  const mic = setInterval(() => ws.send(Buffer.concat([Buffer.from([1]), Buffer.alloc(1920)])), 20)
  const leave = async () => {
    clearInterval(mic)
    ws.close()
    await waitFor(() => bot.openRooms.length === 0)
  }
  const loud = (ms: number) => {
    const frame = Buffer.alloc(1921)
    frame[0] = 1
    for (let i = 0; i < 960; i++) frame.writeInt16LE(Math.round(12_000 * Math.sin(i / 6)), 1 + i * 2)
    const began = Date.now()
    let sent = 0
    clearInterval(mic)
    return new Promise<void>((resolve) => {
      // All of it, also on a busy computer.
      const shout = setInterval(() => {
        for (; sent < ms && sent <= Date.now() - began; sent += 20) ws.send(frame)
        if (sent < ms) return
        clearInterval(shout)
        resolve()
      }, 20)
    })
  }
  return { heard, leave, loud, send: (message: object) => ws.send(JSON.stringify(message)) }
}

const says = (text: string) => {
  for (const word of text.split(' ')) ears!.word(word)
  for (let i = 0; i < 5; i++) ears!.finished(1)
}
const answers = async (...texts: string[]) => {
  const channel = (await agent.channels.fetch(thread)) as TextBasedChannel & { send(text: string): Promise<unknown> }
  for (const text of texts) await channel.send(text)
}
const posted = (text: string) => waitFor(async () => (await messages()).some((m) => m.content === text))
const FOOTER = '-# *main ⋅ 3s ⋅ 1% ⋅ some-model ⋅ build*'
// Of a run that began after his last turn, although a run was going when he took it.
const HIS_FOOTER = FOOTER.replace('3s', '<1s')

beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub, 'laptop')
  const talkBot = await t.hub.store.addBot('talk')
  await t.hub.store.setBotUser('talk', 'Talk', generateSnowflake)
  const desk = await t.hub.store.addBot('desk-pc')
  deskToken = `${desk.clientId}:${desk.secret}`
  await t.hub.reload()
  const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const m = await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'Start' } })
  thread = (await owner.json(`/client/channels/${general}/messages/${m.id}/threads`, { method: 'POST', json: { name: 'Plans' } })).id
  voice = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk)).on('end', () => {
      if (req.headers.authorization !== `Bearer ${VOICE_KEY}`) return void res.writeHead(401).end()
      said.push(JSON.parse(body).text)
      // Two seconds of a tone.
      setTimeout(() => res.end(Buffer.from(Float32Array.from({ length: 48_000 }, (_, i) => 0.3 * Math.sin(i / 10)).buffer)), slow)
    })
  })
  await new Promise<void>((resolve) => voice.listen(0, '127.0.0.1', resolve))
  const usual = tls.getCACertificates('default')
  options = {
    hub: `http://127.0.0.1:${t.hub.port}`,
    token: `${talkBot.clientId}:${talkBot.secret}`,
    voice: lightVoice({ url: `http://127.0.0.1:${(voice.address() as AddressInfo).port}`, key: VOICE_KEY }),
    hearing: (on) => {
      ears = on
      order.push('listens')
      let ms = 0
      let at = 0
      const push = (sound: Float32Array) => (at = Date.now(), on.speaking((ms = Math.max(...sound) > 0.1 ? ms + (sound.length / 16_000) * 1000 : 0)))
      // In silence it goes on telling that he is silent.
      const quiet = setInterval(() => { if (Date.now() - at > 160) on.speaking((ms = 0)) }, 80)
      return { push, finish: () => { finishes++; on.over() }, goOn: () => {}, close: () => { clearInterval(quiet); earsClosed++; ears = null } }
    },
    opens: () => void order.push('opens'),
    beforeJoin: () => tls.setDefaultCACertificates([...usual, fs.readFileSync(t.hub.options.paths.voiceCert, 'utf8')]),
  }
  bot = new TalkBot(options)
  await bot.login()
  agent = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise((resolve) => agent.once('clientReady', resolve))
  await agent.login(`${desk.clientId}:${desk.secret}`)
  await ready
}, 60_000)

afterAll(async () => {
  await bot?.stop()
  await agent?.destroy()
  voice?.close()
  await t?.cleanup()
})

beforeEach(() => {
  said = []
  slow = 0
})

test('his turn is his own message, and the answer is said to him', async () => {
  const room = await talk()
  says('How is the shop doing?')
  const mine = await waitFor(async () => (await messages()).find((m) => m.content === 'How is the shop doing?'))
  expect(mine.talk).toBe(true)
  expect(mine.author.id).toBe(t.config.ownerUserId)
  await answers('-# ┣ shell _count orders_', 'Forty-two orders. All paid', FOOTER)
  await waitFor(() => said.length === 2)
  expect(said).toEqual(['Forty-two orders.', 'All paid'])
  await waitFor(() => room.heard.frames > 150)
  await room.leave()
  expect(earsClosed).toBe(1)
}, 60_000)

test('what the talk needs is sent for as he comes in; his device is told while it does not hear him, and once it does', async () => {
  order = []
  const room = await talk()
  expect(order).toEqual(['opens', 'listens'])
  expect(bot.inUse).toBe(true)
  ears!.hears!('yes')
  ears!.hears!('soon')
  await waitFor(() => room.heard.hears.length === 1)
  ears!.hears!('not')
  await waitFor(() => room.heard.hears.length === 2)
  ears!.hears!('yes')
  await waitFor(() => room.heard.hears.length === 3)
  expect(room.heard.hears).toEqual(['soon', 'not', 'yes'])
  await room.leave()
  expect(bot.inUse).toBe(false)
}, 60_000)

test('he hears it at his own speed, also when he changes it or holds in the middle of it', async () => {
  const room = await talk()
  await waitFor(() => room.heard.speed)
  expect(room.heard.speed).toEqual({ rate: 1, hold_rate: 1.5, hold: false })
  // Six sentences of 2 s each; how many of the voice's seconds he hears per second of sound.
  const answer = async (text: string, during: () => void) => {
    says(text)
    await waitFor(async () => (await messages()).some((m) => m.content === text))
    room.heard.frames = 0
    await answers('One thing. Two things. Three things. Four things. Five things. Six things.', FOOTER)
    await waitFor(() => room.heard.frames > 50)
    during()
    await waitFor(() => Date.now() - room.heard.last > 600, { timeout: 20_000 })
    return room.heard.frames / 50
  }
  expect(await answer('Tell me slowly.', () => {})).toBeGreaterThan(11.9)
  // The first second as it is, the other eleven at twice the speed.
  const faster = await answer('Tell me again.', () => room.send({ op: 'speed', rate: 2 }))
  expect(faster).toBeGreaterThan(6)
  expect(faster).toBeLessThan(8)
  room.send({ op: 'speed', rate: 1 })
  await waitFor(() => room.heard.speed!.rate === 1)
  const held = await answer('And once more.', () => {
    room.send({ op: 'hold', on: true })
    setTimeout(() => room.send({ op: 'hold', on: false }), 3000)
  })
  expect(held).toBeGreaterThan(10)
  expect(held).toBeLessThan(11.6)
  await room.leave()
}, 90_000)

test('speaking over the answer ends it, and the rest of it is not said', async () => {
  const room = await talk()
  says('Tell me everything.')
  await waitFor(async () => (await messages()).some((m) => m.content === 'Tell me everything.'))
  await answers('The first part.')
  await waitFor(() => room.heard.frames > 25)
  await room.loud(1440)
  await waitFor(() => Date.now() - room.heard.last > 400)
  // His device: quieter as he begins, and then it lets go of what it holds.
  expect(room.heard.voice).toEqual(['low', 'cut'])
  await answers('The second part.', FOOTER)
  await wait(500)
  expect(said).toEqual(['The first part.'])
  // His next turn is answered again.
  says('Go on then please.')
  await waitFor(async () => (await messages()).some((m) => m.content === 'Go on then please.'))
  await answers('Here it is.', FOOTER)
  await waitFor(() => said.includes('Here it is.'))
  await room.leave()
}, 60_000)

test('"mhm" along with the answer neither ends it nor is posted', async () => {
  const room = await talk()
  says('What did you change?')
  await waitFor(async () => (await messages()).some((m) => m.content === 'What did you change?'))
  await answers('One thing. Another thing. A third thing.')
  await waitFor(() => room.heard.frames > 25)
  says('Mhm.')
  await answers('And a fourth.', FOOTER)
  await waitFor(() => said.includes('And a fourth.'))
  await wait(800)
  expect((await messages()).some((m) => m.content === 'Mhm.')).toBe(false)
  await room.leave()
}, 60_000)

test('a long "mhm", "yes" or cough silences the answer, and it goes on; a "yes" to a question is posted', async () => {
  const room = await talk()
  says('What else did you change?')
  await posted('What else did you change?')
  await answers('One thing. Another thing. A third thing. A fourth thing. A fifth thing. A sixth thing. A seventh thing.', FOOTER)
  await waitFor(() => room.heard.frames > 25)
  for (const word of ['MMH UM', 'Right?', '']) {
    const { frames } = room.heard
    await room.loud(760)
    await waitFor(() => Date.now() - room.heard.last > 300)
    if (word) says(word)
    await waitFor(() => room.heard.frames > frames + 60)
  }
  await waitFor(() => Date.now() - room.heard.last > 1500, { timeout: 25_000 })
  expect((await messages()).filter((m) => m.talk).slice(-1).map((m) => m.content)).toEqual(['What else did you change?'])
  // Said on its own it is an answer.
  says('Yes.')
  await posted('Yes.')
  // So it is to a question he has heard.
  const before = room.heard.frames
  await answers('Shall I delete the old ones? They are of no use. Nobody reads them.', HIS_FOOTER)
  await waitFor(() => room.heard.frames > before + 90)
  await room.loud(760)
  says('Yeah.')
  await posted('Yeah.')
  await room.leave()
}, 90_000)

test('"no" while the agent works or speaks reaches it', async () => {
  const room = await talk()
  says('Tidy up the folder')
  await waitFor(async () => (await messages()).some((m) => m.content === 'Tidy up the folder'))
  await answers('I will delete the old files now.')
  await waitFor(() => room.heard.frames > 25)
  await room.loud(760)
  says('No.')
  await waitFor(async () => (await messages()).some((m) => m.content === 'No.'))
  await room.leave()
}, 60_000)

test('he pauses and goes on before the answer is heard: one message, and only the answer to that is spoken', async () => {
  const room = await talk()
  const mine = async () => (await messages()).filter((m) => m.talk).map((m) => m.content)
  says('Move the yellow lamps')
  await posted('Move the yellow lamps')
  await answers('-# *using some/model ⋅ build*')
  await wait(300)
  says('to the second page.')
  await posted('Move the yellow lamps to the second page.')
  await waitFor(async () => !(await mine()).includes('Move the yellow lamps'))
  expect(await mine()).not.toContain('to the second page.')
  await answers('Moved.', HIS_FOOTER)
  await waitFor(() => said.includes('Moved.'))

  // A hub that answers slowly, and a connection that breaks between the halves, after the hub took the words. He
  // goes on twice meanwhile.
  await waitFor(() => room.heard.frames > 25 && Date.now() - room.heard.last > 400)
  const real = options.hub
  let lost = 0
  const taken: string[] = []
  const between = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk)).on('end', async () => {
      const answer = await fetch(real + req.url, { method: 'POST', headers: { authorization: req.headers.authorization!, 'content-type': 'application/json' }, body })
      const text = await answer.text()
      if (!req.url!.endsWith('/messages')) return void res.writeHead(answer.status).end(text)
      taken.push(JSON.parse(body).content)
      await wait(700)
      if (taken.at(-1) === 'the red ones' && !lost++) return void res.destroy()
      res.writeHead(answer.status).end(text)
    })
  })
  await new Promise<void>((resolve) => between.listen(0, '127.0.0.1', resolve))
  options.hub = `http://127.0.0.1:${(between.address() as AddressInfo).port}`
  try {
    says('Paint the chairs')
    await waitFor(() => taken.length === 1)
    says('the red ones')
    await waitFor(() => taken.length === 2)
    says('and only on Monday.')
    await posted('Paint the chairs the red ones and only on Monday.')
    await wait(1500)
    expect(taken).toEqual(['Paint the chairs', 'the red ones', 'the red ones', 'and only on Monday.'])
    expect((await mine()).filter((m) => /chairs|red|Monday/.test(m))).toEqual(['Paint the chairs the red ones and only on Monday.'])
  } finally {
    options.hub = real
    between.close()
  }
  await answers('Painted.', HIS_FOOTER)
  await waitFor(() => said.includes('Painted.'))

  // The agent has shown work: that stays under the words that asked for it.
  await waitFor(() => room.heard.frames > 25 && Date.now() - room.heard.last > 400)
  says('Tidy the list')
  await posted('Tidy the list')
  await answers('-# ┣ shell _ls_')
  await wait(300)
  says('but keep the first one.')
  await posted('but keep the first one.')
  expect(await mine()).toEqual(expect.arrayContaining(['Tidy the list', 'but keep the first one.']))
  await room.leave()
}, 60_000)

// Kimaki says of no message what it answers: a stopped run's last words can come after his new turn is in the thread.
test('an answer to a turn that was replaced or stopped is shown, never spoken; the answer to his last one is', async () => {
  const footer = (since: number) => `-# *main ⋅ ${Math.floor((Date.now() - since) / 1000)}s ⋅ 1% ⋅ some-model ⋅ build*`
  const room = await talk()
  // Replaced: he went on, and the answer to the half comes in that moment.
  says('Book a table for two')
  await posted('Book a table for two')
  await wait(1500)
  says('no, for six.')
  await posted('Book a table for two no, for six.')
  let began = Date.now()
  await answers('A table for two is booked.')
  await wait(2300)
  await answers('For six then.', '-# ┣ shell _book 6_', 'A table for six is booked.')
  expect(said).toEqual([])
  await answers(footer(began + 1000))
  await waitFor(() => said.length === 2)
  await wait(300)
  expect(said).toEqual(['For six then.', 'A table for six is booked.'])
  expect((await messages()).some((m) => m.content === 'A table for two is booked.')).toBe(true)

  // The run before ends by itself just after his next turn: what it said is not the answer, what follows is, at once.
  await waitFor(() => room.heard.frames > 25 && Date.now() - room.heard.last > 400)
  says('How many chairs are there?')
  await posted('How many chairs are there?')
  began = Date.now()
  await answers('-# ┣ shell _count_')
  await wait(1500)
  says('And how many lamps?')
  await posted('And how many lamps?')
  await answers('There are ten chairs.', footer(began))
  await answers('There are four lamps.')
  await waitFor(() => said.includes('There are four lamps.'))
  await answers(footer(Date.now()))

  // The run before ends while his next turn is still on its way to the hub: its words are not said either.
  await waitFor(() => room.heard.frames > 25 && Date.now() - room.heard.last > 400)
  says('How many trees are there?')
  await posted('How many trees are there?')
  began = Date.now()
  await answers('-# ┣ shell _count_')
  const real = options.hub
  let coming = false
  const slowly = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk)).on('end', async () => {
      if (req.url!.endsWith('/messages')) {
        coming = true
        await wait(1500)
      }
      const answer = await fetch(real + req.url, { method: 'POST', headers: { authorization: req.headers.authorization!, 'content-type': 'application/json' }, body })
      res.writeHead(answer.status).end(await answer.text())
    })
  })
  await new Promise<void>((resolve) => slowly.listen(0, '127.0.0.1', resolve))
  options.hub = `http://127.0.0.1:${(slowly.address() as AddressInfo).port}`
  try {
    says('And how many benches?')
    await waitFor(() => coming)
    await answers('There are three trees.')
    const channel = (await agent.channels.fetch(thread)) as TextBasedChannel & { send(m: object): Promise<unknown> }
    // A Kimaki that says which message it answers: that is his last one the hub has, and no more what he waits for.
    await channel.send({ content: 'The trees are green.', nonce: `a${(await messages()).findLast((m) => m.content === 'How many trees are there?')!.id}.abcd`, enforceNonce: true })
    await answers(footer(began))
    await posted('And how many benches?')
  } finally {
    options.hub = real
    slowly.close()
  }
  await answers('There are nine benches.')
  await waitFor(() => said.includes('There are nine benches.'))
  await answers(footer(Date.now()))

  // Nothing was at work: no wait for the end.
  await wait(2500)
  says('And tables?')
  await posted('And tables?')
  await answers('One table.')
  await waitFor(() => said.includes('One table.'))
  expect(said.join(' ')).not.toMatch(/chairs|trees|for two/)
  await answers(FOOTER)
  await room.leave()
}, 60_000)

test('a Kimaki that says which message it answers: the new answer is spoken at once, the old one never', async () => {
  const room = await talk()
  const channel = (await agent.channels.fetch(thread)) as TextBasedChannel & { send(m: { content: string; nonce: string; enforceNonce: boolean }): Promise<unknown> }
  const answer = async (content: string, to: string) => channel.send({ content, nonce: `a${(await messages()).findLast((m) => m.content === to)!.id}.${Math.random().toString(36).slice(2, 6).padEnd(4, 'x')}`, enforceNonce: true })
  says('How many doors are there?')
  await posted('How many doors are there?')
  await answers('-# ┣ shell _count_')
  await wait(300)
  says('And how many windows?')
  await posted('And how many windows?')
  await answer('There are three doors.', 'How many doors are there?')
  // No end of a run yet.
  await answer('There are nine windows.', 'And how many windows?')
  await answer('Two are open.', 'And how many windows?')
  await waitFor(() => said.includes('Two are open.'))
  // Late, when nothing is held any more.
  await answer('One door is locked.', 'How many doors are there?')
  await answers(HIS_FOOTER)
  await wait(500)
  expect(said).toEqual(['There are nine windows.', 'Two are open.'])
  await room.leave()
}, 60_000)

test('while he speaks the answer waits; after a cough or a "mhm" it is spoken, whole', async () => {
  const room = await talk()
  says('Is it done?')
  await posted('Is it done?')
  slow = 300
  await answers('It is done.', FOOTER)
  await room.loud(1500)
  expect(room.heard.frames).toBe(0)
  says('Mhm.')
  await waitFor(() => room.heard.frames > 80)
  expect(said).toEqual(['It is done.'])
  expect((await messages()).some((m) => m.content === 'Mhm.')).toBe(false)
  await room.leave()
}, 60_000)

test('a thought that breaks off is one turn with what comes after it', async () => {
  const room = await talk()
  says('Put it on the')
  await wait(900)
  says('front page.')
  await waitFor(async () => (await messages()).some((m) => m.content === 'Put it on the front page.'))
  await room.leave()
}, 60_000)

test('what looks like a secret is refused by the hub, and he is told', async () => {
  const room = await talk()
  says(`My key is ghp_${'a1B2c3D4e5'.repeat(4).slice(0, 36)} okay.`)
  await waitFor(() => said.length)
  expect(said).toEqual(['I could not send that to the thread.'])
  await room.leave()
}, 60_000)

test('an answer that comes while the last of it is being made is said too', async () => {
  const room = await talk()
  says('Is it ready now?')
  await waitFor(async () => (await messages()).some((m) => m.content === 'Is it ready now?'))
  slow = 600
  await answers('It is ready.', FOOTER)
  await waitFor(() => said.length === 1)
  await answers('One more thing.', FOOTER)
  await waitFor(() => said.length === 2)
  slow = 0
  // Both, whole: two sentences of two seconds each.
  await waitFor(() => room.heard.frames >= 195)
  await room.leave()
}, 60_000)

test('a bot that starts while he waits in his room joins him there', async () => {
  const room = await talk()
  await bot.stop()
  expect(earsClosed).toBeGreaterThan(0)
  bot = new TalkBot(options)
  await bot.login()
  await waitFor(() => bot.openRooms.includes(thread) && ears)
  says('Are you back again?')
  await waitFor(async () => (await messages()).some((m) => m.content === 'Are you back again?'))
  await room.leave()
}, 60_000)

test('without a talk room nothing is said', async () => {
  await answers('Nobody listens to this.', FOOTER)
  await wait(500)
  expect(said).toEqual([])
})

const enter = async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${thread}&talk=1`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
  const leave = async () => {
    ws.close()
    await waitFor(() => bot.openRooms.length === 0)
  }
  return { leave }
}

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
    bot = new TalkBot({ ...options, hearing: (on) => { opened++; return options.hearing(on) } })
    await bot.login()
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

test('with his next turn the agent learns what he has not heard, from where the voice stopped, and only once', async () => {
  const told: Array<string[] | undefined> = []
  const post = t.hub.api.postMessage.bind(t.hub.api)
  t.hub.api.postMessage = (v, channel, body, how) => (told.push(how?.unheard), post(v, channel, body, how))
  const room = await talk()
  try {
    says('What is new today?')
    await posted('What is new today?')
    await answers('This one he hears to the end.', FOOTER)
    await waitFor(() => room.heard.frames > 90)
    await waitFor(() => Date.now() - room.heard.last > 300)
    await answers('This is said. Here he speaks over it, and what comes from here on until its end he does not hear at all.')
    await waitFor(() => said.length === 3)
    await waitFor(() => room.heard.frames > 130 && Date.now() - room.heard.last < 100)
    await wait(2300)
    await room.loud(1440)
    await answers('-# ┣ shell _Run the tests_', 'The shop is down since noon.', FOOTER)
    await wait(300)
    says('And what about the lamps?')
    await posted('And what about the lamps?')
    says('Are you still there now?')
    await waitFor(() => told.length === 3)
    expect(told).toEqual([[], ['Here he speaks over it, and what comes from here on until', 'The shop is down since noon.'], expect.anything()])
    // He paused only: both halves are one message, and it brings the same.
    expect(told[2]).toEqual(told[1])
  } finally {
    t.hub.api.postMessage = post
    await room.leave()
  }
}, 60_000)

// The agent's Kimaki tells the hub its answer as it writes it (live-runs.ts).
let told = 0
// The bot hears of his turn as every bot does, before a run for it can begin.
const known = (text: string) => posted(text).then(() => waitFor(() => (bot as unknown as { rooms: Map<string, { asked: number }> }).rooms.get(thread)!.asked < Infinity))
const writes = (run: string, block: string, offset: number, text: string) => liveRun({ run, answer: { block, offset, text } })
const stops = (run: string) => liveRun({ run, reasoning: null, tools: [] })
async function liveRun(body: object) {
  const response = await fetch(`http://127.0.0.1:${t.hub.port}/hub/live/${thread}`, { method: 'PUT', headers: { authorization: `Bot ${deskToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ seq: ++told, ...body }) })
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`)
}

test('the answer is said as it is written, once, and what the posted messages add to it as well', async () => {
  const room = await talk()
  try {
    says('How are the lamps doing?')
    await known('How are the lamps doing?')
    await writes('r1', 'a', 0, 'All forty are packed. The van')
    await waitFor(() => said.length === 1)
    await writes('r1', 'a', 29, ' comes at two. Anything')
    await waitFor(() => said.length === 2)
    // Its first part is posted, and it goes on after some work.
    await answers('All forty are packed. The van comes at two. Anything else?')
    await writes('r1', 'a', 0, 'All forty are packed. The van comes at two. Anything else?')
    await writes('r1', 'b', 0, 'I call him now:')
    await answers('I call him now:', '-# ┣ shell _call the van_')
    await waitFor(() => said.length === 4)
    await writes('r1', 'c', 0, 'He is on his way')
    await stops('r1')
    await answers('He is on his way', HIS_FOOTER)
    await waitFor(() => said.length === 5)
    await wait(400)
    expect(said).toEqual(['All forty are packed.', 'The van comes at two.', 'Anything else?', 'I call him now,', 'He is on his way'])
    // A run he asked for by typing, which tells nothing while it writes: its messages are said, and why it stopped.
    await answers('This one is only posted.', FOOTER)
    await waitFor(() => said.length === 6)
    await writes('r2', 'a', 0, 'I begin now.')
    await waitFor(() => said.length === 7)
    await stops('r2')
    await answers('I begin now.', '-# ✗ The model is not there. Try again later')
    await waitFor(() => said.length === 8)
    expect(said.slice(5)).toEqual(['This one is only posted.', 'I begin now.', 'The agent could not go on, The model is not there.'])
  } finally {
    await room.leave()
  }
}, 60_000)

test('the run is over before its last words are told: they are said from its last message, once, and what he heard counts', async () => {
  const unheard: Array<string[] | undefined> = []
  const post = t.hub.api.postMessage.bind(t.hub.api)
  t.hub.api.postMessage = (v, channel, body, how) => (unheard.push(how?.unheard), post(v, channel, body, how))
  const room = await talk()
  try {
    says('How many legs has a spider?')
    await known('How many legs has a spider?')
    await writes('e1', 'a', 0, '')
    await stops('e1')
    await wait(200)
    await answers('A spider has eight legs.', HIS_FOOTER)
    await waitFor(() => said.length === 1)
    says('And where does it live?')
    await known('And where does it live?')
    // Cut off in a word; the message comes first, the news of the end after it.
    await writes('e2', 'a', 0, 'It lives in a web. It is ma')
    await answers('It lives in a web. It is made of silk.', HIS_FOOTER)
    await stops('e2')
    await waitFor(() => said.length === 3)
    await wait(3500)
    expect(said).toEqual(['A spider has eight legs.', 'It lives in a web.', 'It is made of silk.'])
    await waitFor(() => Date.now() - room.heard.last > 1000)
    says('Thank you.')
    await known('Thank you.')
    expect(unheard.at(-1) ?? []).toEqual([])
    // One word, and a long answer that lacks its last one.
    await writes('e4', 'a', 0, '')
    await stops('e4')
    await answers('Gladly.', HIS_FOOTER)
    await waitFor(() => said.at(-1) === 'Gladly.')
    says('Tell me more of them.')
    await known('Tell me more of them.')
    const long = `${'They sit in a corner and wait for a fly. '.repeat(12)}Most of them are harmless.`
    await writes('e5', 'a', 0, long.slice(0, -9))
    await stops('e5')
    await answers(long, HIS_FOOTER)
    await waitFor(() => said.at(-1) === 'Most of them are harmless.')
    expect(said).toHaveLength(4 + 13)
    said.splice(3)
    says('Thanks again.')
    await known('Thanks again.')
    // No message comes: what was written is said all the same.
    await writes('e3', 'a', 0, 'You are welcome')
    await stops('e3')
    await waitFor(() => said.length === 4)
    expect(said[3]).toBe('You are welcome')
  } finally {
    t.hub.api.postMessage = post
    await answers(FOOTER)
    await room.leave()
  }
}, 60_000)

test('a short answer after a look is in no writing, and is said; the next run does not take the last words of the one before it', async () => {
  const room = await talk()
  try {
    says('Is the door shut?')
    await known('Is the door shut?')
    await writes('k1', 'a', 0, 'Let me look:')
    await answers('Let me look:')
    await stops('k1')
    await answers('It is.', HIS_FOOTER)
    await waitFor(() => said.length === 2)
    expect(said).toEqual(['Let me look,', 'It is.'])
    says('And the window?')
    await known('And the window?')
    await writes('k2', 'a', 0, 'That one is open')
    await stops('k2')
    await writes('k3', 'a', 0, 'Now it is shut. ')
    await waitFor(() => said.length === 4)
    expect(said.slice(2)).toEqual(['That one is open', 'Now it is shut.'])
    await stops('k3')
    await answers('Now it is shut.', FOOTER)
    // Why it stopped is said once, also where nothing was written yet, whichever is told first.
    await writes('k4', 'a', 0, '')
    await stops('k4')
    await answers('-# ✗ The model is not there. Try again later')
    await waitFor(() => said.length === 5)
    await writes('k5', 'a', 0, 'I begin now.')
    await waitFor(() => said.length === 6)
    await answers('I begin now.', '-# ✗ The model is not there. Try again later')
    await stops('k5')
    await wait(3500)
    expect(said.slice(4)).toEqual(['The agent could not go on, The model is not there.', 'I begin now.', 'The agent could not go on, The model is not there.'])
  } finally {
    await answers(FOOTER)
    await room.leave()
  }
}, 60_000)

test('written on after his turn stopped it: not said; and the agent learns what of it he has not heard', async () => {
  const unheard: Array<string[] | undefined> = []
  const post = t.hub.api.postMessage.bind(t.hub.api)
  t.hub.api.postMessage = (v, channel, body, how) => (unheard.push(how?.unheard), post(v, channel, body, how))
  const room = await talk()
  try {
    says('Tell me about the garden.')
    await known('Tell me about the garden.')
    await writes('g1', 'a', 0, 'The roses are cut. The hedge and the lawn come next week, and after that the pond and the old shed by the wall are to be done.')
    await waitFor(() => room.heard.frames > 130 && Date.now() - room.heard.last < 100)
    await room.loud(1440)
    await answers('The roses are cut. The hedge and the lawn come next week, and after that the pond and the old shed by the wall are to be done.')
    await waitFor(async () => (await messages()).some((m) => m.content.startsWith('The roses')))
    await wait(200)
    says('And who pays for it?')
    await known('And who pays for it?')
    expect(unheard.at(-1)).toEqual(['The hedge and the lawn come next week, and after that the'])
    const before = said.length
    await writes('g1', 'b', 0, 'This is still the garden.')
    await stops('g1')
    await writes('g2', 'a', 0, 'You do.')
    await stops('g2')
    await waitFor(() => said.length > before)
    await wait(300)
    expect(said.slice(before)).toEqual(['You do.'])
  } finally {
    t.hub.api.postMessage = post
    await room.leave()
  }
}, 60_000)

test('he comes while an answer is being written: what stands already is not said, the sentence he comes in on is, whole', async () => {
  await answers(FOOTER, 'Working on it.')
  await writes('m1', 'a', 0, 'This was before him. He comes in')
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${thread}&talk=1`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  try {
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
    await waitFor(() => bot.openRooms.includes(thread) && ears)
    await wait(300)
    await writes('m1', 'a', 32, ' here')
    await writes('m1', 'a', 37, '. And this is new.')
    await stops('m1')
    await waitFor(() => said.length === 2)
    expect(said).toEqual(['He comes in here.', 'And this is new.'])
  } finally {
    ws.close()
    await waitFor(() => bot.openRooms.length === 0)
    await answers(FOOTER)
  }
}, 60_000)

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

test('each turn tells that what stands under a line is not said', async () => {
  const bodies: unknown[] = []
  const hub = http.createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    bodies.push(JSON.parse(body))
    res.end('{"id":"7"}')
  })
  await new Promise<void>((resolve) => hub.listen(0, '127.0.0.1', resolve))
  try {
    const at = { hub: `http://127.0.0.1:${(hub.address() as AddressInfo).port}`, token: 'x' }
    expect(await postTurn(at, { threadId: '1', userId: '2' }, 'Go on')).toBe('7')
    expect(await postTurn(at, { threadId: '1', userId: '2' }, 'and on', [], '7')).toBe('7')
    expect(bodies).toMatchObject([{ content: 'Go on', line: true }, { content: 'and on', line: true, joins: '7' }])
  } finally {
    hub.close()
  }
})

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
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${thread}&talk=1`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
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
