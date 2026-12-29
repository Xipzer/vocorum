// Interaction telemetry: how the hub's owner uses the app (which kinds of screens, which controls,
// taps, holds, swipes, scrolls), recorded by his own devices (web/src/telemetry.ts) and kept on this
// hub only, so the most used features, the gestures that go wrong and the gaps to Discord can be
// seen instead of guessed.
//
// On for the hub's owner until he turns it off, and only his devices may send:
// nobody else's device records, sends or is told. The hub is the gate for
// what is kept, not the page: every event is rebuilt here from a fixed list of kinds and fields, and
// every word in it must come from a fixed vocabulary. A view is one of VIEWS (or a page of this
// hub's own extensions); a state word one of STATES; a control's name is a path of at most four
// parts, each an HTML tag from TAGS (any other is kept as "x"), class names that the web app's own
// stylesheets define (read from the app this hub serves, at start), a role from ROLES and an input
// type from TYPES. A word that is not in its list is dropped; a name whose shape is not that path is
// dropped whole. What comes beside the events is rebuilt the same way: the app's label from a version,
// a build number and a platform out of a list, the session as a mark made here, never the word sent. So a
// label ("Save draft"), a typed text, a name or an id cannot be stored, whatever a page sends.
//
// An erase draws a line: what was recorded before it is gone from every device too. The hub keeps a
// generation number, tells it to the owner's pages (state, the TELEMETRY event, every answer), and
// stores a batch only when it carries the current one. Erasing and turning recording off move the
// number on, so a batch a second device still held, or one on its way when Erase was pressed, is
// dropped on arrival, and a page that hears the new number throws away what it had waiting.
//
// Kept as <root>/telemetry/<device id>/<UTC day>.jsonl, one line per batch with the time the hub
// received it (films are lined up on that clock), files and folders for the hub's user only, for
// KEEP_DAYS days and KEEP_BYTES at most. Beside each day, <UTC day>.hub.jsonl holds what the hub
// itself saw of that device while recording was on (hubLine: when its socket opened and closed, and its red number),
// kept, pruned and erased with the rest. Nothing reads it but the owner (the routes below) and
// whoever can already read the hub's data folder. It is not part of the Discord copy.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type http from 'node:http'
import { HttpError } from './auth.ts'
import { readJson } from './http.ts'
import type { Hub } from './hub.ts'
import type { Viewer } from './client-api.ts'
import { Timeline } from './telemetry-timeline.ts'

export const TELEMETRY_FEATURE = 'telemetry'
const FLAG = 'telemetry'
const GENERATION = 'telemetry_generation'
const BATCH_BYTES = 256 * 1024
const BATCH_EVENTS = 500
const FELT_SHOWN = 20
export const KEEP_DAYS = 30
export const KEEP_BYTES = 500 * 1024 * 1024

