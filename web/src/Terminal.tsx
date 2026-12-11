// A shell on one of the owner's machines, on the Dashboard (docs/terminal.md). Two switches (the
// hub's, per machine, and the machine's own `kimaki terminal on`), a confirm for each session, a
// red bar while it is live, and the record of what ran. The hub passes the bytes through and keeps
// none; the screen (terminal-widget.ts) loads only when a session opens.

import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, call } from './api.ts'
import { Icon } from './icons.tsx'
import { hubSocket } from './native.ts'
import { canConfirm, confirmed } from './step-up.ts'
import { store, useMachineName } from './store.ts'
import { Switch } from './Switch.tsx'
import type { Screen } from './terminal-widget.ts'

type Status = { hub_on: boolean; machine_on: boolean; online: boolean; level_ok: boolean; session: { opened_at: number; device: string } | null }
type Entry = { session: string; kind: 'open' | 'command' | 'close'; text: string | null; device: string; at: number }

const base = (machine: string) => `/client/machines/${encodeURIComponent(machine)}/terminal`

// The hub's refusal codes, in his words.
const REASON: Record<string, string> = {
  hub_off: 'The terminal is off for this machine on the hub.',
  machine_off: 'The terminal is off on the machine itself.',
  offline: 'The machine is offline.',
  level: 'The hub must be at security level 3 or higher (every browser pairs).',
  not_private: 'Open the app over your private network to use the terminal.',
}
const said = (e: unknown) => (e instanceof ApiError && e.reason && REASON[e.reason]) || (e instanceof Error ? e.message : String(e))
const clock = (ms: number) => new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })

