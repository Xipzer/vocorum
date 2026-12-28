// The timeline of the owner's devices (src/telemetry-timeline.ts): made from files as telemetry.ts keeps them.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { SpeedReply, TimelineDay, TimelineDays, TimelineLines } from '../src/telemetry-timeline-types.ts'
import { controlWords, layerWords, placeWords, viewWords } from '../src/telemetry-words.ts'
import { memberDevice, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const MIN = 60_000, HOUR = 60 * MIN
// A day in a zone five hours behind UTC, three days ago: its evening is in the next UTC day's file.
const SINCE = Math.floor(Date.now() / (24 * HOUR)) * 24 * HOUR - 72 * HOUR + 5 * HOUR, UNTIL = SINCE + 24 * HOUR
const CHAT = 'div.channel-list > div.category > div.tree > button.channel', SEND = 'div.footer > div.composer-box > div.composer > button.icon-button.send', MIC = 'div.composer > button.icon-button.mic', LIST = 'div.app > section.chat[role=main] > div.messages.chat-history'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, member: TestDevice, id: string
type E = Record<string, unknown>
const ev = (at: number, k: string, more: E = {}): E => ({ k, t: SINCE + at, m: 1, v: 'thread', ...more })
const tap = (at: number, n = SEND, x = 0.5) => ev(at, 'tap', { n, x, y: 0.5 })
function keep(device: string, received: number, events: E[], more: E = {}) {
  const dir = path.join(t.paths.root, 'telemetry', device)
  fs.mkdirSync(dir, { recursive: true })
  fs.appendFileSync(path.join(dir, `${new Date(SINCE + received).toISOString().slice(0, 10)}.jsonl`), JSON.stringify({ at: SINCE + received, sent: SINCE + received, session: 'one', size: [390, 844], app: 'app', dropped: 0, events, ...more }) + '\n')
}
const day = () => owner.json<TimelineDay>(`/client/telemetry/timeline/day?since=${SINCE}&until=${UNTIL}`)
const lines = (device: string, from: number, to: number, skip = 0) => owner.json<TimelineLines>(`/client/telemetry/timeline/lines?device=${device}&since=${SINCE + from}&until=${SINCE + to}&skip=${skip}`)
const spans = (all: Array<{ from: number; to: number }>) => all.map((s) => [s.from - SINCE, s.to - SINCE])

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub, 'phone')
  ;({ device: member } = await memberDevice(t.hub, 'sam'))
  id = (await t.hub.store.listDevices()).find((d) => d.name === 'phone')!.id
  // The evening before, in the same file: not of this day.
  keep(id, -HOUR, [tap(-HOUR), tap(-HOUR + MIN)])
  // One stretch: away for two minutes in it, then nothing for longer than five.
  keep(id, HOUR, [ev(HOUR, 'app', { s: 'front' }), tap(HOUR + MIN, CHAT), ev(HOUR + MIN + 300, 'view'), ev(HOUR + 2 * MIN, 'scroll', { n: LIST }), ev(HOUR + 3 * MIN, 'app', { s: 'back' }), ev(HOUR + 3 * MIN + 50, 'app', { s: 'hidden' })])
  keep(id, HOUR + 6 * MIN, [ev(HOUR + 5 * MIN, 'app', { s: 'front' }), tap(HOUR + 6 * MIN), ev(HOUR + 9 * MIN, 'network', { s: 'changed' })])
  fs.appendFileSync(path.join(t.paths.root, 'telemetry', id, `${new Date(SINCE + HOUR).toISOString().slice(0, 10)}.jsonl`), '{"at":1,"events":[{"k":"tap"\nnull\n[]\n')
  // Another: slow, a second press on what did not answer, offline, a mark.
  const at = 20 * HOUR
  const gesture = ev(at + 3 * MIN, 'list-scroll', { ms: 640 })
  // (The mic was pressed twice as well, and turned both times.)
  keep(id, at + 4 * MIN, [tap(at), tap(at + 900), { ...tap(at + 1000, MIC), s: 'changed' }, { ...tap(at + 1900, MIC), s: 'changed' }, ev(at + MIN, 'native-touch', { ms: 200, longestMs: 140 }), ev(at + MIN + 10, 'native-touch', { ms: 200, longestMs: 30 }), ev(at + MIN + 20, 'press-sheet', { ms: 540 }), ev(at + 2 * MIN, 'network', { s: 'offline' }), ev(at + 2 * MIN + 30_000, 'network', { s: 'online' }), gesture, ev(at + 3 * MIN + 1000, 'keys', { n: 'div.composer > textarea', c: 30 }), ev(at + 3 * MIN + 3000, 'keys', { n: 'div.composer > textarea', c: 4 })])
  keep(id, at + 3 * MIN + 5000, [gesture], { felt: 'wrong' })
  // Two that the hub knows no more.
  keep('gone-1', 2 * HOUR, [tap(2 * HOUR), tap(2 * HOUR + MIN)])
  keep('gone-2', 4 * HOUR, [tap(4 * HOUR), tap(4 * HOUR + MIN)])
}, 60_000)
afterAll(async () => { await t?.cleanup() })

