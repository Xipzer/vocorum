// A call between two people who each have their own Vocorum (connect-calls.ts): two whole hubs over a made-up relay.
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { CALLS } from '../src/connect-calls.ts'
import { P } from '../src/access.ts'
import { connected, type Side } from './connect-kit.ts'
import { waitFor } from './helpers.ts'
import { fakeRelay } from './pass-kit.ts'
import { roadFolders } from './road-kit.ts'

const folders = roadFolders()
let relay: Awaited<ReturnType<typeof fakeRelay>>, sam: Side, robin: Side
const rooms: WebSocket[] = []
beforeAll(async () => {
  relay = await fakeRelay()
  ;({ sam, robin } = await connected(relay.url, folders.dir))
  await waitFor(() => [sam, robin].every((s) => s.hub.friends.calls.state(s.friend()) === 'yes'))
}, 90_000)
afterEach(async () => {
  for (const ws of rooms.splice(0)) ws.close()
  await waitFor(() => [sam, robin].every((s) => people(s).length === 0))
})
afterAll(async () => { await Promise.all([sam?.t.cleanup(), robin?.t.cleanup()]); await relay.stop(); folders.clean() })

async function join(s: Side) {
  const ws = new WebSocket(`ws://127.0.0.1:${s.hub.port}/client/voice?channel=${s.friend().channel}`, { headers: { origin: s.device.origin, cookie: s.device.cookie!, 'tailscale-user-login': s.device.tailscaleLogin } })
  const heard: Buffer[] = [], at: number[] = []
  ws.on('message', (data, binary) => { if (binary) { heard.push(data as Buffer); at.push(performance.now()) } })
  await new Promise<void>((ok, no) => { ws.once('open', () => ok()); ws.once('unexpected-response', (_q, r) => no(new Error(String(r.statusCode)))); ws.once('error', no) })
  rooms.push(ws)
  return { ws, heard, at, say: (n: number) => ws.send(Buffer.concat([Buffer.from([0]), packet(n)])), state: (self_mute: boolean, self_deaf = false) => ws.send(JSON.stringify({ op: 'state', self_mute, self_deaf })) }
}
// As long as real ones are.
const packet = (n: number) => { const b = Buffer.alloc(80, n % 251); b.writeUInt32BE(n); return b }
const numbers = (heard: Buffer[]) => heard.map((b) => b.readUInt32BE(1 + b[0]!))
const now = (s: Side) => s.hub.dmCalls.for(s.me)[0]
const people = (s: Side) => (now(s)?.people ?? []).map((p) => (p.user_id === s.me ? 'me' : 'friend')).sort()
const rings = (s: Side, who = s.me) => s.hub.dmCalls.rings(s.friend().channel, who)
const press = (s: Side, what: string) => s.device.fetch(`/client/channels/${s.friend().channel}/call/${what}`, { method: 'POST' })
const lines = (s: Side) => s.hub.twin.prisma.message.findMany({ where: { channelId: s.friend().channel, type: 3 }, orderBy: { id: 'asc' } })

test('it rings over there, both hear each other, and each has the one line in the chat', { timeout: 60_000 }, async () => {
  const a = await join(sam)
  await waitFor(() => rings(robin))
  expect(now(sam)).toMatchObject({ by: sam.me, ringing: [sam.friend().id] })
  expect(now(robin)).toMatchObject({ by: robin.friend().id })
  // Nobody hears him before the other has answered.
  a.say(1)
  const b = await join(robin)
  await waitFor(() => people(sam).length === 2)
  expect(rings(robin)).toBe(false); expect(rings(sam, sam.friend().id)).toBe(false)
  for (let n = 10; n < 60; n++) { a.say(n); b.say(n + 1000); await new Promise((r) => setTimeout(r, 20)) }
  await waitFor(() => a.heard.length === 50 && b.heard.length === 50)
  expect(numbers(b.heard)).toEqual(Array.from({ length: 50 }, (_, i) => i + 10))
  expect(numbers(a.heard)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1010))
  // Whole as it was said, under the number the friend has here.
  expect(b.heard[0]!.subarray(1 + b.heard[0]![0]!)).toEqual(packet(10))
  expect(b.heard[0]!.toString('ascii', 1, 1 + b.heard[0]![0]!)).toBe(robin.friend().id)
  a.state(true)
  await waitFor(() => now(robin)!.people.find((p) => p.user_id === robin.friend().id)!.self_mute)
  a.say(2)
  b.state(false, true)
  await waitFor(() => now(sam)!.people.find((p) => p.user_id === sam.friend().id)!.self_deaf)
  a.ws.close()
  await waitFor(() => people(robin).join() === 'me')
  b.ws.close()
  await waitFor(() => !now(sam) && !now(robin))
  expect(numbers(b.heard)).not.toContain(2)
  for (const s of [sam, robin]) {
    await waitFor(async () => (await lines(s)).length === 1 && JSON.parse((await lines(s))[0]!.extra!).call.ended_timestamp)
    expect(JSON.parse((await lines(s))[0]!.extra!).call.participants).toHaveLength(2)
  }
  expect((await lines(sam))[0]!.authorId).toBe(sam.me)
  expect((await lines(robin))[0]!.authorId).toBe(robin.friend().id)
  // The line is no message that goes over.
  expect(await sam.chat()).toEqual(['me: '])
})

