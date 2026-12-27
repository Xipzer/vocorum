// The live copy of the hub on another computer that has stopped is told in the thread the owner chose:
// once at six hours, once more each day, once when it is well again (src/copy-alarm.ts).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { startTestHub } from './helpers.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const START = Date.UTC(2026, 11, 1)

let t: Awaited<ReturnType<typeof startTestHub>>
let thread: string
// The time of day, and the clock that only runs forward.
let now: number
let clock: number
let copy: Record<string, unknown> | null

beforeEach(async () => {
  t = await startTestHub({ extensions: [] })
  thread = (await t.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: t.config.guildId, type: 0 } })).id
  t.hub.options.config.copyAlerts = thread
  await watch()
  now = START
  clock = 1000
  copy = { cutAt: START, stopped: null, verify: null }
})

afterEach(() => t.cleanup())

const file = () => path.join(t.paths.root, 'replicas.json')
const said = async () => (await t.hub.twin.prisma.message.findMany({ where: { channelId: thread }, orderBy: { id: 'asc' } })).map((m) => m.content)

// Only the checks these tests make.
async function watch() {
  await t.hub.copyAlarm.start()
  t.hub.copyAlarm.stop()
}

async function pass(ms: number, sending = false) {
  for (const end = clock + ms; clock < end;) {
    clock += MINUTE
    now += MINUTE
    if (sending) copy = { cutAt: now, stopped: null, verify: null }
    if (copy) fs.writeFileSync(file(), JSON.stringify({ attic: copy }))
    else fs.rmSync(file(), { force: true })
    await t.hub.copyAlarm.check(now, clock)
  }
}

async function restart() {
  await t.hub.stop()
  t.hub = new Hub(t.hub.options)
  await t.hub.start()
  await watch()
  clock = 500
}

const at = (ms: number) => `<t:${ms / 1000}:f>`

test('the sender is dead: once at six hours, once more each day, once when it is well again', async () => {
  await pass(HOUR, true)
  const last = now
  await pass(6 * HOUR - MINUTE)
  expect(await said()).toEqual([])
  await pass(23 * HOUR)
  expect(await said()).toEqual([`The live copy of this hub on attic is 6 hours old. The last whole one is from ${at(last)}. Nothing says why: what sends it is not running, or still busy with one copy.`])
  await pass(48 * HOUR)
  expect((await said()).map((m) => /is (\d+ \w+) old/.exec(m)![1])).toEqual(['6 hours', '30 hours', '2 days'])
  await pass(2 * HOUR, true)
  expect((await said()).slice(3)).toEqual([`The live copy of this hub on attic is up to date again, after standing still since ${at(last)}.`])
})

test('the other computer is off: one message, which says so', async () => {
  await pass(HOUR, true)
  copy = { ...copy, stopped: 'away' }
  await pass(12 * HOUR)
  expect(await said()).toEqual([expect.stringContaining('6 hours old')])
  expect((await said())[0]).toContain('attic does not answer: it is off, asleep or out of reach.')
})

test('a clock that is set while copies arrive says nothing', async () => {
  await pass(HOUR, true)
  now += 9 * HOUR
  await t.hub.copyAlarm.check(now, clock)
  await pass(HOUR, true)
  now -= 48 * HOUR
  await t.hub.copyAlarm.check(now, clock)
  await pass(8 * HOUR, true)
  expect(await said()).toEqual([])
})

test('a clock that is set while none arrive: one message still', async () => {
  await pass(HOUR, true)
  await pass(HOUR)
  now += 9 * HOUR
  await pass(8 * HOUR)
  expect(await said()).toHaveLength(1)
  now -= 12 * HOUR
  await pass(6 * HOUR)
  expect(await said()).toHaveLength(1)
})

test('set back past the last copy, with no copy since: one message', async () => {
  await pass(HOUR, true)
  now -= 3 * HOUR
  await pass(10 * HOUR)
  expect(await said()).toHaveLength(1)
})

test('a hub restart at hour five or seven: one message', async () => {
  await pass(HOUR, true)
  await pass(5 * HOUR)
  await restart()
  await pass(2 * HOUR)
  expect(await said()).toHaveLength(1)
  await restart()
  await pass(12 * HOUR)
  expect(await said()).toHaveLength(1)
  // Well again while the hub was down.
  await t.hub.stop()
  now += HOUR
  copy = { cutAt: now, stopped: null, verify: null }
  t.hub = new Hub(t.hub.options)
  await t.hub.start()
  await watch()
  await pass(HOUR, true)
  expect((await said())[1]).toContain('up to date again')
  expect(await said()).toHaveLength(2)
})

test('a computer that was off for a night gets time for its next copy', async () => {
  await pass(HOUR, true)
  await t.hub.stop()
  now += 10 * HOUR
  t.hub = new Hub(t.hub.options)
  await t.hub.start()
  await watch()
  clock = 500
  await pass(20 * MINUTE)
  await pass(8 * HOUR, true)
  expect(await said()).toEqual([])
})

test('a stop between the message and the note of it does not say it twice', async () => {
  await pass(HOUR, true)
  await pass(7 * HOUR)
  await t.hub.store.db.execute('DELETE FROM copy_alarms')
  await pass(HOUR)
  expect(await said()).toHaveLength(1)
})

test('switched off is silent, also when it was late before; so is a copy nobody lists any more', async () => {
  await pass(HOUR, true)
  copy = { ...copy, stopped: 'off' }
  await pass(40 * HOUR)
  expect(await said()).toEqual([])
  copy = { ...copy, stopped: null }
  await pass(HOUR)
  expect(await said()).toHaveLength(1)
  copy = { ...copy, stopped: 'off' }
  await pass(30 * HOUR)
  expect(await said()).toHaveLength(1)
})

test('a report that cannot be read any more: the last one stands and grows old', async () => {
  await pass(HOUR, true)
  copy = null
  await pass(7 * HOUR)
  expect(await said()).toEqual([expect.stringContaining('6 hours old')])
})

test('never a whole copy, and the reasons a sender gives', async () => {
  copy = { cutAt: null, stopped: 'limit', limit: 11_500_000_000 }
  await pass(7 * HOUR)
  expect(await said()).toEqual(['There is no whole live copy of this hub on attic. It has reached its limit of 11.5 GB and does not go on by itself.'])
})
