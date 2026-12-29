// The Talk bot on a real hub, for its tests: talk-bot.test.ts (his turns and the answers) and talk-bot-rooms.test.ts (coming,
// going, and what he does with the room), which run side by side. Hearing and voice are stand-ins: the test says which
// words were heard, and the voice is a tone that notes what it was given.

import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import tls from 'node:tls'
import { afterAll, beforeAll, beforeEach } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits, type TextBasedChannel } from 'discord.js'
import { generateSnowflake } from 'discord-digital-twin/src'
import { TalkBot } from '../src/talk/bot.ts'
import type { EarsEvents } from '../src/talk/ears.ts'
import { lightVoice } from '../src/talk/mouth.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

export let t: Awaited<ReturnType<typeof startTestHub>>
export let owner: TestDevice
export let bot: TalkBot
export let options: ConstructorParameters<typeof TalkBot>[0]
let slow = 0
export let agent: Client
let voice: http.Server
export let deskToken = ''
export let thread = ''
export let ears: EarsEvents | null = null
export let earsClosed = 0
export let finishes = 0
/** How long the hearing was told last to wait for his sound. */
export let waits: number | undefined
/** How much of his voice reached the hearing, in ms. */
export let loudMs = 0
export const said: string[] = []
export const order: string[] = []
const VOICE_KEY = 'voice-key'

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const messages = async () => (await owner.json(`/client/channels/${thread}/messages`)).messages as Array<{ id: string; content: string; talk?: boolean; author: { id: string } }>

/** How long the voice takes for a sentence, until the test is over. */
export const voiceTakes = (ms: number) => void (slow = ms)
export async function newBot(its = options) {
  bot = new TalkBot(its)
  await bot.login()
}
/** His device in the talk room of the thread. */
export const comesIn = (line = '') => new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${thread}&talk=1${line}`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })

export async function talk(line = '') {
  // The run before is over.
  if (!line.includes('&back')) await answers(FOOTER)
  const ws = comesIn(line)
  const heard = { here: [] as Array<number | null>, open: [] as string[], hears: [] as string[], voice: [] as string[], frames: 0, last: 0, speed: null as null | { rate: number; hold_rate: number; hold: boolean } }
  ws.on('message', (data, binary) => {
    if (!binary) {
      const { op, ...rest } = JSON.parse(String(data))
      if (op === 'here') heard.here.push(rest.got)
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
  /** Not a word of it to the hub, as in a lift. */
  const breaks = () => {
    clearInterval(mic)
    ws.terminate()
  }
  return { ws, mic, heard, leave, loud, breaks, send: (message: object) => ws.send(JSON.stringify(message)) }
}

export const says = (text: string) => {
  for (const word of text.split(' ')) ears!.word(word)
  for (let i = 0; i < 5; i++) ears!.finished(1)
}
export const answers = async (...texts: string[]) => {
  const channel = (await agent.channels.fetch(thread)) as TextBasedChannel & { send(text: string): Promise<unknown> }
  for (const text of texts) await channel.send(text)
}
/** His turn is in the thread, and the bot has heard of it as every bot does: before a run for it can begin. */
export async function posted(text: string) {
  await waitFor(async () => (await messages()).some((m) => m.content === text))
  await waitFor(() => (bot as unknown as { rooms: Map<string, { asked: number }> }).rooms.get(thread)?.asked !== Infinity)
}
export const FOOTER = '-# *main ⋅ 3s ⋅ 1% ⋅ some-model ⋅ build*'
// Of a run that began after his last turn, although a run was going when he took it.
export const HIS_FOOTER = FOOTER.replace('3s', '<1s')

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
      on.hears?.('yes')
      order.push('listens')
      let ms = 0
      let at = 0
      const push = (sound: Float32Array) => (at = Date.now(), loudMs += Math.max(...sound) > 0.1 ? sound.length / 16 : 0, on.speaking((ms = Math.max(...sound) > 0.1 ? ms + (sound.length / 16_000) * 1000 : 0)))
      // In silence it goes on telling that he is silent.
      const quiet = setInterval(() => { if (Date.now() - at > 320) on.speaking((ms = 0)) }, 80)
      return { push, finish: () => { finishes++; on.over() }, goOn: () => {}, waits: (ms) => void (waits = ms), close: () => { clearInterval(quiet); earsClosed++; ears = null } }
    },
    opens: () => void order.push('opens'),
    beforeJoin: () => tls.setDefaultCACertificates([...usual, fs.readFileSync(t.hub.options.paths.voiceCert, 'utf8')]),
  }
  await newBot()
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
  said.length = 0
  slow = 0
})
