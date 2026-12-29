// The line of a talk breaks, or stands still, in the middle of a word: his or the agent's. The talk goes on where it was.

import http from 'node:http'
import net from 'node:net'
import { Client, GatewayIntentBits, type TextBasedChannel } from 'discord.js'
import { expect, onTestFinished, test } from 'vitest'
import { postTurn } from '../src/talk/bot.ts'
import { agent, answers, bot, deskToken, ears, earsClosed, FOOTER, HIS_FOOTER, messages, posted, said, says, t, talk, thread, wait, waits } from './talk-bot-kit.ts'
import { waitFor } from './helpers.ts'

const mine = async (from: string) => (await messages()).filter((m) => m.author.id === t.config.ownerUserId && m.content.startsWith(from)).map((m) => m.content)
const SILENCE = Buffer.from([0, 0xf8, 0xff, 0xfe])

test('it breaks in his sentence: nothing is sent, the room waits, and with the rest it is one message', async () => {
  const room = await talk('&line=first')
  const closed = earsClosed
  expect(room.heard.here).toEqual([0])
  await room.loud(400)
  for (const word of ['Oil', 'the']) ears!.word(word)
  room.breaks()
  // The hearing took the quiet for his end.
  for (let i = 0; i < 5; i++) ears!.finished(1)
  await wait(6500)
  expect(await mine('Oil')).toEqual([])
  expect(t.hub.voice.talkOwner(thread)).toBe(t.config.ownerUserId)
  expect(t.hub.voice.holding()).toBe(0)
  const again = await talk('&line=second&back=first&heard=0')
  try {
    expect(earsClosed).toBe(closed)
    // His page sends what is not among these.
    expect(again.heard.here[0]).toBeGreaterThanOrEqual(20)
    says('hinge twice.')
    await posted('Oil the hinge twice.')
    expect(await mine('Oil')).toEqual(['Oil the hinge twice.'])
  } finally {
    await again.leave()
  }
}, 60_000)

test('it breaks as he said the last word: his turn is sent once the line is back, though he says no more', async () => {
  const room = await talk('&line=third')
  await room.loud(400)
  for (const word of ['Sand', 'it.']) ears!.word(word)
  // His page gave it up, and that is read only now.
  clearInterval(room.mic)
  room.send({ op: 'lost' })
  room.ws.close()
  await wait(3000)
  expect(await mine('Sand')).toEqual([])
  const again = await talk('&line=fourth&back=third&heard=0')
  await posted('Sand it.')
  await again.leave()
}, 60_000)

test('it breaks in the answer: that waits for him, and he hears it from the word he heard last; more that comes meanwhile follows', async () => {
  const room = await talk('&line=fifth')
  says('Read me the list.')
  await posted('Read me the list.')
  await answers('Part one.')
  await waitFor(() => room.heard.frames > 25)
  // Half a second of it was on its way to him, and is lost with the line.
  const heard = room.heard.frames - 25
  room.breaks()
  await answers('Part two.', HIS_FOOTER)
  await waitFor(() => said.includes('Part two.'))
  await wait(3000)
  const again = await talk(`&line=sixth&back=fifth&heard=${heard}`)
  try {
    await waitFor(() => again.heard.frames > 0)
    await waitFor(() => Date.now() - again.heard.last > 1000, { timeout: 15_000 })
    // Two seconds each: what was left of the first, the half second, and what a voice takes to be recognised again; the second.
    const ms = again.heard.frames * 20
    expect(ms).toBeGreaterThan(4000 - heard * 20 + 100)
    expect(ms).toBeLessThan(4000 - heard * 20 + 1900)
    expect(said).toEqual(['Part one.', 'Part two.'])
  } finally {
    await again.leave()
  }
}, 60_000)

test('it stands still and says nothing of it: his sentence waits for the rest; a pause of his is none', async () => {
  const room = await talk('&line=seventh')
  try {
    await room.loud(400)
    // The end of what he said, and the beginning of what he says next.
    room.ws.send(SILENCE)
    room.ws.send(SILENCE)
    await wait(300)
    expect(waits).toBeUndefined()
    // Now it is known that his page tells of his pauses.
    await room.loud(400)
    await waitFor(() => waits === 2000)
    for (const word of ['Paint', 'the']) ears!.word(word)
    await waitFor(() => waits === Infinity)
    await wait(6500)
    expect(await mine('Paint')).toEqual([])
    await room.loud(400)
    room.ws.send(SILENCE)
    await waitFor(() => waits === undefined)
    says('gate.')
    await posted('Paint the gate.')
    await answers(HIS_FOOTER)
    await room.loud(400)
    room.ws.send(SILENCE)
    const at = Date.now()
    says('Paint the wall.')
    await posted('Paint the wall.')
    expect(Date.now() - at).toBeLessThan(3000)
  } finally {
    await room.leave()
  }
}, 60_000)

test('a piece of the answer came too late to be played: it is said again from there', async () => {
  const room = await talk('&line=eighth')
  try {
    says('Read it to me.')
    await posted('Read it to me.')
    await answers('Part one.', HIS_FOOTER)
    await waitFor(() => room.heard.frames > 60)
    const { frames } = room.heard
    room.send({ op: 'again', heard: frames - 50 })
    await waitFor(() => room.heard.voice.includes('cut'))
    await waitFor(() => Date.now() - room.heard.last > 1000, { timeout: 15_000 })
    // Two seconds and the last silence, and a second of it twice.
    expect(room.heard.frames * 20).toBeGreaterThan(2000 + 1000)
    expect(room.heard.frames * 20).toBeLessThan(2000 + 240 + 1000 + 1400)
  } finally {
    await room.leave()
  }
}, 60_000)

