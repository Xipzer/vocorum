// In a thread whose agent takes it, the line above the message box offers how the next message
// reaches the agent. While it works (on the app's working line): interrupt (as always, and the
// default), queue behind the current work, or ask in a fork (a new thread that answers while the
// run goes on). While it does not, on the same line in the same place: send (the default), or
// fork; queue is shown but has nothing to wait behind. The line also shows what waits in the
// agent's queue, and when the agent sleeps.
// Offered only where the hub offers it and the thread's bot takes it (busy-contract.ts):
// elsewhere there is nothing of this and the message box is as it always was.

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { HubState, Message, SessionSummary } from './api.ts'
import { deliveryOf, deliveryOffered, queuedOf, sleepOf, threadTakesDelivery, type Delivery, type QueueAction, type QueueItem } from './busy-contract.ts'
import { ACTION_FAILED_MS } from '../../src/board-blocks.ts'
import { Icon, type IconName } from './icons.tsx'
import { queueAct, queueMark, rereadQueue, useThreadQueue } from './queue.ts'
import { ago } from './SettingsKit.tsx'
import { Sheet, sessionActions, type SheetSpec } from './Sheet.tsx'
import { authorName, machineOf, store, useAgentName, useStore } from './store.ts'
import { clock, plain } from './text.ts'
import { PHONE, useMediaQuery } from './viewport.ts'

// The third way. `false` leaves Interrupt and Queue.
export const FORK = true
// `false`: the choice goes back to Interrupt after each send. `true`: it stays until the run ends.
export const WAY_STICKS = false

// Where the line above the message box sits across a desktop's lane (send-way.css).
// 'lane': as wide as the box, the choice at its right end, as on a phone. 'beside': the choice
// straight after the text. 'capped': no wider than the box is in a 1440 window, from the box's left
// edge. 'centred': that width, in the middle of the lane.
export const ROW_PLACE: 'lane' | 'beside' | 'capped' | 'centred' = 'lane'
// 'always': an idle thread that takes the choice shows it. 'quiet': the line shows only with
// something to say (an agent working, asleep, or messages waiting); its room is kept either way.
export const ROW_IDLE: 'always' | 'quiet' = 'always'

export type Way = 'interrupt' | Delivery

// The way chosen for each thread, shared by the line that offers it and the message box that
// sends with it. Interrupt unless something else was picked.
const chosenWays = new Map<string, Way>()
const wayListeners = new Set<() => void>()
const onWays = (listener: () => void) => {
  wayListeners.add(listener)
  return () => void wayListeners.delete(listener)
}
export function setWayFor(channelId: string, way: Way) {
  if ((chosenWays.get(channelId) ?? 'interrupt') === way) return
  if (way === 'interrupt') chosenWays.delete(channelId)
  else chosenWays.set(channelId, way)
  for (const listener of wayListeners) listener()
}
export function useWay(channelId: string): [Way, (way: Way) => void] {
  const way = useSyncExternalStore(onWays, () => chosenWays.get(channelId) ?? 'interrupt')
  return [way, (next) => setWayFor(channelId, next)]
}
type WayInfo = { way: Way; label: string; short: string; icon: IconName; tip: string; hint?: string; placeholder?: string; off?: true }
const BUSY_WAYS: WayInfo[] = [
  { way: 'interrupt', label: 'Interrupt', short: 'Interrupt', icon: 'bolt', tip: 'The agent stops and reads your message now' },
  { way: 'queue', label: 'Queue', short: 'Queue', icon: 'queue', tip: 'Sent when this run ends. For one message only, press (Alt+Enter)', hint: 'Sent when this run ends', placeholder: 'Queue for after the current work' },
  { way: 'fork', label: 'Fork', short: 'Fork', icon: 'branch', tip: 'Ask in a fork: a new thread answers while this run keeps going', hint: 'This run keeps going', placeholder: 'Ask in a fork: this run keeps going' },
]
// With no run going: a plain send, and queue there but with nothing to wait behind.
const IDLE_WAYS: WayInfo[] = [
  { way: 'interrupt', label: 'Send', short: 'Send', icon: 'send', tip: "Send to this thread's agent" },
  { way: 'queue', label: 'Queue', short: 'Queue', icon: 'queue', tip: 'Nothing to queue behind: the agent is not working', off: true },
  { way: 'fork', label: 'Fork', short: 'Fork', icon: 'branch', tip: 'Ask in a fork: a new thread takes it up', hint: 'Opens in a new thread', placeholder: 'Ask in a fork: a new thread takes it up' },
]
const without = (ways: WayInfo[]) => (FORK ? ways : ways.filter((w) => w.way !== 'fork'))
export const waysFor = (busy: boolean) => without(busy ? BUSY_WAYS : IDLE_WAYS)
export const wayInfo = (way: Way, busy = true) => waysFor(busy).find((w) => w.way === way) ?? waysFor(busy)[0]!