// How each of his gestures felt (web/src/perf.ts GESTURE_KINDS): from the touch to the first changed
// frame (ms) and the frames lost while it moved (c). Nothing else is kept of them.
export const GESTURES = ['mic-hold', 'mic-lock', 'mic-cancel', 'drawer-open', 'drawer-close', 'kb-dismiss-scroll', 'press-sheet', 'sheet-open', 'sheet-drag', 'list-scroll'] as const
// The iPhone and iPad app's own moves (web/src/perf.ts NATIVE_KINDS), as it timed them on its main
// thread against the screen: how long (ms), the frames it drew, those late, the longest gap and the
// screen's rate. Nothing else is kept of them.
export const NATIVE = ['native-keyboard', 'native-touch'] as const
// What iOS says holds the screen well under the rate it can do (s): Low Power Mode, the device's heat, or neither.
export const NATIVE_STATES = new Set(['saving', 'hot', 'warm', 'none'])
// A sheet let go of (web/src/perf.ts RELEASE_KINDS): what the page decided on as the touch ended.
// What the sheet did (s, one of RELEASE_STATES), how far it had come (dy), the speed of the last move
// (sp, px/ms), the time from that move to the end of the touch (gap) and the moves the page saw.
// Nothing else is kept of it.
export const RELEASE = ['sheet-release'] as const
export const RELEASE_STATES = new Set(['closed', 'back', 'half', 'full', 'cut'])
// Jump to present, a second after his press (web/src/perf.ts LANDING): the px the list still is from its
// end (dy), and whether the list is kept there or what has let go of it since (s, one of LANDING_STATES).
// Nothing else is kept of it.
export const LANDING = ['jump-landing'] as const
export const LANDING_STATES = new Set(['end', 'his', 'moved', 'rows', 'jump'])
// The line "Studio is working · 2m 14s" went or began again while its run went on (web/src/run-line.ts
// LINE_FAULTS): what it did (s), for how long or by how much (ms), and the seconds it had said (c).
export const LINE = ['run-line'] as const
export const LINE_STATES = new Set(['back', 'again', 'next'])
// A tap in his hand that the page asked the iPhone app for (web/src/haptics.ts): which (s, one of HAPTIC_STATES) and how
// long until the app had played it (ms; none: it did not say so). Nothing else is kept of it.
export const HAPTIC = ['haptic'] as const
export const HAPTIC_STATES = new Set(['selection', 'light', 'medium', 'heavy', 'soft', 'rigid', 'success', 'warning', 'error'])
// A press on the microphone, once it recorded (web/src/app-mic.ts MicLive): whether it was open still (s, one of MIC_STATES),
// how long it took (ms), and in the iPhone and iPad app how long each of MIC_STEPS took there (took; `haptics`: 1 where iOS
// plays taps while it records; what it was opened on, `playing`: 1 where another app played, `hears` and `speaks`: 1 the
// device itself, 2 wireless, 3 by a cable, 4 another, `rested`: seconds since it was last open, 999 at most). Nothing else
// is kept of it, and never a word of the note.
export const MIC = ['mic-live'] as const
export const MIC_STATES = new Set(['cold', 'warm'])
export const MIC_STEPS = ['session', 'node', 'ready', 'engine', 'file', 'first', 'haptics', 'playing', 'hears', 'speaks', 'rested'] as const
// A recording that ended by itself, or never began, in the iPhone and iPad app (web/src/app-mic.ts Ended): which way (s, one of
// MIC_ENDS: a call or an alarm, the app put away, another microphone, no answer), and how long it had recorded (ms). Nothing else
// is kept of it.
export const MIC_END = ['mic-end'] as const
export const MIC_ENDS = new Set(['call', 'background', 'route', 'none', 'denied', 'busy', 'failed', 'silent'])
// A recording that rested while a phone call, an alarm or a call here had the microphone (web/src/app-mic.ts MicRest): for how
// long (ms), and how that ended (s, one of MIC_RESTS). Nothing else is kept of it, and not what took it.
export const MIC_REST = ['mic-rest'] as const
export const MIC_RESTS = new Set(['on', 'send', 'dropped', 'lost'])
// He spoke over the voice of an agent in a talk, and it fell silent on his device (web/src/voice.ts VoiceCut): when (t),
// how much of its sound was let go there (ms), and what the device's output adds (c, ms). Nothing else is kept of it, and
// nothing that was said.
export const CUT = ['voice-cut'] as const
// A voice in a call stood still in the middle (web/src/playout.ts Gap): for how long (ms), and whether its sound came late or
// the device's output was stuck (s, one of GAP_STATES). Never whose voice, or a word of it.
export const GAP = ['voice-gap'] as const
export const GAP_STATES = new Set(['late', 'stuck'])
// A film as it ran, from Play to its end or stop, a long one in parts (web/src/film-watch.ts, which says what each number
// is): where (s, one of FILM_PLACES) and how each of FILM_STEPS came out (took). Never which film.
export const FILM = ['film'] as const
export const FILM_PLACES = new Set(['chat', 'viewer', 'panel'])
export const FILM_STEPS = ['first', 'clock', 'film', 'shown', 'dropped', 'waits', 'waited', 'others', 'talk'] as const
// What could not be drawn (web/src/telemetry.ts faultOf): the whole app or one part of it (s, one of
// FAULT_STATES), the error's name (e, one of ERRORS, else "other"), where in the app's scripts it was thrown
// (at) and what it was in (in), at most FAULT_SPOTS each, and React's number for its own errors (c). A script
// is named only if it is one this hub serves; the lines stay. Never the error's message: it can quote text.
export const FAULT = ['fault'] as const
export const FAULT_STATES = new Set(['app', 'part'])
export const ERRORS = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError', 'DOMException', 'AbortError', 'DataCloneError', 'HierarchyRequestError', 'IndexSizeError', 'InvalidCharacterError', 'InvalidStateError', 'NetworkError', 'NotAllowedError', 'NotFoundError', 'NotSupportedError', 'OperationError', 'QuotaExceededError', 'SecurityError', 'TimeoutError', 'ChunkLoadError'])
const FAULT_SPOTS = 3
// A stroke over a list, of a wheel or trackpad or of a finger (web/src/strokes.ts, which says what each number is): which
// list (n), what the hand asked for, up or down and sideways (dx), and what the list did, the speed it ended at, the px left above and below, whether the first
// pointer is a fine one, and what happened to the list on the way (by, each of WHYS once: how long before the end, how often,
// and for a write of its place where in the app's scripts). Nothing else is kept of it.
export const STROKE = ['wheel-stroke', 'touch-stroke'] as const
// What iOS did with a stroke, as the iPhone and iPad app saw it (Glides.swift says what each number is): how it ended (s),
// the hand (c, ask, ms), its speed as it left (sp), the glide (dy, tail), how often the list's
// size was changed on the way (sets) and the px left above and below.
export const GLIDE = ['native-glide'] as const
export const GLIDE_STATES = new Set(['end', 'next', 'cancel', 'gone'])
export const WHYS = ['write', 'height', 'pane', 'rows', 'under', 'around', 'refused', 'next', 'across', 'class', 'style', 'data-scrolling', 'data-wheeling', 'data-prepending', 'data-held', 'data-lit-waits', 'attribute'] as const
// Older messages as he scrolls up (web/src/history-record.ts): how long outlines or the V stood in his view, at the top or in a gap
// (s, ms), and, as messages went in, how many (c), whether the list rested or its glide was ended at its top (s) and how
// long until it moved again (ms). Never which chat.
export const HISTORY = ['history-wait', 'history-landing'] as const
export const HISTORY_STATES = new Set(['top', 'gap', 'edge', 'rest'])
// What he reads moved with no hand of his on anything (web/src/read-moved.ts): how far (dy) and what had just changed, or
// that a list kept at its end was short of it (s, one of MOVED_BY); and how many changes (c) moved nothing, further up or
// at the newest message (s, one of HELD_AT). Never which chat, or what came.
export const READ = ['read-moved', 'read-held'] as const
export const READ_STATES = new Set(['message', 'edit', 'picture', 'older', 'width', 'box', 'size', 'scroll', 'end', 'read', 'newest'])
// What did not load (web/src/load-record.ts): an error about it as it came into his view, in which place (n), and a question
// that waited for its turn on a busy line. Why (s, one of LOAD_STATES), how long (ms) and how often (c) it was asked. Never
// what was asked for.
export const LOAD = ['load-wait', 'load-error'] as const
// A time without the hub's events while the app was open (web/src/load-record.ts Gap says what each number is): how long
// (ms; up to now for one that stands: 'never'), whether he was there all the while (s) and how each of LOST_STEPS came out (took). Nothing else is kept of it.
export const LOST = ['line-gap'] as const
export const LOST_STATES = new Set(['seen', 'left', 'never'])
export const LOST_STEPS = ['answer', 'asked', 'pill', 'untrue'] as const
export const LOAD_STATES = new Set(['line', 'away', 'cut', 'hub', 'refused'])
// From his press on a chat to its messages on the screen (web/src/chat-open.ts): how long (ms), how many were drawn (c) and
// where they came from (s, one of OPEN_STATES; `left`: he went away before they stood). `chat-newest`: how long until the
// newest message was among them. Never which chat.
export const OPEN = ['chat-open', 'chat-newest'] as const
export const OPEN_STATES = new Set(['here', 'kept', 'hub', 'left'])
// Once for a page that was in view all the time, from its own beginning to the place he left on the screen: how long (ms),
// how much of that had gone as the page's own program had been read and run (c, ms), and whether the hub was waited for
// (s, one of START_STATES). Nothing else is kept of it.
export const START = ['app-start'] as const
export const START_STATES = new Set(['kept', 'hub'])
// A chat, a page, a sheet or a drawer began to move (web/src/first-picture.ts): which (n, as the code names it), how far on it was
// when its first picture was drawn (ms), and how each of MOVE_STEPS came out (took). Nothing else is kept of it.
export const MOVE = ['move-start'] as const
export const MOVE_STEPS = ['press', 'click', 'app', 'chat', 'dom', 'laid', 'wait', 'draw', 'whole'] as const
// A tap that came to nothing (web/src/dead-taps.ts): the control it fell on (n), why (s, one of DEAD_STATES), how long the
// finger was down (ms) and whether the app pressed it after all (c, 1 or 0). `beside`: the tap before it fell next to it: how
// long before (ms) and how many px off (c). Nothing else is kept of it.
export const DEAD = ['dead-tap'] as const
export const DEAD_STATES = new Set(['glide', 'lost', 'moved', 'covered', 'gone', 'anew', 'off', 'leaving', 'beside'])
// A red note as it came up (web/src/red-notes.ts): whether he had just pressed something or it came by itself (s, one of
// NOTICE_STATES), and which one, as a number made from its words (c). Never its words.
export const NOTICE = ['notice'] as const
export const NOTICE_STATES = new Set(['pressed', 'self'])
export const KINDS = ['view', 'tap', 'hold', 'swipe', 'scroll', 'focus', 'keys', 'layer', 'app', 'keyboard', 'network', 'resize', ...GESTURES, ...NATIVE, ...RELEASE, ...LANDING, ...LINE, ...HAPTIC, ...MIC, ...MIC_END, ...MIC_REST, ...CUT, ...GAP, ...HISTORY, ...READ, ...LOAD, ...LOST, ...DEAD, ...OPEN, ...START, ...MOVE, ...FILM, ...STROKE, ...GLIDE, ...FAULT, ...NOTICE] as const
export type Kind = (typeof KINDS)[number]
const GESTURE_KINDS = new Set<string>(GESTURES)
const NATIVE_KINDS = new Set<string>(NATIVE)
const RELEASE_KINDS = new Set<string>(RELEASE)
const LANDING_KINDS = new Set<string>(LANDING)
const LINE_KINDS = new Set<string>(LINE)
const HAPTIC_KINDS = new Set<string>(HAPTIC)
const MIC_KINDS = new Set<string>(MIC)
const MIC_END_KINDS = new Set<string>(MIC_END)
const MIC_REST_KINDS = new Set<string>(MIC_REST)
const CUT_KINDS = new Set<string>(CUT)
const GAP_KINDS = new Set<string>(GAP)
const HISTORY_KINDS = new Set<string>(HISTORY)
const READ_KINDS = new Set<string>(READ)
const LOAD_KINDS = new Set<string>(LOAD)
const LOST_KINDS = new Set<string>(LOST)
const DEAD_KINDS = new Set<string>(DEAD)
const OPEN_KINDS = new Set<string>(OPEN)
const START_KINDS = new Set<string>(START)
const MOVE_KINDS = new Set<string>(MOVE)
const FILM_KINDS = new Set<string>(FILM)
const STROKE_KINDS = new Set<string>(STROKE)
const GLIDE_KINDS = new Set<string>(GLIDE)
const FAULT_KINDS = new Set<string>(FAULT)
const NOTICE_KINDS = new Set<string>(NOTICE)
// What a batch may be flagged as: "wrong", the gestures of the seconds before he marked that something felt wrong.
export const FELT = new Set(['wrong'])

