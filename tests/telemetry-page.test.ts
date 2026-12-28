// Interaction telemetry, the page's side (web/src/telemetry.ts): a control is named by what the
// source calls it, a view by its kind, and raw touches sort into taps, holds and swipes. What the
// hub keeps of it: tests/telemetry.test.ts.
import { expect, test, vi } from 'vitest'
import { cleanEvent, cleanName, FILM_PLACES as HUB_PLACES, FILM_STEPS as HUB_STEPS, GESTURES, LANDING as HUB_LANDING, LANDING_STATES, LOST_STEPS, NATIVE, NATIVE_STATES, OPEN_STATES as HUB_OPEN, RELEASE, READ_STATES, RELEASE_STATES, START_STATES as HUB_START } from '../src/telemetry.ts'
import { OPEN_STATES, START_STATES } from '../web/src/chat-open.ts'
import { FILM_PLACES, FILM_STEPS } from '../web/src/film-watch.ts'
import { GAP_STEPS } from '../web/src/load-record.ts'
import { join, leave, sinceCall } from '../web/src/voice.ts'
import { HELD_AT, MOVED_BY } from '../web/src/read-moved.ts'
import { noteNumber, onRedNote, redNote } from '../web/src/red-notes.ts'
import { GESTURE_KINDS, HELD, landed, LANDING, LANDING_OUTCOMES, NATIVE_KINDS, onFeel, perfLog, RELEASE_KINDS, RELEASE_OUTCOMES, released, type FeltRecord } from '../web/src/perf.ts'
import { faultOf, faultText, Gestures, nameOf, viewOf, type Named } from '../web/src/telemetry.ts'

const el = (tagName: string, attrs: Record<string, string> = {}, parentElement: Named | null = null): Named => ({ tagName, className: attrs['class'] ?? '', getAttribute: (name) => attrs[name] ?? null, parentElement })

test('a control is named by what the source calls it, never by its words or ids', () => {
  const footer = el('FOOTER', { class: 'footer' }, el('DIV', { id: 'root' }, el('BODY')))
  const composer = el('DIV', { class: 'composer busy' }, footer)
  const mic = el('BUTTON', { class: 'icon-button mic', 'aria-label': 'Record a voice message', title: 'Voice message' }, composer)
  // A tap on the icon inside the button names the button.
  expect(nameOf(el('svg', {}, mic))).toBe('footer.footer > div.composer > button.icon-button.mic')
  // A row that carries a person's or a thread's name and number in its attributes and classes.
  const row = el('A', { class: 'thread-row thread-1400000000000000123', 'aria-label': 'Speed up cold start', href: '#/c/1400000000000000123', id: 'thread-1400000000000000123', role: 'treeitem', 'data-id': '1400000000000000123' }, el('NAV', { class: 'sidebar', 'aria-label': "Sam's hub" }))
  const name = nameOf(el('SPAN', { class: 'name' }, row))!
  expect(name).toBe('nav.sidebar > a.thread-row[role=treeitem]')
  expect(name).not.toMatch(/\d{5}|cold start|Sam/)
  // What the page makes is of the shape the hub keeps.
  expect(cleanName(name, new Set(['sidebar', 'thread-row']))).toBe(name)
  expect(nameOf(el('INPUT', { type: 'search', value: 'secret words', placeholder: 'Search Sam' }, el('DIV', { class: 'search' })))).toBe('div.search > input[type=search]')
  expect(nameOf(null)).toBeUndefined()
})

test('a view is a kind of place, never which one', () => {
  const kinds: Record<string, string> = { '1400000000000000123': 'thread' }
  expect(viewOf('#/c/1400000000000000123', (id) => kinds[id])).toBe('thread')
  expect(viewOf('#/c/1400000000000000456', (id) => kinds[id])).toBe('chat')
  expect(viewOf('#/c/1400000000000000123?board=1', (id) => kinds[id])).toBe('thread:board')
  expect(viewOf('#/inbox')).toBe('mentions')
  expect(viewOf('#/x/dashboard')).toBe('page:dashboard')
  // Which topic of Help he reads is not said.
  expect(viewOf('#/x/help/add-phone')).toBe('page:help')
  expect(viewOf('#pair=ABCDEFGHJK')).toBe('other')
  expect(viewOf('')).toBe('home')
})