test('he goes elsewhere while the line is broken, or ends the talk: the old one does not come back into it', async () => {
  const room = await talk('&line=ninth')
  room.breaks()
  await wait(300)
  const other = await talk('&line=tenth')
  const late = await talk('&line=eleventh&back=ninth&heard=0').then((r) => new Promise((resolve) => (r.ws.once('close', resolve), r.ws.readyState > 1 && resolve(4000))))
  expect(late).toBe(4000)
  expect(other.ws.readyState).toBe(1)
  await other.leave()
  await waitFor(() => (t.hub.voice.talkOwner(thread) === undefined ? true : undefined))
  expect(bot.openRooms).toEqual([])
}, 60_000)

test('a page that knows nothing of lines ends its talk when it goes, and its pauses are his', async () => {
  const room = await talk()
  await room.loud(400)
  says('Wax the floor.')
  await posted('Wax the floor.')
  await answers(FOOTER)
  expect(room.heard.here).toEqual([])
  await room.leave()
}, 60_000)

test('the hub restarts just as his turn is sent: it is sent once that is back, and he with it', async () => {
  let asked = 0
  // Away, then there without him, then with him.
  const hub = http.createServer((req, res) => void req.resume().on('end', () => res.writeHead(++asked < 3 ? 409 : 200, { 'content-type': 'application/json' }).end('{"id":"7"}')))
  const port = await new Promise<number>((resolve) => { const p = net.createServer().listen(0, '127.0.0.1', () => { const at = (p.address() as net.AddressInfo).port; p.close(() => resolve(at)) }) })
  onTestFinished(() => void hub.close())
  const sent = postTurn({ hub: `http://127.0.0.1:${port}`, token: 'x' }, { threadId: '1', userId: '2' }, 'Paint it.', [], '6')
  await wait(1200)
  hub.listen(port, '127.0.0.1')
  expect(await sent).toEqual({ id: '7' })
  expect(asked).toBe(3)
  // One that says no without having been away means it.
  asked = 0
  await expect(postTurn({ hub: `http://127.0.0.1:${port}`, token: 'x' }, { threadId: '1', userId: '2' }, 'Paint it.')).rejects.toThrow('409')
  expect(asked).toBe(1)
}, 30_000)

test('the voice of the bot is cut off, and the library waits for good: it comes in again, and his half sentence is whole', async () => {
  const room = await talk('&line=twelfth')
  try {
    for (const word of ['Mend', 'the']) ears!.word(word)
    type Voice = { state: { status: string }; }
    const { connection } = (bot as unknown as { rooms: Map<string, { connection: Voice }> }).rooms.get(thread)!, closed = earsClosed
    connection.state = { ...connection.state, status: 'signalling' }
    await waitFor(() => earsClosed > closed && ears, { timeout: 15_000 })
    expect(await mine('Mend')).toEqual([])
    says('roof.')
    await posted('Mend the roof.')
  } finally {
    await room.leave()
  }
}, 60_000)

test('the computer of the agent is asleep, before he asks or while he waits: he hears it once, and again only after it was back', async () => {
  const { hub } = t, states = hub.computerStates as unknown as { firstMs: number; why?: string; away(machine: string): object }
  const { firstMs, away } = states, { machineIn } = hub.inbox
  states.firstMs = 40
  states.away = () => ({ why: 'asleep', since: null })
  hub.inbox.machineIn = async () => ({ machine: 'desk-pc', guildId: null })
  const its = 'Desk-pc is asleep or off.', heard = () => said.filter((x) => x.includes('asleep')).length
  const back = async (client: Client) => {
    await client.login(deskToken)
    await waitFor(() => (bot as unknown as { rooms: Map<string, { away: string | null }> }).rooms.get(thread)!.away === null)
  }
  const room = await talk('&line=thirteenth')
  try {
    // One that is only gone for a moment is not told of.
    says('Count the pots.')
    await posted('Count the pots.')
    await wait(500)
    expect(heard()).toBe(0)
    await agent.destroy()
    await waitFor(() => heard() === 1)
    expect(said.join(' ')).toContain(`${its} It answers when it is back.`)
    // Nobody hears the name of a computer that he may not see.
    expect(await hub.voice.nobody(thread)).toBe(its.slice(0, -1))
    const { visibleMachines } = hub
    hub.visibleMachines = async () => new Set(['attic'])
    expect(await hub.voice.nobody(thread)).toBe(null)
    hub.visibleMachines = visibleMachines
    await wait(2500)
    says('And the lids.')
    await posted('And the lids.')
    await wait(500)
    expect(heard()).toBe(1)
    const next = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${hub.localUrl}/api`, version: '10' } })
    await back(next)
    await wait(1000)
    for (const text of ['Nine pots.', HIS_FOOTER]) await ((await next.channels.fetch(thread)) as TextBasedChannel & { send(text: string): Promise<unknown> }).send(text)
    await waitFor(() => said.includes('Nine pots.'))
    // He asks nothing: there is nothing to tell. Then he does.
    await next.destroy()
    await wait(1500)
    expect(heard()).toBe(1)
    says('And the spoons?')
    await posted('And the spoons?')
    await waitFor(() => heard() === 2)
    await back(agent)
  } finally {
    Object.assign(states, { firstMs, away })
    hub.inbox.machineIn = machineIn
    await room.leave()
  }
}, 60_000)