// One event as stored. k: kind. t: the device's clock (ms since 1970). m: ms since its page loaded
// (steady). v: the kind of view he is on. n: the control or list, as the code names it. s: a state
// word of the kind (a direction, "front", "up" ...). x, y: where, as a share of the window. dx, dy:
// how far, in px. ms: how long. c: how many. frames, late, longestMs, hz: an app's move (NATIVE).
// sp, gap, moves: a sheet let go of (RELEASE). ask, wait, tail, up, down, fine, by: a stroke (STROKE, GLIDE). e, at, in: what could not be drawn (FAULT). took: the microphone (MIC), a film (FILM), a time without the hub (LOST) and the start of a move (MOVE).
export type Spot = { f?: string; l: number; c: number }
export type Cause = { w: (typeof WHYS)[number]; a: number; c: number; at?: Spot[] }
export type TelemetryEvent = { k: Kind; t: number; m: number; v?: string; n?: string; s?: string; x?: number; y?: number; dx?: number; dy?: number; ms?: number; c?: number; frames?: number; late?: number; longestMs?: number; hz?: number; sp?: number; gap?: number; moves?: number; e?: string; at?: Spot[]; in?: Spot[]; ask?: number; wait?: number; tail?: number; up?: number; down?: number; fine?: number; sets?: number; by?: Cause[]; took?: Partial<Record<(typeof MIC_STEPS | typeof FILM_STEPS | typeof MOVE_STEPS)[number], number>> }
// ui: the commit of the screens the device ran, as its app told the hub (drawn), never as the batch says.
// felt: the batch is a "felt wrong" mark (FELT).
export type TelemetryBatch = { at: number; sent: number; session: string; size: [number, number]; app: string; ui?: string; dropped: number; felt?: 'wrong'; events: TelemetryEvent[] }