test('raw touches sort into taps, holds and swipes', () => {
  const g = new Gestures()
  g.down(1, 100, 100, 0)
  expect(g.up(1, 102, 101, 120)).toEqual({ k: 'tap', ms: 120 })
  g.down(1, 100, 100, 0)
  expect(g.up(1, 100, 100, 700)).toEqual({ k: 'hold', ms: 700 })
  g.down(1, 300, 400, 0)
  g.move(1, 200, 405)
  expect(g.up(1, 120, 410, 180)).toEqual({ k: 'swipe', s: 'left', dx: -180, dy: 10, ms: 180 })
  g.down(1, 100, 100, 0)
  expect(g.up(1, 100, 260, 200)).toMatchObject({ k: 'swipe', s: 'down' })
  // Went away and came back: nothing.
  g.down(1, 100, 100, 0)
  g.move(1, 125, 100)
  expect(g.up(1, 101, 100, 300)).toBeNull()
  // Two fingers are told apart; a cancelled one is forgotten.
  g.down(1, 10, 10, 0)
  g.down(2, 200, 200, 5)
  g.cancel(1)
  expect(g.up(1, 10, 10, 50)).toBeNull()
  expect(g.up(2, 200, 200, 60)).toEqual({ k: 'tap', ms: 55 })
})

test("the gestures the page times are the hub's kinds, one list", () => {
  expect([...GESTURE_KINDS]).toEqual([...GESTURES])
  expect([...NATIVE_KINDS]).toEqual([...NATIVE])
  expect(new Set(HELD)).toEqual(NATIVE_STATES)
  expect([...RELEASE_KINDS]).toEqual([...RELEASE])
  expect([...RELEASE_OUTCOMES]).toEqual([...RELEASE_STATES])
  expect([...LANDING]).toEqual([...HUB_LANDING])
  expect([...OPEN_STATES]).toEqual([...HUB_OPEN])
  expect([...START_STATES]).toEqual([...HUB_START])
  expect([...FILM_PLACES]).toEqual([...HUB_PLACES])
  expect([...FILM_STEPS]).toEqual([...HUB_STEPS])
  expect([...GAP_STEPS]).toEqual([...LOST_STEPS])
  expect([...MOVED_BY, ...HELD_AT]).toEqual([...READ_STATES])
  expect([...LANDING_OUTCOMES]).toEqual([...LANDING_STATES])
})

test('where a jump to the newest message had come is told as it is read, and is an event the hub keeps whole', () => {
  const told: FeltRecord[] = []
  const off = onFeel((r) => told.push(r))
  landed(0.4, 'end')
  landed(473.6, 'moved')
  off()
  expect(told.map((r) => ({ ...r, at: 0, m: 0 }))).toEqual([
    { kind: 'jump-landing', at: 0, m: 0, left: 0, out: 'end' },
    { kind: 'jump-landing', at: 0, m: 0, left: 474, out: 'moved' },
  ])
  const last = told[1]
  if (last?.kind !== 'jump-landing') throw new Error('no record')
  const sent = { k: last.kind, t: last.at, m: last.m, v: 'thread', s: last.out, dy: last.left }
  expect(cleanEvent(sent)).toEqual(sent)
  // Its word is its own, and nothing else is kept of it.
  expect(cleanEvent({ ...sent, s: 'closed', n: 'div.messages', x: 0.5, ms: 9, sp: 1 })).toEqual({ k: last.kind, t: last.at, m: last.m, v: 'thread', dy: 474 })
})

test('a sheet let go of is kept as it was measured, rounded, told as it is done, and is an event the hub keeps whole', () => {
  const told: FeltRecord[] = []
  const off = onFeel((r) => told.push(r))
  const before = Date.now()
  released({ dy: 89.6, v: 0.31249, gap: 30.4, moves: 4, out: 'back' })
  // A number that is not one is 0, and none is below what it can be.
  released({ dy: Number.NaN, v: Infinity, gap: -5, moves: -1, out: 'cut' })
  off()
  released({ dy: 300, v: 1.1, gap: 8, moves: 12, out: 'closed' })
  const kept = perfLog().feel.filter((r) => r.kind === 'sheet-release')
  expect(kept.map(({ at, m, ...rest }) => rest)).toEqual([
    { kind: 'sheet-release', dy: 90, v: 0.312, gap: 30, moves: 4, out: 'back' },
    { kind: 'sheet-release', dy: 0, v: 0, gap: 0, moves: 0, out: 'cut' },
    { kind: 'sheet-release', dy: 300, v: 1.1, gap: 8, moves: 12, out: 'closed' },
  ])
  for (const r of kept) {
    expect(Object.keys(r).sort()).toEqual(['at', 'dy', 'gap', 'kind', 'm', 'moves', 'out', 'v'])
    expect(r.at).toBeGreaterThanOrEqual(before)
    expect(Number.isInteger(r.m) && r.m >= 0).toBe(true)
  }
  // Told to who listens (telemetry.ts sends it while the recording is on), not after it stopped listening.
  expect(told).toEqual(kept.slice(0, 2))
  // As the page sends it (telemetry.ts `felt`), the hub keeps every field of it.
  const [first] = kept
  if (!first || first.kind !== 'sheet-release') throw new Error('no record')
  const sent = { k: first.kind, t: first.at, m: first.m, v: 'thread', s: first.out, dy: first.dy, sp: first.v, gap: first.gap, moves: first.moves }
  expect(cleanEvent(sent)).toEqual(sent)
})

