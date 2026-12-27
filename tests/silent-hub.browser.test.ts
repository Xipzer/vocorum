// A browser's page whose connection died without a word (the network gone, the hub's machine asleep):
// the browser says nothing about it, so the page went on showing old chats as if they were live.
import type { WebSocketRoute } from 'playwright-core'
import { askAll } from 'discord-digital-twin/src/pulse'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (behaviour) f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Line = { hellos: number; pulses: number; asked: number; closed: boolean; dead: boolean; plain: boolean; held?: Array<() => void> }

// A page on a clock of its own. dead: nothing goes either way any more, and nobody is told. mute: a
// try made now never gets an answer. held: what the hub says waits on the way. plain: the hub is one of before, without a pulse.
async function page({ plain = false } = {}) {
  const p = await f.page('desktop')
  await p.clock.install()
  const lines: Line[] = []
  let answers = Promise.resolve()
  await p.routeWebSocket('**/client/events', async (client: WebSocketRoute) => {
    const line: Line = { hellos: 0, pulses: 0, asked: 0, closed: false, dead: false, plain }
    lines.push(line)
    let hub: WebSocketRoute | undefined
    client.onClose(() => { line.closed = true; if (!line.dead) void hub?.close() })
    await answers
    hub = client.connectToServer()
    client.onMessage((m) => {
      if (String(m).includes('"op":"pulse"')) line.asked++
      if (!line.dead) hub!.send(m)
    })
    hub.onMessage((raw) => {
      if (line.dead) return
      const frame = JSON.parse(String(raw)) as { t: string; d: Record<string, unknown> }
      if (frame.t === 'HELLO') line.hellos++
      if (frame.t === 'PULSE') line.pulses++
      if (line.held) return void line.held.push(() => client.send(raw))
      if (!plain) return client.send(raw)
      if (frame.t === 'HELLO') delete frame.d['pulse']
      if (frame.t !== 'PULSE') client.send(JSON.stringify(frame))
    })
  })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await waitFor(() => lines[0]?.hellos === 1)
  return { p, lines, mute: () => { answers = new Promise(() => {}) }, unmute: () => { answers = Promise.resolve() } }
}
// The page's time in steps, so that a hub that is there gets to answer in between.
async function pass(p: Awaited<ReturnType<typeof page>>['p'], ms: number) {
  for (let t = 0; t < ms; t += 500) {
    await p.clock.runFor(500)
    await new Promise((done) => setTimeout(done, 20))
  }
}
// The hub's round, every 15 seconds.
async function pulse(line: Line) {
  const before = line.pulses
  await waitFor(() => { askAll(); return line.pulses > before })
}

test.skipIf(!behaviour)('a page whose connection died without a word connects again within a minute and has what it missed', async () => {
  const { p, lines, mute, unmute } = await page()
  try {
    for (let i = 0; i < 4; i++) {
      await pulse(lines[0]!)
      await pass(p, 15_000)
    }
    // Quiet chats, a hub that is there: the same connection.
    expect(lines).toHaveLength(1)
    lines[0]!.dead = true
    const missed = await f.hub.twin.simulateUserMessage({ channelId: f.demo.website.id, userId: f.hub.options.config.botUserId, content: 'Said while nobody could hear it' })
    await p.clock.runFor(15_000)
    expect(lines).toHaveLength(1)
    // The first try gets no answer either; it is given up for another. By the second, and each only until the next line is
    // there: the page's clock goes on by itself as well, so on a busy computer more time passes than is said here. A page
    // that stood still for ten seconds takes itself for one that slept, and waits twenty more: both have room for that.
    mute()
    for (const [count, most] of [[2, 60], [3, 45]] as const) {
      for (let i = 0; i < most && lines.length < count; i++) await p.clock.runFor(1000)
      expect(lines).toHaveLength(count)
      unmute()
    }
    await waitFor(() => lines[2]!.hellos === 1)
    await p.locator(`#m-${missed.id}`).waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a page that was asleep itself keeps a connection that is still there', async () => {
  const { p, lines } = await page()
  try {
    await pulse(lines[0]!)
    await p.clock.fastForward(3_600_000)
    await pulse(lines[0]!)
    await pass(p, 30_000)
    expect(lines).toHaveLength(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with a hub of before, which sends no pulse, a quiet connection is left alone', async () => {
  const { p, lines } = await page({ plain: true })
  try {
    await p.clock.runFor(180_000)
    expect(lines).toHaveLength(1)
  } finally { await p.context().close() }
}, 60_000)

// Something he opened waits for its answer, and the line says nothing meanwhile.
async function waiting(p: Awaited<ReturnType<typeof page>>['p']) {
  let asked = false
  await p.route(`**/client/channels/${f.demo.kimaki.id}/messages*`, () => { asked = true })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await waitFor(async () => { await p.clock.runFor(50); return asked })
}
const run = async (p: Awaited<ReturnType<typeof page>>['p'], ms: number, until: () => boolean) => { for (let t = 0; t < ms && !until(); t += 250) await p.clock.runFor(250) }

test.skipIf(!behaviour)('a line that died is noticed within seconds while an answer is waited for', async () => {
  const { p, lines } = await page()
  try {
    lines[0]!.dead = true
    await waiting(p)
    await run(p, 8000, () => lines.length > 1)
    expect(lines).toHaveLength(2)
    await waitFor(() => lines[1]!.hellos === 1)
    await waitFor(() => lines[0]!.closed)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('with no word on any line the app says so within seconds, not after the better part of a minute', async () => {
  const { p, lines, mute } = await page()
  try {
    lines[0]!.dead = true
    mute()
    await p.route('**/client/auth/status', () => {})
    await waiting(p)
    let said = false
    for (let t = 0; t < 20_000 && !said; t += 500) { await p.clock.runFor(500); said = await p.locator('.offline-pill:not(.leaving)').first().isVisible() }
    expect(said).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a hub that is only slow with an answer keeps its line, asked now and then', async () => {
  const { p, lines } = await page()
  try {
    await waiting(p)
    for (let i = 0; i < 40; i++) { const { asked, pulses } = lines[0]!; await p.clock.runFor(500); if (lines[0]!.asked > asked) await waitFor(() => lines[0]!.pulses > pulses) }
    expect(lines).toHaveLength(1)
    expect(lines[0]!.asked).toBeGreaterThan(1)
    expect(lines[0]!.asked).toBeLessThan(8)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a full line whose word comes late is kept, and the try beside it ends', async () => {
  const { p, lines, mute } = await page()
  try {
    lines[0]!.held = []
    mute()
    await waiting(p)
    await run(p, 8000, () => lines.length > 1)
    expect(lines).toHaveLength(2)
    await waitFor(() => lines[0]!.held!.length > 0)
    for (const say of lines[0]!.held!.splice(0)) say()
    delete lines[0]!.held
    await p.clock.runFor(1000)
    await waitFor(() => lines[1]!.closed)
    await p.clock.runFor(3000)
    expect(lines[0]!.closed).toBe(false)
    expect(lines).toHaveLength(2)
  } finally { await p.context().close() }
}, 60_000)