export const VIEWS = new Set(['home', 'other', 'mentions', 'chat', 'channel', 'thread', 'dm', 'voice', 'forum'])
export const STATES = new Set(['left', 'right', 'up', 'down', 'front', 'back', 'hidden', 'shown', 'resumed', 'online', 'offline', 'changed', 'wifi', 'cellular', 'open', 'none'])
const TAGS = new Set('a article aside audio blockquote body button canvas code dd details dialog div dl dt em fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr html i iframe img input label legend li main mark menu nav ol option p path picture pre progress section select small span strong summary svg table tbody td textarea tfoot th thead time tr ul video x'.split(' '))
const ROLES = new Set('alert alertdialog application article banner button cell checkbox columnheader combobox complementary contentinfo dialog document feed figure form grid gridcell group heading img link list listbox listitem log main menu menubar menuitem menuitemcheckbox menuitemradio navigation none note option presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status switch tab table tablist tabpanel textbox timer toolbar tooltip tree treegrid treeitem'.split(' '))
const TYPES = new Set(['text', 'search', 'password', 'email', 'number', 'checkbox', 'radio', 'range', 'file', 'color', 'date', 'time'])
const PART = /^([a-z][a-z0-9]{0,11})((?:\.[A-Za-z][A-Za-z0-9_-]{0,39}){0,3})(?:\[role=([a-z]{1,24})\])?(?:\[type=([a-z]{1,12})\])?$/

/** The class names the web app's own stylesheets define: the only ones a control's name may carry. */
export function classVocabulary(webDir: string): Set<string> {
  const words = new Set<string>()
  const sheets = (dir: string): string[] => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sheets(path.join(dir, e.name)) : e.name.endsWith('.css') ? [path.join(dir, e.name)] : []))
    } catch {
      return []
    }
  }
  for (const file of sheets(webDir)) for (const m of fs.readFileSync(file, 'utf8').matchAll(/\.([A-Za-z][A-Za-z0-9_-]{0,39})(?![A-Za-z0-9_-])/g)) words.add(m[1]!)
  return words
}

// One part of a path: its tag, the classes the app defines (others are left out), a role, a type.
function cleanPart(part: string, classes: Set<string>): string | undefined {
  const m = PART.exec(part)
  if (!m) return undefined
  const kept = (m[2] ? m[2].slice(1).split('.') : []).filter((c) => classes.has(c))
  // A tag that is not one of TAGS is kept as "x": some element, never the word that was sent.
  return (TAGS.has(m[1]!) ? m[1]! : 'x') + kept.map((c) => `.${c}`).join('') + (m[3] && ROLES.has(m[3]) ? `[role=${m[3]}]` : '') + (m[4] && TYPES.has(m[4]) ? `[type=${m[4]}]` : '')
}

/** A control's name as it is kept: a path of known words, or nothing. `between`: what joins its parts. */
export function cleanName(value: unknown, classes: Set<string>, between = ' > '): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 240) return undefined
  const parts = value.split(between)
  if (parts.length > (between === ' ' ? 8 : 4)) return undefined
  const kept = parts.map((part) => cleanPart(part, classes))
  return kept.every((part) => part !== undefined) ? kept.join(between) : undefined
}

