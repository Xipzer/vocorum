// Interaction telemetry, the hub's side (src/telemetry.ts): nothing a person wrote and nothing that
// says which channel, thread or person is kept, whatever a page sends; only the hub's owner turns
// it off or on, sends and reads; it is off until he turns it on. The page's side: tests/telemetry-page.test.ts.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { DEAD_STATES, classVocabulary, cleanApp, cleanEvent, cleanName, cleanSession, cleanView, FILM_PLACES, GESTURES, HAPTIC_STATES, KEEP_DAYS, KINDS, LINE_STATES, MIC_ENDS, MIC_RESTS, NATIVE, NATIVE_STATES, OPEN_STATES, RELEASE, RELEASE_STATES, START_STATES, STROKE, Telemetry } from '../src/telemetry.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub } from './helpers.ts'

test("a name is a path of known words: tags, the app's own class names, roles; a label or a sentence never passes", () => {
  const classes = new Set(['composer', 'icon-button', 'mic', 'sidebar', 'thread-row'])
  expect(cleanName('footer.footer > div.composer > button.icon-button.mic', classes)).toBe('footer > div.composer > button.icon-button.mic')
  expect(cleanName('nav.sidebar > a.thread-row[role=treeitem]', classes)).toBe('nav.sidebar > a.thread-row[role=treeitem]')
  expect(cleanName('div.search > input[type=search]', classes)).toBe('div > input[type=search]')
  // Words that are not the app's own are left out or become "x"; they are never kept as sent.
  expect(cleanName('a.thread-1400000000000000123.thread-row', classes)).toBe('a.thread-row')
  expect(cleanName('secret.plan > button.Password', classes)).toBe('x > button')
  expect(cleanName('button[role=sesame]', classes)).toBe('button')
  // A label, a sentence, an address, another script, too many parts: nothing is kept.
  for (const n of ['Save draft', 'he said "hi"', 'Speed up cold start', '#/c/123', 'https://example.com', 'Привет', 'Xavier', 'div > div > div > div > div', 'x'.repeat(300), '', 7, null]) expect(cleanName(n, classes), String(n)).toBeUndefined()
  // Open layers: parts joined by spaces.
  expect(cleanName('dialog.composer div[role=menu]', classes, ' ')).toBe('dialog.composer div[role=menu]')
  expect(cleanView('thread', new Set())).toBe('thread')
  expect(cleanView('thread:board', new Set())).toBe('thread:board')
  expect(cleanView('page:dashboard', new Set(['dashboard']))).toBe('page:dashboard')
  expect(cleanView('page:My secret page', new Set(['dashboard']))).toBe('page:other')
  // Which of a page's own is open, by the words its extension has for them.
  expect(['page:harbour:boats', 'page:harbour:my secret boat', 'page:harbour', 'page:quay:boats'].map((v) => cleanView(v, new Set(['harbour', 'harbour:boats'])))).toEqual(['page:harbour:boats', 'page:harbour', 'page:harbour', 'page:other'])
  for (const v of ['1400000000000000123', 'Save draft', 'thread:1400000000000000123', 'general']) expect(cleanView(v, new Set()), v).toBeUndefined()
})

