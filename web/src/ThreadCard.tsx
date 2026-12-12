// A thread row's hover card, in the tooltip's place: its whole name (wrapped, never cut), the
// role line and the name it had, what its agent is doing, and the model it runs on with its
// maker's mark and reasoning level. Quiet: the theme's popout surface, one coloured mark, no
// backdrop. Pointers only; it never takes a press (Discord's tooltip motion and delay).

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SessionSummary } from './api.ts'
import { E } from './emoji.tsx'
import { listen } from './perf.ts'
import { ProviderMark, makerName, modelName } from './providers.tsx'
import { elapsedRun } from './run-clock.ts'
import { ago } from './SettingsKit.tsx'
import { motion } from './text.ts'

// As the sidebar's tooltips: rows wait, so running the pointer down the list stays quiet, and
// moving to the next row soon after keeps the card up without waiting again.
const DELAY = 400
const AGAIN = 600
let lastHidden = 0

export function useThreadCard() {
  const [at, setAt] = useState<DOMRect | null>(null)
  const [out, setOut] = useState(false)
  const timer = useRef(0)
  const row = useRef<HTMLElement | null>(null)
  const stopWaiting = useRef<(() => void) | null>(null)
  const hide = () => {
    clearTimeout(timer.current)
    if (!row.current) return
    row.current = null
    lastHidden = Date.now()
    setOut(true)
    timer.current = window.setTimeout(() => (setAt(null), setOut(false)), motion() === 'auto' ? 0 : 50)
  }
  const open = (el: HTMLElement) => {
    row.current = el
    clearTimeout(timer.current)
    setOut(false)
    const show = () => row.current === el && el.isConnected && setAt(el.getBoundingClientRect())
    if (Date.now() - lastHidden < AGAIN) show()
    else timer.current = window.setTimeout(show, DELAY)
  }
  useEffect(() => {
    if (!at) return
    const gone = () => hide()
    const offScroll = listen(window, 'scroll', gone, true)
    window.addEventListener('pointerdown', gone, true)
    window.addEventListener('blur', gone)
    return () => {
      offScroll()
      window.removeEventListener('pointerdown', gone, true)
      window.removeEventListener('blur', gone)
    }
  }, [at])
  useEffect(() => () => {
    clearTimeout(timer.current)
    stopWaiting.current?.()
  }, [])
  return {
    at,
    out,
    hover: {
      // The browser also says the pointer entered when rows move under a still pointer (unfolding
      // "N older" slides a thread into its place), so the card waits for the pointer's own move.
      onPointerEnter: (e: React.PointerEvent<HTMLElement>) => {
        if (e.pointerType !== 'mouse') return
        const el = e.currentTarget
        stopWaiting.current?.()
        const off = listen(el, 'pointermove', (m) => {
          if (m.pointerType !== 'mouse') return
          off()
          stopWaiting.current = null
          open(el)
        })
        stopWaiting.current = off
      },
      onPointerLeave: () => {
        stopWaiting.current?.()
        stopWaiting.current = null
        hide()
      },
    },
  }
}

const STATE: Record<string, string> = { busy: 'Working', waiting: 'Waiting for you', failed: 'Failed' }
const level = (effort: string | undefined) => (effort && effort !== 'default' && effort !== 'none' ? effort : null)

/** `state`: the row's, so the card and the row's mark never disagree. */
export function ThreadCard({ at, out, title, role, was, session, state }: { at: DOMRect; out: boolean; title: string; role: string | null; was: string | null; session: SessionSummary | undefined; state: SessionSummary['state'] | undefined }) {
  const card = useRef<HTMLDivElement>(null)
  const [, tick] = useState(0)
  // Beside the sidebar, level with the row; kept 8px inside the window, the arrow on the row.
  useLayoutEffect(() => {
    const el = card.current
    if (!el) return
    const mid = at.top + at.height / 2
    const top = Math.max(8, Math.min(mid - el.offsetHeight / 2, window.innerHeight - el.offsetHeight - 8))
    el.style.top = `${top}px`
    el.style.setProperty('--arrow', `${mid - top}px`)
  })
  const running = state === 'busy'
  useEffect(() => {
    if (!running) return
    const t = window.setInterval(() => tick((n) => n + 1), 30_000)
    return () => window.clearInterval(t)
  }, [running])
  const age = running ? elapsedRun(session) : null
  const status = state && STATE[state] ? (state === 'failed' && session?.retrying ? 'Waiting to retry' : STATE[state]) : null
  const detail = state === 'waiting' ? session?.ask?.text : state === 'failed' ? session?.error : running ? session?.lastStep : null
  const model = session?.model
  return createPortal(
    <div ref={card} className={`thread-peek${out ? ' out' : ''}`} role="tooltip" style={{ left: at.right + 12 }}>
      <div className="thread-peek-title"><E>{title}</E></div>
      {role && <div className="thread-peek-role">{role}</div>}
      {was && <div className="thread-peek-was">Was: {was}</div>}
      {status && (
        <div className="thread-peek-state">
          <i className={`st ${state}`} aria-hidden />
          <span>{status}{age !== null && age >= 60_000 ? ` · ${age < 3_600_000 ? `${Math.floor(age / 60_000)} min` : `${Math.floor(age / 3_600_000)} h`}` : ''}</span>
        </div>
      )}
      {detail && <div className="thread-peek-detail">{detail}</div>}
      {!status && session && state !== 'idle' && <div className="thread-peek-quiet">Last active {ago(session.since)}</div>}
      {model && (
        <div className="thread-peek-model" title={`${makerName(model) ? `${makerName(model)}: ` : ''}${model.provider ? `${model.provider}/` : ''}${model.id}`}>
          <ProviderMark model={model} />
          <span className="thread-peek-model-name">{modelName(model)}</span>
          {level(model.effort) && <span className="thread-peek-level">{level(model.effort)}</span>}
          {model.agent && <span className="thread-peek-agent">{model.agent}</span>}
        </div>
      )}
      {model?.next && <div className="thread-peek-quiet">From its next step</div>}
    </div>,
    document.body,
  )
}
