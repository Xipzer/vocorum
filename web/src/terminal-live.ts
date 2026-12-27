// The shells he has open (docs/terminal.md), held by the app and not by the page that shows them: he can look at a
// thread and come back to a running shell. One for each machine, as the hub allows. A shell ends with End, by the
// hub's limits, and when another account signs in here. When the app goes (closed, reloaded, a phone put away, no
// network) the hub keeps it two minutes, and the app picks it up again by itself. While one is open the app does not
// move to a new build by itself (busy.ts).

import { useSyncExternalStore } from 'react'
import { duration } from '../../src/duration.ts'
import { typed } from '../../src/terminal-typed.ts'
import { ApiError, call } from './api.ts'
import { hold } from './busy.ts'
import { hubSocket } from './native.ts'
import { confirmed } from './step-up.ts'
import { machineName, store } from './store.ts'
import type { Screen } from './terminal-widget.ts'

export const TERMINAL_FEATURE = 'terminal'
export const TERMINAL_ROUTE = 'x:terminal'
export const terminalUrl = (machine: string) => `/client/machines/${encodeURIComponent(machine)}/terminal`

/** `ended`: why, once it has; its screen stays to be read until he closes it. `ctrl`: the next key is held with Ctrl.
 * `away`: its stream broke, and the app is on its way back to it. */
export type Shell = { machine: string; startedAt: number; ended: string | null; ctrl: boolean; away: boolean }
type Inner = { session: string; ws: WebSocket; host: HTMLDivElement; screen: Screen | null; loading: boolean; early: Uint8Array[]; typedAt: number; release: () => void
  /** It draws what the shell showed before: a program's questions in it had their answer then. `live`: all of it came. */
  again: boolean; live: boolean
  /** When it last got its shell back, for one whose stream breaks at once. */
  backAt: number }

const OPEN = 'open-shells'
let shells: readonly Shell[] = []
const inner = new Map<string, Inner>()
const listeners = new Set<() => void>()
const set = (next: readonly Shell[]) => {
  shells = next
  document.documentElement.toggleAttribute('data-shell', next.some((s) => !s.ended))
  for (const heard of listeners) heard()
}
// Which machines have one, for the app's next start: only then does it ask. Shared by all windows, so each says only
// what became of its own.
function remembered(): string[] {
  try {
    const had: unknown = JSON.parse(localStorage.getItem(OPEN) ?? '[]')
    return Array.isArray(had) ? had.filter((m): m is string => typeof m === 'string') : []
  } catch { return [] }
}
function remember(machine: string, open: boolean) {
  const next = [...remembered().filter((m) => m !== machine), ...(open ? [machine] : [])]
  try { if (next.length) localStorage.setItem(OPEN, JSON.stringify(next)); else localStorage.removeItem(OPEN) } catch { /* It is not found again after a reload. */ }
}
const change = (machine: string, to: Partial<Shell>) => set(shells.map((s) => (s.machine === machine ? { ...s, ...to } : s)))
const listen = (heard: () => void) => { listeners.add(heard); return () => void listeners.delete(heard) }
export const useShells = () => useSyncExternalStore(listen, () => shells)

// Which machine the page shows: the one whose button he pressed.
let picked: string | null = null
export const usePicked = () => useSyncExternalStore(listen, () => picked)
export function pickShell(machine: string | null) {
  picked = machine
  for (const heard of listeners) heard()
}

// The hub's limits (src/terminal.ts), for the words only: it ends the session, this says when.
const IDLE = 15 * 60_000, TOTAL = 2 * 3600_000
export function shellLeft(s: Shell): string {
  const now = performance.now(), total = TOTAL - (now - s.startedAt), idle = IDLE - (now - (inner.get(s.machine)?.typedAt ?? now))
  return idle < total && idle < 5 * 60_000 ? `ends in ${duration(idle, 'minute')} without a key` : `${duration(total, 'minute')} left`
}