export function TerminalPanel({ machine, onClose }: { machine: string; onClose: () => void }) {
  const name = useMachineName()(machine)
  const [status, setStatus] = useState<Status | null>(null)
  const [history, setHistory] = useState<Entry[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [live, setLive] = useState<{ session: string; token: string } | null>(null)
  const read = useCallback(() => {
    call<Status>(base(machine)).then(setStatus, (e) => setProblem(said(e)))
    call<{ entries: Entry[] }>(`${base(machine)}/history`).then((r) => setHistory(r.entries), () => {})
  }, [machine])
  useEffect(() => {
    read()
    const off = store.onEvent((type, data) => {
      if (type === 'TERMINAL_UPDATE' && data?.machine === machine) read()
    })
    return () => void off()
  }, [read, machine])

  const act = async (run: () => Promise<void>) => {
    setBusy(true)
    setProblem(null)
    try {
      await run()
    } catch (e) {
      setProblem(said(e))
    } finally {
      setBusy(false)
      read()
    }
  }
  const setHub = (on: boolean) =>
    act(async () => {
      if (on) await confirmed(`${base(machine)}/confirm`, { action: 'switch' }, { route: base(machine), method: 'PUT', body: { on } })
      else await call(base(machine), { method: 'PUT', json: { on } })
    })
  const open = () =>
    act(async () => setLive(await confirmed<{ session: string; token: string }>(`${base(machine)}/confirm`, { action: 'open' }, { route: `${base(machine)}/open`, method: 'POST', body: { cols: 100, rows: 30 } })))
  const end = () => act(async () => void (await call(`${base(machine)}/close`, { method: 'POST', json: {} }), setLive(null)))

  const ready = status && status.hub_on && status.machine_on && status.online && status.level_ok
  return (
    <section className="tm" aria-label={`Terminal on ${name}`}>
      <header className="tm-head">
        <h3 className="db-h">
          <Icon name="code" size={16} />
          Terminal on {name}
        </h3>
        <button className="icon-button" onClick={onClose} aria-label="Close terminal" title="Close">
          <Icon name="close" size={18} />
        </button>
      </header>
      {live ? (
        <Live machine={name} live={live} onEnd={() => void end()} onGone={() => (setLive(null), read())} />
      ) : (
        <div className="tm-gate">
          <div className="tm-switch">
            <span>
              <b>On the hub</b>
              <span className="db-quiet">Turning it on asks for your passkey.</span>
            </span>
            <Switch label={`Terminal on ${name}, on the hub`} checked={status?.hub_on === true} disabled={!status || busy} onChange={(on) => void setHub(on)} />
          </div>
          <div className="tm-switch">
            <span>
              <b>On the machine</b>
              <span className="db-quiet">{status?.machine_on ? 'On.' : <>Off. On {name}, run <code>kimaki terminal on</code>.</>}</span>
            </span>
          </div>
          {status && !status.level_ok && <p className="tm-problem">{REASON['level']}</p>}
          {status && !status.online && <p className="tm-problem">{REASON['offline']}</p>}
          {status?.session && <p className="db-quiet">A session is open from {status.session.device} since {clock(status.session.opened_at)}. Opening here ends it.</p>}
          <button className="button success" disabled={!ready || busy || !canConfirm()} onClick={() => void open()}>
            Open terminal
          </button>
          {!canConfirm() && <p className="db-quiet">Update the app to use the terminal here, or open it from a browser.</p>}
        </div>
      )}
      {problem && <p className="tm-problem">{problem}</p>}
      {history.length > 0 && (
        <details className="tm-history">
          <summary>What ran on {name}</summary>
          <ol>
            {history.map((h, i) => (
              <li key={i} className={h.kind}>
                <span className="num">{clock(h.at)}</span>
                <span>{h.kind === 'command' ? <code>{h.text}</code> : h.kind === 'open' ? `Opened from ${h.device}` : `Ended${h.text ? `: ${h.text}` : ''}`}</span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  )
}

function Live({ machine, live, onEnd, onGone }: { machine: string; live: { session: string; token: string }; onEnd: () => void; onGone: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const [ended, setEnded] = useState<string | null>(null)
  useEffect(() => {
    let screen: Screen | null = null
    let stop = false
    // Bytes that arrive before the screen has loaded (the shell's first prompt) wait for it.
    const early: Uint8Array[] = []
    const ws = hubSocket('/client/terminal', `session=${encodeURIComponent(live.session)}&token=${encodeURIComponent(live.token)}`)
    if (!ws) return setEnded('update the app to use the terminal here')
    ws.binaryType = 'arraybuffer'
    const out = new TextEncoder()
    void import('./terminal-widget.ts').then(({ mount }) => {
      if (stop || !host.current) return
      screen = mount(host.current, {
        onInput: (data) => ws.readyState === 1 && ws.send(out.encode(data)),
        onResize: (cols, rows) => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'resize', cols, rows })),
      })
      for (const chunk of early.splice(0)) screen.write(chunk)
      screen.focus()
    })
    ws.onopen = () => {
      const size = screen?.size()
      if (size) ws.send(JSON.stringify({ t: 'resize', ...size }))
    }
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') {
        const frame = JSON.parse(e.data) as { t?: string; reason?: string }
        if (frame.t === 'end') setEnded(frame.reason ?? 'ended')
        return
      }
      const bytes = new Uint8Array(e.data as ArrayBuffer)
      if (screen) screen.write(bytes)
      else early.push(bytes)
    }
    ws.onclose = () => setEnded((was) => was ?? 'closed')
    return () => {
      stop = true
      ws.close()
      screen?.dispose()
    }
  }, [live.session, live.token])
  return (
    <div className="tm-live">
      <div className={`tm-bar${ended ? ' ended' : ''}`} role="status">
        <Icon name={ended ? 'stop' : 'bolt'} size={16} />
        <span>{ended ? `Session ended (${ended})` : `Live shell on ${machine}`}</span>
        {ended ? (
          <button className="button" onClick={onGone}>
            Close
          </button>
        ) : (
          <button className="button danger" onClick={onEnd}>
            End
          </button>
        )}
      </div>
      <div className="tm-screen" ref={host} />
    </div>
  )
}
