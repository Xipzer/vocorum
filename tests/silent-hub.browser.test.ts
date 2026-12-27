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

type Line = { hellos: number; pulses: number; dead: boolean; plain: boolean }

// A page on a clock of its own. dead: nothing goes either way any more, and nobody is told. mute: a
// try made now never gets an answer. plain: the hub is one of before, without a pulse.
async function page({ plain = false } = {}) {
  const p = await f.page('desktop')
  await p.clock.install()
  const lines: Line[] = []
  let answers = Promise.resolve()
  await p.routeWebSocket('**/client/events', async (client: WebSocketRoute) => {
    const line: Line = { hellos: 0, pulses: 0, dead: false, plain }
    lines.push(line)
    await answers
    const hub = client.connectToServer()
    client.onMessage((m) => { if (!line.dead) hub.send(m) })
    client.onClose(() => { if (!line.dead) void hub.close() })
    hub.onMessage((raw) => {
      if (line.dead) return
      const frame = JSON.parse(String(raw)) as { t: string; d: Record<string, unknown> }
      if (frame.t === 'HELLO') line.hellos++
      if (frame.t === 'PULSE') line.pulses++
      if (!plain) return client.send(raw)
      if (frame.t === 'HELLO') delete frame.d['pulse']
      if (frame.t !== 'PULSE') client.send(JSON.stringify(frame))
    })
  })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await waitFor(() => lines[0]?.hellos === 1)
  return { p, lines, mute: () => { answers = new Promise(() => {}) }, unmute: () => { answers = Promise.resolve() } }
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
      await p.clock.runFor(15_000)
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
    await p.clock.runFor(30_000)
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