// What of the strip a session calls for, by this device's clock (a sleep is over once its time has passed).
export function stripOf(state: HubState | null | undefined, session: SessionSummary | undefined, now = Date.now()) {
  if (!session || !threadTakesDelivery(state, session)) return null
  const busy = session.state === 'busy'
  const asleep = sleepOf(session)
  const sleep = !busy && asleep && asleep.until > now ? asleep : null
  const queued = queuedOf(session)
  return { busy, sleep, queued }
}
/** The thread's agent is working and a send can be something other than an interrupt. */
export const useSendChoice = (channelId: string) => useStore((d) => Boolean(stripOf(d.state, d.sessions[channelId])?.busy))
/** The thread offers the choice, whether or not its agent works. */
export const useDeliveryOffered = (channelId: string) => useStore((d) => Boolean(stripOf(d.state, d.sessions[channelId])))
/** Something to show on the line above the message box: the choice, the count or the sleep. */
export const useStripShown = (channelId: string) => useStore((d) => Boolean(stripOf(d.state, d.sessions[channelId])))

// Discord's filled glyph weight, for the accent Send button: white, as its arrow.
export function WayGlyph({ way }: { way: Delivery }) {
  return way === 'queue' ? (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 6.5h11M4.5 11.5h11M4.5 16.5h5.5" fill="none" />
      <path d="M15.2 14.2l4.9 2.9-4.9 2.9z" strokeWidth="1.6" />
    </svg>
  ) : (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeLinecap="round" aria-hidden="true">
      <path d="M7 7v10M7 16.5c0-5.5 9.5-2.5 9.5-8.5" fill="none" strokeWidth="2.4" />
      <path d="M7 3.2a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6ZM7 16.2a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6ZM16.5 4a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6Z" stroke="none" />
    </svg>
  )
}

// A radio group drawn as segments: one Tab stop, arrows move the choice, as a native radio group.
function Segmented({ value, onChange, label, busy }: { value: Way; onChange: (way: Way) => void; label: string; busy: boolean }) {
  const ways = waysFor(busy)
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  // The arrows move over the ways that can be chosen, as over a radio group's enabled radios.
  const step = (e: React.KeyboardEvent, i: number) => {
    const by = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    let to = e.key === 'Home' ? 0 : e.key === 'End' ? ways.length - 1 : by ? (i + by + ways.length) % ways.length : -1
    if (to < 0) return
    e.preventDefault()
    while (ways[to]!.off) to = (to + (by || (e.key === 'End' ? -1 : 1)) + ways.length) % ways.length
    onChange(ways[to]!.way)
    buttons.current[to]?.focus()
  }
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {ways.map((w, i) => (
        <button key={w.way} ref={(el) => { buttons.current[i] = el }} type="button" role="radio" aria-checked={w.way === value} aria-disabled={w.off} aria-label={w.label} title={w.tip} tabIndex={w.way === value ? 0 : -1} className="segment" data-way={w.way}
          // A click keeps the caret in the message box.
          onMouseDown={(e) => e.preventDefault()} onClick={() => w.off || onChange(w.way)} onKeyDown={(e) => step(e, i)}>
          <Icon name={w.icon} size={14} />
          <span className="segment-label">{w.label}</span>
        </button>
      ))}
    </div>
  )
}

// Ticks once a second while `on`.
function useSecond(on: boolean) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!on) return
    const id = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [on])
}

const UNVOUCHED = { offline: 'The machine is offline.', restarted: 'The agent runner restarted.' } as const