function drop(machine: string) {
  const it = inner.get(machine)
  if (it && live(machine, it)) remember(machine, false)
  inner.delete(machine)
  set(shells.filter((s) => s.machine !== machine))
  if (!it) return
  it.release()
  // Said on the stream itself, before it closes: the shell is over, and not left for a while.
  if (it.ws.readyState === 1) it.ws.send(JSON.stringify({ t: 'end' }))
  it.ws.close()
  it.screen?.dispose()
  it.host.remove()
}

const out = new TextEncoder()
// A long paste goes in pieces: the hub takes no frame over 4 MB (src/terminal.ts).
const PIECE = 1024 * 1024
function input(machine: string, data: string) {
  const it = inner.get(machine), shell = shells.find((s) => s.machine === machine)
  if (!it || !shell || shell.ended || it.again) return
  let send = data
  const his = typed(data)
  if (shell.ctrl && his && (data.length === 1 || data.startsWith('\x1b[1;5'))) {
    const code = data.length === 1 ? data.toUpperCase().charCodeAt(0) : 0
    if (code === 32 || (code >= 64 && code < 96)) send = String.fromCharCode(code & 31)
    change(machine, { ctrl: false })
  }
  if (his) it.typedAt = performance.now()
  const bytes = out.encode(send)
  for (let from = 0; from < bytes.length && it.ws.readyState === 1; from += PIECE) it.ws.send(bytes.subarray(from, from + PIECE))
}

/** Asks for his passkey, then opens a shell there. */
export async function openShell(machine: string) {
  const url = terminalUrl(machine)
  const { session, token } = await confirmed<{ session: string; token: string }>(`${url}/confirm`, { action: 'open' }, { route: `${url}/open`, method: 'POST', body: { cols: 100, rows: 30 } })
  drop(machine)
  add(machine, session, token, 0)
}

type Stream = { session: string; token: string }
function connect({ session, token }: Stream) {
  const ws = hubSocket('/client/terminal', `session=${encodeURIComponent(session)}&token=${encodeURIComponent(token)}`)
  if (!ws) throw new Error('Update the app to use the terminal here.')
  ws.binaryType = 'arraybuffer'
  return ws
}

function add(machine: string, session: string, token: string, openFor: number, again = false) {
  const ws = connect({ session, token })
  const host = document.createElement('div')
  host.className = 'tm-host'
  const now = performance.now()
  // Bytes that arrive before the screen has loaded (the shell's first prompt) wait for it.
  const it: Inner = { session, ws, host, screen: null, loading: false, early: [], typedAt: now, release: hold('shell'), again, live: false, backAt: 0 }
  inner.set(machine, it)
  set([...shells.filter((s) => s.machine !== machine), { machine, startedAt: now - openFor, ended: null, ctrl: false, away: false }])
  remember(machine, true)
  follow(machine, it)
}

const live = (machine: string, it: Inner) => inner.get(machine) === it && !shells.find((s) => s.machine === machine)?.ended
function over(machine: string, it: Inner, why: string, moved = false) {
  if (!live(machine, it)) return
  if (!moved) remember(machine, false)
  it.release()
  change(machine, { ended: why, ctrl: false, away: false })
  if (location.hash !== '#/x/terminal') store.notice(`The shell on ${machineName(machine)} ended. ${why}.`)
}

function tellSize(it: Inner) {
  const size = it.screen?.size()
  if (!size || it.ws.readyState !== 1) return
  const resize = (to: { cols: number; rows: number }) => it.ws.send(JSON.stringify({ t: 'resize', ...to }))
  // Another size and its own again: a full-screen program (an editor, top) draws itself anew.
  if (it.again) resize({ ...size, rows: Math.max(2, size.rows - 1) })
  resize(size)
}

// All that was before is on the screen: from here on he, and the terminal for him, answer again.
const drawn = (it: Inner) => { if (it.again && it.live) it.screen?.write('', () => { it.again = false }) }

