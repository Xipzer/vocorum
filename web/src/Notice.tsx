// In-app notifications, as Discord's: a message elsewhere that would notify you drops in at
// the top while the app is open. Who sent it (in their colour) · where, then the message;
// a bar runs down for 5 seconds (paused while touched or hovered). Tap opens it; swipe it
// up or aside to dismiss. A newer one replaces it.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { noteSaid, say } from './aloud.ts'
import { Avatar } from './Avatar.tsx'
import type { Channel, HubState, Message } from './api.ts'
import { SUPPRESS_NOTIFICATIONS } from './Composer.tsx'
import { inSentence } from './direction.ts'
import { emojify } from './emoji.tsx'
import { Icon } from './icons.tsx'
import { actionable } from './mention-fold.ts'
import { bellSheet, effective } from './notify.ts'
import { can, P } from './perms.ts'
import { saysFailed } from './says-failed.ts'
import { Sheet, usePress, type SheetSpec } from './Sheet.tsx'
import { frameOf } from './guests/frames.ts'
import { authorName, byId, dmName, firstPageIn, isDm, machineOf, mentionsUser, onIncoming, rolesHere, snowflakeGt, stillToCome, store, THREAD_TYPES, useStore, writerMachine } from './store.ts'
import { messageAuthorColor } from './scope.ts'
import { carried, messageWords, plain } from './text.ts'
import { handling } from './perf.ts'
import { focusHome } from './live-rows.ts'
import { useOverBox } from './notices.tsx'

const SHOWN_MS = 5000

type Shown = { message: Message; key: number; viewer: () => boolean; cached: boolean }

function destination(state: HubState, id: string) {
  const channel = byId(state.channels, id) ?? byId(state.threads, id)
  const pending = store.data.pendingAccess
  if (!channel || pending?.has('*') || pending?.has(channel.guild_id ?? state.guild?.id)) return
  if (THREAD_TYPES.has(channel.type)) {
    const parent = channel.parent_id && byId(state.channels, channel.parent_id)
    if (parent ? !can(P.VIEW_CHANNEL, parent) : !frameOf(state, channel.parent_id)) return
  }
  if (can(P.VIEW_CHANNEL, channel)) return channel
}

function sameSource(original: Message, message?: Message): message is Message {
  return !!message && message.channel_id === original.channel_id && message.id === original.id &&
    message.author?.id === original.author.id && !message.board_carrier && typeof message.content === 'string'
}

// An unread chat need not have a page, and one on its way (a chat is read ahead as soon as it is
// unread) does not say yet whether the message exists. Once it was there, never fall back to the
// creation text if the message (or that page) disappears.
function source(shown: Shown) {
  const { state, messages } = store.data
  if (!state || !shown.viewer()) return
  const { channel_id, id } = shown.message
  // Read meanwhile, here or on another device: it has said what it came for.
  if (store.data.seen[channel_id] && !snowflakeGt(id, store.data.seen[channel_id])) return
  const channel = destination(state, channel_id)
  if (!channel) return
  const page = messages[channel_id]
  const held = page?.list.find(m => m.id === id) ?? page?.waiting?.find(m => m.id === id)
  const unsaid = !firstPageIn(page) || stillToCome(page, id)
  const message = held ?? (unsaid && !shown.cached ? shown.message : undefined)
  if (!sameSource(shown.message, message)) return
  return { state, channel, message, held: !!held }
}

// An inbox preview can mount after its notice. Retire only that message's
// banner, including when a live event arrives after the preview was fetched.
const previewed = new Set<string>()
const dismissPreview = new Set<(id: string) => void>()
export function usePreviewedMessage(id: string) {
  useLayoutEffect(() => {
    previewed.add(id)
    for (const dismiss of dismissPreview) dismiss(id)
    return () => { previewed.delete(id) }
  }, [id])
}

// Whether this message raises a notice. Never: on Do Not Disturb; your own message; its place
// open in view; sent silent; or its place muted (a channel, thread, server or direct message,
// by the mute the sidebar shows). Otherwise a direct message always does, as the hub's push,
// and elsewhere the place's level decides: all, or mentions and it mentions you (the store's rule).
function wanted(state: HubState, channel: Channel, message: Message, current: string | null) {
  if (state.user_status?.status === 'dnd') return false
  if (message.author.id === state.me.id) return false
  if (message.channel_id === current || document.visibilityState !== 'visible') return false
  if ((message.flags ?? 0) & SUPPRESS_NOTIFICATIONS) return false
  const { level, mutedUntil } = effective(state, channel)
  if (mutedUntil) return false
  if (isDm(channel)) return true
  if (level === 'all') return true
  if (level === 'nothing') return false
  return mentionsUser(message, state.me.id, rolesHere(state, message.channel_id))
}