// The line above the message box, where the working dots are: the caller's own text at its left
// as it always was, and the choice, its hint and the count at its right end. With no agent
// working, the same line holds the count or the sleep, so the box never moves between those states.
export function SendStrip({ channelId, left, onJump }: { channelId: string; left?: ReactNode; onJump?: (messageId: string) => void }) {
  const [way, onWay] = useWay(channelId)
  const session = useStore((d) => d.sessions[channelId])
  const hub = useStore((d) => d.state)
  const name = useAgentName(channelId) ?? 'The agent'
  const strip = stripOf(hub, session)
  const queue = useThreadQueue(channelId, threadTakesDelivery(hub, session))
  useSecond(Boolean(strip?.sleep))
  const root = useRef<HTMLDivElement>(null)
  const [list, setList] = useState<SheetSpec | null>(null)
  const isPhone = useMediaQuery(PHONE)
  const count = queue?.total ?? strip?.queued ?? 0
  // As wide as the box up to 560px. On a phone it is a sheet; on a desktop it opens above the line,
  // its right edge on the choice's, and never left of the box.
  const boxRect = () => (root.current?.closest('.footer') ?? root.current)!.getBoundingClientRect()
  const anchor = () => {
    const box = boxRect()
    const line = root.current!.getBoundingClientRect()
    const choice = root.current!.querySelector('.segmented')?.getBoundingClientRect().right ?? box.right
    const right = Math.max(choice, box.left + Math.min(560, box.width))
    return { rect: new DOMRect(box.left, line.top, right - box.left, box.bottom - line.top), above: 'end' as const }
  }
  const spec = (): SheetSpec => ({
    title: 'Waiting for the agent',
    groups: [],
    at: anchor(),
    cardClass: 'queue-sheet',
    // The menu's own 1px rule on each side is part of that width.
    card: (finish) => <QueueList channelId={channelId} width={isPhone ? undefined : Math.min(560, boxRect().width) - 2} onJump={onJump && ((id) => finish(() => onJump(id)))} />,
  })
  if (!strip) return null
  const info = wayInfo(way, strip.busy)
  const hint = info.hint ?? (strip.sleep ? 'Your next message wakes it' : undefined)
  return (
    <>
      <div ref={root} className="footer-line send-strip" data-state={strip.busy ? 'busy' : strip.sleep ? 'asleep' : 'idle'} data-queued={count > 0 || undefined}>
        {left}
        {!left && strip.sleep && (
          <>
            <Icon name="moon" size={14} className="strip-moon" />
            <span className="strip-status num"><strong>Asleep</strong> until {clock(new Date(strip.sleep.until).toISOString())}</span>
            <span className="strip-step">· {strip.sleep.reason}</span>
          </>
        )}
        <span className="strip-gap" />
        {hint && <span className="strip-hint">{hint}</span>}
        {count > 0 && (
          <button type="button" className="strip-count num" aria-label={`${count} waiting`} aria-haspopup="dialog" aria-expanded={Boolean(list)} onClick={() => setList(spec())}>
            <span>{count}<span className="strip-count-word"> waiting</span></span>
            {queue && !queue.vouched && <span className="strip-asof"> · as of {clock(new Date(queue.reportedAt).toISOString())}</span>}
            <Icon name="down" size={14} />
          </button>
        )}
        <Segmented value={way} onChange={onWay} busy={strip.busy} label="How your next message reaches the agent" />
        {!strip.busy && strip.sleep && <span className="visually-hidden">{name} is asleep</span>}
      </div>
      {list && <Sheet spec={list} onClose={() => setList(null)} />}
    </>
  )
}

type RowNote = { kind: 'waiting' | 'failed' | 'started'; text: string; item: QueueItem; index: number }
const DONE: Record<QueueAction, string> = { remove: 'removed', first: 'moved', retry: 'sent again' }
// How long "Already started" stays on a row that has in fact left the queue.
const STARTED_MS = 4000