test('a fault is told by its name and its places in the app, and nothing of its message', () => {
  const said = 'Unexpected "https://hub/assets/our-plan.js:7:7" in the words of Sam'
  const chrome = Object.assign(new TypeError(said), { stack: `TypeError: ${said}\n    at new <anonymous> (chrome-extension://x/y.js:1:1)\n    at ut (https://hub/assets/index-ab12cd34.js:9:120)\n    at https://hub/assets/pdf-ab12cd34.js:2:40` })
  const f = faultOf('app', chrome, '\n    at Row (https://hub/assets/index-ab12cd34.js:9:5)\n    at div')
  expect(f).toEqual({ s: 'app', e: 'TypeError', at: [{ f: 'index-ab12cd34.js', l: 9, c: 120 }, { f: 'pdf-ab12cd34.js', l: 2, c: 40 }], in: [{ f: 'index-ab12cd34.js', l: 9, c: 5 }] })
  expect(faultText(f, 'thread')).toBe('TypeError\nthread\nindex-ab12cd34.js:9:120\npdf-ab12cd34.js:2:40\nindex-ab12cd34.js:9:5')
  // Safari's stack has no message in it.
  expect(faultOf('part', Object.assign(new RangeError(said), { stack: 'ut@https://hub/assets/index-ab12cd34.js:9:120\n@https://hub/assets/index-ab12cd34.js:9:300' })).at).toHaveLength(2)
  expect(faultOf('app', Object.assign(new Error('Minified React error #31; visit the page'), { stack: '' }))).toEqual({ s: 'app', e: 'Error', at: [], in: [], c: 31 })
  // Anything can be thrown.
  for (const odd of ['the words of Sam', null, undefined, { name: 'Sam' }]) expect(faultOf('app', odd)).toEqual({ s: 'app', e: 'other', at: [], in: [] })
  expect(cleanEvent({ k: 'fault', t: Date.now(), m: 1, ...f }, new Set(), new Set(), () => true)).toMatchObject(f)
})

test('a red note is a number of its first sentence, the same whatever comes after that', () => {
  // Counted the same way by who looks for the sentence in the source: these stay.
  expect(noteNumber("That share didn't arrive. Please share it again.")).toBe(299_244)
  expect(noteNumber('Can’t be sent: You can’t post here.')).toBe(155_352)
  expect(noteNumber('Not saved')).toBe(45_179)
  // A reason, or his own words.
  expect(noteNumber('Message not sent: Lunch at noon?')).toBe(noteNumber('Message not sent.'))
  expect(noteNumber(' Not saved.\nThe file is too large. ')).toBe(noteNumber('Not saved'))
  // With a name in it one end is as the source has it: its last two words, or its first three.
  const ends = (words: string) => [Math.floor(noteNumber(words) / 1000), noteNumber(words) % 1000]
  expect(ends('photo.jpg was not uploaded.')[1]).toBe(ends('A long name.pdf was not uploaded.')[1])
  expect(ends('Not received by Studio: it is off')[0]).toBe(ends('Not received by the old laptop')[0])
  for (const words of ['', ' ', '…', '?', 'Привет', '😀 was not added.', 'x'.repeat(5000)]) {
    expect(Number.isInteger(noteNumber(words)), words.slice(0, 9)).toBe(true)
    expect(noteNumber(words)).toBeGreaterThanOrEqual(0)
    expect(noteNumber(words)).toBeLessThan(1e6)
  }
  const told: string[] = [], off = onRedNote((words) => told.push(words))
  redNote('Not saved.')
  off()
  redNote('Not sent.')
  expect(told).toEqual(['Not saved.'])
})

test('a film can say how long ago a call ended: none yet, one that goes on, one that is over', () => {
  const sound = { gain: { value: 1 }, connect() {}, stream: null, state: 'running', close: async () => {}, resume: async () => {}, addEventListener() {}, removeEventListener() {}, createGain: () => sound, createMediaStreamDestination: () => sound }
  vi.stubGlobal('AudioContext', function () { return sound })
  vi.stubGlobal('Audio', function () { return { play: async () => {}, pause() {}, srcObject: null } })
  vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
  // The question for the microphone stands: the call has begun.
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => new Promise(() => {}) } })
  try {
    leave()
    expect(sinceCall()).toBeNull()
    void join('room', 'me')
    expect(sinceCall()).toBe(0)
    leave()
    expect(sinceCall()).toBeGreaterThan(0)
    expect(sinceCall()).toBeLessThan(5000)
  } finally { vi.unstubAllGlobals() }
})