function follow(machine: string, it: Inner) {
  const { ws } = it
  ws.onopen = () => tellSize(it)
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') {
      const frame = JSON.parse(e.data) as { t?: string; reason?: string; moved?: boolean }
      if (frame.t === 'live') { it.live = true; drawn(it) }
      if (frame.t === 'end') over(machine, it, frame.reason ?? 'It ended', frame.moved)
      return
    }
    const bytes = new Uint8Array(e.data as ArrayBuffer)
    if (it.screen) it.screen.write(bytes)
    else it.early.push(bytes)
  }
  ws.onclose = () => { if (it.ws === ws) void comeBack(machine, it) }
}

const askBack = (machine: string) => call<Stream & { open_ms: number }>(`${terminalUrl(machine)}/back`, { method: 'POST', json: {} })
// The hub keeps it two minutes; it answers whether it still has it, so a phone that slept longer hears that at once.
const AWAY = 2 * 60_000
const LOST = 'The connection was lost'
async function comeBack(machine: string, it: Inner) {
  if (!live(machine, it)) return
  change(machine, { away: true, ctrl: false })
  const from = Date.now()
  // A stream that breaks as soon as it is there is not asked for without a pause.
  if (performance.now() - it.backAt < 5000) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    if (!live(machine, it)) return
  }
  for (let wait = 500; ; wait = Math.min(wait * 2, 5000)) {
    try {
      const stream = await askBack(machine)
      if (!live(machine, it)) return
      it.ws = connect(stream)
      ;[it.backAt, it.again, it.live] = [performance.now(), true, false]
      // The hub sends what the shell showed last: the screen is drawn from that.
      it.early = []
      it.screen?.clear()
      follow(machine, it)
      return change(machine, { away: false })
    } catch (e) {
      // An answer from the hub is final; no answer, or a hub on its way up, is not.
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) return over(machine, it, LOST)
      if (Date.now() - from > AWAY) return over(machine, it, LOST)
    }
    await new Promise((resolve) => setTimeout(resolve, wait))
    if (!live(machine, it)) return
  }
}