test('the owner alone reads it, and is told that it is there', async () => {
  for (const at of ['', '/day', '/lines']) expect((await member.fetch(`/client/telemetry/timeline${at}?days=${SINCE},${UNTIL}&since=${SINCE}&until=${UNTIL}&device=${id}`)).status).toBe(403)
  expect((await owner.json('/client/state')).features).toContain('telemetry-timeline')
  expect((await member.json('/client/state')).features).not.toContain('telemetry-timeline')
  for (const bad of ['?days=1', '?days=5,4', '/day?since=1', `/day?since=${SINCE}&until=${UNTIL + 9 * HOUR}`, `/lines?since=${UNTIL}&until=${SINCE}`]) expect((await owner.fetch(`/client/telemetry/timeline${bad}`)).status, bad).toBe(400)
})

test('a day begins and ends where he is, and has the stretches of each device with their marks', async () => {
  const { lanes, most, again } = await day()
  expect(lanes.map((l) => [l.name, l.minutes])).toEqual([['Phone', 7], ['Removed device', 2]])
  const [phone, gone] = lanes as [TimelineDay['lanes'][0], TimelineDay['lanes'][0]], at = 20 * HOUR
  expect(spans(phone.used)).toEqual([[HOUR, HOUR + 6 * MIN], [at, at + 3 * MIN + 3000]])
  expect(spans(gone.used)).toEqual([[2 * HOUR, 2 * HOUR + MIN], [4 * HOUR, 4 * HOUR + MIN]])
  expect(spans(phone.offline)).toEqual([[at + 2 * MIN, at + 2 * MIN + 30_000]])
  expect(spans(phone.slow)).toEqual([[at + MIN, at + MIN], [at + 3 * MIN, at + 3 * MIN]])
  expect(phone.wrong).toEqual([SINCE + at + 3 * MIN + 5000])
  expect(most).toEqual([{ what: 'Send', n: 7 }, { what: 'The microphone', n: 2 }, { what: 'A chat', n: 1 }])
  expect(again).toEqual([{ what: 'Send', n: 1 }])
})

test('the strip has the minutes of each day, and a file that grew is read again', async () => {
  const days = async () => (await owner.json<TimelineDays>(`/client/telemetry/timeline?days=${SINCE - 24 * HOUR},${SINCE},${UNTIL}`)).days
  expect(await days()).toEqual([
    { since: SINCE - 24 * HOUR, devices: [{ name: 'Phone', minutes: 1 }] },
    { since: SINCE, devices: [{ name: 'Phone', minutes: 7 }, { name: 'Removed device', minutes: 2 }] },
  ])
  keep(id, 10 * HOUR, [tap(10 * HOUR), tap(10 * HOUR + 3 * MIN)])
  expect((await days())[1]!.devices[0]).toEqual({ name: 'Phone', minutes: 10 })
  expect((await day()).lanes[0]!.used).toHaveLength(3)
})

test('what happened is told in words, the same in a row as one line, sixty at a time', async () => {
  const text = async (from: number, to: number) => (await lines(id, from, to)).lines.map((l) => l.text)
  expect(await text(HOUR, HOUR + 6 * MIN)).toEqual(['Opened a thread', 'Scrolled the chat', 'Left the app', 'Came back', 'Tapped Send'])
  const at = 20 * HOUR
  expect(await text(at, at + 3 * MIN + 3000)).toEqual(['Tapped Send, 2 times', 'Tapped the microphone, 2 times', 'Slow, 140 ms', 'Went offline', 'Back online', 'Slow, 640 ms', 'Typed in the message box, 34 keys'])
  const before = await lines(id, at + 3 * MIN - 7000, at + 3 * MIN + 5000)
  expect(before.lines.at(-1)).toEqual({ at: SINCE + at + 3 * MIN + 5000, text: 'Felt wrong', tone: 'wrong' })
  keep(id, 12 * HOUR, Array.from({ length: 130 }, (_, i) => tap(12 * HOUR + i * 1000, i % 2 ? SEND : CHAT)))
  const first = await lines(id, 12 * HOUR, 12 * HOUR + 10 * MIN), last = await lines(id, 12 * HOUR, 12 * HOUR + 10 * MIN, 120)
  expect([first.lines.length, first.total, last.lines.length]).toEqual([60, 130, 10])
  expect(await lines('unknown', 0, HOUR)).toEqual({ lines: [], total: 0 })
  // Red notes are told apart by whether they came by themselves, and are no use of the app.
  keep(id, 16 * HOUR, [ev(16 * HOUR, 'notice', { s: 'self', c: 299_244 }), ev(16 * HOUR + MIN, 'notice', { s: 'self', c: 12 }), ev(16 * HOUR + 2 * MIN, 'notice', { s: 'pressed', c: 12 })])
  expect(await text(16 * HOUR, 16 * HOUR + 3 * MIN)).toEqual(['A red note by itself, 2 times', 'A red note'])
  expect(spans((await day()).lanes[0]!.used).filter(([from]) => from! >= 15 * HOUR && from! < 17 * HOUR)).toEqual([])
})

