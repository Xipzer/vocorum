// The shells he has open (docs/terminal.md), held by the app and not by the page that shows them: he can look at a
// thread and come back to a running shell. One for each machine, as the hub allows. A shell ends with End, by the
// hub's limits, when the app closes or reloads, and when another account signs in here. While one is open the app
// does not move to a new build by itself (busy.ts).

import { useSyncExternalStore } from 'react'
import { hold } from './busy.ts'
import { hubSocket } from './native.ts'
import { confirmed } from './step-up.ts'
import { machineName, store } from './store.ts'
import type { Screen } from './terminal-widget.ts'

export const TERMINAL_FEATURE = 'terminal'
export const TERMINAL_ROUTE = 'x:terminal'
export const terminalUrl = (machine: string) => `/client/machines/${encodeURIComponent(machine)}/terminal`

/** `ended`: why, once it has; its screen stays to be read until he closes it. `ctrl`: the next key is held with Ctrl. */
export type Shell = { machine: string; startedAt: number; ended: string | null; ctrl: boolean }
type Inner = { ws: WebSocket; host: HTMLDivElement; screen: Screen | null; loading: boolean; early: Uint8Array[]; typedAt: number; release: () => void }

let shells: readonly Shell[] = []
const inner = new Map<string, Inner>()
const listeners = new Set<() => void>()
const set = (next: readonly Shell[]) => {
  shells = next
  document.documentElement.toggleAttribute('data-shell', next.some((s) => !s.ended))
  for (const heard of listeners) heard()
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
const minutes = (ms: number) => { const m = Math.max(1, Math.ceil(ms / 60_000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` }
export function shellLeft(s: Shell): string {
  const now = performance.now(), total = TOTAL - (now - s.startedAt), idle = IDLE - (now - (inner.get(s.machine)?.typedAt ?? now))
  return idle < total && idle < 5 * 60_000 ? `ends in ${minutes(idle)} without a key` : `${minutes(total)} left`
}

function drop(machine: string) {
  const it = inner.get(machine)
  inner.delete(machine)
  set(shells.filter((s) => s.machine !== machine))
  if (!it) return
  it.release()
  it.ws.close()
  it.screen?.dispose()
  it.host.remove()
}

const out = new TextEncoder()
function typed(machine: string, data: string) {
  const it = inner.get(machine), shell = shells.find((s) => s.machine === machine)
  if (!it || !shell || shell.ended) return
  let send = data
  if (shell.ctrl && (data.length === 1 || data.startsWith('\x1b[1;5'))) {
    const code = data.length === 1 ? data.toUpperCase().charCodeAt(0) : 0
    if (code === 32 || (code >= 64 && code < 96)) send = String.fromCharCode(code & 31)
    change(machine, { ctrl: false })
  }
  it.typedAt = performance.now()
  if (it.ws.readyState === 1) it.ws.send(out.encode(send))
}

/** Asks for his passkey, then opens a shell there. */
export async function openShell(machine: string) {
  const url = terminalUrl(machine)
  const { session, token } = await confirmed<{ session: string; token: string }>(`${url}/confirm`, { action: 'open' }, { route: `${url}/open`, method: 'POST', body: { cols: 100, rows: 30 } })
  drop(machine)
  const ws = hubSocket('/client/terminal', `session=${encodeURIComponent(session)}&token=${encodeURIComponent(token)}`)
  if (!ws) throw new Error('Update the app to use the terminal here.')
  ws.binaryType = 'arraybuffer'
  const host = document.createElement('div')
  host.className = 'tm-host'
  const now = performance.now()
  // Bytes that arrive before the screen has loaded (the shell's first prompt) wait for it.
  const it: Inner = { ws, host, screen: null, loading: false, early: [], typedAt: now, release: hold('shell') }
  const ended = (why: string) => {
    if (inner.get(machine) !== it || shells.find((s) => s.machine === machine)?.ended) return
    it.release()
    change(machine, { ended: why, ctrl: false })
    if (location.hash !== '#/x/terminal') store.notice(`The shell on ${machineName(machine)} ended. ${why}.`)
  }
  ws.onopen = () => { const size = it.screen?.size(); if (size) ws.send(JSON.stringify({ t: 'resize', ...size })) }
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') {
      const frame = JSON.parse(e.data) as { t?: string; reason?: string }
      if (frame.t === 'end') ended(frame.reason ?? 'It ended')
      return
    }
    const bytes = new Uint8Array(e.data as ArrayBuffer)
    if (it.screen) it.screen.write(bytes)
    else it.early.push(bytes)
  }
  ws.onclose = () => ended('The connection was lost')
  inner.set(machine, it)
  set([...shells, { machine, startedAt: now, ended: null, ctrl: false }])
}

/** End: the shell and its screen go at once. */
export function endShell(machine: string) {
  const ws = inner.get(machine)?.ws
  // Said on the stream itself, before it closes: the record then says that he ended it, not that the app went.
  if (ws?.readyState === 1) ws.send(JSON.stringify({ t: 'end' }))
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
        onInput: (data) => typed(machine, data),
        onResize: (cols, rows) => { if (it.ws.readyState === 1) it.ws.send(JSON.stringify({ t: 'resize', cols, rows })) },
      })
      const size = it.screen.size()
      if (it.ws.readyState === 1) it.ws.send(JSON.stringify({ t: 'resize', ...size }))
      for (const chunk of it.early.splice(0)) it.screen.write(chunk)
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
  if (key === 'esc' || key === 'tab') return typed(machine, key === 'esc' ? '\x1b' : '\t')
  if (key in ARROW) {
    const letter = ARROW[key as keyof typeof ARROW]
    // With Ctrl an arrow goes by words; a full-screen program may ask for its own form of the plain ones.
    return typed(machine, shell.ctrl ? `\x1b[1;5${letter}` : `\x1b${it.screen.appCursor() ? 'O' : '['}${letter}`)
  }
  typed(machine, key)
}

/** What he selected on its screen, or its last lines. */
export const shellText = (machine: string) => inner.get(machine)?.screen?.text() ?? ''

/** Whether a key pressed there is the shell's own before it is the app's. */
export const inShell = (el: EventTarget | null) => el instanceof Element && el.closest('.tm-host') !== null

store.onViewerChange(() => { for (const s of shells) drop(s.machine); picked = null })