/** A view as it is kept: one of VIEWS (with ":board"), or a page this hub has, with the word it has for the one of its own that is open. */
export function cleanView(value: unknown, pages: Set<string>): string | undefined {
  if (typeof value !== 'string') return undefined
  if (value.startsWith('page:')) {
    const whole = value.slice(5), id = whole.split(':')[0]!
    return pages.has(whole) ? value : pages.has(id) ? `page:${id}` : 'page:other'
  }
  const [view, board, ...rest] = value.split(':')
  return VIEWS.has(view!) && rest.length === 0 && (board === undefined || board === 'board') ? value : undefined
}
const num = (value: unknown, min: number, max: number): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? Math.round(value * 1000) / 1000 : undefined)
// The numbers an event may carry, each within its bounds, and which kinds carry which.
const FIELDS = [['x', 0, 1], ['y', 0, 1], ['dx', -1e6, 1e6], ['dy', -1e6, 1e6], ['ms', 0, 3.6e6], ['c', 0, 1e6], ['frames', 0, 1e6], ['late', 0, 1e6], ['longestMs', 0, 3.6e6], ['hz', 1, 1000], ['sp', -1000, 1000], ['gap', 0, 3.6e6], ['moves', 0, 1e6], ['ask', -1e6, 1e6], ['wait', -1e3, 3.6e6], ['tail', -3.6e6, 3.6e6], ['up', -1e6, 1e8], ['down', -1e6, 1e8], ['fine', 0, 1], ['sets', 0, 1e6]] as const
type Field = (typeof FIELDS)[number][0]
const EVENT_FIELDS = new Set<Field>(['x', 'y', 'dx', 'dy', 'ms', 'c'])
const GESTURE_FIELDS = new Set<Field>(['ms', 'c'])
const NATIVE_FIELDS = new Set<Field>(['ms', 'frames', 'late', 'longestMs', 'hz'])
const RELEASE_FIELDS = new Set<Field>(['dy', 'sp', 'gap', 'moves'])
const LANDING_FIELDS = new Set<Field>(['dy'])
const READ_FIELDS = new Set<Field>(['dy', 'c'])
const STROKE_FIELDS = new Set<Field>(['c', 'ask', 'dx', 'dy', 'wait', 'ms', 'tail', 'sp', 'moves', 'up', 'down', 'fine'])
const GLIDE_FIELDS = new Set<Field>(['c', 'ask', 'dy', 'ms', 'tail', 'sp', 'up', 'down', 'fine', 'sets'])
const FAULT_FIELDS = new Set<Field>(['c'])
const NOTICE_FIELDS = new Set<Field>(['c'])
const TIME_FIELDS = new Set<Field>(['ms'])
const FILM_FIELDS = new Set<Field>()
/** Places in the app's scripts as they are kept: numbers, and a name only when `ours` knows it. */
const cleanSpots = (value: unknown, ours: (script: string) => boolean): Spot[] =>
  (Array.isArray(value) ? value.slice(0, FAULT_SPOTS) : []).flatMap((raw) => {
    const p = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    const l = num(p['l'], 1, 1e7), c = num(p['c'], 0, 1e8), f = p['f']
    return l === undefined || c === undefined ? [] : [{ ...(typeof f === 'string' && ours(f) && { f }), l, c }]
  })
const SCRIPT = /^[\w-]{1,80}\.js$/
/** Whether a script is one the web app in `webDir` is made of. */
export const servedScript = (webDir: string) => (name: string) => SCRIPT.test(name) && fs.existsSync(path.join(webDir, 'assets', name))

export const PLATFORMS = new Set(['ios', 'macos', 'windows', 'linux', 'android'])
const BROWSERS = new Set(['Firefox', 'Edg', 'Chrome', 'Safari'])
/**
 * Which app drew a batch, as it is kept: the shell's own label rebuilt from its parts ("0.2.70; build
 * 412; ios": a version of digits, a build of digits, a platform from PLATFORMS), or the browser's family
 * from BROWSERS. Never the text that was sent: a label of free words is "app" or "browser".
 */
export function cleanApp(sent: unknown, agent: string): string {
  if (typeof sent === 'string' && sent.length <= 80) {
    const parts = sent.split(';').map((part) => part.trim())
    const version = /^\d{1,3}\.\d{1,3}\.\d{1,4}(-preview)?$/.exec(parts[0] ?? '')?.[0]
    const build = parts.map((part) => /^build (\d{1,12})$/.exec(part)?.[1]).find(Boolean)
    const platform = parts.find((part) => PLATFORMS.has(part))
    if (version) return [version, build && `build ${build}`, platform].filter(Boolean).join('; ')
    return 'app'
  }
  if (typeof sent === 'string') return 'app'
  const family = /\b(Firefox|Edg|Chrome|Safari)\b/.exec(agent)?.[1]
  return family && BROWSERS.has(family) ? family : 'browser'
}

/**
 * A page's session as it is kept: not the word the page sent (it could be any word), but a short mark
 * made from it and the device, the same for every batch of one page load, so they can be told together.
 */
export function cleanSession(sent: unknown, device: string): string {
  if (typeof sent !== 'string' || sent.length === 0 || sent.length > 64) return 'unknown'
  return crypto.createHash('sha256').update(`${device}\n${sent}`).digest('hex').slice(0, 12)
}