test('Decline ends the ringing on both sides; ringing again rings again; hanging up leaves a missed call', { timeout: 60_000 }, async () => {
  const alerts: string[] = [], was = robin.hub.notifications.missedCall.bind(robin.hub.notifications)
  robin.hub.notifications.missedCall = async (id) => { alerts.push(id); return was(id) }
  sam.hub.dmCalls.ringAgainMs = robin.hub.dmCalls.ringAgainMs = 0
  const a = await join(sam)
  await waitFor(() => rings(robin))
  expect((await press(robin, 'decline')).status).toBeLessThan(300)
  await waitFor(() => !rings(sam, sam.friend().id))
  expect(rings(robin)).toBe(false)
  expect((await press(sam, 'ring')).status).toBeLessThan(300)
  await waitFor(() => rings(robin))
  a.ws.close()
  await waitFor(() => !now(robin))
  await waitFor(() => alerts.length === 1)
})

test('a Decline that did not get over is said again, and never to the next ring', { timeout: 60_000 }, async () => {
  const was = { ...CALLS }; CALLS.again = 300
  const { friends } = robin.hub, ask = friends.ask.bind(friends); let lost = 0
  try {
    sam.hub.dmCalls.ringAgainMs = robin.hub.dmCalls.ringAgainMs = 0
    await join(sam); await waitFor(() => rings(robin))
    friends.ask = async (f, q) => { if (q['no'] && lost++ < 2) throw new Error('away'); return ask(f, q) }
    await press(robin, 'decline')
    await waitFor(() => !rings(sam, sam.friend().id)); expect(lost).toBe(3)
    // This one never gets over, and he rings once more: it rings, and goes on ringing.
    lost = -1e6; friends.ask = async (f, q) => { if (q['no'] && lost < 0) { lost++; throw new Error('away') } return ask(f, q) }
    await press(sam, 'ring'); await waitFor(() => rings(robin)); await press(robin, 'decline'); await waitFor(() => lost > -1e6)
    sam.hub.dmCalls['silence'](sam.hub.dmCalls['calls'].get(sam.friend().channel)!)
    await press(sam, 'ring'); await waitFor(() => rings(robin)); lost = 0
    await new Promise((r) => setTimeout(r, 1_000))
    expect(rings(robin) && rings(sam, sam.friend().id)).toBe(true)
  } finally { friends.ask = ask; Object.assign(CALLS, was) }
})

test('a hub that is gone is out of the room soon; back again it is in it, and nothing rings', { timeout: 90_000 }, async () => {
  const was = { ...CALLS }; Object.assign(CALLS, { again: 300, gone: 1_500 })
  try {
    const a = await join(sam), b = await join(robin)
    await waitFor(() => people(sam).length === 2 && people(robin).length === 2)
    await robin.off()
    await waitFor(() => people(sam).join() === 'me', { timeout: 20_000 })
    await waitFor(() => sam.hub.friends.calls.note(sam.friend().channel) === 'Robin can’t be reached right now.', { timeout: 20_000 })
    // Robin's computer had a wrong clock before, days ahead.
    sam.hub.friends.calls['kept'].get(sam.friend().id)!.heard = Date.now() + 1e9
    await robin.again()
    // Sam still sits in his room: that is seen, and is no new call.
    await waitFor(() => people(robin).join() === 'friend', { timeout: 40_000 })
    expect(rings(robin)).toBe(false)
    // He hangs up before Robin is back in it: that was no call she missed.
    const missed: string[] = []; robin.hub.notifications.missedCall = async (id) => void missed.push(id)
    a.ws.close(); await waitFor(() => !now(robin)); await new Promise((r) => setTimeout(r, 300))
    expect(missed).toEqual([])
    const a2 = await join(sam); await waitFor(() => rings(robin))
    const c = await join(robin)
    await waitFor(() => people(sam).length === 2)
    // The stream is a new one on the new line.
    a2.say(7); await waitFor(() => c.heard.length === 1)
    c.say(8); await waitFor(() => numbers(a2.heard).includes(8))
    expect(b.heard).toHaveLength(0)
  } finally { Object.assign(CALLS, was) }
})

