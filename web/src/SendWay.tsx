// In a thread whose agent takes it, a message can reach the agent three ways. While it works:
// interrupt (as always, and what Enter and a tap on Send do), queue behind the current work, or ask
// in a fork (a new thread that answers while the run goes on). While it does not: send, or fork;
// queue is shown but has nothing to wait behind. The ways are offered from the send button
// (SendChoices.tsx): a hold on a phone, three icons in the box on a desktop. The line above the
// box says who works, what waits in the agent's queue, and when the agent sleeps.
// Offered only where the hub offers it and the thread's bot takes it (busy-contract.ts):
// elsewhere there is nothing of this and the message box is as it always was.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { HubState, Message, SessionSummary } from './api.ts'
import { deliveryOf, deliveryOffered, queuedOf, sleepOf, threadTakesDelivery, type Delivery, type QueueAction, type QueueItem, type QueueMerge } from './busy-contract.ts'
import { ACTION_FAILED_MS } from '../../src/board-blocks.ts'
import { Icon, type IconName } from './icons.tsx'
import { queueAct, queueMark, queueMerge, rereadQueue, useThreadQueue } from './queue.ts'
import { Switch } from './Switch.tsx'
import { ago } from './SettingsKit.tsx'
import { Sheet, sessionActions, type SheetSpec } from './Sheet.tsx'
import { authorName, machineOf, store, useAgentName, useStore } from './store.ts'
import { clock, plain } from './text.ts'
import { PHONE, useMediaQuery } from './viewport.ts'
import { useAgentBusy } from './working.ts'

// The third way. `false` leaves Interrupt and Queue.
export const FORK = true

// Where the line above the message box sits across a desktop's lane (send-way.css).
// 'lane': as wide as the box, the count at its right end, as on a phone. 'beside': the count
// straight after the text. 'capped': no wider than the box is in a 1440 window, from the box's left
// edge. 'centred': that width, in the middle of the lane.
export const ROW_PLACE: 'lane' | 'beside' | 'capped' | 'centred' = 'lane'

export type Way = 'interrupt' | Delivery

type WayInfo = { way: Way; label: string; icon: IconName; says: string; off?: true }
const BUSY_WAYS: WayInfo[] = [
  { way: 'interrupt', label: 'Interrupt', icon: 'bolt', says: 'Stops the agent and reads it now' },
  { way: 'queue', label: 'Queue', icon: 'queue', says: 'Waits until this run ends' },
  { way: 'fork', label: 'Fork', icon: 'branch', says: 'A new thread answers; this run goes on' },
]
// With no run going: a plain send, and queue there but with nothing to wait behind.
const IDLE_WAYS: WayInfo[] = [
  { way: 'interrupt', label: 'Send', icon: 'send', says: 'Sends to the agent' },
  { way: 'queue', label: 'Queue', icon: 'queue', says: 'Nothing to wait behind: the agent is not working', off: true },
  { way: 'fork', label: 'Fork', icon: 'branch', says: 'A new thread takes it up' },
]
const without = (ways: WayInfo[]) => (FORK ? ways : ways.filter((w) => w.way !== 'fork'))
export const waysFor = (busy: boolean) => without(busy ? BUSY_WAYS : IDLE_WAYS)