/** The event as it is kept: only known fields, each checked against its vocabulary; null when it is not one. */
export function cleanEvent(raw: unknown, classes: Set<string> = new Set(), pages: Set<string> = new Set(), ours: (script: string) => boolean = () => false): TelemetryEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  const k = KINDS.find((kind) => kind === e['k'])
  const t = num(e['t'], 1.6e12, 1e13), m = num(e['m'], 0, 1e11)
  if (!k || t === undefined || m === undefined) return null
  const out: TelemetryEvent = { k, t, m }
  const gesture = GESTURE_KINDS.has(k), native = NATIVE_KINDS.has(k), release = RELEASE_KINDS.has(k), landing = LANDING_KINDS.has(k), line = LINE_KINDS.has(k), tap = HAPTIC_KINDS.has(k), mic = MIC_KINDS.has(k), ended = MIC_END_KINDS.has(k), rested = MIC_REST_KINDS.has(k), cut = CUT_KINDS.has(k), gap = GAP_KINDS.has(k), history = HISTORY_KINDS.has(k), read = READ_KINDS.has(k), load = LOAD_KINDS.has(k), lost = LOST_KINDS.has(k), dead = DEAD_KINDS.has(k), open = OPEN_KINDS.has(k), start = START_KINDS.has(k), move = MOVE_KINDS.has(k), film = FILM_KINDS.has(k), stroke = STROKE_KINDS.has(k), glide = GLIDE_KINDS.has(k), fault = FAULT_KINDS.has(k), notice = NOTICE_KINDS.has(k)
  // A layer event names the layers that are open, one part each, joined by spaces. A gesture, a move, a sheet let go of, a jump's landing, the working line, a tap in his hand, a press on the microphone, a recording that ended by itself or rested, a voice cut off or standing still, what he reads moving, a chat opened, a start, a film, a time without the hub, a fault or a red note names nothing.
  const v = cleanView(e['v'], pages), n = gesture || native || release || landing || line || tap || mic || ended || rested || cut || gap || history || read || open || start || film || lost || glide || fault || notice ? undefined : cleanName(e['n'], classes, k === 'layer' ? ' ' : ' > ')
  if (v) out.v = v
  if (n) out.n = n
  // A state word of the kind's own vocabulary: what a sheet did is not a word of the other events, nor theirs of it.
  if (!gesture && !stroke && !cut && !move && typeof e['s'] === 'string' && (native ? NATIVE_STATES : release ? RELEASE_STATES : landing ? LANDING_STATES : line ? LINE_STATES : tap ? HAPTIC_STATES : mic ? MIC_STATES : ended ? MIC_ENDS : rested ? MIC_RESTS : gap ? GAP_STATES : history ? HISTORY_STATES : read ? READ_STATES : load ? LOAD_STATES : lost ? LOST_STATES : dead ? DEAD_STATES : open ? OPEN_STATES : start ? START_STATES : film ? FILM_PLACES : glide ? GLIDE_STATES : fault ? FAULT_STATES : notice ? NOTICE_STATES : STATES).has(e['s'])) out.s = e['s']
  const fields = release ? RELEASE_FIELDS : landing ? LANDING_FIELDS : read ? READ_FIELDS : fault ? FAULT_FIELDS : notice ? NOTICE_FIELDS : stroke ? STROKE_FIELDS : glide ? GLIDE_FIELDS : native ? NATIVE_FIELDS : gesture || line || tap || mic || ended || rested || cut || gap || history || load || dead || open || start ? GESTURE_FIELDS : lost || move ? TIME_FIELDS : film ? FILM_FIELDS : EVENT_FIELDS
  for (const [field, min, max] of FIELDS) {
    if (!fields.has(field)) continue
    const value = num(e[field], min, max)
    if (value !== undefined) out[field] = value
  }
  if (stroke) {
    const by = (Array.isArray(e['by']) ? e['by'] : []).flatMap((raw): Cause[] => {
      const b = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
      const w = WHYS.find((why) => why === b['w']), a = num(b['a'], -3.6e6, 3.6e6), c = num(b['c'], 0, 1e6), at = cleanSpots(b['at'], ours)
      return w && a !== undefined && c !== undefined ? [{ w, a, c, ...(at.length && { at }) }] : []
    })
    out.by = WHYS.flatMap((why) => by.find((b) => b.w === why) ?? [])
  }
  if (mic || film || lost || move) {
    const said = e['took'] && typeof e['took'] === 'object' ? (e['took'] as Record<string, unknown>) : {}
    const took = (mic ? MIC_STEPS : film ? FILM_STEPS : move ? MOVE_STEPS : LOST_STEPS).flatMap((step): Array<[string, number]> => { const ms = num(said[step], 0, 3.6e6); return ms === undefined ? [] : [[step, ms]] })
    if (took.length) out.took = Object.fromEntries(took)
  }
  if (fault) {
    out.e = typeof e['e'] === 'string' && ERRORS.has(e['e']) ? e['e'] : 'other'
    for (const side of ['at', 'in'] as const) {
      const spots = cleanSpots(e[side], ours)
      if (spots.length) out[side] = spots
    }
  }
  return out
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const DAY = /^\d{4}-\d{2}-\d{2}$/
const DEVICE = /^[\w-]{1,64}$/

export class Telemetry {
  private on = false
  private gen = 1
  private pruned = ''
  // The words a control's name may carry (classVocabulary), read with the first batch: it goes through every style sheet.
  private words: Set<string> | null = null
  get classes() {
    return (this.words ??= classVocabulary(this.hub.api.webDir))
  }
  set classes(words) {
    this.words = words
  }
  // The pages this hub has.
  private pages = new Set<string>()
  private ours: (script: string) => boolean = () => false
  // A stand-in for tests.
  now: () => number = Date.now

