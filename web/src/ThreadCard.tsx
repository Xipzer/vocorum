// A thread row's hover card, in the tooltip's place, as Discord's popouts: its name (two lines,
// then an ellipsis), the role line and the name it had; its state as a chip, with how long or how
// long ago; what its agent last did, with the tool's glyph; and a quiet footer with the model, its
// maker's mark and reasoning level. No address shows in it: a link reads as a name or goes. No
// backdrop. Pointers only; it never takes a press (Discord's tooltip motion and delay). A finger
// has no hover: a long press opens the row's sheet, whose subtitle carries the same state.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SessionSummary } from './api.ts'
import { hubNow } from './hub-clock.ts'
import { duration } from '../../src/duration.ts'
import { E } from './emoji.tsx'
import { Icon, type IconName } from './icons.tsx'
import { openLayer } from './layers.ts'
import { toolKind } from './markdown.tsx'
import { listen } from './perf.ts'
import { ProviderMark, makerName, modelName } from './providers.tsx'
import { stateName } from './state-words.ts'
import { elapsedRun } from './run-clock.ts'
import { agoIn, linkless, motion, untilTime } from './text.ts'
import { store } from './store.ts'
import { BackgroundSign } from './BackgroundSign.tsx'
import { asksHim, shownState } from './background.ts'
import { Said } from './Unheard.tsx'
import { lastHeard } from './unheard.ts'
import { Beside } from './Tally.tsx'
import { selectedModel } from './models.ts'
import { useMinutes, useRunStart } from './message-age.ts'
import { sleepOf } from './busy-contract.ts'
import { Led } from './Led.tsx'

// As the sidebar's tooltips: rows wait, so running the pointer down the list stays quiet, and
// moving to the next row soon after keeps the card up without waiting again.
const DELAY = 400
const AGAIN = 600
// On the steady clock: a time sync stepping the wall clock must not change the hand-off.
let lastHidden = -Infinity
let lastTop = 0

// All sidebar previews keep the row clear. Size to the room beside the list
// before measuring height: a model can wrap, and a long list can scroll.
export function useSidebarPreview(anchor: Element | null, kind: 'card' | 'threads' | 'linked') {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!anchor || !el) return
    const sidebar = anchor.closest('.sidebar')
    const place = () => {
      const row = anchor.getBoundingClientRect()
      const bar = sidebar?.getBoundingClientRect()
      const left = kind === 'card' ? row.right + 12 : (bar?.right ?? row.right) + 8
      const start = (bar?.top ?? 0) + 8
      const end = window.innerHeight - 8
      el.style.left = `${left}px`
      el.style.setProperty('--preview-room', `${window.innerWidth - left - 8}px`)
      if (kind !== 'card') el.style.maxHeight = `${end - start}px`
      const h = el.offsetHeight
      const mid = row.top + row.height / 2
      const preferred = kind === 'card' ? mid - h / 2 : kind === 'linked' ? row.top - 8 : row.top
      const top = Math.max(start, Math.min(preferred, end - h))
      el.style.top = `${top}px`
      if (kind === 'card') el.style.setProperty('--arrow', `${Math.max(8, Math.min(mid - top, h - 8))}px`)
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(anchor)
    observer.observe(el)
    if (sidebar) observer.observe(sidebar)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [anchor, kind])
  return ref
}

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta'])

export function useThreadCard() {
  const [at, setAt] = useState<HTMLElement | null>(null)
  const [out, setOut] = useState(false)
  const timer = useRef(0)
  const hover = useRef<{ shown: boolean; off: () => void } | null>(null)
  const hide = (leavingRow = false) => {
    const current = hover.current
    if (!current) return
    current.off()
    hover.current = null
    clearTimeout(timer.current)
    // Crossing a row before its preview opens isn't a card-to-card handoff.
    if (!current.shown) return
    lastHidden = leavingRow ? performance.now() : -Infinity
    setOut(true)
    timer.current = window.setTimeout(() => (setAt(null), setOut(false)), motion() === 'auto' ? 0 : 50)
  }
  const open = (el: HTMLElement) => {
    if (hover.current) return
    clearTimeout(timer.current)
    // Scrolling can keep the same row under the pointer. Cancel even a pending
    // preview, then wait for fresh pointer movement before arming another.
    const offScroll = listen(window, 'scroll', () => hide(), true)
    // He went on with the keyboard: a card that came up now would take the Escape meant for what he opened.
    const keyed = (e: KeyboardEvent) => { if (!MODIFIERS.has(e.key) && !(e.key === 'Escape' && current.shown)) hide() }
    window.addEventListener('keydown', keyed, true)
    const off = () => (offScroll(), window.removeEventListener('keydown', keyed, true))
    const current = { shown: false, off }
    hover.current = current
    setOut(false)
    const top = el.closest('.channel-list')?.scrollTop ?? 0
    const show = () => {
      if (hover.current !== current || !el.isConnected) return
      current.shown = true
      lastTop = top
      setAt(el)
    }
    // The browser can send pointerleave before the list's scroll event.
    // Only hand off a visible card while the list is still in the same place.
    if (top === lastTop && performance.now() - lastHidden < AGAIN) show()
    else {
      setAt(null)
      timer.current = window.setTimeout(show, DELAY)
    }
  }
  useEffect(() => {
    if (!at || out) return
    const gone = () => hide()
    const layer = openLayer(gone, { late: true, hover: true })
    window.addEventListener('pointerdown', gone, true)
    window.addEventListener('blur', gone)
    return () => {
      layer.close()
      window.removeEventListener('pointerdown', gone, true)
      window.removeEventListener('blur', gone)
    }
  }, [at, out])
  useEffect(() => () => {
    clearTimeout(timer.current)
    hover.current?.off()
  }, [])
  return {
    at,
    out,
    hover: {
      // The browser also says the pointer entered when rows move under a still pointer (unfolding
      // "N older" slides a thread into its place), so the card waits for the pointer's own move.
      onPointerMoveCapture: (e: React.PointerEvent<HTMLElement>) => {
        if (e.pointerType === 'mouse' && !e.buttons) open(e.currentTarget)
      },
      onPointerLeave: () => hide(true),
    },
  }
}