test('no path of class names is ever among the words', async () => {
  expect(JSON.stringify([await day(), await lines(id, 0, 24 * HOUR), await lines(id, 0, 24 * HOUR, 60)])).not.toMatch(/ > |\[role|div|button\.|channel-list/)
  const names = [undefined, '', 'x', 'div.never-seen > button.also-not', 'div.never-seen', 'a', 'div.sheet[role=menu] > button.new-thing[role=menuitem]', 'section.settings-group > div.odd > button.strange', 'aside.side-panel[role=dialog] > input[type=text]']
  expect(names.map((n) => controlWords(n))).toEqual(['the page', 'the page', 'the page', 'a button', 'the page', 'a link', 'a menu item', 'a button in Settings', 'a field in a panel'])
  expect([placeWords('div.odd'), layerWords('div.odd'), layerWords('div.modal[role=dialog] div.sheet[role=menu]'), viewWords('page:usage'), viewWords('page:harbour:boats'), viewWords('page:other'), viewWords('thread:board'), viewWords()]).toEqual(['the page', 'a window', 'a menu', 'the Usage page', 'the Boats page', 'a page', 'the Board of a chat', 'a page'])
})

test('the speed: the middle and the slowest tenth of what is a wait, against the week before, and nothing of what only looks like one', async () => {
  const now = Date.now() - SINCE, week = now - 8 * 24 * HOUR
  await pairedDevice(t.hub, 'quick tablet')
  await pairedDevice(t.hub, 'iPad in the kitchen')
  keep((await t.hub.store.listDevices()).find((d) => d.name === 'iPad in the kitchen')!.id, now, [ev(now, 'drawer-open', { ms: 60 })])
  const tablet = (await t.hub.store.listDevices()).find((d) => d.name === 'quick tablet')!.id
  const strokes = (at: number, n: number, wait: number) => Array.from({ length: n }, (_, i) => ev(at - i * 1000, 'touch-stroke', { wait: wait + i }))
  keep(tablet, week, strokes(week, 40, 101))
  // Slow until it was cured four days ago: it is said as it is since then.
  const cured = now - 4 * 24 * HOUR
  keep(tablet, cured, Array.from({ length: 170 }, (_, i) => ev(cured + i, 'mic-live', { ms: i < 60 ? 2000 : 90 })))
  keep(tablet, now, [
    ...strokes(now, 40, 21), ...Array.from({ length: 50 }, (_, i) => ev(now - i, 'touch-stroke', {})), ...Array.from({ length: 29 }, () => ev(now, 'drawer-open', { ms: 60 })),
    // Thirty by a press, and one that a long press opened.
    ...Array.from({ length: 30 }, (_, i) => ev(now, 'sheet-open', { ms: 50, m: 100 + i })), ev(now, 'press-sheet', { ms: 540, m: 900 }), ev(now, 'sheet-open', { ms: 990, m: 900 }),
    ev(now, 'run-line', { s: 'back', ms: 9000 }), ev(now, 'history-landing', { ms: 9000 }), ev(now, 'history-wait', { ms: 400, s: 'top' }), ev(now, 'chat-open', { s: 'left', ms: 9000 }), ev(now, 'chat-open', { s: 'hub', ms: 640 }),
  ])
  keep(tablet, now, strokes(now, 40, 5000), { felt: 'wrong' })
  expect((await member.fetch('/client/telemetry/timeline/speed')).status).toBe(403)
  const { days, devices } = await owner.json<SpeedReply>('/client/telemetry/timeline/speed')
  expect(days).toBe(7)
  expect(devices.map((d) => d.name)).not.toContain('Removed device')
  // A name of its own spelling is left as it is.
  expect(devices.map((d) => d.name)).toContain('iPad in the kitchen')
  expect(devices.find((d) => d.name === 'Quick tablet')).toEqual({
    name: 'Quick tablet', wrong: 1, counts: { older: 1, left: 1 },
    rows: [{ id: 'open-hub', n: 1 }, { id: 'list', n: 40, mid: 40, tenth: 56, was: 120 }, { id: 'sheet', n: 30, mid: 50, tenth: 50 }, { id: 'drawer', n: 29 }, { id: 'mic', n: 100, mid: 90, tenth: 90, was: 2000 }],
  })
})