export function Notice({ state, current, onOpen }: { state: HubState; current: string | null; onOpen: (channelId: string, messageId: string) => void }) {
  const [shown, setShown] = useState<Shown | null>(null)
  // A second event or a retained click can arrive before React commits the first.
  const active = useRef<Shown | null>(null)
  const serial = useRef(0)
  const show = (next: Shown | null) => {
    active.current = next
    setShown(next)
  }
  const selected = useRef(current)
  selected.current = current
  useLayoutEffect(() => {
    const dismiss = (id: string) => { if (active.current?.message.id === id) show(null) }
    dismissPreview.add(dismiss)
    const incoming = onIncoming(message => {
      const state = store.data.state
      const channel = state && destination(state, message.channel_id)
      if (!state || !channel || message.type === 3 || previewed.has(message.id) || !wanted(state, channel, message, selected.current)) return
      show({ message, key: ++serial.current, viewer: store.viewerGuard(), cached: false })
    })
    const check = () => { if (active.current && !source(active.current)) show(null) }
    const snapshot = store.onSnapshot(check)
    // Events are applied even while a phone slide holds ordinary subscribers.
    const event = store.onEvent((type, data) => {
      const item = active.current
      if (!item) return
      const { id, channel_id } = item.message
      if (type === 'RESYNC') return show(null)
      if (data?.channel_id === channel_id) {
        if ((type === 'MESSAGE_DELETE' && data.id === id) || (type === 'MESSAGE_DELETE_BULK' && data.ids.includes(id))) return show(null)
        if (type === 'MESSAGE_UPDATE' && data.id === id) {
          if (!sameSource(item.message, data)) return show(null)
          show({ ...item, message: data })
        }
      }
      if (store.data.pendingAccess || type === 'MESSAGE_ACK' || type.startsWith('CHANNEL_') || type.startsWith('THREAD_')) check()
    })
    return () => { dismissPreview.delete(dismiss); incoming(); snapshot(); event() }
  }, [])
  const page = useStore(d => shown && d.messages[shown.message.channel_id])
  const live = shown && source(shown)
  const valid = !!live && live.state.me.id === state.me.id
  useLayoutEffect(() => {
    if (!shown || shown !== active.current) return
    if (!valid) show(null)
    else if (live.held && !shown.cached) show({ ...shown, cached: true })
  }, [shown, page, valid])
  const close = () => { if (active.current?.key === shown?.key) show(null) }
  const take = () => {
    const item = active.current
    if (!item || item.key !== shown?.key) return
    close()
    return source(item)
  }
  // A long press on the banner: that place's notification settings, as Discord's (NAV0217).
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  return (
    <>
      {shown && valid && <Card key={shown.key} {...live} take={take} onOpen={onOpen} onClose={close} onSheet={setSheet} />}
      {sheet && createPortal(<Sheet spec={sheet} onClose={() => setSheet(null)} />, document.body)}
    </>
  )
}