function QueueList({ channelId, width, onJump }: { channelId: string; width?: number; onJump?: (messageId: string) => void }) {
  const queue = useThreadQueue(channelId, true)
  const messages = useStore((d) => d.messages[channelId]?.list)
  const me = useStore((d) => d.state?.me.id)
  const bots = useStore((d) => d.state?.machine_bots)
  const machine = useStore((d) => machineOf(d.state, store.channel(channelId)))
  const [notes, setNotes] = useState<Record<string, RowNote>>({})
  // Items the bot said were no longer there: they leave quietly, before its next report does.
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set())
  const timers = useRef(new Set<number>())
  useEffect(() => () => { for (const id of timers.current) window.clearTimeout(id) }, [])
  const note = (id: string, next: RowNote | null, forMs?: number) => {
    setNotes((all) => {
      const { [id]: _, ...rest } = all
      return next ? { ...rest, [id]: next } : rest
    })
    if (forMs) timers.current.add(window.setTimeout(() => note(id, null), forMs))
  }
  const items = (queue?.items ?? []).filter((i) => !gone.has(i.id))
  // The list holds the first items only; the rest are counted.
  const more = queue ? queue.total - queue.items.length : 0
  // A row whose item has left while it still has something to say stays where it was.
  const rows = [...items]
  for (const n of Object.values(notes)) if (n.kind === 'started' && !rows.some((i) => i.id === n.item.id)) rows.splice(Math.min(n.index, rows.length), 0, n.item)
  const stale = queue && !queue.vouched ? `Last reported ${clock(new Date(queue.reportedAt).toISOString())}. ${queue.why ? UNVOUCHED[queue.why] : 'The machine is not reporting now.'}` : null

  // Every action goes through queueAct with the item's id; the row says what came back.
  const act = async (item: QueueItem, action: QueueAction) => {
    if (stale || notes[item.id]) return
    const index = items.indexOf(item)
    note(item.id, { kind: 'waiting', text: 'Waiting for the agent…', item, index })
    try {
      const result = await queueAct(channelId, item.id, action)
      if (result === 'done') note(item.id, null)
      else if (result === 'started') note(item.id, { kind: 'started', text: `Already started: it could not be ${DONE[action]}`, item, index }, STARTED_MS)
      else if (result === 'gone') {
        note(item.id, null)
        setGone((all) => new Set(all).add(item.id))
        void rereadQueue(channelId)
      } else if (result === 'changed') {
        note(item.id, { kind: 'failed', text: 'Could not: the list changed', item, index }, ACTION_FAILED_MS)
        void rereadQueue(channelId)
      } else note(item.id, { kind: 'failed', text: "The agent didn't answer. Try again.", item, index }, ACTION_FAILED_MS)
    } catch (e) {
      note(item.id, { kind: 'failed', text: e instanceof Error ? e.message : 'Not done. Try again.', item, index }, ACTION_FAILED_MS)
    }
  }

  const told = (item: QueueItem) => {
    const message = item.messageId ? messages?.find((m) => m.id === item.messageId) : undefined
    if (item.messageId) {
      if (!message) return { who: 'Message', text: null, person: true, fork: false }
      const mine = message.author.id === me
      return { who: mine ? 'You' : authorName(bots, message.author, message.author.bot ? machine : null), label: message.author.bot ? 'agent' : undefined, text: plain(message.content, userName) || 'Attachment', person: !message.author.bot, fork: deliveryOf(message) === 'fork' }
    }
    const from = item.from
    const who = !from ? 'Unknown sender' : from.kind === 'routine' ? `Routine: ${from.name}` : from.name
    return { who, label: from?.kind === 'agent' ? 'agent' : from?.kind === 'button' ? 'button' : undefined, text: item.text ?? '', person: from?.kind === 'person', fork: false }
  }
  const all = rows.map((item) => ({ item, ...told(item) }))
  // His rows come first; the first row that is not a person's opens the rest.
  const firstOther = all.findIndex((r) => !r.person)
  const divider = firstOther > 0 ? firstOther : -1

  return (
    <div className="queue-list" style={width ? { width } : undefined} onPointerDown={(e) => e.stopPropagation()}>
      <div className="queue-head">
        <span className="queue-title">Waiting for the agent</span>
        <span className="queue-total num">{items.length}</span>
      </div>
      {stale && <div className="queue-stale num" role="status">{stale}</div>}
      {rows.length === 0 && <div className="queue-empty">Nothing is waiting.</div>}
      <ol className="queue-rows" data-autofocus tabIndex={-1}>
        {all.map(({ item, who, label, text, fork }, i) => {
          const n = notes[item.id]
          const gone = n?.kind === 'started'
          const why = stale ?? undefined
          const off = Boolean(stale || n)
          const jump = item.messageId && onJump ? () => onJump(item.messageId!) : undefined
          return (
            <li key={item.id} className="queue-item">
              {i === divider && <div className="queue-divider" role="presentation"><span>From agents · after yours</span></div>}
              <div className="queue-row" data-undelivered={item.undelivered ? '' : undefined} data-note={n?.kind}>
                <span className="queue-pos num" aria-hidden="true">{i + 1}</span>
                <div className="queue-main" {...(jump && { role: 'button', tabIndex: 0, title: 'Jump to this message', onClick: jump, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jump() } } })}>
                  <span className="queue-line">
                    <span className="queue-who">{who}</span>
                    {label && <span className="queue-label">{label}</span>}
                    {fork && <span className="queue-label">fork</span>}
                    {text === null ? <span className="queue-text queue-loading">Loading this message…</span> : <span className="queue-text">{text}</span>}
                    <span className="queue-ago num">{ago(item.queuedAt)}</span>
                  </span>
                  {item.undelivered && !n && <span className="queue-why">Not delivered: {item.undelivered}</span>}
                  {n && <span className={`queue-note${n.kind === 'waiting' ? ' shimmer' : ''}`} role="status">{n.text}</span>}
                </div>
                {!gone && (
                  <span className="queue-actions">
                    {item.undelivered
                      ? <button type="button" className="icon-button" aria-label="Retry" title={why ?? 'Retry'} aria-disabled={off || undefined} onClick={() => void act(item, 'retry')}><Icon name="retry" size={18} /></button>
                      : i > 0 && <button type="button" className="icon-button" aria-label="Move first" title={why ?? 'Move first'} aria-disabled={off || undefined} onClick={() => void act(item, 'first')}><Icon name="moveFirst" size={18} /></button>}
                    <button type="button" className="icon-button danger" aria-label="Remove" title={why ?? 'Remove'} aria-disabled={off || undefined} onClick={() => void act(item, 'remove')}><Icon name="trash" size={18} /></button>
                  </span>
                )}
              </div>
            </li>
          )
        })}
      </ol>
      {more > 0 && <div className="queue-more num">and {more} more</div>}
    </div>
  )
}