  /** When and how each device was used, for the Usage page. */
  private readonly timeline = new Timeline(() => this.files().filter((f) => f.of === 'batches'), () => this.deviceNames())

  constructor(private readonly hub: Hub) {}

  get dir() {
    return path.join(this.hub.options.paths.root, 'telemetry')
  }
  get enabled() {
    return this.on
  }
  /** The generation a batch must carry to be kept (see the head of this file). */
  get generation() {
    return this.gen
  }

  async start() {
    // The hub's on/off settings, one row each (link-previews.ts makes the same table).
    await this.hub.store.db.execute('CREATE TABLE IF NOT EXISTS hub_flags (name TEXT PRIMARY KEY, value INTEGER NOT NULL)')
    const [row] = (await this.hub.store.db.execute({ sql: 'SELECT value FROM hub_flags WHERE name = ?', args: [FLAG] })).rows
    // Nothing is recorded where its owner never turned it on.
    this.on = Number(row?.['value']) === 1
    const [gen] = (await this.hub.store.db.execute({ sql: 'SELECT value FROM hub_flags WHERE name = ?', args: [GENERATION] })).rows
    this.gen = gen ? Number(gen['value']) : 1
    this.readApp()
    this.pages = new Set(this.hub.extensions.flatMap((x) => [x.id, ...(x.views ?? []).map((view) => `${x.id}:${view}`)]))
    this.prune()
  }

  /** The names the app may send are those of the app this hub serves. */
  readApp() {
    this.words = null
    this.ours = servedScript(this.hub.api.webDir)
  }

  async set(on: boolean) {
    await this.hub.store.db.execute({ sql: 'INSERT INTO hub_flags (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value', args: [FLAG, on ? 1 : 0] })
    this.on = on
    // Turned off: what devices still hold from before is not taken when it is turned on again.
    if (!on) await this.rotate()
    // His open pages start or stop at once.
    this.tell()
    return { on, gen: this.gen }
  }

  private tell() {
    this.hub.events.send('TELEMETRY', { on: this.on, gen: this.gen }, { userId: this.hub.options.config.ownerUserId })
  }

  // The line an erase or a turning off draws: batches of the generation before are no longer kept.
  private async rotate() {
    const next = this.gen + 1
    // In memory first: a batch being read while this runs is checked against the new number.
    this.gen = next
    await this.hub.store.db.execute({ sql: 'INSERT INTO hub_flags (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value', args: [GENERATION, next] })
  }

  async erase() {
    await this.rotate()
    fs.rmSync(this.dir, { recursive: true, force: true })
    this.tell()
    return { erased: true, gen: this.gen }
  }

  // What the hub itself saw of one of his devices (events.ts: its socket opening and closing): kept
  // as his recording is, only while it is on and only for his own devices, with nothing in it but
  // the words the hub chose.
  hubLine(userId: string, deviceId: string, line: Record<string, string | number>) {
    if (!this.on || !this.hub.access.isHubOwner(userId) || !DEVICE.test(deviceId)) return
    const at = this.now()
    const dir = path.join(this.dir, deviceId)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.appendFileSync(path.join(dir, `${dayOf(at)}.hub.jsonl`), JSON.stringify({ at, gen: this.gen, ...line }) + '\n', { mode: 0o600 })
    if (this.pruned !== dayOf(at)) this.prune()
  }

  private async deviceNames() {
    return new Map((await this.hub.store.listDevices()).map((d) => [d.id, d.name]))
  }

  // Every kept file: a day's batches (of: 'batches'), or what the hub saw of the device ('hub').
  private files(): { device: string; day: string; file: string; bytes: number; at: number; of: 'batches' | 'hub' }[] {
    const out: ReturnType<Telemetry['files']> = []
    let devices: string[] = []
    try {
      devices = fs.readdirSync(this.dir)
    } catch {
      return out
    }
    for (const device of devices.filter((d) => DEVICE.test(d))) {
      let names: string[] = []
      try {
        names = fs.readdirSync(path.join(this.dir, device))
      } catch {}
      for (const name of names) {
        const of = name.endsWith('.hub.jsonl') ? 'hub' : 'batches'
        const day = name.replace(/(\.hub)?\.jsonl$/, '')
        if (!name.endsWith('.jsonl') || !DAY.test(day)) continue
        const file = path.join(this.dir, device, name)
        const { size: bytes, mtimeMs: at } = fs.statSync(file)
        out.push({ device, day, file, bytes, at, of })
      }
    }
    return out
  }

  // Days older than KEEP_DAYS go; then the oldest days until the whole is under KEEP_BYTES.
  prune() {
    const today = dayOf(this.now())
    this.pruned = today
    const oldest = dayOf(this.now() - KEEP_DAYS * 86_400_000)
    const kept = this.files().sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
    let total = kept.reduce((sum, f) => sum + f.bytes, 0)
    for (const f of kept) {
      if (f.day >= oldest && (total <= KEEP_BYTES || f.day === today)) continue
      fs.rmSync(f.file, { force: true })
      total -= f.bytes
    }
  }