// The state as a chip in the thread's own state colours, those of the row it describes
// (thread-card.css): the two never disagree.
const level = (effort: string | undefined) => (effort && effort !== 'default' && effort !== 'none' ? effort : null)
// A step's tool by what it does, as the chat's step lines colour it.
const TOOL_ICON: Record<ReturnType<typeof toolKind>, IconName> = { shell: 'code', write: 'pencil', read: 'search', web: 'external', agent: 'threads', other: 'apps' }

/** A step line ("shell Build the docs"): its tool, when the first word names one, and the rest. */
function Step({ text }: { text: string }) {
  const m = /^(\S+)\s+(\S.*)$/.exec(text)
  const kind = m ? toolKind(m[1]!) : 'other'
  const tool = kind === 'other' ? null : m![1]!
  return (
    <div className={`thread-peek-step tool-${kind}`}>
      <Icon name={TOOL_ICON[kind]} size={14} className="thread-peek-step-glyph" />
      <span className="thread-peek-step-text">
        <Led lead={tool && <span className="thread-peek-step-tool">{tool} </span>} text={tool ? m![2]! : text} />
      </span>
    </div>
  )
}

/** `state`: the row's, so the card and the row's mark never disagree. */
export function ThreadCard({ at, out, title, role, was, session, state }: { at: HTMLElement; out: boolean; title: string; role: string | null; was: string | null; session: SessionSummary | undefined; state: SessionSummary['state'] | undefined }) {
  const card = useSidebarPreview(at, 'card')
  const shown = state && shownState(session, state), beside = shown === 'background' ? session : undefined
  const running = shown === 'busy', wakes = shown === 'idle' || shown === 'done' ? sleepOf(session)?.until ?? 0 : 0
  useMinutes(useRunStart(running ? session : undefined), session && Date.parse(session.since), wakes)
  const asleep = wakes > hubNow()
  const age = running ? elapsedRun(session) : null
  const status = shown ? asleep ? 'Asleep' : stateName(shown, session) : null
  // When: until when it sleeps, how long it has run, when it was last heard of, or when it last moved.
  const when = beside ? null : asleep ? `until ${untilTime(wakes)}` : shown === 'unheard' ? lastHeard(session!) : running ? (age !== null && age >= 60_000 ? duration(age, 'minute') : null) : session ? agoIn(session.since) : null
  // No address shows here: a link reads as the name of what it points to, or goes.
  const words = (text: string | null | undefined) => (text ? linkless(text, id => store.channel(id)?.name ?? null) || null : null)
  // A continuation URL is an automatic hand-off, not a name. Keep real former
  // names, including ones such as “Follow up on the release”.
  const former = was && /^continu(?:ing|ed) from\b.*https?:\/\//i.test(was) ? null : words(was)
  const step = running ? words(session?.lastStep) : null
  // The chip already says it asks: the question without its "Question:".
  const detail = shown === 'waiting' ? words(asksHim(session)?.replace(/^\s*question:\s*/i, '')) : state === 'failed' ? words(session?.error) : null
  const [checked, setChecked] = useState<{ session: SessionSummary; model: SessionSummary['model'] }>()
  const id = session?.id
  useEffect(() => {
    if (out || !session || !id) return
    let open = true
    const initial = store.data.sessions[id]
    // No lookups for rows scrolled past during the opening delay. A late
    // answer cannot overwrite a newer switch or a different hovered thread.
    const timer = window.setTimeout(() => {
      void selectedModel(id).then(model => {
        if (open && model && initial === store.data.sessions[id]) setChecked({ session, model })
      }, () => {})
    }, 60)
    return () => { open = false; window.clearTimeout(timer) }
  }, [at, out, id, session])
  const model = checked && checked.session === session ? checked.model : session?.model
  return createPortal(
    <div ref={card} className={`thread-peek${out ? ' out' : ''}`} role="tooltip">
      <div className="thread-peek-title" dir="auto"><E>{words(title) ?? 'Thread'}</E></div>
      {role && <div className="thread-peek-role" dir="auto">{words(role)}</div>}
      {former && <div className="thread-peek-was"><Led lead="Was: " text={former} /></div>}
      {status && (
        <div className="thread-peek-state">
          <span className="thread-peek-chip" data-state={shown}>
            {beside ? <BackgroundSign /> : shown !== 'unheard' && <i aria-hidden />}
            <Said state={shown} dot>{status}</Said>
          </span>
          {when && <span className="thread-peek-when">{when}</span>}
        </div>
      )}
      {beside && <div className="thread-peek-step"><Beside session={beside} /></div>}
      {step && <Step text={step} />}
      {detail && <div className="thread-peek-detail" dir="auto">{detail}</div>}
      {model && (
        <div className="thread-peek-model" title={`${makerName(model) ? `${makerName(model)}: ` : ''}${model.provider ? `${model.provider}/` : ''}${model.id}`}>
          <ProviderMark model={model} size={14} />
          <span className="thread-peek-model-name">{modelName(model)}</span>
          {level(model.effort) && <span className="thread-peek-level">{level(model.effort)}</span>}
          {model.agent && <span className="thread-peek-agent" dir="auto">{model.agent}</span>}
        </div>
      )}
      {model?.next && <div className="thread-peek-quiet">From its next step</div>}
    </div>,
    document.body,
  )
}