test('a file beside a call goes slowly, and the voices are not late', { timeout: 120_000 }, async () => {
  const a = await join(sam), b = await join(robin)
  await waitFor(() => people(sam).length === 2 && people(robin).length === 2)
  const file = await sam.device.json('/client/uploads', { method: 'POST', body: new Uint8Array(400_000).fill(7), headers: { 'content-type': 'application/octet-stream', 'x-filename': 'bench.bin' } })
  await sam.device.json(`/client/channels/${sam.friend().channel}/messages`, { method: 'POST', json: { content: 'a file', attachmentIds: [file.id] } })
  const said: number[] = [], carried = relay.carried().length
  const began = performance.now()
  for (let n = 0; n < 250; n++) { said.push(performance.now()); a.say(n); await new Promise((r) => setTimeout(r, Math.max(0, began + (n + 1) * 20 - performance.now()))) }
  await waitFor(() => b.heard.length >= 245)
  const lateness = numbers(b.heard).map((n, i) => b.at[i]! - said[n]!).sort((x, y) => x - y)
  expect(lateness[Math.floor(lateness.length * 0.9)]).toBeLessThan(400)
  // 100 kbit/s are 62 KB in these five seconds, and the voice some more.
  expect(relay.carried().length - carried).toBeLessThan(400_000)
  a.ws.close(); b.ws.close()
  await waitFor(async () => (await robin.chat()).includes('friend: a file'), { timeout: 90_000 })
})

test('what a hub may not: ring without end, speak while it is not in the room, or call after the end', { timeout: 60_000 }, async () => {
  const was = CALLS.rings
  try {
    const f = sam.friend(), call = (more: object) => sam.hub.friends.ask(f, { op: 'call', mute: false, deaf: false, ...more })
    sam.hub.friends.calling(f, true)
    const k = Date.now() + 1_000_000
    // Its sound goes nowhere: Sam is not in the room over there.
    const b = await join(robin); await waitFor(() => people(sam).join() === 'friend')
    // Alone in the room here he keeps no update waiting; the person over there does.
    expect([sam, robin].map((s) => s.hub.voice.holding())).toEqual([0, 1])
    sam.hub.friends.sound(f, packet(5))
    b.ws.close(); await waitFor(() => !now(robin))
    // Nor does speech on a line that is just over end the program, and with it the lines of all other friends.
    const way = robin.hub.friends['way']!, by = Buffer.from(robin.friend().peer, 'hex')
    way.open.delete(robin.friend().peer)
    try { expect(() => way['spoke'](Buffer.concat([by, packet(6)]))).not.toThrow() } finally { way.open.add(robin.friend().peer) }
    CALLS.rings = 3
    let taken = 0
    for (let n = 0; n < 8; n++) { if ((await call({ on: true, ring: true, n: k + 2 * n })).ok) taken++; await call({ on: false, n: k + 2 * n + 1 }) }
    expect(taken).toBeLessThanOrEqual(3)
    // An old word changes nothing, and nonsense neither.
    expect(await call({ on: true, n: 5 })).toMatchObject({ ok: true })
    await call({ on: true, n: 'x' })
    expect(now(robin)).toBeUndefined()
    expect(b.heard).toHaveLength(0)
    // Nobody who stands in no room with him has a right in it.
    expect(await robin.hub.access.can(robin.friend().id, robin.friend().channel, P.CONNECT)).toBe(true)
    // It ends while both sit in the call: no call counts any more, or files to all others would stay slow.
    robin.hub.friends.calls['kept'].get(robin.friend().id)!.heard = 0
    const c = await join(robin), d = await join(sam); await waitFor(() => people(sam).length === 2 && people(robin).length === 2)
    const ways = [sam, robin].map((s) => s.hub.friends['way']!), counts = () => ways.map((w) => w['calls'].size)
    expect(counts()).toEqual([1, 1])
    await robin.device.json(`/client/friends/${robin.friend().id}`, { method: 'DELETE' })
    await waitFor(() => sam.friend().state === 'left')
    expect(counts()).toEqual([0, 0])
    c.ws.close(); d.ws.close()
    await expect(join(robin)).rejects.toThrow('403')
    await waitFor(() => sam.friend().state === 'left')
    await expect(join(sam)).rejects.toThrow('403')
  } finally { CALLS.rings = was }
})