  // The app names its screens as it connects, and each page as it has drawn: a page that moves to newer ones on a line that
  // stands is heard of by the second alone, and screens built into an app by the first alone. The later word holds.
  private async drawn(device: string): Promise<string | undefined> {
    const app = (await this.hub.store.deviceApps()).get(device), page = (await this.hub.store.deviceLoaded()).get(device)
    // As short as an app says it.
    return page?.commit && !(app?.ui && app.at > page.at) ? page.commit.slice(0, 12) : app?.ui?.commit
  }

  private add(v: Viewer, body: Record<string, unknown>, agent: string, ui: string | undefined) {
    const events = (Array.isArray(body['events']) ? body['events'].slice(0, BATCH_EVENTS) : []).map((e) => cleanEvent(e, this.classes, this.pages, this.ours)).filter((e): e is TelemetryEvent => e !== null)
    const felt = typeof body['felt'] === 'string' && FELT.has(body['felt']) ? (body['felt'] as 'wrong') : undefined
    // A mark with no gesture before it is kept too: that he felt something is the news.
    if (events.length === 0 && !felt) return
    const at = this.now()
    const size = Array.isArray(body['size']) ? body['size'] : []
    const batch: TelemetryBatch = {
      at,
      sent: num(body['sent'], 1.6e12, 1e13) ?? at,
      session: cleanSession(body['session'], v.device.id),
      size: [num(size[0], 0, 1e5) ?? 0, num(size[1], 0, 1e5) ?? 0],
      app: cleanApp(body['app'], agent),
      ...(ui && { ui }),
      dropped: num(body['dropped'], 0, 1e9) ?? 0,
      ...(felt && { felt }),
      events,
    }
    const dir = path.join(this.dir, v.device.id.replace(/[^\w-]/g, ''))
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.appendFileSync(path.join(dir, `${dayOf(at)}.jsonl`), JSON.stringify(batch) + '\n', { mode: 0o600 })
    if (this.pruned !== dayOf(at)) this.prune()
  }

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer, query: URLSearchParams): Promise<unknown | undefined> {
    if (pathname !== '/client/telemetry' && !pathname.startsWith('/client/telemetry/')) return undefined
    const method = req.method ?? 'GET'
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner records and reads how the app is used')
    if (method === 'PUT' && pathname === '/client/telemetry/setting') {
      const body = await readJson(req)
      if (typeof body['on'] !== 'boolean') throw new HttpError(400, 'on is true or false')
      return this.set(body['on'])
    }
    if (method === 'POST' && pathname === '/client/telemetry') {
      // Turned off since the page last heard: it stops on this answer.
      if (!this.on) return { on: false, gen: this.gen }
      const body = await readJson(req, BATCH_BYTES)
      const ui = await this.drawn(v.device.id)
      // Checked after the body is read, the instant before it is written: a batch from before an erase
      // (held by another device, or on its way while Erase was pressed) is dropped, and its page told.
      if (this.on && body['gen'] === this.gen) this.add(v, body, String(req.headers['user-agent'] ?? ''), ui)
      return { on: this.on, gen: this.gen }
    }
    if (method === 'GET' && pathname === '/client/telemetry/days') {
      const names = await this.deviceNames()
      // A day of one device: its batches' bytes, and those of what the hub saw of it (hub), so a day
      // with only connections kept is listed too.
      const days = new Map<string, { device: string; name: string | null; day: string; bytes: number; hub: number }>()
      for (const f of this.files()) {
        const row = days.get(`${f.device}/${f.day}`) ?? { device: f.device, name: names.get(f.device) ?? null, day: f.day, bytes: 0, hub: 0 }
        if (f.of === 'hub') row.hub += f.bytes
        else row.bytes += f.bytes
        days.set(`${f.device}/${f.day}`, row)
      }
      return { on: this.on, gen: this.gen, days: [...days.values()] }
    }
    // His "felt wrong" marks, the latest first, from every device: for the page that shows them.
    if (method === 'GET' && pathname === '/client/telemetry/felt') {
      const names = await this.deviceNames()
      const marks: Array<TelemetryBatch & { device: string; name: string | null }> = []
      for (const f of this.files().filter((f) => f.of === 'batches').sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))) {
        if (marks.length >= FELT_SHOWN) break
        for (const line of fs.readFileSync(f.file, 'utf8').split('\n')) {
          if (!line.includes('"felt":')) continue
          const batch = JSON.parse(line) as TelemetryBatch
          if (batch.felt) marks.push({ device: f.device, name: names.get(f.device) ?? null, ...batch })
        }
      }
      return { marks: marks.sort((a, b) => b.at - a.at).slice(0, FELT_SHOWN) }
    }
    if (method === 'GET' && pathname === '/client/telemetry') {
      const device = query.get('device') ?? '', day = query.get('day') ?? ''
      if (!DEVICE.test(device) || !DAY.test(day)) throw new HttpError(400, 'device and day (YYYY-MM-DD) are required')
      let text = ''
      try {
        text = fs.readFileSync(path.join(this.dir, device, `${day}.jsonl`), 'utf8')
      } catch {
        throw new HttpError(404, 'Nothing was recorded on that device that day')
      }
      return { batches: text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as TelemetryBatch) }
    }
    if (method === 'GET' && pathname.startsWith('/client/telemetry/timeline')) {
      const told = await this.timeline.handle(pathname, query)
      if (told !== undefined) return told
    }
    if (method === 'DELETE' && pathname === '/client/telemetry') {
      return this.erase()
    }
    throw new HttpError(405, 'Method not allowed')
  }
}