test("the class vocabulary is what the app's stylesheets define", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-telemetry-'))
  fs.mkdirSync(path.join(dir, 'assets'))
  fs.writeFileSync(path.join(dir, 'assets', 'index-abc.css'), '.composer{color:red}.icon-button.mic:hover>.dot{margin:.5rem 0}@media (min-width:1.5px){.sidebar{top:0}}')
  fs.writeFileSync(path.join(dir, 'index.html'), '<p class="not-a-sheet">')
  expect([...classVocabulary(dir)].sort()).toEqual(['composer', 'dot', 'icon-button', 'mic', 'sidebar'])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('what comes beside the events is rebuilt too: the app from its parts, the session as a mark', () => {
  expect(cleanApp('0.2.70; build 2612112054; ios', '')).toBe('0.2.70; build 2612112054; ios')
  expect(cleanApp('0.2.71-preview; windows', '')).toBe('0.2.71-preview; windows')
  expect(cleanApp('0.2.70; build 12; my secret words', '')).toBe('0.2.70; build 12')
  // A label of free words is never kept as sent.
  for (const sent of ['Save draft', 'secret-plan 1', 'ios', 'x'.repeat(200)]) expect(cleanApp(sent, 'Mozilla/5.0 Chrome/140'), sent).toBe('app')
  expect(cleanApp(undefined, 'Mozilla/5.0 (Macintosh) AppleWebKit/605 Version/27 Safari/605')).toBe('Safari')
  expect(cleanApp(undefined, 'Save draft')).toBe('browser')
  // The session: the same mark for the same page on the same device, and never the word itself.
  const mark = cleanSession('savedraft1', 'device-a')
  expect(mark).toMatch(/^[0-9a-f]{12}$/)
  expect(mark).toBe(cleanSession('savedraft1', 'device-a'))
  expect(mark).not.toBe(cleanSession('savedraft1', 'device-b'))
  for (const sent of [undefined, 7, '', 'x'.repeat(65)]) expect(cleanSession(sent, 'device-a')).toBe('unknown')
})

test('the hub keeps only known kinds and fields, and only words from its vocabulary', () => {
  const t = Date.now()
  const classes = new Set(['composer', 'mic'])
  expect(cleanEvent({ k: 'tap', t, m: 1200.4, v: 'thread', n: 'div.composer > button.mic', x: 0.5, y: 0.25, ms: 90, text: 'hello', content: 'secret', label: 'Speed up cold start' }, classes)).toEqual({ k: 'tap', t, m: 1200.4, v: 'thread', n: 'div.composer > button.mic', x: 0.5, y: 0.25, ms: 90 })
  // A name that is a label or a sentence: the event stays, the name goes.
  for (const n of ['Save draft', 'Привет', 'he said "hi"', '#/c/123', 'https://example.com', 'x'.repeat(300)]) expect(cleanEvent({ k: 'tap', t, m: 1, n }, classes), n).toEqual({ k: 'tap', t, m: 1 })
  expect(cleanEvent({ k: 'view', t, m: 1, v: '1400000000000000123' })).toEqual({ k: 'view', t, m: 1 })
  expect(cleanEvent({ k: 'app', t, m: 1, s: 'front' })).toEqual({ k: 'app', t, m: 1, s: 'front' })
  expect(cleanEvent({ k: 'app', t, m: 1, s: 'password' })).toEqual({ k: 'app', t, m: 1 })
  expect(cleanEvent({ k: 'tap', t, m: 1, x: 7, y: 'left', dx: Infinity, c: -1 })).toEqual({ k: 'tap', t, m: 1 })
  for (const bad of [null, 'tap', { k: 'message', t, m: 1 }, { k: 'tap', t: 'now', m: 1 }, { k: 'tap', t: 12, m: 1 }, { k: 'tap', t }]) expect(cleanEvent(bad)).toBeNull()
})

test("a gesture's feel keeps its kind, its time to the first change and its frames lost, and nothing else", () => {
  const t = Date.now()
  const classes = new Set(['composer', 'mic'])
  for (const k of GESTURES) {
    expect(KINDS).toContain(k)
    expect(cleanEvent({ k, t, m: 5, v: 'thread', ms: 512, c: 2, n: 'div.composer > button.mic', x: 0.5, y: 0.5, dx: 4, s: 'open', text: 'hello', id: '1400000000000000123' }, classes), k).toEqual({ k, t, m: 5, v: 'thread', ms: 512, c: 2 })
  }
  expect(cleanEvent({ k: 'list-scroll', t, m: 5, c: 0 })).toEqual({ k: 'list-scroll', t, m: 5, c: 0 })
  expect(cleanEvent({ k: 'sheet-wobble', t, m: 5, ms: 3 })).toBeNull()
})

test("an app's own move keeps its kind, its numbers (ms, frames, late, longest, rate) within bounds and what holds the rate down, and nothing else", () => {
  const t = Date.now()
  const classes = new Set(['composer', 'mic'])
  expect([...NATIVE]).toEqual(['native-keyboard', 'native-touch'])
  for (const k of NATIVE) {
    expect(KINDS).toContain(k)
    expect(cleanEvent({ k, t, m: 5, v: 'thread', ms: 480, frames: 26, late: 1, longestMs: 58, hz: 60, c: 3, n: 'div.composer > button.mic', x: 0.5, dx: 4, s: 'open', text: 'hello', id: '1400000000000000123' }, classes), k).toEqual({ k, t, m: 5, v: 'thread', ms: 480, frames: 26, late: 1, longestMs: 58, hz: 60 })
  }
  // Out of bounds or not numbers: left out, one by one.
  expect(cleanEvent({ k: 'native-touch', t, m: 5, ms: -1, frames: 'many', late: Infinity, longestMs: 4e6, hz: 0 })).toEqual({ k: 'native-touch', t, m: 5 })
  // Why the screen gave fewer pictures than it can: one word of its own.
  for (const s of NATIVE_STATES) expect(cleanEvent({ k: 'native-touch', t, m: 5, ms: 90, hz: 60, s })).toEqual({ k: 'native-touch', t, m: 5, ms: 90, hz: 60, s })
  expect(cleanEvent({ k: 'tap', t, m: 5, s: 'saving' })).toEqual({ k: 'tap', t, m: 5 })
  // The app's numbers belong to its moves only.
  expect(cleanEvent({ k: 'list-scroll', t, m: 5, ms: 30, c: 0, frames: 26, hz: 60 })).toEqual({ k: 'list-scroll', t, m: 5, ms: 30, c: 0 })
  expect(cleanEvent({ k: 'tap', t, m: 5, ms: 30, late: 1, longestMs: 9 })).toEqual({ k: 'tap', t, m: 5, ms: 30 })
  expect(cleanEvent({ k: 'native-scroll', t, m: 5, ms: 3 })).toBeNull()
})

test('the line that says who works keeps what it did, for how long and what it had said, and nothing else', () => {
  const t = Date.now()
  for (const s of LINE_STATES) expect(cleanEvent({ k: 'run-line', t, m: 5, v: 'thread', s, ms: 4200, c: 134, n: 'div.footer-line', x: 0.5, dy: 3, text: 'Studio', id: '1400000000000000123' }), s).toEqual({ k: 'run-line', t, m: 5, v: 'thread', s, ms: 4200, c: 134 })
  expect(cleanEvent({ k: 'run-line', t, m: 5, s: 'Studio is working', ms: 4e6, c: -1 })).toEqual({ k: 'run-line', t, m: 5 })
  expect(cleanEvent({ k: 'tap', t, m: 5, s: 'again' })).toEqual({ k: 'tap', t, m: 5 })
})

test('a tap in his hand is kept as its kind and how long the app took, and nothing else', () => {
  const t = Date.now()
  for (const s of HAPTIC_STATES) expect(cleanEvent({ k: 'haptic', t, m: 5, v: 'thread', s, ms: 4.2, n: 'button.mic', x: 0.5, text: 'Studio' }), s).toEqual({ k: 'haptic', t, m: 5, v: 'thread', s, ms: 4.2 })
  expect(cleanEvent({ k: 'haptic', t, m: 5, s: 'a hard one' })).toEqual({ k: 'haptic', t, m: 5 })
})

test('a press on the microphone keeps how long until it recorded and the known steps of it, and nothing else', () => {
  const t = Date.now(), took = { session: 12, node: 3, ready: 1.5, engine: 160, file: 0, first: 40, haptics: 1, playing: 0, hears: 1, speaks: 2, rested: 999 }
  expect(cleanEvent({ k: 'mic-live', t, m: 5, v: 'thread', s: 'cold', ms: 331.2, took: { ...took, words: 'hello', studio: 4 }, n: 'button.mic', x: 0.5, text: 'hello' })).toEqual({ k: 'mic-live', t, m: 5, v: 'thread', s: 'cold', ms: 331.2, took })
  expect(cleanEvent({ k: 'mic-live', t, m: 5, s: 'open', ms: -1, took: { engine: 'long', first: -4 } })).toEqual({ k: 'mic-live', t, m: 5 })
  expect(cleanEvent({ k: 'tap', t, m: 5, took })).toEqual({ k: 'tap', t, m: 5 })
})

test('a recording that ended by itself keeps which way and after how long, and nothing else', () => {
  const t = Date.now()
  for (const s of MIC_ENDS) expect(cleanEvent({ k: 'mic-end', t, m: 5, v: 'thread', s, ms: 78000, words: 'hello', n: 'button.mic', x: 0.5, took: { engine: 4 } }), s).toEqual({ k: 'mic-end', t, m: 5, v: 'thread', s, ms: 78000 })
  expect(cleanEvent({ k: 'mic-end', t, m: 5, s: 'Mum called', ms: -1 })).toEqual({ k: 'mic-end', t, m: 5 })
})

test('a recording that rested keeps for how long and how that ended, and nothing else', () => {
  const t = Date.now()
  for (const s of MIC_RESTS) expect(cleanEvent({ k: 'mic-rest', t, m: 5, v: 'thread', s, ms: 78000, words: 'hello', n: 'button.mic', x: 0.5, by: 'Mum' }), s).toEqual({ k: 'mic-rest', t, m: 5, v: 'thread', s, ms: 78000 })
  expect(cleanEvent({ k: 'mic-rest', t, m: 5, s: 'Mum called', ms: -1 })).toEqual({ k: 'mic-rest', t, m: 5 })
})

test('a film keeps where it ran and the known numbers of it, and never which', () => {
  const t = Date.now(), took = { first: 420, clock: 14000, film: 5750, shown: 840, dropped: 610, waits: 3, waited: 900, others: 1, talk: 120000 }
  for (const s of FILM_PLACES) expect(cleanEvent({ k: 'film', t, m: 5, v: 'thread', s, ms: 3, took: { ...took, session: 4, name: 'a.mp4' }, n: 'div.video-attachment > video', x: 0.5, text: 'a.mp4', id: '1400000000000000123' }), s).toEqual({ k: 'film', t, m: 5, v: 'thread', s, took })
  expect(cleanEvent({ k: 'film', t, m: 5, s: 'a.mp4', took: { first: -1, shown: 'many' } })).toEqual({ k: 'film', t, m: 5 })
})

test('a tap that came to nothing keeps its control and why, and never what it was for', () => {
  const t = Date.now(), n = 'div.composer > button.send'
  for (const s of DEAD_STATES) expect(cleanEvent({ k: 'dead-tap', t, m: 5, v: 'thread', n, s, ms: 80, c: 1, x: 0.5, text: 'hello', id: '1400000000000000123' }, new Set(['composer', 'send']))).toEqual({ k: 'dead-tap', t, m: 5, v: 'thread', n, s, ms: 80, c: 1 })
  expect(cleanEvent({ k: 'dead-tap', t, m: 5, s: 'hello', ms: 80 })).toEqual({ k: 'dead-tap', t, m: 5, ms: 80 })
})

test('older messages keep how long he waited and how they went in, and never where', () => {
  const t = Date.now()
  expect(cleanEvent({ k: 'history-wait', t, m: 5, v: 'thread', s: 'top', ms: 1200, n: 'div.chat-history', x: 0.5, text: 'hello', id: '1400000000000000123' })).toEqual({ k: 'history-wait', t, m: 5, v: 'thread', s: 'top', ms: 1200 })
  expect(cleanEvent({ k: 'read-moved', t, m: 5, v: 'thread', s: 'picture', dy: -44, c: 1, n: 'div.message', x: 0.5, id: '1400000000000000123', text: 'hello' })).toEqual({ k: 'read-moved', t, m: 5, v: 'thread', s: 'picture', dy: -44, c: 1 })
  expect(cleanEvent({ k: 'read-held', t, m: 5, s: 'Orchard plan', c: 12 })).toEqual({ k: 'read-held', t, m: 5, c: 12 })
  expect(cleanEvent({ k: 'history-landing', t, m: 5, v: 'thread', s: 'edge', ms: 340, c: 100, dy: 4 })).toEqual({ k: 'history-landing', t, m: 5, v: 'thread', s: 'edge', ms: 340, c: 100 })
  expect(cleanEvent({ k: 'load-error', t, m: 5, v: 'thread', s: 'line', ms: 9000, c: 3, n: 'div.panel-pad > div.error-row', words: 'hello', url: '/attachments/1400000000000000123' }, new Set(['panel-pad', 'error-row']))).toEqual({ k: 'load-error', t, m: 5, v: 'thread', s: 'line', ms: 9000, c: 3, n: 'div.panel-pad > div.error-row' })
  expect(cleanEvent({ k: 'load-wait', t, m: 5, s: 'hello', ms: 4000, c: 2 })).toEqual({ k: 'load-wait', t, m: 5, ms: 4000, c: 2 })
  expect(cleanEvent({ k: 'line-gap', t, m: 5, v: 'thread', s: 'seen', ms: 9000, took: { answer: 400, asked: 12, pill: 6000, untrue: 300, words: 5 }, n: 'div.message', c: 3, id: '1400000000000000123' })).toEqual({ k: 'line-gap', t, m: 5, v: 'thread', s: 'seen', ms: 9000, took: { answer: 400, asked: 12, pill: 6000, untrue: 300 } })
  expect(cleanEvent({ k: 'line-gap', t, m: 5, s: 'never', ms: 15000 })).toEqual({ k: 'line-gap', t, m: 5, s: 'never', ms: 15000 })
  expect(cleanEvent({ k: 'history-landing', t, m: 5, s: 'cold', c: 50 })).toEqual({ k: 'history-landing', t, m: 5, c: 50 })
})

test('a chat opened and a start keep how long and where the messages came from, and never which chat', () => {
  const t = Date.now(), more = { n: 'button.channel', x: 0.5, dy: 4, hz: 120, text: 'hello', id: '1400000000000000123' }
  for (const s of OPEN_STATES) expect(cleanEvent({ k: 'chat-open', t, m: 5, v: 'thread', s, ms: 180, c: 42, ...more }), s).toEqual({ k: 'chat-open', t, m: 5, v: 'thread', s, ms: 180, c: 42 })
  // An empty chat counts, and one he left has no messages to count.
  expect(cleanEvent({ k: 'chat-open', t, m: 5, s: 'hub', ms: 90, c: 0 })).toEqual({ k: 'chat-open', t, m: 5, s: 'hub', ms: 90, c: 0 })
  for (const s of START_STATES) expect(cleanEvent({ k: 'app-start', t, m: 0, v: 'channel', s, ms: 900, c: 42, ...more }), s).toEqual({ k: 'app-start', t, m: 0, v: 'channel', s, ms: 900, c: 42 })
  // Each word is its kind's own, and a number out of bounds is left out.
  for (const s of ['cold', 'top', 'shown', 'Save draft', 7]) expect(cleanEvent({ k: 'chat-open', t, m: 5, s, ms: -1, c: 'many' }), String(s)).toEqual({ k: 'chat-open', t, m: 5 })
  for (const s of ['here', 'left', 'Save draft']) expect(cleanEvent({ k: 'app-start', t, m: 0, s, ms: 4e6 }), s).toEqual({ k: 'app-start', t, m: 0 })
  // The start of a move names what moves, and keeps its own steps.
  expect(cleanEvent({ k: 'move-start', t, m: 5, v: 'thread', n: 'section.chat', ms: 24, took: { press: 70, click: 6, app: 8, chat: 20, dom: 41, laid: 55, wait: 4, draw: 12, whole: 180, words: 5 }, s: 'left', c: 3, x: 0.5 }, new Set(['chat']))).toEqual({ k: 'move-start', t, m: 5, v: 'thread', n: 'section.chat', ms: 24, took: { press: 70, click: 6, app: 8, chat: 20, dom: 41, laid: 55, wait: 4, draw: 12, whole: 180 } })
  // A kind of a page newer than this hub is dropped.
  expect(cleanEvent({ k: 'chat-closed', t, m: 5, s: 'hub', ms: 90 })).toBeNull()
})

test('a voice cut off keeps when, what was let go and what the output adds, and nothing else', () => {
  const t = Date.now()
  expect(cleanEvent({ k: 'voice-gap', t, m: 5, v: 'thread', ms: 1200, s: 'late', n: 'button.mic', x: 0.5, text: 'hello', user_id: 'someone' })).toEqual({ k: 'voice-gap', t, m: 5, v: 'thread', ms: 1200, s: 'late' })
  expect(cleanEvent({ k: 'voice-gap', t, m: 5, ms: 1200, s: 'cold' })).toEqual({ k: 'voice-gap', t, m: 5, ms: 1200 })
  expect(cleanEvent({ k: 'voice-cut', t, m: 5, v: 'thread', ms: 740, c: 12, s: 'cold', n: 'button.mic', x: 0.5, text: 'hello', hz: 440 })).toEqual({ k: 'voice-cut', t, m: 5, v: 'thread', ms: 740, c: 12 })
})

test('a sheet let go of keeps what it did and what that was decided on (distance, last speed, gap, moves) within bounds, and nothing else', () => {
  const t = Date.now()
  const classes = new Set(['sheet', 'grab'])
  expect([...RELEASE]).toEqual(['sheet-release'])
  expect([...RELEASE_STATES]).toEqual(['closed', 'back', 'half', 'full', 'cut'])
  expect(KINDS).toContain('sheet-release')
  // Its word, its four numbers and the kind of view: no name of what was touched, no place, and none of the other kinds' numbers.
  expect(cleanEvent({ k: 'sheet-release', t, m: 5, v: 'thread', s: 'back', dy: 90, sp: 0.3124, gap: 30, moves: 4, n: 'div.sheet > div.grab', x: 0.5, y: 0.4, dx: 3, ms: 12, c: 2, frames: 9, hz: 120, text: 'hello', id: '1400000000000000123' }, classes))
    .toEqual({ k: 'sheet-release', t, m: 5, v: 'thread', s: 'back', dy: 90, sp: 0.312, gap: 30, moves: 4 })
  for (const s of RELEASE_STATES) expect(cleanEvent({ k: 'sheet-release', t, m: 5, s, dy: -40, sp: -1.2, gap: 0, moves: 0 }), s).toEqual({ k: 'sheet-release', t, m: 5, s, dy: -40, sp: -1.2, gap: 0, moves: 0 })
  // A word that is not one of its own is left out: another event's ("open", "up"), or anything else.
  for (const s of ['open', 'up', 'thrown', 'Line 3 of a chat']) expect(cleanEvent({ k: 'sheet-release', t, m: 5, s, dy: 90 }), s).toEqual({ k: 'sheet-release', t, m: 5, dy: 90 })
  // Out of bounds or not numbers: left out, one by one.
  expect(cleanEvent({ k: 'sheet-release', t, m: 5, s: 'closed', dy: 2e6, sp: 5000, gap: -1, moves: 'many' })).toEqual({ k: 'sheet-release', t, m: 5, s: 'closed' })
  // Its words and numbers belong to it only.
  expect(cleanEvent({ k: 'sheet-drag', t, m: 5, ms: 18, c: 3, s: 'closed', sp: 1.1, gap: 8, moves: 5, dy: 90 })).toEqual({ k: 'sheet-drag', t, m: 5, ms: 18, c: 3 })
  expect(cleanEvent({ k: 'swipe', t, m: 5, s: 'cut', dy: 90, sp: 1.1, gap: 8, moves: 5 })).toEqual({ k: 'swipe', t, m: 5, dy: 90 })
  expect(cleanEvent({ k: 'native-touch', t, m: 5, ms: 210, frames: 25, late: 0, longestMs: 9, hz: 120, sp: 1.1, gap: 8, moves: 5 })).toEqual({ k: 'native-touch', t, m: 5, ms: 210, frames: 25, late: 0, longestMs: 9, hz: 120 })
})

test('a stroke over a list keeps what the list did and what happened to it on the way, in words of its own, and nothing else', () => {
  const t = Date.now(), classes = new Set(['messages', 'chat-history'])
  expect([...STROKE]).toEqual(['wheel-stroke', 'touch-stroke'])
  const n = 'div.messages.chat-history', kept = { c: 9, ask: -84, dx: 12, dy: -6, wait: 21, ms: 52, tail: -40, sp: -0.31, moves: 3, up: 4210, down: 6, fine: 1 }
  const ours = (f: string) => f === 'index-ab12CD_4.js'
  for (const k of STROKE) {
    expect(KINDS).toContain(k)
    expect(cleanEvent({ k, t, m: 5, v: 'thread', n: `${n}.Secret`, ...kept, s: 'up', x: 0.5, frames: 9, text: 'hello', id: '1400000000000000123',
      by: [{ w: 'write', a: 12, c: 2, at: [{ f: 'index-ab12CD_4.js', l: 1, c: 2345 }, { f: 'Secret-1234abcd.js', l: 1, c: 9 }], stack: 'hello' }, { w: 'data-scrolling', a: -48, c: 1, text: 'hello' }, { w: 'Secret', a: 0, c: 1 }, { w: 'rows', a: 'now', c: 1 }, null] }, classes, new Set(), ours), k)
      .toEqual({ k, t, m: 5, v: 'thread', n, ...kept, by: [{ w: 'write', a: 12, c: 2, at: [{ f: 'index-ab12CD_4.js', l: 1, c: 2345 }, { l: 1, c: 9 }] }, { w: 'data-scrolling', a: -48, c: 1 }] })
  }
  expect(cleanEvent({ k: 'wheel-stroke', t, m: 5, fine: 2, wait: 'long', by: 'Secret' })).toEqual({ k: 'wheel-stroke', t, m: 5, by: [] })
  // Its numbers and words belong to it only.
  expect(cleanEvent({ k: 'scroll', t, m: 5, dy: 90, ask: 4, tail: 4, by: [{ w: 'write', a: 0, c: 1 }] })).toEqual({ k: 'scroll', t, m: 5, dy: 90 })
})

test('what iOS did with a stroke keeps its numbers and how it ended, and nothing else', () => {
  const t = Date.now(), kept = { c: 4, ask: 36, ms: 71, sp: 1.204, dy: 588, tail: 1430, up: 4210, down: 6, fine: 1, sets: 3 }
  for (const s of ['end', 'next', 'cancel', 'gone']) expect(cleanEvent({ k: 'native-glide', t, m: 5, v: 'thread', s, ...kept, n: 'div.messages', x: 0.5, by: [], text: 'hello' })).toEqual({ k: 'native-glide', t, m: 5, v: 'thread', s, ...kept })
  expect(cleanEvent({ k: 'native-glide', t, m: 5, s: 'hello', sp: 'fast' })).toEqual({ k: 'native-glide', t, m: 5 })
  expect(cleanEvent({ k: 'scroll', t, m: 5, dy: 90, s: 'cancel', tail: 4 })).toEqual({ k: 'scroll', t, m: 5, dy: 90 })
})

test('a fault keeps the name of its error and where in the app it was, never its message', () => {
  const t = Date.now()
  const ours = (f: string) => f === 'index-ab12CD_4.js'
  const spot = { f: 'index-ab12CD_4.js', l: 12, c: 3456 }
  expect(KINDS).toContain('fault')
  expect(cleanEvent({ k: 'fault', t, m: 5, v: 'thread', s: 'app', e: 'TypeError', c: 31, at: [spot], in: [spot, { l: 1, c: 2 }], message: "Cannot read 'our secret plan'", stack: 'x', n: 'div.composer', x: 1, ms: 3, text: 'hello' }, new Set(['composer']), new Set(), ours))
    .toEqual({ k: 'fault', t, m: 5, v: 'thread', s: 'app', e: 'TypeError', c: 31, at: [spot], in: [spot, { l: 1, c: 2 }] })
  // A name or a script that is not known is not kept, and no more than three places; what is not a place is nothing.
  expect(cleanEvent({ k: 'fault', t, m: 5, s: 'thread of Sam', e: 'Save draft', at: [{ f: 'our-secret-plan.js', l: 1, c: 2 }, 'hello', { f: 'index-ab12CD_4.js', l: 'x', c: 1 }, spot], in: 'hello' }, new Set(), new Set(), ours))
    .toEqual({ k: 'fault', t, m: 5, e: 'other', at: [{ l: 1, c: 2 }] })
  // Its fields belong to it only.
  expect(cleanEvent({ k: 'tap', t, m: 5, e: 'TypeError', at: [spot], in: [spot], s: 'app' }, new Set(), new Set(), ours)).toEqual({ k: 'tap', t, m: 5 })
})

test('a red note keeps whether he had just pressed something and the number for its words, never a word', () => {
  const t = Date.now()
  expect(KINDS).toContain('notice')
  for (const s of ['pressed', 'self']) expect(cleanEvent({ k: 'notice', t, m: 5, v: 'thread', s, c: 299_244, n: 'div.composer', x: 0.5, dy: 4, ms: 9, e: 'TypeError', text: 'Could not save the plan', id: '1400000000000000123' }, new Set(['composer'])), s).toEqual({ k: 'notice', t, m: 5, v: 'thread', s, c: 299_244 })
  // A word in the place of either is left out, and a number out of bounds.
  for (const word of ['Could not save the plan', 'app', 'left', '299244', ['self'], { self: 1 }]) expect(cleanEvent({ k: 'notice', t, m: 5, s: word, c: word }), JSON.stringify(word)).toEqual({ k: 'notice', t, m: 5 })
  for (const c of [-1, 1e6 + 1, Infinity, null]) expect(cleanEvent({ k: 'notice', t, m: 5, s: 'self', c }), String(c)).toEqual({ k: 'notice', t, m: 5, s: 'self' })
  // Its words are its own.
  expect(cleanEvent({ k: 'app', t, m: 5, s: 'self' })).toEqual({ k: 'app', t, m: 5 })
})

describe('on a hub', () => {
  let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, member: TestDevice
  const event = (extra: Record<string, unknown> = {}) => ({ k: 'tap', t: Date.now(), m: 100, v: 'thread', n: 'div.composer > button.mic', x: 0.9, y: 0.9, ms: 80, ...extra })
  const batch = (events: unknown[], gen = t.hub.telemetry.generation) => ({ gen, session: 'abcd1234', sent: Date.now(), size: [390, 844], app: '0.2.70; build 2612112054; ios', dropped: 0, events })
  const dir = () => path.join(t.paths.root, 'telemetry')

  beforeAll(async () => {
    vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
    t = await startTestHub({ extensions: [] })
    // The test hub serves a stub page with no stylesheet: the words its controls may carry are set here.
    t.hub.telemetry.classes = new Set(['composer', 'mic'])
    owner = await pairedDevice(t.hub)
    const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
    await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'reader@example.test' })
    await t.hub.reload()
    member = new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' })
    await member.pair(invite.code)
  })
  afterAll(async () => {
    try {
      if (t) await t.cleanup()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  test('it is off on a new hub, and nothing is kept while it is, also once he turns it off again', async () => {
    expect((await owner.json('/client/state')).telemetry).toBe(false)
    expect(await owner.json('/client/telemetry', { method: 'POST', json: batch([event()]) })).toMatchObject({ on: false })
    expect(await owner.json('/client/telemetry/setting', { method: 'PUT', json: { on: true } })).toMatchObject({ on: true })
    expect(await owner.json('/client/telemetry/setting', { method: 'PUT', json: { on: false } })).toMatchObject({ on: false })
    expect(await owner.json('/client/telemetry', { method: 'POST', json: batch([event()]) })).toMatchObject({ on: false })
    expect(fs.existsSync(dir())).toBe(false)
  })

  test('only the owner turns it on, sends and reads; a member is not even told', async () => {
    expect((await member.fetch('/client/telemetry/setting', { method: 'PUT', json: { on: true } })).status).toBe(403)
    expect(await owner.json('/client/telemetry/setting', { method: 'PUT', json: { on: true } })).toMatchObject({ on: true })
    expect((await owner.json('/client/state')).telemetry).toBe(true)
    expect((await owner.json('/client/state')).telemetry_gen).toBe(t.hub.telemetry.generation)
    expect('telemetry_gen' in (await member.json('/client/state'))).toBe(false)
    expect('telemetry' in (await member.json('/client/state'))).toBe(false)
    // Nor that the hub can record at all: the feature word is the owner's alone too.
    expect((await member.json('/client/state')).features).not.toContain('telemetry')
    expect((await owner.json('/client/state')).features).toContain('telemetry')
    expect((await member.fetch('/client/telemetry', { method: 'POST', json: batch([event()]) })).status).toBe(403)
    expect((await member.fetch('/client/telemetry/days')).status).toBe(403)
    expect(fs.existsSync(dir())).toBe(false)
  })

  test('a batch is kept cleaned, per device and day, for the hub\'s user only, and read back by the owner', async () => {
    const sent = batch([event(), event({ k: 'swipe', s: 'right', dx: 200, dy: 3, n: 'a.thread-1400000000000000123', text: 'typed words' }), { k: 'message', content: 'secret' }, event({ k: 'keys', c: 12, key: 'p' })])
    expect(await owner.json('/client/telemetry', { method: 'POST', json: sent })).toEqual({ on: true, gen: t.hub.telemetry.generation })
    const { days } = await owner.json('/client/telemetry/days')
    expect(days).toHaveLength(1)
    const file = path.join(dir(), days[0].device, `${days[0].day}.jsonl`)
    expect(fs.statSync(file).mode & 0o077).toBe(0)
    expect(fs.statSync(path.dirname(file)).mode & 0o077).toBe(0)
    const raw = fs.readFileSync(file, 'utf8')
    expect(raw).not.toMatch(/secret|typed words|1400000000000000123|"key"/)
    const { batches } = await owner.json(`/client/telemetry?device=${days[0].device}&day=${days[0].day}`)
    expect(batches).toHaveLength(1)
    expect(batches[0]).toMatchObject({ session: cleanSession('abcd1234', days[0].device), size: [390, 844], app: '0.2.70; build 2612112054; ios', dropped: 0 })
    expect(raw).not.toContain('abcd1234')
    expect(batches[0].at).toBeGreaterThanOrEqual(sent.sent)
    expect(batches[0].events.map((e: { k: string }) => e.k)).toEqual(['tap', 'swipe', 'keys'])
    expect(batches[0].events[0]).toMatchObject({ n: 'div.composer > button.mic' })
    expect(batches[0].events[1]).toMatchObject({ n: 'a' })
    expect(batches[0].events[2]).toMatchObject({ c: 12 })
  })

  test('a backup of the hub does not carry it', async () => {
    const { backup } = await import('../src/backup.ts')
    const to = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-telemetry-backup-'))
    await backup(t.paths, to)
    expect(fs.existsSync(path.join(to, 'telemetry'))).toBe(false)
    expect(fs.existsSync(dir())).toBe(true)
    fs.rmSync(to, { recursive: true, force: true })
  })

  test('an erase draws a line: a batch another device still held, or one on its way, is not kept after it', async () => {
    const before = t.hub.telemetry.generation
    const lines = () => (fs.existsSync(dir()) ? fs.readdirSync(dir(), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jsonl')).map((f) => fs.readFileSync(path.join(dir(), f), 'utf8')).join('').split('\n').filter(Boolean).length : 0)
    // A second device of his holds a batch from before the erase.
    const second = await pairedDevice(t.hub, 'second')
    const held = batch([event({ k: 'hold' })], before)
    // One is on its way while Erase is pressed: its body arrives after the erase is done.
    const { port } = new URL(t.hub.localUrl)
    const http = await import('node:http')
    const text = JSON.stringify(batch([event({ k: 'swipe', s: 'left' })], before))
    const slow = http.request({ host: '127.0.0.1', port, path: '/client/telemetry', method: 'POST', headers: { 'tailscale-user-login': LOGIN, origin: second.origin, cookie: second.cookie!, 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } })
    const answered = new Promise<string>((resolve, reject) => slow.on('response', (res) => { let body = ''; res.on('data', (c) => (body += c)); res.on('end', () => resolve(body)) }).on('error', reject))
    slow.write(text.slice(0, 20))
    await new Promise((r) => setTimeout(r, 200))
    const erased = await owner.json('/client/telemetry', { method: 'DELETE' })
    expect(erased).toEqual({ erased: true, gen: before + 1 })
    slow.end(text.slice(20))
    expect(JSON.parse(await answered)).toEqual({ on: true, gen: before + 1 })
    expect(await second.json('/client/telemetry', { method: 'POST', json: held })).toEqual({ on: true, gen: before + 1 })
    expect(lines()).toBe(0)
    // What is recorded after the erase, with the new number, is kept.
    expect(await second.json('/client/telemetry', { method: 'POST', json: batch([event()]) })).toEqual({ on: true, gen: before + 1 })
    expect(lines()).toBe(1)
    // Turning it off moves the number on too, and it survives a restart of the hub's module.
    expect(await owner.json('/client/telemetry/setting', { method: 'PUT', json: { on: false } })).toEqual({ on: false, gen: before + 2 })
    await t.hub.telemetry.start()
    expect(t.hub.telemetry.generation).toBe(before + 2)
    t.hub.telemetry.classes = new Set(['composer', 'mic'])
    await owner.json('/client/telemetry/setting', { method: 'PUT', json: { on: true } })
    await second.json('/client/telemetry', { method: 'POST', json: batch([event()]) })
  })

  test('a batch names the screens its page drew, also after a move that the app has not connected again since', async () => {
    const phone = await pairedDevice(t.hub, 'moved')
    const id = (await t.hub.store.listDevices()).find((d) => d.name === 'moved')!.id
    const app = (commit: string, seq: number) => t.hub.store.setDeviceApp(id, { version: '0.2.71', build: '5', platform: 'ios', ui: { commit, source: 'bundle', seq } })
    const drew = (commit: string, seq: number, ago = 0) => phone.json('/client/ui/report', { method: 'POST', json: { status: 'loaded', seq, commit, ago } })
    const said = async () => {
      await phone.json('/client/telemetry', { method: 'POST', json: batch([event()]) })
      const file = fs.readdirSync(path.join(dir(), id)).find((f) => !f.endsWith('.hub.jsonl'))!
      return JSON.parse(fs.readFileSync(path.join(dir(), id, file), 'utf8').trim().split('\n').at(-1)!).ui
    }
    const [first, second, builtIn] = ['a'.repeat(12), 'b'.repeat(12), 'c'.repeat(12)]
    await app(first, 3)
    expect(await said()).toBe(first)
    // He comes back: the app connects with the screens he left, and its page moves to the ones it had kept.
    await drew(second.padEnd(40, 'b'), 4)
    expect(await said()).toBe(second)
    // A report that waited on the device is of before that.
    await drew(first.padEnd(40, 'a'), 3, 3600)
    expect(await said()).toBe(second)
    // A new app draws its own screens, of which no page tells.
    await new Promise((r) => setTimeout(r, 5))
    await t.hub.store.setDeviceApp(id, { version: '0.2.72', build: '6', platform: 'ios', ui: { commit: builtIn, source: 'built-in', seq: 5 } })
    expect(await said()).toBe(builtIn)
    fs.rmSync(path.join(dir(), id), { recursive: true, force: true })
  })

  test('a "felt wrong" mark is kept as one flagged batch with the screens the device runs, and listed for the owner', async () => {
    const phone = await pairedDevice(t.hub, 'felt')
    const id = (await t.hub.store.listDevices()).find((d) => d.name === 'felt')!.id
    await t.hub.store.setDeviceApp(id, { version: '0.2.71', build: '5', platform: 'ios', ui: { commit: 'abcdef1234567', source: 'bundle', seq: 3 } })
    const gesture = (k: string, ms: number, c: number) => ({ k, t: Date.now(), m: 100, v: 'thread', ms, c })
    await phone.json('/client/telemetry', { method: 'POST', json: batch([gesture('press-sheet', 540, 0)]) })
    await phone.json('/client/telemetry', { method: 'POST', json: { ...batch([gesture('press-sheet', 540, 0), gesture('sheet-drag', 18, 3)]), felt: 'wrong' } })
    // A flag of any other word is not one: the batch is kept as an ordinary one.
    await phone.json('/client/telemetry', { method: 'POST', json: { ...batch([gesture('list-scroll', 30, 0)]), felt: 'Save draft' } })
    // A mark with nothing before it is still a mark.
    await phone.json('/client/telemetry', { method: 'POST', json: { ...batch([]), felt: 'wrong' } })
    expect((await member.fetch('/client/telemetry/felt')).status).toBe(403)
    const { marks } = await owner.json('/client/telemetry/felt')
    expect(marks).toHaveLength(2)
    const [empty, full] = [marks.find((m: { events: unknown[] }) => m.events.length === 0), marks.find((m: { events: unknown[] }) => m.events.length > 0)]
    expect(empty).toMatchObject({ device: id, name: 'felt', felt: 'wrong', ui: 'abcdef1234567', app: '0.2.70; build 2612112054; ios' })
    expect(full).toMatchObject({ felt: 'wrong', ui: 'abcdef1234567' })
    expect(full.events.map((e: Record<string, unknown>) => Object.keys(e).sort())).toEqual([['c', 'k', 'm', 'ms', 't', 'v'], ['c', 'k', 'm', 'ms', 't', 'v']])
    expect(full.events.map((e: { k: string; ms: number; c: number }) => [e.k, e.ms, e.c])).toEqual([['press-sheet', 540, 0], ['sheet-drag', 18, 3]])
    const raw = fs.readdirSync(path.join(dir(), id)).map((f) => fs.readFileSync(path.join(dir(), id, f), 'utf8')).join('')
    expect(raw).not.toContain('Save draft')
    fs.rmSync(path.join(dir(), id), { recursive: true, force: true })
  })

  test('a hub that says nothing of it records nothing, and what he chose wins', async () => {
    const chosen = t.hub.telemetry.enabled, says = async (value: number | null) => {
      await t.hub.store.db.execute({ sql: 'DELETE FROM hub_flags WHERE name = ?', args: ['telemetry'] })
      if (value !== null) await t.hub.store.db.execute({ sql: 'INSERT INTO hub_flags (name, value) VALUES (?, ?)', args: ['telemetry', value] })
      const fresh = new Telemetry(t.hub)
      await fresh.start()
      return fresh.enabled
    }
    expect([await says(null), await says(0), await says(1)]).toEqual([false, false, true])
    // Put back what the hub's own instance holds, for the tests after this one.
    await t.hub.telemetry.set(chosen)
  })

  test('a day with only connections kept is listed and counted, beside the batches', async () => {
    const { days: before } = await owner.json('/client/telemetry/days')
    const device = before[0].device
    const day = before[0].day
    expect(before[0]).toMatchObject({ hub: 0 })
    expect(before[0].bytes).toBeGreaterThan(0)
    t.hub.telemetry.hubLine(t.config.ownerUserId, device, { k: 'socket', phase: 'open', kind: 'web', open: 1 })
    await pairedDevice(t.hub, 'only-connected')
    const other = (await t.hub.store.listDevices()).find((d) => d.name === 'only-connected')!.id
    t.hub.telemetry.hubLine(t.config.ownerUserId, other, { k: 'socket', phase: 'open', kind: 'web', open: 2 })
    const { days } = await owner.json('/client/telemetry/days')
    const of = (id: string) => days.find((d: { device: string; day: string }) => d.device === id && d.day === day)
    expect(of(device).hub).toBeGreaterThan(0)
    expect(of(device).bytes).toBe(before[0].bytes)
    expect(of(other)).toMatchObject({ name: 'only-connected', bytes: 0 })
    expect(of(other).hub).toBeGreaterThan(0)
    // As it was, for the tests after this one.
    fs.rmSync(path.join(dir(), other), { recursive: true, force: true })
    fs.rmSync(path.join(dir(), device, `${day}.hub.jsonl`), { force: true })
  })

  test('days past the keeping time go, and the owner can erase everything', async () => {
    const { days } = await owner.json('/client/telemetry/days')
    const old = new Date(Date.now() - (KEEP_DAYS + 2) * 86_400_000).toISOString().slice(0, 10)
    fs.writeFileSync(path.join(dir(), days[0].device, `${old}.jsonl`), '{}\n')
    t.hub.telemetry.prune()
    expect((await owner.json('/client/telemetry/days')).days.map((d: { day: string }) => d.day)).toEqual([days[0].day])
    expect(await owner.json('/client/telemetry/setting', { method: 'PUT', json: { on: false } })).toMatchObject({ on: false })
    expect(await owner.json('/client/telemetry', { method: 'DELETE' })).toMatchObject({ erased: true })
    expect(fs.existsSync(dir())).toBe(false)
  })
})