const userName = (id: string) => {
  const user = store.data.state?.users.find((u) => u.id === id)
  return user ? (user.global_name ?? user.username) : null
}

// After the timestamp of a message sent to wait, or to a fork: where it stands.
export function QueueTag({ message }: { message: Message }) {
  const on = useStore((d) => deliveryOffered(d.state))
  const mark = queueMark(message, useThreadQueue(message.channel_id, on))
  if (!mark) return null
  switch (mark.kind) {
    case 'queued': return <span className="queue-tag"><Icon name="clock" size={12} />Queued</span>
    case 'starting': return <span className="queue-tag"><Icon name="branch" size={12} />Starting a fork</span>
    case 'fork': return <button type="button" className="queue-tag link" onClick={() => sessionActions.openThread?.(mark.thread)}><Icon name="branch" size={12} />Fork</button>
    case 'removed': return <span className="queue-tag">Removed from the queue</span>
    case 'unknown': return <span className="queue-tag">Not known whether this ran</span>
    case 'undelivered': return <span className="queue-tag bad">Not delivered: {mark.reason}</span>
    case 'dropped': return (
      <span className="queue-tag bad">
        Not run: the queue was lost in a restart{' '}
        <button type="button" className="queue-again" onClick={() => window.dispatchEvent(new CustomEvent(SEND_AGAIN, { detail: { thread: message.channel_id, text: message.content } }))}>Send again</button>
      </span>
    )
  }
}
// "Send again" puts a message's text back in its thread's message box; it never sends by itself.
export const SEND_AGAIN = 'vocorum:send-again'
export type SendAgain = { thread: string; text: string }