function Card({ state, channel, message, take, onOpen, onClose, onSheet }: {
  state: HubState; channel: Channel; message: Message; take: () => ReturnType<typeof source>
  onOpen: (channelId: string, messageId: string) => void; onClose: () => void; onSheet: (spec: SheetSpec) => void
}) {
  const [paused, setPaused] = useState(false)
  const overBox = useOverBox()
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const left = useRef(SHOWN_MS)
  // The countdown, paused while held. What is left of it is counted on the page's own clock
  // (performance.now): counted on the wall clock, a clock set forward while the banner showed (a
  // network time correction) used it all up, and the banner went the moment a pause ended.
  useEffect(() => {
    if (paused) return
    const began = performance.now()
    const timer = setTimeout(onClose, left.current)
    return () => {
      clearTimeout(timer)
      left.current -= performance.now() - began
    }
  }, [paused])

  const thread = THREAD_TYPES.has(channel.type)
  const guildName = state.guilds?.find((g) => g.id === channel.guild_id)?.name ?? state.guild?.name
  const machine = writerMachine(message.author, machineOf(state, channel))
  const name = authorName(state.machine_bots, message.author, machine)
  const color = messageAuthorColor(state, channel, message.author)
  const text = plain(messageWords(message)) || carried(message) || message.embeds?.[0]?.title || message.embeds?.[0]?.description || 'Sent a message'
  const where = isDm(channel) ? null : thread ? (
    <>
      <Icon name="thread" size={14} />
      <span className="notice-clip" dir="auto">{emojify(plain(channel.name ?? ''))}</span>
    </>
  ) : (
    <span className="notice-clip" dir="auto">
      #{channel.name}, {guildName}
    </span>
  )

  const open = () => {
    if (take()) onOpen(message.channel_id, message.id)
  }
  // Held: the place's notification settings, through the one long press (its haptic, and the
  // release that ends it opens nothing); the banner goes as the sheet comes.
  const press = usePress((at) => {
    const live = take()
    if (live) onSheet(bellSheet(live.state, live.channel, at, onSheet))
  })
  const elsewhere = guildName && channel.guild_id !== state.guild?.id ? guildName : ''
  const [says] = useState(() => `${isDm(channel) ? dmName(channel, state.me.id) : `${inSentence(name)} in ${inSentence(plain(channel.name ?? ''))}`}${elsewhere && `, ${elsewhere}`}: ${text}`)
  useEffect(() => { noteSaid(message); say(says) }, [])
  const dragged = useRef(false)
  return (
    <div
      className={`notice${paused ? ' paused' : ''}`}
      {...focusHome}
      data-row-action=""
      data-edge={(message.components ?? []).some((c) => saysFailed(c['accent_color'] as number | null | undefined)) ? 'failed' : actionable(message.components) ? 'waiting' : 'info'}
      role="status"
      aria-live="off"
      style={drag ? { transform: `translate(${drag.x}px, ${Math.min(0, drag.y)}px)`, opacity: Math.max(0.2, 1 - (Math.abs(drag.x) + Math.abs(Math.min(0, drag.y))) / 200), transition: 'none', willChange: 'transform' } : overBox === null ? undefined : { '--clear-of': `${overBox}px` } as CSSProperties}
      onPointerEnter={(e) => e.pointerType === 'mouse' && setPaused(true)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && setPaused(false)}
      onPointerDown={(e) => {
        press.onPointerDown(e)
        start.current = { x: e.clientX, y: e.clientY }
        dragged.current = false
        setPaused(true)
      }}
      onPointerMove={handling('pointermove', (e) => {
        press.onPointerMove(e)
        start.current && e.buttons && setDrag({ x: e.clientX - start.current.x, y: e.clientY - start.current.y })
      })}
      onPointerUp={() => {
        press.onPointerUp()
        const moved = drag && (Math.abs(drag.x) > 60 || drag.y < -30)
        dragged.current = Boolean(drag && (Math.abs(drag.x) >= 6 || Math.abs(drag.y) >= 6))
        start.current = null
        setDrag(null)
        setPaused(false)
        if (moved) onClose()
      }}
      // A tap opens it: a click, so the release of a long press (swallowed) opens nothing.
      onClick={() => { if (!dragged.current) open() }}
      onClickCapture={press.onClickCapture}
      onContextMenu={press.onContextMenu}
      onPointerCancel={() => {
        press.onPointerCancel()
        start.current = null
        setDrag(null)
        setPaused(false)
      }}
    >
      <span className="notice-avatar">
        <Avatar id={message.author.id} size="panel" version={state.users.find((u) => u.id === message.author.id)?.avatar} machine={machine} />
      </span>
      <span className="notice-body">
        <span className="notice-head">
          <b dir="auto" style={color ? { color } : undefined}>{isDm(channel) ? dmName(channel, state.me.id) : emojify(name)}</b>
          {where && (
            <>
              <span className="notice-dot">·</span>
              <span className="notice-where" dir="auto">{where}</span>
            </>
          )}
        </span>
        <span className="notice-text" dir="auto">{emojify(text)}</span>
      </span>
      <button
        className="notice-close"
        aria-label="Dismiss"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
      >
        <Icon name="close" size={16} />
      </button>
      <i className="notice-bar" style={{ animationDuration: `${SHOWN_MS}ms` }} />
    </div>
  )
}