// What of the strip a session calls for, by this device's clock (a sleep is over once its time has
// passed). `working`: the thread's one live state (working.ts), which the line above the box says;
// the session's summary alone says busy only once the hub has recomputed and sent it, seconds after
// the line, so the ways to send read the same state as the line.
export function stripOf(state: HubState | null | undefined, session: SessionSummary | undefined, now = Date.now(), working = false) {
  if (!session || !threadTakesDelivery(state, session)) return null
  const busy = session.state === 'busy' || working
  const asleep = sleepOf(session)
  const sleep = !busy && asleep && asleep.until > now ? asleep : null
  const queued = queuedOf(session)
  return { busy, sleep, queued }
}
/** The thread's agent is working and a send can be something other than an interrupt. */
export function useSendChoice(channelId: string) {
  const working = useAgentBusy(channelId)
  return useStore((d) => Boolean(stripOf(d.state, d.sessions[channelId], Date.now(), working)?.busy))
}
/** The thread offers the choice, whether or not its agent works. */
export const useDeliveryOffered = (channelId: string) => useStore((d) => Boolean(stripOf(d.state, d.sessions[channelId])))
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
// as it always was, and the count of what waits at its right end. With no agent working, the same
// line holds the count or the sleep. With neither to say, the caller's own line (`otherwise`).
export function SendStrip({ channelId, left, otherwise, onJump }: { channelId: string; left?: ReactNode; otherwise: ReactNode; onJump?: (messageId: string) => void }) {
  const session = useStore((d) => d.sessions[channelId])
  const hub = useStore((d) => d.state)
  const name = useAgentName(channelId) ?? 'The agent'
  const strip = stripOf(hub, session, Date.now(), useAgentBusy(channelId))
  const queue = useThreadQueue(channelId, threadTakesDelivery(hub, session))
  useSecond(Boolean(strip?.sleep))
  const root = useRef<HTMLDivElement>(null)
  const [list, setList] = useState<SheetSpec | null>(null)
  const isPhone = useMediaQuery(PHONE)
  const count = queue?.total ?? strip?.queued ?? 0
  // As wide as the box up to 560px. On a phone it is a sheet; on a desktop it opens above the line,
  // its right edge on the box's, under which the count sits.
  const boxRect = () => (root.current?.closest('.footer') ?? root.current)!.getBoundingClientRect()
  const anchor = () => {
    const box = boxRect()
    const line = root.current!.getBoundingClientRect()
    const width = Math.min(560, box.width)
    return { rect: new DOMRect(box.right - width, line.top, width, box.bottom - line.top), above: 'end' as const }
  }
  const spec = (): SheetSpec => ({
    title: 'Waiting for the agent',
    groups: [],
    at: anchor(),
    cardClass: 'queue-sheet',
    // The menu's own 1px rule on each side is part of that width.
    card: (finish) => <QueueList channelId={channelId} width={isPhone ? undefined : Math.min(560, boxRect().width) - 2} onJump={onJump && ((id) => finish(() => onJump(id)))} />,
  })
  if (!strip || (!strip.sleep && count === 0 && !list)) return <>{otherwise}</>
  const hint = strip.sleep ? 'Your next message wakes it' : undefined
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
      // Not loaded on this device: the hub sends the message's author and text with the item.
      if (!message) return item.text !== undefined ? { who: item.from?.userId === me ? 'You' : item.from?.name ?? 'Message', label: item.from?.kind === 'agent' ? 'agent' : undefined, text: item.text || 'Attachment', person: item.from?.kind !== 'agent', fork: false } : { who: 'Message', text: null, person: true, fork: false }
      const mine = message.author.id === me
      return { who: mine ? 'You' : authorName(bots, message.author, message.author.bot ? machine : null), label: message.author.bot ? 'agent' : undefined, text: plain(message.content, userName) || 'Attachment', person: !message.author.bot, fork: deliveryOf(message) === 'fork' }
    }
    const from = item.from
    const who = !from ? 'Unknown sender' : from.kind === 'routine' ? `Routine: ${from.name}` : from.name
    return { who, label: from?.kind === 'agent' ? 'agent' : from?.kind === 'button' ? 'button' : undefined, text: item.text ?? '', person: from?.kind === 'person', fork: false }
  }
  // Merging: what waits now into one message, or by themselves from now on. The list says what
  // came of it (the merged items leave as delivered, one new item takes their place); until then
  // the head says it waits for the agent, and what went wrong if it did.
  const [merging, setMerging] = useState<{ what: QueueMerge; failed?: string } | null>(null)
  const merge = async (what: QueueMerge) => {
    if (stale || (merging && !merging.failed)) return
    setMerging({ what })
    const failed = (text: string) => {
      setMerging({ what, failed: text })
      timers.current.add(window.setTimeout(() => setMerging((m) => (m?.failed === text ? null : m)), ACTION_FAILED_MS))
    }
    try {
      const result = await queueMerge(channelId, what)
      if (result === 'done') {
        setMerging(null)
        void rereadQueue(channelId)
      } else if (result === 'changed' || result === 'gone') {
        failed('Could not: the list changed')
        void rereadQueue(channelId)
      } else if (result === 'started') failed('Already started: nothing was merged')
      else failed("The agent didn't answer. Try again.")
    } catch (e) {
      failed(e instanceof Error ? e.message : 'Not done. Try again.')
    }
  }
  const canMerge = items.length >= 2 && !stale
  const mergeAuto = queue?.mergeAuto ?? null

  const all = rows.map((item) => ({ item, ...told(item) }))
  // His rows come first; the first row that is not a person's opens the rest.
  const firstOther = all.findIndex((r) => !r.person)
  const divider = firstOther > 0 ? firstOther : -1

  return (
    <div className="queue-list" style={width ? { width } : undefined} onPointerDown={(e) => e.stopPropagation()}>
      <div className="queue-head">
        <span className="queue-title">Waiting for the agent</span>
        <span className="queue-total num">{items.length}</span>
        {canMerge && (
          <button type="button" className="button queue-merge" aria-disabled={(merging && !merging.failed) || undefined} onClick={() => void merge('all')} title="Merge every waiting message into one, sent as one turn">
            Merge now
          </button>
        )}
      </div>
      {merging && (
        <div className={`queue-merge-note${merging.failed ? ' failed' : ' shimmer'}`} role="status">
          {merging.failed ?? (merging.what === 'all' ? 'Merging, waiting for the agent…' : 'Waiting for the agent…')}
        </div>
      )}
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
      {mergeAuto !== null && (
        <div className="queue-auto">
          <span className="queue-auto-text">
            <span className="queue-auto-label">Merge by themselves</span>
            <span className="queue-auto-sub">Messages that wait go to the agent as one</span>
          </span>
          <Switch label="Merge by themselves" checked={merging?.what === 'auto-on' && !merging.failed ? true : merging?.what === 'auto-off' && !merging.failed ? false : mergeAuto} disabled={Boolean(stale) || Boolean(merging && !merging.failed)} onChange={(on) => void merge(on ? 'auto-on' : 'auto-off')} />
        </div>
      )}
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