/** At the app's start: the shells it had, when they still wait for it. One that is open in another window stays there. */
export function findShells() {
  for (const it of endings()) void sayEnd(it)
  if (!shells.length) for (const machine of remembered()) void find(machine)
}
async function find(machine: string) {
  const from = Date.now()
  for (let wait = 500; remembered().includes(machine) && !inner.has(machine); wait = Math.min(wait * 2, 5000)) {
    try {
      const status = await call<{ session: { left?: boolean } | null }>(terminalUrl(machine))
      if (!status.session) return remember(machine, false)
      if (!status.session.left || inner.has(machine)) return
      const { session, token, open_ms } = await askBack(machine)
      if (!inner.has(machine)) add(machine, session, token, open_ms, true)
      return
    } catch (e) {
      // Over, or away for too long: nothing is said about a shell he may have left on purpose.
      if ((e instanceof ApiError && e.status >= 400 && e.status < 500) || Date.now() - from > AWAY) return
    }
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
}

// Shells he ended, until the hub has answered: a shell waits for a hub that is away, so an End that got lost would
// leave it running. Kept over a reload, each with its number, so a late one ends no other.
type Ending = { machine: string; session: string; at: number }
const ENDING = 'ending-shells'
function endings(): Ending[] {
  try {
    const had: unknown = JSON.parse(localStorage.getItem(ENDING) ?? '[]')
    return Array.isArray(had) ? had.filter((e): e is Ending => typeof e?.machine === 'string' && typeof e.session === 'string' && typeof e.at === 'number') : []
  } catch { return [] }
}
function keepEndings(next: Ending[]) {
  try { if (next.length) localStorage.setItem(ENDING, JSON.stringify(next)); else localStorage.removeItem(ENDING) } catch { /* It is said until the app closes. */ }
}
const telling = new Set<string>()
let unheard: readonly string[] = []
/** The machines with a shell he ended, of which the hub has not heard yet. */
export const useUnheard = () => useSyncExternalStore(listen, () => unheard)
const setUnheard = (next: readonly string[]) => { unheard = next; for (const heard of listeners) heard() }
async function sayEnd(it: Ending) {
  if (telling.has(it.session)) return
  telling.add(it.session)
  for (let wait = 500, told = false; Date.now() - it.at < TOTAL; wait = Math.min(wait * 2, 5000)) {
    try {
      await call(`${terminalUrl(it.machine)}/close`, { method: 'POST', json: { session: it.session } })
      break
    } catch (e) {
      // Not there, or not his to end as the one he is here now: both are an answer.
      if (e instanceof ApiError && (e.status === 404 || e.status === 403)) break
    }
    if (!told) {
      told = true
      setUnheard([...unheard, it.machine])
      if (location.hash !== '#/x/terminal') store.notice(`The shell on ${machineName(it.machine)} ends once the hub hears of it.`)
    }
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
  telling.delete(it.session)
  keepEndings(endings().filter((e) => e.session !== it.session))
  if (unheard.includes(it.machine)) setUnheard(unheard.filter((m) => m !== it.machine))
}

/** End: the shell and its screen go at once. */
export function endShell(machine: string) {
  const it = inner.get(machine)
  if (it && live(machine, it)) {
    const ending = { machine, session: it.session, at: Date.now() }
    keepEndings([...endings(), ending])
    // Also where its stream looks open: a line that broke a moment ago looks so too.
    void sayEnd(ending)
  }
  drop(machine)
}

/** Puts a shell's screen in `el` until the returned function takes it out; it goes on meanwhile. */
export function showShell(machine: string, el: HTMLElement, focus: boolean): () => void {
  const it = inner.get(machine)
  if (!it) return () => {}
  el.append(it.host)
  if (it.screen) { if (focus) it.screen.focus() }
  else if (!it.loading) {
    it.loading = true
    // Measured on the page, so it is made the first time it is shown.
    void import('./terminal-widget.ts').then(({ mount }) => {
      if (inner.get(machine) !== it) return
      it.screen = mount(it.host, {
        onInput: (data) => input(machine, data),
        onResize: (cols, rows) => { if (it.ws.readyState === 1) it.ws.send(JSON.stringify({ t: 'resize', cols, rows })) },
      })
      tellSize(it)
      for (const chunk of it.early.splice(0)) it.screen.write(chunk)
      drawn(it)
      if (focus) it.screen.focus()
    })
  }
  return () => it.host.remove()
}

export type ShellKey = 'esc' | 'tab' | 'ctrl' | '|' | '/' | '-' | 'left' | 'up' | 'down' | 'right' | 'paste'
const ARROW = { up: 'A', down: 'B', right: 'C', left: 'D' } as const
/** A key of the row above a phone's keyboard. */
export function pressKey(machine: string, key: ShellKey) {
  const it = inner.get(machine), shell = shells.find((s) => s.machine === machine)
  if (!it?.screen || !shell || shell.ended) return
  if (key === 'ctrl') return change(machine, { ctrl: !shell.ctrl })
  if (key === 'paste') return void navigator.clipboard.readText().then((text) => it.screen?.paste(text), () => store.fail('Could not paste.'))
  if (key === 'esc' || key === 'tab') return input(machine, key === 'esc' ? '\x1b' : '\t')
  if (key in ARROW) {
    const letter = ARROW[key as keyof typeof ARROW]
    // With Ctrl an arrow goes by words; a full-screen program may ask for its own form of the plain ones.
    return input(machine, shell.ctrl ? `\x1b[1;5${letter}` : `\x1b${it.screen.appCursor() ? 'O' : '['}${letter}`)
  }
  input(machine, key)
}

/** What he selected on its screen, or its last lines. */
export const shellText = (machine: string) => inner.get(machine)?.screen?.text() ?? ''

/** Whether a key pressed there is the shell's own before it is the app's. */
export const inShell = (el: EventTarget | null) => el instanceof Element && el.closest('.tm-host') !== null

store.onViewerChange(() => { for (const s of shells) drop(s.machine); picked = null })
